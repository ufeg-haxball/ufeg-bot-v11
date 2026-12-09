const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

function finite(f) {
  assert.deepEqual(f.errors, []);
  for (const d of f.room.gameState?.physicsState.discs ?? []) {
    for (const v of [d.pos, d.speed, d.gravity]) {
      assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y), 'native physics must stay finite');
    }
  }
}

function move(f, id, team, client) {
  const operation = API.EventFactory.setPlayerTeam(id, team); operation.byId = 1;
  const allowed = f.config.onOperationReceived(API.OperationType.SetPlayerTeam, operation) !== false;
  if (allowed) {
    // Replay the incoming admin operation, then any host-generated effects.
    client?.native.setPlayerTeam(id, team, 1);
    f.sandbox.setPlayerTeam(id, team, 1);
  }
  return allowed;
}

async function start(t, phase, options = {}) {
  const f = createFullFlowRoom({ hostOperations: true, ...options });
  t.after(() => f.close());
  await f.boot(phase === 'match' ? 22 : phase === 'formation' ? 14 : phase === 'little_match' ? 6 : 3);
  if (phase === 'match') await f.draft();
  if (['match', 'little_match'].includes(phase)) await f.kickOff();
  assert.equal(f.flow.state.phase, phase);
  f.room.setPlayerAdmin(1, true);
  return f;
}

for (const phase of ['match', 'little_match']) for (const teamId of [1, 2]) {
  for (const role of ['taker', 'keeper']) {
    test(`${phase} penalty ${teamId}: admin benches ${role} while paused; restart cannot retain an unusable player`, async t => {
      const f = await start(t, phase), rule = f.config.penaltySystem;
      const taker = f.room.players.find(p => p.team.id === teamId).id;
      assert.equal(rule.awardPenalty({ teamId, victimId: taker }), true);
      const restart = rule.state.restart;
      const id = role === 'taker' ? restart.takerId : restart.keeperId;
      const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
      f.room.setGamePaused(true); move(f, id, 0, c);
      await f.settle(); await f.steps(2); c.check();
      f.room.setGamePaused(false); await f.steps(190); c.check();
      const current = rule.state.restart;
      if (current) {
        assert.ok(f.room.getPlayer(current.takerId)?.disc, 'penalty must cancel/reassign a benched taker');
        assert.ok(f.room.getPlayer(current.keeperId)?.disc, 'penalty must replace a benched keeper');
        assert.equal(f.room.getPlayer(current.takerId).team.id, teamId);
        assert.equal(f.room.getPlayer(current.keeperId).team.id, 3 - teamId);
      }
      finite(f);
    });
  }
}

for (const phase of ['match', 'little_match']) for (const kind of ['freeKick', 'corner', 'goalKick', 'throwIn', 'penalty']) {
  test(`${phase} ${kind}: stopping then starting clears the previous restart and all player locks`, async t => {
    const f = await start(t, phase), rule = f.config[`${kind}System`];
    const taker = f.room.players.find(p => p.team.id === 1).id;
    if (kind === 'freeKick') rule.handleFoul({ victimId: taker, victimTeamId: 1,
      position: { x: phase === 'match' ? 880 : 620, y: 0 } });
    if (kind === 'corner') rule.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goalKick') rule.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'throwIn') rule.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'penalty') rule.awardPenalty({ teamId: 1, victimId: taker });
    assert.ok(rule.state.restart);
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.room.setGamePaused(true); f.room.stopGame(); await f.settle();
    assert.equal(rule.state.restart, null); c.check();
    f.room.startGame(); await f.settle(); await f.steps(5); c.check();
    for (const p of f.room.players) if (p.disc) {
      assert.equal(p.disc.invMass, f.room.stadium.playerPhysics.invMass);
      assert.equal(p.disc.cMask & 39, 39, 'ordinary player collision mask is restored');
    }
    for (const name of ['freeKick', 'penalty', 'throwIn', 'goalKick', 'corner'])
      assert.equal(f.config[`${name}System`].isRestartActive(), false);
    await f.kickOff();
    for (const name of ['freeKick', 'penalty', 'throwIn', 'goalKick', 'corner'])
      assert.equal(f.config[`${name}System`].state.paused, false, `${name} must follow the fresh unpaused game`);
    // A cleaned old restart is not enough: the next decision must still work.
    if (kind === 'freeKick') rule.handleFoul({ victimId: taker, victimTeamId: 1, position: { x: 0, y: 0 } });
    if (kind === 'corner') rule.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goalKick') rule.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'throwIn') rule.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'penalty') rule.awardPenalty({ teamId: 1, victimId: taker });
    assert.ok(rule.state.restart, 'a new restart can still be awarded after manual restart');
    const next = rule.state.restart, elapsed = next.elapsedTicks, remaining = next.remainingTicks;
    await f.steps(5); c.check();
    assert.ok(kind === 'penalty' ? next.remainingTicks < remaining : next.elapsedTicks > elapsed,
      'the next restart countdown advances normally');
    finite(f);
  });
}

