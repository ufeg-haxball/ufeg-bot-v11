const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { ADMIN_AUTHS } = require('../../config/room/admins.config');
const { OWNER_AUTH } = require('../../config/room/owner.config');

async function fixture(t, count = 14, options = {}) {
  const f = createFullFlowRoom({ hostOperations: true, ...options });
  t.after(() => f.close()); await f.boot(count);
  f.room.getPlayer(1).auth = ADMIN_AUTHS[0];
  return f;
}

function healthy(f) {
  assert.deepEqual(f.errors, []);
  assert.ok(f.room.gameState);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0);
  assert.equal(Object.hasOwn(f.flow.state, 'testMode'), false);
  assert.equal(f.config.shootoutSystem.isActive(), false);
  assert.equal(f.config.isMatchFinished(), false);
  for (const name of ['freeKick', 'penalty', 'throwIn', 'corner', 'goalKick'])
    assert.equal(f.config[`${name}System`].isRestartActive(), false, name);
  for (const d of f.room.gameState.physicsState.discs) for (const v of [d.pos, d.speed, d.gravity])
    assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
}

for (const count of [1, 3, 4, 5, 6, 8, 9, 10, 14, 16, 22, 30]) {
  test(`!restart with ${count} authenticated players immediately opens the startup map and retains accounts`, async t => {
    const f = await fixture(t, count);
    const expected = count >= 14 ? 'formation' : count >= 4 ? 'little_match' : 'warmup';
    const sessions = f.room.players.map(p => {
      const s = f.config.playerSessions.get(p.id); return [p.id, s, s.uid];
    });
    const oldGame = f.room.gameState;
    f.room.setGamePaused(true); f.chat(1, '!restart'); await f.settle();
    assert.equal(f.flow.state.phase, expected); assert.notEqual(f.room.gameState, oldGame);
    assert.equal(f.config.currentMapType, expected); healthy(f);
    for (const [id, session, uid] of sessions) {
      assert.equal(f.config.playerSessions.get(id), session); assert.equal(session.uid, uid);
      assert.equal(session.login, true);
    }
    if (expected === 'formation') {
      assert.equal(f.flow.state.captainStage, 'signup');
      assert.equal(f.flow.state.assignments.size, 0);
      assert.ok(f.room.players.every(p => p.team.id === 0));
    }
  });
}

test('!restart rejects normal players and ordinary native admins; accepts the configured owner', async t => {
  const f = await fixture(t, 6), oldGame = f.room.gameState;
  f.room.getPlayer(1).auth = 'ordinary-auth';
  for (const admin of [false, true]) {
    f.room.setPlayerAdmin(1, admin); f.chat(1, '!restart'); await f.settle();
    assert.equal(f.room.gameState, oldGame);
  }
  f.room.getPlayer(1).auth = OWNER_AUTH; f.chat(1, '!restart'); await f.settle();
  assert.notEqual(f.room.gameState, oldGame); healthy(f);
});

test('!restart refuses arguments and coalesces repeated commands instead of rebuilding twice', async t => {
  const f = await fixture(t, 6), original = f.room.gameState;
  f.chat(1, '!restart now'); await f.settle(); assert.equal(f.room.gameState, original);
  const load = f.room.setCurrentStadium; let loads = 0;
  f.room.setCurrentStadium = (...args) => { loads++; return load(...args); };
  f.chat(1, '!restart'); f.chat(1, '!restart'); await f.settle();
  assert.equal(loads, 1); assert.notEqual(f.room.gameState, original); healthy(f);
});

