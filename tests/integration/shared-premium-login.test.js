const test = require('node:test');
const assert = require('node:assert/strict');
const { OperationType } = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { isSharedPremiumAuth } = require('../../src/services/shared-premium');
const { sha256 } = require('../../src/services/supabase/shared-account.service');
function fixture(options = {}) {
  const backend = createSupabaseFixture(), calls = [];
  let read = async auth => backend.profiles.get(backend.authLinks.get(sha256(auth))?.uid)
    ?.last_display_name?.startsWith('Premium') ? Date.now() + 86400000 : 0;
  const f = createFullFlowRoom({ enableMatchFlow: false,
    accountRepository: backend.repository, playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true },
    sharedPremium: { async get(auth) { calls.push(auth); return read(auth); } }, ...options });
  async function enter(id, name, auth = `shared-vip-${id}`) {
    const data = f.config.modifyPlayerDataBefore(id, name, 'tr', null, `conn-${id}`, auth);
    if (!data) return null;
    f.sandbox.playerJoin(id, data[0][0], 'tr', null, `conn-${id}`, auth);
    await f.settle();
    return f.config.playerSessions.get(id);
  }
  return { ...f, backend, calls, enter, setRead: fn => { read = fn; } };
}
test('verified auth membership becomes a fixed session Premium flag and powers premium chat/avatar without polling', async t => {
  const f = fixture(); t.after(() => f.close());
  const session = await f.enter(1, 'PremiumDemo');
  assert.equal(session.login, true); assert.equal(session.vip, 1);
  assert.ok(session.premiumUntil > Date.now()); assert.deepEqual(f.calls, [session.auth]);
  assert.equal(isSharedPremiumAuth('shared-vip-1'), true);
  let reread = 0;
  f.setRead(async () => { reread++; return 0; });
  f.chat(1, 'Hello');
  assert.ok(f.messages.some(m => m.text.includes('Premium ▪ PremiumDemo:')));
  f.config.onOperationReceived(OperationType.SetAvatar, { byId: 1, value: 'X' });
  assert.equal(f.room.getPlayer(1).headlessAvatar, 'X');
  await f.steps(10);
  assert.equal(session.vip, 1); assert.equal(reread, 0);
  const uid = session.uid;
  f.sandbox.playerLeave(1); await f.settle();
  assert.equal(isSharedPremiumAuth('shared-vip-1'), false);
  const next = await f.enter(2, 'PremiumDemo', 'shared-vip-1');
  assert.equal(next.uid, uid); assert.equal(next.vip, 0); assert.equal(next.premiumUntil, 0);
  assert.equal(reread, 1);
  f.messages.length = 0; f.chat(2, 'Normal now');
  assert.ok(!f.messages.some(m => m.text.includes('Premium ▪')));
});
test('a different auth recovers the same protected UID and its shared membership', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1, 'PremiumOwner');
  f.chat(1, '!register TestPass123'); await f.settle();
  f.sandbox.playerLeave(1); await f.settle();
  const waiting = await f.enter(2, 'PremiumOwner', 'different-vip-auth');
  assert.equal(waiting.login, false); assert.equal(waiting.vip, 0);
  const count = f.calls.length;
  f.chat(2, '!login TestPass123'); await f.settle();
  assert.equal(waiting.uid, owner.uid); assert.equal(waiting.vip, 1);
  assert.equal(f.calls.length, count + 1); assert.equal(f.calls.at(-1), waiting.auth);
});
test('deferred capacity reads current auth membership after account verification before granting login', async t => {
  const f = fixture({ capacityConfig: { publicLimit: 3, premiumReservedSlots: 1, adminReservedSlots: 1 } });
  t.after(() => f.close());
  await f.enter(1, 'NormalOne'); await f.enter(2, 'NormalTwo');
  const denied = await f.enter(3, 'NotPremium');
  assert.equal(denied?.login ?? false, false);
  await new Promise(resolve => setTimeout(resolve, 5)); await f.settle();
  assert.equal(f.room.getPlayer(3), undefined);
  const admitted = await f.enter(4, 'PremiumSeat');
  assert.equal(admitted.login, true); assert.equal(admitted.vip, 1);
  assert.equal(f.room.players.length, 3);
  assert.equal(await f.enter(5, 'PremiumOverflow'), null, 'premium cannot use the additional admin seat');
});
test('failed premium lookup never authenticates or replaces an existing same-auth player', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1, 'PremiumOwner', 'preserved-vip-auth');
  f.setRead(async () => { throw Object.assign(new Error('premium_request_failed'), { code: 'premium_request_failed' }); });
  const log = t.mock.method(console, 'error', () => {});
  const pending = await f.enter(2, 'PremiumOwner', 'preserved-vip-auth');
  assert.equal(pending?.login ?? false, false);
  assert.ok(f.room.getPlayer(1)); assert.equal(f.config.playerSessions.get(1), owner);
  assert.equal(owner.vip, 1); assert.equal(isSharedPremiumAuth('preserved-vip-auth'), true);
  assert.ok(log.mock.calls.length > 0);
});
test('a capacity-denied rejoin cannot remove premium from an open same-auth session', async t => {
  const f = fixture({ capacityConfig: { publicLimit: 4, premiumReservedSlots: 2 } });
  t.after(() => f.close());
  const owner = await f.enter(1, 'PremiumOwner', 'old-vip-auth');
  await f.enter(2, 'NormalPlayer');
  f.setRead(async () => 0);
  const pending = await f.enter(3, 'PremiumOwner', 'old-vip-auth');
  assert.equal(pending?.login ?? false, false);
  await new Promise(resolve => setTimeout(resolve, 5)); await f.settle();
  assert.equal(f.room.getPlayer(3), undefined); assert.ok(f.room.getPlayer(1));
  assert.equal(owner.vip, 1); assert.equal(isSharedPremiumAuth('old-vip-auth'), true);
  f.messages.length = 0; f.chat(1, 'Still premium');
  assert.ok(f.messages.some(m => m.text.includes('Premium ▪')));
});
test('late membership replies cannot grant a disconnected or reused player ID any privileges', async t => {
  const f = fixture(); t.after(() => f.close());
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  f.setRead(() => { started(); return new Promise(resolve => { release = resolve; }); });
  const old = await f.enter(1, 'PremiumLate', 'late-vip-auth'); await ready;
  f.sandbox.playerLeave(1); await f.settle();
  f.setRead(async () => 0);
  const next = await f.enter(1, 'OtherPlayer', 'other-vip-auth');
  release(Date.now() + 86400000); await f.settle();
  assert.notEqual(next, old); assert.equal(next.vip, 0); assert.equal(next.login, true);
  assert.equal(isSharedPremiumAuth('late-vip-auth'), false);
  assert.equal(isSharedPremiumAuth('other-vip-auth'), false);
});