for (const teamId of [1, 2]) test(`formation ${teamId}: selected captain leaves while paused; later draft still starts with movable players`, async t => {
  const f = await start(t, 'formation'); await f.advance(10001);
  for (const id of Object.values(f.flow.state.captains)) await f.select(id);
  const old = f.flow.state.captains[teamId];
  f.room.setGamePaused(true); f.room.kickPlayer(old); await f.settle();
  await f.join(15); await f.advance(10001);
  f.room.setGamePaused(false); await f.steps(185);
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  await f.draft(); await f.kickOff();
  assert.equal(f.flow.state.phase, 'match');
  assert.ok(!f.positions.state.assignments.has(old));
  for (const p of f.room.players) if (p.disc) {
    assert.equal(p.disc.invMass, f.room.stadium.playerPhysics.invMass);
    assert.ok(p.disc.damping > 0);
  }
  finite(f);
});

for (const phase of ['match', 'little_match']) for (const teamId of [1, 2]) {
  test(`${phase} goal ${teamId}: pause, scorer departure and bench input cannot corrupt kickoff or count a second goal`, async t => {
    const f = await start(t, phase);
    if (phase === 'little_match') { await f.join(7); await f.steps(2); }
    const direction = teamId === 1 ? 1 : -1;
    for (const [i, p] of f.room.players.entries()) if (p.disc)
      f.room.setPlayerDiscProperties(p.id, { x: -700 + i * 100, y: 400, xspeed: 0, yspeed: 0 });
    const scorer = f.room.players.find(p => p.team.id === teamId).id;
    const x = (phase === 'match' ? 1603 : 1043) * direction;
    f.room.setDiscProperties(0, { x, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer, { x: x - direction * 25, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer, 16);
    for (let i = 0; i < 20 && f.room.gameState.state !== 2; i++) await f.steps(1);
    assert.equal(f.room.gameState.state, 2);
    const score = [f.room.gameState.redScore, f.room.gameState.blueScore];
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.room.setGamePaused(true); f.room.kickPlayer(scorer); await f.settle();
    for (const p of f.room.players) f.input(p.id, 31);
    const remaining = f.room.gameState.goalTickCounter;
    await f.steps(120); c.check();
    assert.equal(f.room.gameState.goalTickCounter, remaining);
    for (const p of f.room.players) f.input(p.id, 0);
    f.room.setGamePaused(false); await f.steps(350); c.check();
    assert.deepEqual([f.room.gameState.redScore, f.room.gameState.blueScore], score);
    assert.equal(f.room.gameState.state, 0);
    for (const name of ['freeKick', 'penalty', 'throwIn', 'goalKick', 'corner'])
      assert.equal(f.config[`${name}System`].isRestartActive(), false);
    finite(f);
  });
}

for (const phase of ['match', 'little_match']) for (const teamId of [1, 2]) {
  test(`${phase} free kick ${teamId}: victim departs during defensive placement; nobody keeps wall mass or collision lock`, async t => {
    const f = await start(t, phase);
    if (phase === 'little_match') { await f.join(7); await f.steps(2); }
    const rule = f.config.freeKickSystem, victim = f.room.players.find(p => p.team.id === teamId).id;
    const direction = teamId === 1 ? 1 : -1;
    const result = rule.handleFoul({ victimId: victim, victimTeamId: teamId,
      position: { x: direction * (phase === 'match' ? 880 : 620), y: 0 } });
    assert.ok(result.wallPlayerIds.length);
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.room.setGamePaused(true); f.room.kickPlayer(victim); await f.settle();
    assert.equal(rule.isRestartActive(), false);
    f.room.setGamePaused(false); await f.steps(200); c.check();
    for (const p of f.room.players) if (p.disc) {
      assert.equal(p.disc.invMass, f.room.stadium.playerPhysics.invMass);
      assert.equal(p.disc.cMask & 39, 39);
    }
    finite(f);
  });
}

async function shootout(t, teamId, settings = {}) {
  const f = await start(t, 'match', { shootoutConfig: { mapTransitionMs: 0, ...settings } });
  f.config.matchClockSystem.finish('full_time'); await f.advance(1001); await f.steps(1);
  if (teamId === 2) { await shoot(f, false); await f.advance(2001); }
  assert.equal(f.config.shootoutSystem.state.current.teamId, teamId);
  return f;
}

async function shoot(f, goal) {
  const sh = f.config.shootoutSystem, a = sh.state.current;
  if (f.room.getPlayer(a.keeper?.playerId)?.disc)
    f.room.setPlayerDiscProperties(a.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, goal ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
    : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
  for (let i = 0; i < 30 && a.status === 'playing'; i++) await f.steps(1);
  assert.equal(a.status, 'resolved');
}

for (const teamId of [1, 2]) {
  test(`shootout map ${teamId}: both taker and keeper leave in the same pause; map clock still resolves once`, async t => {
    const f = await shootout(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length;
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.room.setGamePaused(true);
    f.room.kickPlayer(a.keeper.playerId); f.room.kickPlayer(a.taker.playerId);
    await f.settle(); c.check();
    assert.ok(f.room.getPlayer(a.keeper?.playerId)?.disc);
    f.room.setGamePaused(false);
    for (let i = 0; i < 1300 && a.status === 'playing'; i++) await f.steps(1);
    c.check(); assert.equal(a.status, 'resolved');
    assert.equal(sh.state.history.length, history + 1);
    await f.advance(2001); await f.advance(1001); await f.steps(2); c.check();
    assert.equal(sh.state.current.teamId, 3 - teamId); assert.notEqual(sh.state.current, a);
    finite(f);
  });

  test(`shootout map ${teamId}: manual stop/start discards old native physics and next result continues the series`, async t => {
    const f = await shootout(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length;
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.room.setGamePaused(true); f.room.stopGame(); await f.settle(); c.check();
    f.room.startGame(); await f.settle(); await f.steps(5); c.check();
    assert.equal(sh.state.current, a); assert.equal(sh.state.history.length, history);
    await shoot(f, true); c.check();
    await f.advance(2001); await f.advance(1001); await f.steps(2); c.check();
    assert.equal(sh.state.current.teamId, 3 - teamId);
    assert.equal(sh.state.history.length, history + 1);
    finite(f);
  });

  test(`shootout map ${teamId}: stop/start between attempts releases a remembered pause without duplicating the result`, async t => {
    const f = await shootout(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length;
    await shoot(f, true);
    f.room.setGamePaused(true); f.room.stopGame(); await f.settle();
    assert.equal(sh.state.paused, true);
    f.room.startGame(); await f.settle();
    assert.equal(sh.state.paused, false);
    await f.advance(2001); await f.advance(1001); await f.steps(2);
    assert.notEqual(sh.state.current, a); assert.equal(sh.state.current.teamId, 3 - teamId);
    assert.equal(sh.state.history.length, history + 1);
    finite(f);
  });
}

for (const winner of [1, 2]) test(`shootout winner ${winner}: pause and keeper departure after deciding score cannot overturn or duplicate the result`, async t => {
  const f = await shootout(t, 1, { initialAttempts: 1 }), sh = f.config.shootoutSystem;
  await shoot(f, winner === 1); await f.advance(2001);
  assert.equal(sh.state.current.teamId, 2);
  const a = sh.state.current, stadium = f.room.stadium;
  await shoot(f, winner === 2);
  assert.equal(sh.state.history.length, 2);
  f.room.setGamePaused(true); f.room.kickPlayer(a.keeper.playerId); await f.settle();
  await f.advance(6001); await f.steps(120);
  assert.equal(f.room.stadium, stadium); assert.equal(sh.state.history.length, 2);
  f.room.setGamePaused(false); await f.steps(200); await f.advance(101);
  assert.equal(sh.state.status, 'finished'); assert.equal(sh.isActive(), false);
  assert.equal(sh.state.history.length, 2);
  assert.equal(f.flow.state.winStreak.teamId, winner); assert.equal(f.flow.state.winStreak.count, 1);
  finite(f);
});