for (const kind of ['freeKick', 'corner', 'goalKick', 'throwIn', 'penalty', 'stopped']) {
  test(`!restart during ${kind} discards the match and old timers; a new draft and match still work`, async t => {
    const f = await fixture(t); await f.draft(); await f.kickOff();
    const taker = f.flow.state.captains[1];
    if (kind === 'freeKick') f.config.freeKickSystem.handleFoul({ victimId: taker, victimTeamId: 1,
      position: { x: 880, y: 0 } });
    if (kind === 'corner') f.config.cornerSystem.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goalKick') f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'throwIn') f.config.throwInSystem.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'penalty') f.config.penaltySystem.awardPenalty({ teamId: 1, victimId: taker });
    f.room.setGamePaused(true);
    if (kind === 'stopped') f.room.stopGame();
    const stale = [...f.timers.values()];
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    f.chat(1, '!restart'); await f.settle(); c.check();
    assert.equal(f.flow.state.phase, 'formation'); healthy(f);
    const captainTimer = f.flow.state.captainTimer;
    for (const timer of stale) timer.callback();
    await f.settle(); assert.equal(f.flow.state.phase, 'formation'); c.check();
    assert.equal(f.flow.state.captainStage, 'signup');
    assert.equal(f.flow.state.captainTimer, captainTimer);
    await f.draft(); await f.kickOff(); c.check();
    assert.equal(f.flow.state.phase, 'match'); healthy(f);
    for (const p of f.room.players) if (p.disc) {
      assert.equal(p.disc.invMass, f.room.stadium.playerPhysics.invMass);
      assert.equal(p.disc.cMask & 39, 39);
    }
  });
}

for (const stage of ['playing', 'between', 'finished']) {
  test(`!restart from a ${stage} shootout cancels every old attempt and returns to a fresh formation`, async t => {
    const f = await fixture(t, 14, { shootoutConfig: { initialAttempts: 1, mapTransitionMs: 0 } });
    await f.draft(); await f.kickOff();
    f.config.matchClockSystem.finish('full_time'); await f.advance(1001); await f.steps(1);
    const sh = f.config.shootoutSystem;
    if (stage !== 'playing') sh.handleTeamGoal(1);
    if (stage === 'finished') {
      await f.advance(2001); sh.handleTeamGoal(1); await f.advance(2001);
      assert.equal(sh.state.status, 'finished');
    }
    const a = sh.state.current, history = sh.state.history.length, oldTimers = [...f.timers.values()];
    f.room.setGamePaused(true); f.chat(1, '!restart'); await f.settle();
    assert.equal(f.flow.state.phase, 'formation'); healthy(f);
    // Deliberately invoke stale runtime callbacks after cancellation.
    for (const timer of oldTimers) timer.callback();
    await f.settle(); await f.steps(3);
    assert.equal(f.flow.state.phase, 'formation'); assert.equal(sh.state.current, a);
    assert.equal(sh.state.history.length, history); assert.equal(sh.isActive(), false);
    assert.deepEqual(f.flow.state.winStreak, { teamId: null, count: 0 });
    await f.draft(); await f.kickOff(); healthy(f);
  });
}

test('!restart counts eligible players, preserving AFK, login, XP and VIP state', async t => {
  const f = await fixture(t, 14);
  const s = f.config.playerSessions.get(10);
  s.afk = true; s.vip = 1; s.xp = 777;
  f.chat(1, '!restart'); await f.settle();
  assert.equal(f.flow.state.phase, 'little_match'); assert.equal(f.room.getPlayer(10).team.id, 0);
  assert.equal(s.afk, true); assert.equal(s.login, true); assert.equal(s.vip, 1); assert.equal(s.xp, 777);
  healthy(f);
});

for (const stage of ['signup', 'draft', 'closing']) test(`!restart during formation ${stage} invalidates old captain and match-start callbacks`, async t => {
  const f = await fixture(t, 14);
  if (stage !== 'signup') {
    await f.advance(10001);
    for (const id of f.flow.state.assignments.keys()) await f.select(id);
  }
  if (stage === 'closing') {
    while (f.flow.state.captainStage === 'draft') {
      const candidate = f.room.players.find(p => !f.flow.state.assignments.has(p.id));
      f.chat(f.flow.state.captains[f.flow.state.pickTeam], String(candidate.id));
      await f.settle(); await f.select(candidate.id);
    }
    assert.ok(f.flow.state.formationClosing);
  }
  const stale = [...f.timers.values()];
  f.chat(1, '!restart'); await f.settle();
  const timer = f.flow.state.captainTimer, game = f.room.gameState;
  for (const old of stale) old.callback();
  await f.settle();
  assert.equal(f.flow.state.captainStage, 'signup'); assert.equal(f.flow.state.captainTimer, timer);
  assert.equal(f.room.gameState, game); assert.equal(f.flow.state.assignments.size, 0);
  await f.draft(); await f.kickOff(); healthy(f);
});

