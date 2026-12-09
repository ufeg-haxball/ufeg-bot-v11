const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function fixture(t, phase) {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(phase === 'match' ? 22 : 6);
  if (phase === 'match') await f.draft();
  await f.kickOff();
  for (const [i, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -300 + i * 60, y: 450, xspeed: 0, yspeed: 0 });
  }
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  return { ...f, mirror, normalColor: f.room.stadium.discs[0].color };
}

function award(f, kind, teamId) {
  const taker = f.room.players.find(p => p.team.id === teamId).id;
  const rule = f.config[`${kind}System`];
  if (kind === 'throwIn') rule.awardThrowIn({ teamId, side: 'top', x: 0 });
  if (kind === 'corner') rule.awardCorner({ side: teamId === 1 ? 'right' : 'left', vertical: 'top' });
  if (kind === 'goalKick') rule.awardGoalKick({ side: teamId === 1 ? 'left' : 'right', vertical: 'top' });
  if (kind === 'freeKick') rule.handleFoul({ victimTeamId: teamId, victimId: taker,
    offenderId: f.room.players.find(p => p.team.id !== teamId).id, position: { x: 0, y: 0 } });
  if (kind === 'penalty') assert.ok(rule.awardPenalty({ side: teamId === 1 ? 'right' : 'left', victimId: taker }));
  assert.ok(rule.state.restart);
  return { rule, taker: kind === 'penalty' ? rule.state.restart.takerId : taker };
}

for (const phase of ['match', 'little_match']) for (const teamId of [1, 2]) {
  for (const kind of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) {
    test(`${phase} ${kind} team ${teamId}: native half-second warning, kick and expiry cleanup`, async t => {
      const f = await fixture(t, phase);
      const { rule, taker } = award(f, kind, teamId);
      const teamColor = f.config.throwInSystem.settings.ballColors[teamId === 1 ? 'red' : 'blue'];
      if (kind === 'penalty') {
        await f.steps(1); f.mirror.check();
        assert.equal(f.room.getBall().color, teamColor, 'penalty preparation starts with the one-second award colour');
        rule.state.restart.remainingTicks = 1; await f.steps(1);
        assert.equal(rule.state.restart.phase, 'ready');
        rule.state.restart.takeTicks = 302;
      } else rule.state.restart.elapsedTicks = 898;
      await f.steps(1); f.mirror.check();
      assert.equal(f.room.getBall().color, f.normalColor);
      await f.steps(1); f.mirror.check(); assert.equal(f.room.getBall().color, teamColor);
      await f.steps(29); f.mirror.check(); assert.equal(f.room.getBall().color, teamColor);
      await f.steps(1); f.mirror.check(); assert.equal(f.room.getBall().color, f.normalColor);
      await f.steps(30); f.mirror.check(); assert.equal(f.room.getBall().color, teamColor);

      const ball = f.room.getBall();
      f.room.setPlayerDiscProperties(taker, { x: ball.pos.x,
        y: ball.pos.y + (kind === 'throwIn' ? -25 : 25), xspeed: 0, yspeed: 0 });
      f.input(taker, 16);
      for (let i = 0; i < 25 && rule.state.restart; i++) await f.steps(1);
      f.input(taker, 0); f.mirror.check();
      assert.equal(rule.state.restart, null, 'native kick must consume the restart');
      assert.equal(f.room.getBall().color, f.normalColor);
      if (kind === 'penalty') {
        award(f, kind, teamId);
        rule.state.restart.remainingTicks = 1; await f.steps(1);
        rule.state.restart.takeTicks = 301; await f.steps(1);
        assert.equal(f.room.getBall().color, teamColor);
        rule.state.restart.takeTicks = 1; await f.steps(1); f.mirror.check();
        assert.equal(rule.state.restart, null);
        assert.ok(f.config.goalKickSystem.state.restart);
        assert.equal(f.room.getBall().color, f.config.throwInSystem.settings.ballColors[teamId === 1 ? 'blue' : 'red']);
        assert.deepEqual(f.errors, []);
        return;
      }

      // A fresh award starts its own warning; timing out must restore the
      // right baseline, including corner -> goal kick and alternating throws.
      for (const system of [f.config.throwInSystem, f.config.cornerSystem, f.config.goalKickSystem,
        f.config.freeKickSystem]) system.resetAll();
      f.room.setPlayerDiscProperties(taker, { x: 0, y: 450, xspeed: 0, yspeed: 0 });
      award(f, kind, teamId); rule.state.restart.elapsedTicks = 899;
      await f.steps(1); assert.equal(f.room.getBall().color, teamColor);
      rule.state.restart.elapsedTicks = 1199;
      await f.steps(1); f.mirror.check();
      if (kind === 'throwIn') {
        assert.equal(rule.state.restart.teamId, 3 - teamId);
        assert.equal(f.room.getBall().color, f.config.throwInSystem.settings.ballColors[teamId === 1 ? 'blue' : 'red']);
      } else {
        assert.equal(rule.state.restart, null);
        assert.equal(f.room.getBall().color, kind === 'corner'
          ? f.config.throwInSystem.settings.ballColors[teamId === 1 ? 'blue' : 'red'] : f.normalColor);
      }
      assert.deepEqual(f.errors, []);
    });
  }
}