test('a verified shared Premium session can change its match position without an auth-list override', async t => {
  const backend = createSupabaseFixture(), calls = [];
  const f = createFullFlowRoom({ accountRepository: backend.repository,
    sharedPremium: { async get(uid) { calls.push(uid); return Date.now() + 86400000; } } });
  t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff();
  const vacant = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.slotKey === 'dl');
  const striker = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.slotKey === 'st');
  assert.equal(f.config.playerSessions.get(striker.playerId).vip, 1);
  f.sandbox.playerLeave(vacant.playerId); await f.settle();
  assert.ok(f.messages.some(m => m.id === striker.playerId && m.text.startsWith('!mevki 2')));
  const count = calls.length;
  f.chat(striker.playerId, '!mevki 2');
  assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === striker.playerId).slotKey, 'dl');
  assert.equal(calls.length, count, 'using a premium benefit does not query membership again');
  assert.deepEqual(f.errors, []);
});

test('successful ghost login reloads membership and does not inherit the old Premium snapshot', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1, 'PremiumGhost', 'ghost-vip-auth');
  assert.equal(owner.vip, 1);
  f.setRead(async () => 0);
  const next = await f.enter(2, 'PremiumGhost', 'ghost-vip-auth');
  assert.equal(next.login, true); assert.equal(next.uid, owner.uid);
  assert.equal(f.room.getPlayer(1), undefined);
  assert.equal(next.vip, 0); assert.equal(isSharedPremiumAuth('ghost-vip-auth'), false);
  f.config.onOperationReceived(OperationType.SetAvatar, { byId: 2, value: 'X' });
  assert.notEqual(f.room.getPlayer(2).headlessAvatar, 'X');
});
