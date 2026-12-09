const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

async function startMatch(f) { await f.boot(); await f.draft(); await f.kickOff(); }

function parkPlayers(f, attackingTeam) {
  const direction = attackingTeam === 1 ? 1 : -1;
  for (const p of f.room.players) if (p.disc) f.room.setPlayerDiscProperties(p.id, {
    x: (p.team.id === attackingTeam ? -600 : 200) * direction,
    y: 180 + p.id * 20, xspeed: 0, yspeed: 0,
  });
}

async function kick(f, id, x, direction) {
  f.room.setDiscProperties(0, { x, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(id, { x: x - direction * 24, y: 0, xspeed: 0, yspeed: 0 });
  f.input(id, 16); await f.steps(2); f.input(id, 0);
}

async function receiveOffsidePass(f, taker, receiver, attackingTeam) {
  const direction = attackingTeam === 1 ? 1 : -1;
  f.room.setPlayerDiscProperties(receiver, { x: direction * 400, y: 0, xspeed: 0, yspeed: 0 });
  await kick(f, taker, direction * 100, direction);
  const pass = f.config.offsideSystem.state.pendingPass;
  assert.equal(pass.passerId, taker);
  f.room.setDiscProperties(0, { x: direction * 378, y: 0, xspeed: direction * 0.5, yspeed: 0 });
  await f.steps(2);
  assert.equal(f.config.offsideSystem.state.active, true);
  assert.equal(f.config.offsideSystem.state.event.receiverId, receiver);
  return pass;
}

test('native shootout: waiting logical participants cannot go AFK, but an actual spectator can', async t => {
  const f = createFullFlowRoom({ matchClockConfig: { durationSeconds: 1 } });
  t.after(() => f.close());
  await f.boot(15); await f.draft(); await f.kickOff(); await f.steps(65); await f.advance(1001);
  const sh = f.config.shootoutSystem;
  const next = sh.state.orders.red[1].playerId;
  const waitingKeeper = sh.state.orders.red.find(p => p.role === 'goalkeeper').playerId;
  const roster = [...f.flow.state.lockedMatchTeams];
  const order = sh.state.orders.red.map(p => p.playerId);
  for (const id of new Set([next, waitingKeeper])) {
    assert.equal(f.room.getPlayer(id).team.id, 0, 'participant waits as a native spectator');
    f.config.playerSessions.get(id).joinedAt = Date.now() - 61000;
    f.chat(id, '!afk'); await f.settle();
    assert.equal(f.config.playerSessions.get(id).afk, false);
    assert.ok(f.messages.some(message => message.id === id
      && message.text === `✖ @Player${id}, maç içinde AFK olunmaz.`));
  }
  assert.deepEqual([...f.flow.state.lockedMatchTeams], roster);
  assert.deepEqual(sh.state.orders.red.map(p => p.playerId), order);
  f.config.playerSessions.get(15).joinedAt = Date.now() - 61000;
  f.chat(15, '!afk'); await f.settle();
  assert.equal(f.config.playerSessions.get(15).afk, true);
  for (let turn = 0; turn < 2; turn++) {
    const a = sh.state.current;
    await f.steps(8);
    f.room.setPlayerDiscProperties(a.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(sh.getBallDiscId(), { x: 445, y: 0, xspeed: 7, yspeed: 0 });
    for (let i = 0; i < 20 && sh.state.status === 'playing'; i++) await f.steps(1);
    assert.equal(sh.state.status, 'between');
    await f.advance(2001); await f.advance(1001);
  }
  assert.equal(sh.state.current.taker.playerId, next);
  assert.equal(f.config.playerSessions.get(next).afk, false);
  assert.equal(f.room.getPlayer(next).team.id, 1);
  assert.deepEqual(f.errors, []);
});

for (const attackingTeam of [1, 2]) for (const release of ['kick', 'automatic']) {
  test(`native team ${attackingTeam} penalty ${release}: taker's subsequent ordinary pass is not exempt`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close()); await startMatch(f);
    const direction = attackingTeam === 1 ? 1 : -1;
    const [taker, receiver] = f.room.players.filter(p => p.team.id === attackingTeam).map(p => p.id);
    f.config.penaltySystem.awardPenalty({ teamId: attackingTeam, victimId: taker, foulId: 'regression' });
    await f.steps(301);
    const restart = f.config.penaltySystem.state.restart;
    if (release === 'kick') await kick(f, taker, restart.layout.ball.x, direction);
    else {
      f.room.setPlayerDiscProperties(taker, { x: restart.layout.ball.x - direction * 22,
        y: 0, xspeed: direction * 0.2, yspeed: 0 });
      await f.steps(1);
      assert.equal(f.config.penaltySystem.isRestartActive(), false);
      f.room.setDiscProperties(0, { x: restart.layout.ball.x + direction * 16,
        y: 0, xspeed: direction * 0.2, yspeed: 0 });
      f.room.setPlayerDiscProperties(taker, { x: restart.layout.ball.x - direction * 8,
        y: 0, xspeed: 0, yspeed: 0 });
      await f.steps(1);
    }
    assert.equal(f.config.offsideSystem.state.pendingPass.penaltyExempt, false);
    await f.steps(12);
    assert.equal(f.config.penaltySystem.isShotActiveFor(taker), false);
    parkPlayers(f, attackingTeam);
    const pass = await receiveOffsidePass(f, taker, receiver, attackingTeam);
    assert.equal(pass.penaltyExempt, false);
    assert.deepEqual(f.errors, []);
  });
}

for (const offendingTeam of [1, 2]) {
  test(`native team ${3 - offendingTeam} offside restart judges its next receiver from kick-time positions`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close()); await startMatch(f);
    const [passer, receiver] = f.room.players.filter(p => p.team.id === offendingTeam).map(p => p.id);
    const restartTeam = 3 - offendingTeam;
    const [taker, nextReceiver] = f.room.players.filter(p => p.team.id === restartTeam).map(p => p.id);
    parkPlayers(f, offendingTeam);
    await receiveOffsidePass(f, passer, receiver, offendingTeam);
    await f.advance(3001);
    await f.steps(120); // Native unpause countdown; never write engine internals.
    const spot = { ...f.room.getBall().pos };
    const direction = restartTeam === 1 ? 1 : -1;
    parkPlayers(f, restartTeam);
    f.room.setPlayerDiscProperties(nextReceiver, { x: direction * 400, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(taker, { x: spot.x - direction * 24, y: spot.y, xspeed: 0, yspeed: 0 });
    f.input(taker, 16); await f.steps(2); f.input(taker, 0);
    const pass = f.config.offsideSystem.state.pendingPass;
    assert.equal(f.config.offsideSystem.state.active, false);
    assert.equal(pass.passerId, taker);
    assert.equal(pass.penaltyExempt, false);
    assert.equal(pass.goalKickExempt, false);
    assert.equal(pass.snapshot.players.get(nextReceiver).position.x, direction * 400);
    f.room.setDiscProperties(0, { x: direction * 378, y: 0, xspeed: direction * 0.5, yspeed: 0 });
    await f.steps(2);
    assert.equal(f.config.offsideSystem.state.active, true);
    assert.equal(f.config.offsideSystem.state.event.teamId, restartTeam);
    assert.equal(f.config.offsideSystem.state.event.passerId, taker);
    assert.equal(f.config.offsideSystem.state.event.receiverId, nextReceiver);
    assert.deepEqual(f.errors, []);
  });
}

for (const offendingTeam of [1, 2]) {
  for (const boundary of ['touchline', 'opponent_goal_line', 'own_goal_line']) {
    test(`native offside restart by team ${3 - offendingTeam} preserves the last touch at ${boundary}`, async t => {
      const f = createFullFlowRoom(); t.after(() => f.close()); await startMatch(f);
      const restartTeam = 3 - offendingTeam;
      const direction = restartTeam === 1 ? 1 : -1;
      const [passer, receiver] = f.room.players.filter(p => p.team.id === offendingTeam).map(p => p.id);
      const taker = f.room.players.find(p => p.team.id === restartTeam).id;
      parkPlayers(f, offendingTeam);
      await receiveOffsidePass(f, passer, receiver, offendingTeam);
      await f.advance(3001);
      await f.steps(120);
      const spot = { ...f.room.getBall().pos };
      f.room.setPlayerDiscProperties(taker, { x: spot.x - direction * 24,
        y: spot.y, xspeed: 0, yspeed: 0 });
      f.input(taker, 16); await f.steps(2); f.input(taker, 0);
      assert.equal(f.config.offsideSystem.state.active, false);
      for (const system of [f.config.throwInSystem, f.config.cornerSystem, f.config.goalKickSystem]) {
        assert.equal(system.state.lastTouch.playerId, taker);
        assert.equal(system.state.lastTouch.teamId, restartTeam);
      }

      // No further touch: the restart kick alone must determine the award.
      for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
        x: 0, y: 100 + p.id * 25, xspeed: 0, yspeed: 0,
      });
      const exitDirection = boundary === 'own_goal_line' ? -direction : direction;
      f.room.setDiscProperties(0, boundary === 'touchline'
        ? { x: 0, y: -890, xspeed: 0, yspeed: -6 }
        : { x: exitDirection * 1595, y: 300, xspeed: exitDirection * 8, yspeed: 0 });
      await f.steps(20);
      const awarded = boundary === 'touchline' ? f.config.throwInSystem
        : boundary === 'opponent_goal_line' ? f.config.goalKickSystem : f.config.cornerSystem;
      assert.equal(awarded.state.restart?.teamId, offendingTeam);
      const others = [f.config.throwInSystem, f.config.cornerSystem, f.config.goalKickSystem]
        .filter(system => system !== awarded);
      assert.ok(others.every(system => !system.isRestartActive()));
      assert.deepEqual(f.errors, []);
    });
  }
}