test('!restart cancels a shootout retry pause without reopening the old penalty map', async t => {
  const f = await fixture(t, 14, { shootoutConfig: { mapTransitionMs: 0 }, shootoutRunupConfig: {
    radius: 160, minApproachSpeed: 0.5, minSpeedDrop: 0.1, speedRatio: 0.8,
    memorySeconds: 2, confirmationSeconds: 1 / 60, retryPauseSeconds: 2,
  } });
  await f.draft(); await f.kickOff();
  f.config.matchClockSystem.finish('full_time'); await f.advance(1001); await f.steps(1);
  const sh = f.config.shootoutSystem, id = sh.state.current.taker.playerId;
  f.room.setPlayerDiscProperties(id, { x: 50, y: 0, xspeed: 1, yspeed: 0 }); await f.steps(1);
  f.room.setPlayerDiscProperties(id, { xspeed: 0, yspeed: 0 }); await f.steps(2);
  assert.equal(sh.state.status, 'retry');
  const stale = [...f.timers.values()];
  f.chat(1, '!restart'); await f.settle();
  const game = f.room.gameState;
  for (const timer of stale) timer.callback();
  await f.settle(); await f.advance(2001);
  assert.equal(f.room.gameState, game); assert.equal(f.flow.state.phase, 'formation'); healthy(f);
});

test('!restart clears little-match suspension without erasing a persisted ban', async t => {
  const f = await fixture(t, 8);
  const suspension = f.config.littleMatchSuspensionSystem;
  suspension.start(2); await f.settle(); assert.equal(suspension.isSuspended(2), true);
  await f.config.timedBanSystem.banUser({ uid: 'offline-banned-account', auth: 'offline-banned-auth',
    name: 'Offline', banTime: Date.now() + 3600000, explainBan: 'Test ban' });
  const bans = await f.config.timedBanSystem.listActiveBans();
  assert.equal(bans.entries.length, 1);
  f.chat(1, '!restart'); await f.settle();
  assert.equal(suspension.isSuspended(2), false); assert.ok(f.room.getPlayer(2).disc);
  assert.deepEqual(await f.config.timedBanSystem.listActiveBans(), bans);
  healthy(f);
});

test('a restart queued just before room finalization cannot reopen the room', async t => {
  const f = await fixture(t, 6), game = f.room.gameState;
  const pending = f.config.restartRoom();
  await f.config.finalize();
  assert.equal(await pending, false); assert.equal(f.room.gameState, game);
});

test('!restart cannot rescue an already sent-off player or convert an interrupted match into a win', async t => {
  const f = await fixture(t, 14); await f.draft(); await f.kickOff();
  const offender = f.room.players.find(p => p.id !== 1 && p.team.id === 1);
  const victim = f.room.players.find(p => p.team.id === 2);
  const bans = [], ban = f.config.timedBanSystem.banUser;
  f.config.timedBanSystem.banUser = record => { bans.push(record); return ban(record); };
  f.config.refereeSystem.handleFoul({ offenderId: offender.id, offenderTeamId: 1,
    victimId: victim.id, victimTeamId: 2, position: { x: 0, y: 0 }, decision: { sanction: 'red' } });
  assert.ok(bans.length);
  f.chat(1, '!restart'); await f.settle();
  assert.equal(f.room.getPlayer(offender.id), undefined);
  const previous = f.config.matchData.getLastMatch();
  assert.ok(previous); assert.equal(previous.reason, 'stopped'); assert.equal(previous.winningTeamId, null);
  assert.equal(f.flow.state.phase, 'little_match'); healthy(f);
});
