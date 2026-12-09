const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function match(t, options = {}) {
  const f = createFullFlowRoom({ hostOperations: true, enableSyncDiagnostics: false, ...options });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  f.room.setPlayerAdmin(1, true);
  return f;
}

async function series(t, teamId, options = {}) {
  const f = await match(t, { shootoutConfig: { mapTransitionMs: 0, ...options.shootoutConfig }, ...options });
  f.config.matchClockSystem.finish('full_time');
  await f.advance(1001); await f.steps(1);
  const sh = f.config.shootoutSystem;
  assert.equal(sh.state.status, 'playing');
  if (teamId === 2) {
    await score(f, false);
    await f.advance(2001);
    assert.equal(sh.state.current.teamId, 2);
  }
  return f;
}

function move(f, playerId, team, byId = 1) {
  const op = API.EventFactory.setPlayerTeam(playerId, team); op.byId = byId;
  const accepted = f.config.onOperationReceived(API.OperationType.SetPlayerTeam, op) !== false;
  if (accepted) f.sandbox.setPlayerTeam(playerId, team, byId);
  return accepted;
}

async function score(f, scored) {
  const sh = f.config.shootoutSystem, attempt = sh.state.current;
  if (f.room.getPlayer(attempt.keeper?.playerId)) f.room.setPlayerDiscProperties(attempt.keeper.playerId,
    { x: 455, y: 300, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, scored ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
    : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
  for (let i = 0; i < 30 && attempt.status === 'playing'; i++) await f.steps(1);
  assert.equal(attempt.status, 'resolved');
}

function client(t, f) {
  const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close()); return c;
}

async function nextAttempt(f, previous, historyLength) {
  const sh = f.config.shootoutSystem;
  await f.advance(2001); await f.advance(1001); await f.steps(2);
  assert.equal(sh.state.status, 'playing');
  assert.notEqual(sh.state.current, previous);
  assert.equal(sh.state.current.teamId, 3 - previous.teamId);
  assert.equal(sh.state.history.length, historyLength + 1);
  assert.deepEqual(f.errors, []);
}

for (const teamId of [1, 2]) {
  test(`shootout ${teamId}: repeated admin moves and late join during pause cannot corrupt the next attempt`, async t => {
    const f = await series(t, teamId), sh = f.config.shootoutSystem;
    f.room.setGamePaused(true); await f.join(15);
    const a = sh.state.current, elapsed = a.elapsedTicks, history = sh.state.history.length;
    const orders = JSON.stringify(sh.state.orders);
    for (let round = 0; round < 3; round++) for (const target of [15, a.taker.playerId, a.keeper.playerId])
      for (const team of [0, 1, 2]) assert.equal(move(f, target, team), false);
    await f.advance(5000); await f.steps(300);
    assert.equal(a.elapsedTicks, elapsed); assert.equal(sh.state.current, a);
    assert.equal(f.room.getPlayer(15).team.id, 0);
    assert.equal(JSON.stringify(sh.state.orders), orders);
    const c = client(t, f);
    f.room.setGamePaused(false); await f.steps(181); c.check();
    await score(f, true); c.check();
    await nextAttempt(f, a, history); c.check();
    assert.equal(f.room.getPlayer(15).team.id, 0);
  });

  for (const paused of [false, true]) test(`shootout ${teamId}: keeper leaves (paused=${paused}); replacement can save and the series continues`, async t => {
    const f = await series(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length, old = a.keeper.playerId;
    const c = client(t, f);
    if (paused) f.room.setGamePaused(true);
    f.room.kickPlayer(old); await f.settle();
    assert.ok(f.room.getPlayer(a.keeper.playerId)?.disc);
    assert.notEqual(a.keeper.playerId, old);
    assert.deepEqual({ ...f.room.getPlayerDisc(a.keeper.playerId).pos }, a.keeperSpawn);
    await f.steps(60); c.check();
    if (paused) { f.room.setGamePaused(false); await f.steps(181); c.check(); }
    f.room.setPlayerDiscProperties(a.keeper.playerId, { x: 455, y: 0, xspeed: -6, yspeed: 0 });
    f.room.setDiscProperties(0, { x: 432, y: 0, xspeed: 5, yspeed: 0 });
    await f.steps(3); c.check();
    assert.equal(a.status, 'playing');
    await score(f, false); c.check();
    await nextAttempt(f, a, history); c.check();
  });

  test(`shootout ${teamId}: taker disconnects during pause; map clock resolves once and next team plays`, async t => {
    const f = await series(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length;
    const c = client(t, f);
    f.room.setGamePaused(true); f.room.kickPlayer(a.taker.playerId); await f.settle();
    await f.steps(120); c.check(); assert.equal(a.status, 'playing');
    f.room.setGamePaused(false);
    for (let i = 0; i < 1100 && a.status === 'playing'; i++) await f.steps(1);
    c.check(); assert.equal(a.status, 'resolved');
    assert.equal(sh.state.history.length, history + 1);
    await nextAttempt(f, a, history); c.check();
  });

  test(`shootout ${teamId}: keeper kicks into the goal; native outcome counts once regardless of kicker`, async t => {
    const f = await series(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length, scoreBefore = sh.state.score[teamId === 1 ? 'red' : 'blue'];
    const c = client(t, f);
    f.room.setPlayerDiscProperties(a.taker.playerId, { x: -90, y: 250, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(a.keeper.playerId, { x: 421, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, { x: 445, y: 0, xspeed: 0, yspeed: 0 });
    f.input(a.keeper.playerId, 16);
    for (let i = 0; i < 30 && a.status === 'playing'; i++) await f.steps(1);
    f.input(a.keeper.playerId, 0); c.check();
    assert.equal(a.status, 'resolved');
    assert.equal(sh.state.score[teamId === 1 ? 'red' : 'blue'], scoreBefore + 1);
    await nextAttempt(f, a, history); c.check();
  });

  test(`shootout ${teamId}: pause in flight then resume scores once without stale timer or map reload`, async t => {
    const f = await series(t, teamId), sh = f.config.shootoutSystem;
    const a = sh.state.current, history = sh.state.history.length;
    f.room.setPlayerDiscProperties(a.keeper.playerId, { x: 455, y: 300 });
    f.room.setDiscProperties(0, { x: 445, y: 0, xspeed: 7, yspeed: 0 });
    const c = client(t, f), stadium = f.room.stadium;
    f.room.setGamePaused(true);
    for (let n = 0; n < 4; n++) { f.input(a.taker.playerId, 16); f.input(a.keeper.playerId, 16); }
    await f.advance(6000); await f.steps(120); c.check();
    assert.equal(a.status, 'playing'); assert.equal(sh.state.history.length, history);
    assert.equal(f.room.stadium, stadium);
    f.room.setGamePaused(false);
    for (let i = 0; i < 220 && a.status === 'playing'; i++) await f.steps(1);
    c.check(); assert.equal(a.status, 'resolved');
    f.input(a.taker.playerId, 0); f.input(a.keeper.playerId, 0);
    f.room.setGamePaused(true);
    await f.advance(6000); await f.steps(240); c.check();
    assert.equal(sh.state.current, a); assert.equal(sh.state.history.length, history + 1);
    f.room.setGamePaused(false); await f.steps(181); await f.advance(101);
    assert.notEqual(sh.state.current, a); assert.equal(sh.state.current.teamId, 3 - teamId);
    assert.equal(sh.state.history.length, history + 1); c.check();
    assert.deepEqual(f.errors, []);
  });
}

for (const phase of ['match', 'little_match']) for (const kind of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) {
  test(`${phase} ${kind}: pause, join, repeated team changes and resume still release the restart`, async t => {
    const f = phase === 'match' ? await match(t) : createFullFlowRoom({ hostOperations: true });
    if (phase !== 'match') { t.after(() => f.close()); await f.boot(6); await f.kickOff(); f.room.setPlayerAdmin(1, true); }
    const taker = f.room.players.find(p => p.team.id === 1).id;
    const rule = f.config[`${kind}System`];
    if (kind === 'throwIn') rule.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'corner') rule.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goalKick') rule.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'freeKick') rule.handleFoul({ victimId: taker, victimTeamId: 1, position: { x: 0, y: 0 } });
    if (kind === 'penalty') assert.ok(rule.awardPenalty({ side: 'right', victimId: taker, teamId: 1 }));
    assert.ok(rule.state.restart);
    f.room.setGamePaused(true);
    const joined = phase === 'match' ? 15 : 7;
    await f.join(joined);
    const movable = f.room.players.find(p => p.id !== 1 && p.id !== taker
      && p.id !== rule.state.restart.keeperId && p.team.id === 1).id;
    for (let n = 0; n < 3; n++) { assert.equal(move(f, movable, 0), true); assert.equal(move(f, movable, 1), true); }
    await f.settle();
    const a = rule.state.restart, elapsed = a.elapsedTicks ?? a.remainingTicks;
    const c = client(t, f); await f.steps(180); c.check();
    assert.equal(rule.state.restart, a); assert.equal(a.elapsedTicks ?? a.remainingTicks, elapsed);
    f.room.setGamePaused(false); await f.steps(kind === 'penalty' ? 481 : 181); c.check();
    const ball = f.room.getBall(), id = kind === 'penalty' ? a.takerId : taker;
    f.room.setPlayerDiscProperties(id, { x: ball.pos.x, y: ball.pos.y + (kind === 'throwIn' ? -25 : 25), xspeed: 0, yspeed: 0 });
    f.input(id, 16);
    for (let n = 0; n < 30 && rule.state.restart; n++) await f.steps(1);
    f.input(id, 0); c.check(); assert.equal(rule.state.restart, null);
    assert.deepEqual(f.errors, []);
  });
}

for (const teamId of [1, 2]) for (const role of ['taker', 'keeper', 'waiting']) {
  test(`shootout ${teamId}: ${role} leaves in run-up retry pause; no stale replacement or double result`, async t => {
    const f = await series(t, teamId, { shootoutRunupConfig: {
      radius: 160, minApproachSpeed: 0.5, minSpeedDrop: 0.1, speedRatio: 0.8,
      memorySeconds: 2, confirmationSeconds: 1 / 60, retryPauseSeconds: 2,
    } });
    const sh = f.config.shootoutSystem, a = sh.state.current, history = sh.state.history.length;
    f.room.setPlayerDiscProperties(a.taker.playerId, { x: 50, y: 0, xspeed: 1, yspeed: 0 });
    await f.steps(1); f.room.setPlayerDiscProperties(a.taker.playerId, { xspeed: 0, yspeed: 0 });
    await f.steps(2); assert.equal(sh.state.status, 'retry');
    const id = role === 'waiting' ? f.room.players.find(p => p.team.id === 0).id : a[role].playerId;
    const c = client(t, f);
    f.room.kickPlayer(id); await f.settle(); c.check();
    await f.advance(2001); await f.advance(1001); c.check();
    assert.equal(sh.state.status, 'playing');
    assert.equal(sh.state.current.taker.playerId, a.taker.playerId);
    assert.equal(sh.state.history.length, history);
    const retry = sh.state.current;
    // The native map's physical clock must still end an attempt whose taker left.
    for (let i = 0; i < 1100 && retry.status === 'playing'; i++) await f.steps(1);
    c.check(); assert.equal(retry.status, 'resolved');
    await nextAttempt(f, retry, history); c.check();
    assert.ok(!f.room.getPlayer(id));
  });
}

for (const teamId of [1, 2]) test(`shootout ${teamId}: removing an entire team while paused ends once and stale timers cannot reopen it`, async t => {
  const f = await series(t, teamId), sh = f.config.shootoutSystem;
  const losingTeam = 3 - teamId;
  const removed = sh.state.orders[losingTeam === 1 ? 'red' : 'blue'].map(p => p.playerId);
  f.room.setGamePaused(true);
  for (const id of removed) f.room.kickPlayer(id);
  await f.settle();
  assert.equal(sh.isActive(), false); assert.equal(sh.state.status, 'finished');
  assert.equal(f.config.isMatchFinished(), true);
  const history = sh.state.history.length;
  await f.advance(6001); await f.advance(1001); await f.steps(3);
  assert.notEqual(f.flow.state.phase, 'shootout');
  assert.equal(sh.state.history.length, history);
  assert.deepEqual(f.errors, []);
});