test('native pause freezes a free-kick warning; reset and stadium change leave no stale colour', async t => {
  const f = await fixture(t, 'little_match');
  const { rule } = award(f, 'freeKick', 1); rule.state.restart.elapsedTicks = 899;
  await f.steps(1); f.mirror.check();
  const elapsed = rule.state.restart.elapsedTicks, color = f.room.getBall().color;
  f.room.setGamePaused(true); await f.steps(120); f.mirror.check();
  assert.equal(rule.state.restart.elapsedTicks, elapsed); assert.equal(f.room.getBall().color, color);
  rule.resetAll(); f.config.onGamePauseChange(true); f.mirror.check();
  assert.equal(f.room.getBall().color, f.normalColor);
  f.room.stopGame();
  const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
  const API = require('node-haxball')();
  const stadium = loadMatchStadium(API.Utils); stadium.discs[0].color = 0xabcdef;
  f.room.setCurrentStadium(stadium); f.room.startGame(); f.mirror.check();
  assert.equal(f.room.getBall().color, 0xabcdef);
  assert.deepEqual(f.errors, []);
});

for (const phase of ['match', 'little_match']) for (const teamId of [1, 2]) {
  for (const kind of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) {
    test(`${phase} ${kind} team ${teamId}: opening colour, streak, paused host operations and early kick`, async t => {
      const f = await fixture(t, phase);
      const teamColor = f.config.throwInSystem.settings.ballColors[teamId === 1 ? 'red' : 'blue'];
      for (const streakTeamId of [null, teamId, 3 - teamId]) {
        for (const name of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) f.config[`${name}System`].resetAll();
        f.flow.state.winStreak = { teamId: streakTeamId, count: streakTeamId ? 3 : 0 };
        const { rule, taker } = award(f, kind, teamId);
        await f.steps(1); f.mirror.check();
        const expected = streakTeamId === teamId ? 0xe0e0e0 : teamColor;
        assert.equal(f.room.getBall().color, expected);
        if (streakTeamId === teamId) {
          f.room.setGamePaused(true);
          const elapsed = rule.state.restart.elapsedTicks ?? rule.state.restart.remainingTicks;
          const reserve = phase === 'match' ? 25 : 7;
          await f.join(reserve); await f.steps(90); f.mirror.check();
          assert.equal(f.room.getBall().color, expected);
          assert.equal(rule.state.restart.elapsedTicks ?? rule.state.restart.remainingTicks, elapsed);
          f.room.kickPlayer(reserve); await f.settle(); f.mirror.check();
          f.room.setGamePaused(false);
          for (let n = 0; n < 181 && f.room.gameState.pauseGameTickCounter > 0; n++) await f.steps(1);
          f.mirror.check(); assert.equal(f.room.getBall().color, expected);
        }
        // Keep this same award to its exact one-second boundary.
        if (kind === 'penalty') rule.state.restart.remainingTicks = 242;
        else rule.state.restart.elapsedTicks = 58;
        await f.steps(1); f.mirror.check(); assert.equal(f.room.getBall().color, expected);
        await f.steps(1); f.mirror.check(); assert.equal(f.room.getBall().color, f.normalColor);
        // A fresh award is also cleared by a real kick in the first second.
        // Penalties retain their existing five-second preparation before a
        // legal kick, without showing the opening colour a second time.
        rule.resetAll();
        const fresh = award(f, kind, teamId);
        await f.steps(1); assert.equal(f.room.getBall().color, expected);
        if (kind === 'penalty') {
          rule.state.restart.remainingTicks = 1; await f.steps(1);
          assert.equal(rule.state.restart.phase, 'ready');
          assert.equal(f.room.getBall().color, f.normalColor);
        }
        const ball = f.room.getBall();
        f.room.setPlayerDiscProperties(fresh.taker, { x: ball.pos.x,
          y: ball.pos.y + (kind === 'throwIn' ? -25 : 25), xspeed: 0, yspeed: 0 });
        f.input(fresh.taker, 16);
        for (let n = 0; n < 25 && rule.state.restart
          && (kind !== 'throwIn' || rule.state.restart.stage !== 'entering'); n++) await f.steps(1);
        f.input(fresh.taker, 0); f.mirror.check();
        assert.ok(!rule.state.restart || kind === 'throwIn' && rule.state.restart.stage === 'entering');
        assert.equal(f.room.getBall().color, f.normalColor);
        // Prevent an earlier shot from reaching a goal in the next exercise.
        for (const name of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) f.config[`${name}System`].resetAll();
        f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
        f.room.setPlayerDiscProperties(taker, { x: 0, y: 450, xspeed: 0, yspeed: 0 });
      }
      assert.deepEqual(f.errors, []);
    });
  }
}
