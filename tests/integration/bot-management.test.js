const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { OWNER_AUTH } = require('../../config/room/admins.config');

async function fixture(t, count, options = {}) {
  const calls = [];
  const f = createFullFlowRoom({ hostOperations: true, onAnnouncement: (...args) => calls.push(args), ...options });
  t.after(() => f.close());
  await f.boot(count);
  f.room.getPlayer(1).auth = OWNER_AUTH;
  f.room.setPlayerAdmin(1, true);
  return { ...f, calls };
}

for (const count of [1, 3, 4, 9, 10, 14]) {
  test(`close/open with ${count} players stops immediately and resumes the correct population mode`, async t => {
    const f = await fixture(t, count);
    const sessions = [...f.room.players].map(p => [p.id, f.config.playerSessions.get(p.id)]);
    const stale = [...f.timers.values()];
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    f.calls.length = 0;
    f.chat(1, '!closebot'); await f.settle();
    assert.equal(f.config.isBotEnabled(), false);
    assert.equal(f.flow.state.enabled, false);
    assert.equal(f.room.gameState, null);
    assert.equal(f.config.ruleControl.getState().enabled, false);
    assert.ok(f.calls.some(call => call[0] === 'Bot kapatıldı.' && call[2] === 0xffffff && call[3] === 'bold'));
    for (const timer of stale) timer.callback();
    await f.advance(60000); mirror.check();
    assert.equal(f.room.gameState, null, 'old timers cannot restart a closed bot');
    f.chat(1, '!openbot'); await f.settle(); mirror.check();
    const expected = count >= 14 ? 'formation' : count >= 4 ? 'little_match' : 'warmup';
    assert.equal(f.flow.state.phase, expected);
    assert.equal(f.config.currentMapType, expected);
    assert.equal(f.config.isBotEnabled(), true);
    assert.equal(f.config.ruleControl.getState().enabled, true);
    assert.ok(f.room.gameState);
    assert.ok(f.calls.some(call => call[0] === 'Bot açıldı.' && call[2] === 0xffffff && call[3] === 'bold'));
    for (const [id, session] of sessions) assert.equal(f.config.playerSessions.get(id), session);
    assert.deepEqual(f.errors, []);
  });
}

test('closed bot allows manual maps, games and team changes without managed physics or statistics', async t => {
  const f = await fixture(t, 6);
  f.chat(1, '!closebot'); await f.settle();
  const stadium = API.Utils.getDefaultStadiums()[0];
  f.room.setCurrentStadium(stadium);
  f.room.setPlayerTeam(1, 1); f.room.setPlayerTeam(2, 2);
  f.room.startGame(); await f.settle();
  const game = f.room.gameState;
  let writes = 0;
  const setter = f.room.setDiscProperties;
  f.room.setDiscProperties = (...args) => { writes++; return setter(...args); };
  await f.steps(100);
  assert.equal(writes, 0);
  assert.equal(f.room.gameState, game);
  assert.equal(f.room.stadium, stadium);
  assert.equal(f.room.getPlayer(1).team.id, 1); assert.equal(f.room.getPlayer(2).team.id, 2);
  await f.join(7); f.sandbox.playerLeave(2); await f.settle(); await f.advance(60000);
  assert.equal(f.room.gameState, game);
  assert.equal(f.flow.state.phase, 'manual');
  assert.notEqual(f.config.matchData.getState().status, 'running');
  f.chat(1, '!closebot'); await f.settle();
  assert.equal(f.room.gameState, null, 'repeated close also stops a manually started game');
  f.chat(1, '!openbot'); await f.settle();
  assert.equal(f.flow.state.phase, 'little_match');
  assert.notEqual(f.room.gameState, game);
  assert.deepEqual(f.errors, []);
});

test('close/open requests serialize and finalized rooms cannot be reopened', async t => {
  const f = await fixture(t, 14);
  const closed = f.config.setBotEnabled(false), opened = f.config.setBotEnabled(true);
  assert.equal(await closed, true); assert.equal(await opened, true);
  assert.equal(f.config.isBotEnabled(), true); assert.equal(f.flow.state.phase, 'formation');
  f.chat(1, '!closebot'); await f.settle();
  const pending = f.config.setBotEnabled(true);
  await f.config.finalize();
  assert.equal(await pending, false);
  assert.equal(f.room.gameState, null);
});

test('otobot toggles default-on reservation protection with bold white announcements', async t => {
  const f = await fixture(t, 2, { capacityConfig: { publicLimit: 5, premiumReservedSlots: 2, adminReservedSlots: 1 } });
  const capacity = f.config.roomCapacitySystem;
  assert.equal(capacity.getState().reservedSlotsEnabled, true);
  f.calls.length = 0;
  f.chat(1, '!otobot');
  assert.equal(capacity.getState().reservedSlotsEnabled, false);
  assert.ok(f.calls.some(call => call[0] === 'Otobot kapatıldı.' && call[2] === 0xffffff && call[3] === 'bold'));
  f.chat(1, '!otobot');
  assert.equal(capacity.getState().reservedSlotsEnabled, true);
  assert.ok(f.calls.some(call => call[0] === 'Otobot açıldı.' && call[2] === 0xffffff && call[3] === 'bold'));
  assert.deepEqual(f.errors, []);
});

for (const kind of ['freeKick', 'penalty', 'shootout']) {
  test(`closing during ${kind} cancels stale work across reopening and preserves native sync`, async t => {
    const f = await fixture(t, 14);
    await f.draft(); await f.kickOff();
    const taker = f.flow.state.captains[1];
    if (kind === 'freeKick') f.config.freeKickSystem.handleFoul({ victimId: taker, victimTeamId: 1,
      position: { x: 880, y: 0 } });
    if (kind === 'penalty') f.config.penaltySystem.awardPenalty({ teamId: 1, victimId: taker });
    if (kind === 'shootout') {
      f.config.matchClockSystem.finish('full_time'); await f.advance(1001); await f.steps(1);
      assert.equal(f.config.shootoutSystem.isActive(), true);
    }
    const oldTimers = [...f.timers.values()];
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    f.chat(1, '!closebot'); await f.settle(); mirror.check();
    assert.equal(f.room.gameState, null);
    assert.equal(f.config.shootoutSystem.isActive(), false);
    for (const name of ['freeKick', 'penalty', 'throwIn', 'corner', 'goalKick']) {
      assert.equal(f.config[`${name}System`].isRestartActive(), false);
    }
    for (const timer of oldTimers) timer.callback();
    await f.settle(); assert.equal(f.room.gameState, null);
    f.chat(1, '!openbot'); await f.settle(); mirror.check();
    const game = f.room.gameState, signup = f.flow.state.captainTimer;
    for (const timer of oldTimers) timer.callback();
    await f.settle(); mirror.check();
    assert.equal(f.room.gameState, game);
    assert.equal(f.flow.state.phase, 'formation');
    assert.equal(f.flow.state.captainTimer, signup);
    assert.equal(f.config.shootoutSystem.isActive(), false);
    assert.deepEqual(f.errors, []);
  });
}

test('a departed actor cannot execute an already queued bot-control command', async t => {
  const f = await fixture(t, 6);
  f.chat(1, '!closebot');
  f.sandbox.playerLeave(1);
  await f.settle();
  assert.equal(f.config.isBotEnabled(), true);
  assert.ok(f.room.gameState);
  assert.deepEqual(f.errors, []);
});
