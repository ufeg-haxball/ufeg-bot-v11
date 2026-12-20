const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { t: translate } = require('../../src/i18n');

function fixture() {
  let clock = Date.now();
  const backend = createSupabaseFixture();
  const f = createFullFlowRoom({ accountRepository: backend.repository,
    playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true },
    afkOptions: { now: () => clock } });
  const kicks = [], kick = f.room.kickPlayer;
  f.room.kickPlayer = (id, reason, ban) => { kicks.push({ id, reason, ban }); kick(id, reason, ban); };
  async function enter(id, name, auth = 'same-auth', flag = 'tr') {
    const [[visible]] = f.config.modifyPlayerDataBefore(id, name, flag, null, `conn-${id}`, auth);
    f.sandbox.playerJoin(id, visible, flag, null, `conn-${id}`, auth);
    const session = f.config.playerSessions.get(id);
    if (session) session.joinReady = true;
    await f.settle();
    return f.config.playerSessions.get(id);
  }
  async function afk(id) {
    const session = f.config.playerSessions.get(id);
    session.joinedAt = clock - 60001;
    f.chat(id, '!afk'); await f.settle();
    assert.equal(session.afk, true);
    assert.equal(f.room.getPlayer(id).team.id, 0);
    return session;
  }
  return { ...f, backend, kicks, enter, afk, elapse(ms) { clock += ms; } };
}

for (const protectedAccount of [false, true]) test(`native AFK reconnect kicks both and repeated tabs cannot reset the minute (protected=${protectedAccount})`, async t => {
  const f = fixture(); t.after(() => f.close());
  await f.enter(1, 'Demo');
  if (protectedAccount) { f.chat(1, '!register OwnPass123'); await f.settle(); }
  const original = await f.afk(1);
  f.elapse(10000);
  assert.equal(await f.enter(2, 'Demo'), null);
  assert.equal(f.room.getPlayer(1), undefined);
  assert.equal(f.room.getPlayer(2), undefined);
  assert.deepEqual(f.kicks.map(k => k.id), [1, 2]);
  assert.equal(f.kicks[0].reason, translate('tr', 'access.sessionReplaced'));
  assert.equal(f.kicks[1].reason, translate('tr', 'afk.reconnectKick'));
  assert.equal(f.config.playerSessions.get(1), null);
  assert.equal(f.config.commandSystem.afkSystem.getReconnectBlockUntil(original.auth), original.afkSince + 60000);
  f.elapse(49999);
  assert.equal(await f.enter(3, 'ChangedNick'), null, 'nickname changes do not bypass the auth deadline');
  assert.equal(f.kicks.at(-1).reason, translate('tr', 'afk.reconnectKick'));
  // The original AFK player is already gone; other auths still enter normally.
  assert.equal((await f.enter(4, 'OtherPlayer', 'other-auth')).login, true);
  f.elapse(1);
  assert.equal((await f.enter(5, 'Demo')).login, true, 'rejected entries must not restart the minute');
  assert.equal(f.config.playerSessions.get(5).afk, false);
  assert.ok(f.kicks.every(k => k.ban === false));
  assert.deepEqual(f.errors, []);
});

test('native AFK reconnect after the minimum stay replaces the old connection normally', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.enter(1, 'Demo'); await f.afk(1); f.elapse(60000);
  assert.equal((await f.enter(2, 'Demo')).login, true);
  assert.equal(f.room.getPlayer(1), undefined);
  assert.ok(f.room.getPlayer(2));
  assert.deepEqual(f.kicks.map(k => k.id), [1]);
  assert.deepEqual(f.errors, []);
});

test('native AFK voluntary disconnect also retains only the original remaining minute', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.enter(1, 'Demo'); await f.afk(1); f.elapse(30000);
  f.sandbox.playerLeave(1); await f.settle();
  assert.equal(await f.enter(2, 'Demo'), null);
  assert.deepEqual(f.kicks.map(k => k.id), [2]);
  f.elapse(30000);
  assert.equal((await f.enter(3, 'Demo')).login, true);
  assert.deepEqual(f.errors, []);
});

test('native AFK reconnect kick reason is available in English', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.enter(1, 'Demo', 'same-auth', 'gb'); await f.afk(1);
  assert.equal(await f.enter(2, 'Demo', 'same-auth', 'gb'), null);
  assert.equal(f.kicks.at(-1).reason, translate('en', 'afk.reconnectKick'));
  assert.ok(f.kicks.at(-1).reason.length <= 100);
  assert.deepEqual(f.errors, []);
});

test('native pending or failed AFK reconnect verification leaves the original connection untouched', async t => {
  const f = fixture(); t.after(() => f.close());
  t.mock.method(console, 'error', () => {});
  const old = await f.enter(1, 'Demo'); await f.afk(1);
  let reject;
  const lookup = f.backend.repository.tryAutoLogin;
  f.backend.repository.tryAutoLogin = () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; });
  const incoming = await f.enter(2, 'Demo');
  assert.equal(incoming.login, false);
  assert.equal(f.config.playerSessions.get(1), old);
  assert.deepEqual(f.kicks, []);
  reject(Object.assign(new Error('offline'), { code: 'request_timeout' })); await f.settle();
  assert.equal(f.config.playerSessions.get(1), old);
  assert.ok(f.room.getPlayer(1)); assert.deepEqual(f.kicks, []);
  f.backend.repository.tryAutoLogin = lookup;
  f.sandbox.playerLeave(2); await f.settle();
  assert.equal(await f.enter(3, 'Demo'), null);
  assert.deepEqual(f.kicks.map(k => k.id), [1, 3]);
  assert.deepEqual(f.errors, []);
});

test('native AFK password failure cannot kick the original; verified password then kicks both', async t => {
  const f = fixture(); t.after(() => f.close());
  const log = t.mock.method(console, 'error', () => {});
  await f.enter(1, 'Protected', 'owner-auth');
  f.chat(1, '!register OwnerPass123'); await f.settle();
  f.sandbox.playerLeave(1); await f.settle();
  const old = await f.enter(2, 'Visitor'); await f.afk(2);
  const incoming = await f.enter(3, 'Protected');
  assert.equal(incoming.login, false);
  f.chat(3, '!login WrongPass123'); await f.settle();
  assert.equal(f.config.playerSessions.get(2), old);
  assert.ok(f.room.getPlayer(2)); assert.deepEqual(f.kicks, []);
  f.chat(3, '!login OwnerPass123'); await f.settle();
  assert.deepEqual(f.kicks.map(k => k.id), [2, 3]);
  assert.equal(f.kicks.at(-1).reason, translate('tr', 'afk.reconnectKick'));
  assert.equal(f.config.playerSessions.get(3), null);
  assert.deepEqual(f.errors, []);
  assert.ok(!JSON.stringify(log.mock.calls).includes('OwnerPass123'));
});