for (const attackingTeam of [1, 2]) {
  test(`native team ${attackingTeam}: a red-carded player awaiting exit does not move the offside line`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close()); await startMatch(f);
    const direction = attackingTeam === 1 ? 1 : -1;
    parkPlayers(f, attackingTeam);
    const [taker, receiver] = f.room.players.filter(p => p.team.id === attackingTeam).map(p => p.id);
    const offender = f.flow.state.lineup.assignments.find(p => p.teamId === 3 - attackingTeam && p.role === 'goalkeeper').playerId;
    f.config.refereeSystem.handleFoul({ offenderId: offender, offenderName: 'Sent-off keeper',
      offenderTeamId: 3 - attackingTeam, victimId: taker, victimName: 'Taker', victimTeamId: attackingTeam,
      position: { x: 0, y: 0 }, decision: { isFoul: true, sanction: 'red', reason: 'regression' } });
    await f.settle();
    assert.equal(f.room.getPlayerDisc(offender).pos.x, direction * 700);
    assert.equal(f.room.getPlayerDisc(offender).pos.y, 975);
    assert.equal(f.config.offsideSystem.captureSnapshot().players.has(offender), false);
    await kick(f, taker, 0, direction); await f.steps(10);
    assert.equal(f.config.freeKickSystem.isRestartActive(), false);
    const pass = await receiveOffsidePass(f, taker, receiver, attackingTeam);
    assert.equal(pass.snapshot.players.has(offender), false);
    assert.notEqual(f.config.offsideSystem.state.event.defenderId, offender);
    assert.ok(f.room.getPlayer(offender), 'offside is correct before the two-second exit timer');
    assert.deepEqual(f.errors, []);
  });
}
