const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createPlayerAccessSystem,
} = require("../../src/room/players/player-access.system");
const { ADMIN_AUTHS } = require("../../config/room/admins.config");
const { getLevelProgress } = require('../../src/room/players/player-progression');
const { t: translate } = require('../../src/i18n');

const OperationType = { SendChat: 4 };

test('an unregistered nickname gets localized public auth/IP history notices without logging in', async t => {
  const f = createFixture({ accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    findPreviousNames: async () => ({ auth: 'easy', ip: 'easy' }),
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'LEITE', auth: 'new-auth', conn: 'same-ip', flag: 'tr', team: 0 };
  f.room.getPlayerList = () => [...f.players.values()];
  f.players.set(1, player);
  f.system.handlePlayerJoin(player);
  await new Promise(resolve => setTimeout(resolve, 130));
  const notices = f.rawAnnouncements.filter(a => a.message.includes('daha önce şu adla'));
  assert.deepEqual(notices.map(a => a.message), [
    "▲ LEITE daha önce şu adla görüldü: easy (auth'a göre)",
    "▲ LEITE daha önce şu adla görüldü: easy (ip'e göre)",
  ]);
  assert.equal(f.system.sessions.get(1).login, false);
  assert.ok(notices.every(a => !a.message.includes('new-auth') && !a.message.includes('same-ip')));
});

test('a registered nickname requiring a password does not disclose unrelated identity history', async t => {
  const f = createFixture({ accountRepository: {
    tryAutoLogin: async () => ({ status: 'password_required' }),
    findPreviousNames: () => assert.fail('Existing nickname must not be looked up'),
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'LEITE', auth: 'a1', conn: 'c1', flag: 'tr', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(f.rawAnnouncements.some(a => a.message.includes('daha önce şu adla')), false);
});

for (const language of ['tr', 'en']) for (const mode of ['register', 'login', 'auto']) {
  test(`${language} ${mode} privately welcomes once then shows the account XP bar in order`, async t => {
    const account = { uid: 'u1', displayName: 'Demo', normalizedName: 'demo',
      language, xp: 92411, created: mode === 'register' };
    const f = createFixture({ accountRepository: {
      tryAutoLogin: async () => mode === 'auto'
        ? { status: 'authenticated', account } : { status: 'unregistered' },
      accountExists: async () => false,
      authenticateOrRegister: async () => account,
    } });
    t.after(() => f.system.finalize());
    const player = { id: 1, name: 'Demo', auth: 'a1', conn: 'c1', flag: language, team: 0 };
    f.players.set(1, player);
    // Another player must never receive this player's welcome or level bar.
    f.players.set(2, { id: 2, name: 'Other', team: 0 });
    f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
    f.players.get(1).name = '[1] Demo';
    if (mode === 'auto') {
      assert.equal(f.rawAnnouncements.length, 0, 'auto-login must wait for the native join to attach');
    } else {
      assert.equal(f.system.handleOperationReceived(OperationType.SendChat,
        { byId: 1, text: `!${mode} Deneme123` }), false);
      await new Promise(resolve => setImmediate(resolve));
    }
    await new Promise(resolve => setTimeout(resolve, 120));
    const messages = f.rawAnnouncements.filter(a => /^(✔|▸ (?:Seviye|Level))/u.test(a.message));
    assert.equal(messages.length, 2);
    const progress = getLevelProgress(account.xp);
    const greeting = language === 'tr'
      ? (mode === 'register' ? 'Aramıza hoş geldin' : 'Tekrar hoş geldin')
      : (mode === 'register' ? 'Welcome aboard' : 'Welcome back');
    assert.deepEqual(messages, [
      { id: 1, message: `✔ ${greeting}, @Demo`, color: 0x3498db, style: 'normal', sound: 1 },
      { id: 1, message: language === 'tr'
        ? `▸ Seviye ${progress.level}  ${progress.bar}  %${progress.percent}  (${progress.xp}/${progress.nextLevelXp} DP)`
        : `▸ Level ${progress.level}  ${progress.bar}  ${progress.percent}%  (${progress.xp}/${progress.nextLevelXp} XP)`,
      color: 0xeeeeee, style: 'bold', sound: 0 },
    ]);
    const index = f.rawAnnouncements.indexOf(messages[0]);
    assert.equal(f.rawAnnouncements[index + 1], messages[1]);
    assert.equal(index + 2, f.rawAnnouncements.length, 'no stale join prompt follows the welcome');
    assert.ok(f.rawAnnouncements.every(a => a.id === 1));
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!login Deneme123' });
    assert.equal(f.rawAnnouncements.filter(a => /^▸ (?:Seviye|Level)/u.test(a.message)).length, 1);
  });
}

for (const mode of ['register', 'login', 'auto']) test(`${mode} sends one private help reminder ten seconds after successful authentication`, async t => {
  let clock = 0;
  const timers = new Set();
  const f = createFixture({
    scheduleTimeout(fn, delay) { const timer = { fn, at: clock + delay }; timers.add(timer); return timer; },
    cancelTimeout: timer => timers.delete(timer),
    accountRepository: {
      tryAutoLogin: async () => mode === 'auto' ? { status: 'authenticated', account: {
        uid: 'u1', displayName: 'Demo', normalizedName: 'demo', language: 'en',
      } } : { status: 'unregistered' },
      accountExists: async () => mode === 'login',
      authenticateOrRegister: async () => ({ uid: 'u1', displayName: 'Demo',
        normalizedName: 'demo', language: 'tr', created: mode === 'register' }),
    },
  });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'a1', conn: 'c1', flag: 'tr', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  if (mode !== 'auto') {
    clock = 5000;
    assert.equal(timers.size, 0, 'unauthenticated join must not start the reminder timer');
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: `!${mode} Deneme123` });
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(1).login, true);
  if (mode === 'auto') await new Promise(resolve => setTimeout(resolve, 120));
  const welcome = f.announcements.find(a => a.message.startsWith('✔'));
  assert.ok(welcome);
  assert.equal(welcome.color, 0x3498db);
  assert.equal(timers.size, 1);
  const timer = [...timers][0];
  assert.equal(timer.at, clock + 10000);
  const reminders = () => f.announcements.filter(a => /^▸ .*!(?:help|komutlar)/u.test(a.message));
  clock += 9999;
  for (const timer of [...timers]) if (timer.at <= clock) timer.fn();
  assert.equal(reminders().length, 0);
  clock++;
  timer.fn(); timer.fn();
  assert.deepEqual(reminders(), [{ id: 1, color: 0xd7d7d7, message: mode === 'auto'
    ? translate('en', 'help.reminder') : translate('tr', 'help.reminder') }]);
});

test('leaving, recycled player IDs and shutdown cancel or invalidate delayed help reminders', async t => {
  const timers = new Set();
  const f = createFixture({
    scheduleTimeout(fn) { timers.add(fn); return fn; }, cancelTimeout: fn => timers.delete(fn),
    accountRepository: { tryAutoLogin: async () => ({ status: 'authenticated', account: {
      uid: 'u1', displayName: 'Demo', normalizedName: 'demo', language: 'tr',
    } }) },
  });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'a1', conn: 'c1', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  const old = [...timers][0];
  f.system.handlePlayerLeave(player); f.players.delete(1);
  assert.equal(timers.size, 0);
  f.players.set(1, { ...player }); f.system.handlePlayerJoin(f.players.get(1));
  await new Promise(resolve => setImmediate(resolve));
  old();
  assert.ok(!f.announcements.some(a => a.message.startsWith('ℹ️')));
  const next = [...timers][0];
  f.system.finalize(); next();
  assert.equal(timers.size, 0);
  assert.ok(!f.announcements.some(a => a.message.startsWith('ℹ️')));
});

for (const [command, mode] of [
  ['LOGIN', 'login'], ['REGISTER', 'register'], ['GİRİŞ', 'login'],
  ['GIRIS', 'login'], ['KAYIT', 'register'], ['KAYıT', 'register'],
]) test(`uppercase !${command} authenticates without altering the password`, async t => {
  const calls = [];
  const f = createFixture({ accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: async () => false,
    async authenticateOrRegister(request) {
      calls.push(request);
      return { uid: 'account', displayName: 'Demo', created: mode === 'register' };
    },
  } });
  t.after(() => f.system.finalize());
  const p = { id: 1, name: 'Demo', auth: 'auth', conn: 'local', team: 0, flag: 'tr' };
  f.players.set(p.id, p); f.system.handlePlayerJoin(p);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.handleOperationReceived(OperationType.SendChat,
    { byId: p.id, text: `!${command} Deneme123` }), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, mode);
  assert.equal(calls[0].password, 'Deneme123');
  assert.equal(f.system.sessions.get(p.id).login, true);
});

test('AFK reconnect rejection never authenticates, transfers or places the incoming session', async t => {
  let blocked = false, authenticated = 0, admitted = 0, transferred = 0;
  const f = createFixture({ config: { replaceDuplicateAuth: true }, accountRepository: {
    async tryAutoLogin() { return { status: 'authenticated', account: {
      uid: 'one-account', displayName: 'Demo', normalizedName: 'demo', language: 'en',
    } }; },
  }, getAfkReconnectBlockUntil: auth => blocked && auth === 'same-auth' ? 120000 : 0,
  onSessionAuthenticated: () => authenticated++, onAuthenticated: () => admitted++,
  onSessionReplaced: () => transferred++ });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', auth: 'same-auth', conn: 'local', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
    blocked = true;
  }
  assert.equal(authenticated, 1);
  assert.equal(admitted, 1);
  assert.equal(transferred, 0);
  assert.equal(f.system.sessions.get(1), null);
  assert.equal(f.system.sessions.get(2), null);
  assert.deepEqual(f.kicks.map(kick => [kick.id, kick.ban]), [[1, false], [2, false]]);
});

for (const enabled of [false, true]) test(`duplicate auth takeover is configurable (${enabled})`, async t => {
  const f = createFixture({ config: { replaceDuplicateAuth: enabled }, accountRepository: {
    async tryAutoLogin() { return { status: 'authenticated', account: {
      uid: 'one-account', displayName: 'Demo', normalizedName: 'demo', language: 'tr', xp: 5000,
    } }; },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', auth: 'same-auth', conn: 'local', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(2).login, true);
  assert.equal(f.system.sessions.get(2).xp, 5000);
  assert.equal(f.kicks.some(kick => kick.id === 1 && !kick.ban), enabled);
  assert.equal(Boolean(f.system.sessions.get(1)), !enabled);
});

for (const language of ['tr', 'en']) test(`an occupied nickname with different auth is rejected before account lookup (${language})`, async t => {
  const replacements = [];
  let lookups = 0;
  const f = createFixture({ config: { replaceDuplicateAuth: true }, accountRepository: {
    tryAutoLogin: async () => { lookups++; return { status: 'authenticated', account: {
      uid: 'same-account', displayName: 'Demo', normalizedName: 'demo', language: 'tr',
    } }; },
  }, onSessionReplaced: event => replacements.push(event) });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', flag: language === 'tr' ? 'tr' : 'gb',
      auth: `different-auth-${id}`, conn: 'local', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(1).login, true);
  assert.equal(f.system.sessions.get(2), null);
  assert.equal(lookups, 1);
  assert.deepEqual(f.kicks, [{ id: 2, ban: false, reason: language === 'tr'
    ? 'Bu nick odada başka bir oyuncu tarafından kullanılıyor. Farklı bir nickle giriş yap.'
    : 'This nickname is already in use in the room. Join with a different nickname.' }]);
  assert.deepEqual(replacements, []);
});

for (const sharedAuth of [false, true]) test(`nickname conflicts and reconnects preserve the entered casing after login (shared auth: ${sharedAuth})`, async t => {
  const f = createFixture({ accountRepository: {
    async tryAutoLogin({ playerAuth }) { return { status: 'authenticated', account: {
      uid: `account-${playerAuth}`, displayName: 'Demo', normalizedName: 'demo', language: 'tr',
    } }; },
  } });
  t.after(() => f.system.finalize());
  const join = async (id, name, auth) => {
    const player = { id, name, auth, conn: 'same-ip', team: 0 };
    f.players.set(id, player);
    const accepted = f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
    return accepted;
  };
  assert.equal(await join(1, 'Demo', 'first-auth'), true);
  const secondAuth = sharedAuth ? 'first-auth' : 'second-auth';
  assert.equal(await join(2, 'demo', secondAuth), true);
  assert.equal(f.system.sessions.get(1)?.login ?? false, !sharedAuth);
  assert.equal(f.system.sessions.get(2).login, true);
  assert.equal(f.system.sessions.get(2).name, 'Demo');
  assert.equal(f.system.sessions.get(2).joinedName, 'demo');
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), sharedAuth ? [[1, false]] : []);
  assert.equal(await join(3, 'demo', 'third-auth'), false);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [...(sharedAuth ? [[1, false]] : []), [3, false]]);
  assert.equal(await join(4, 'demo', secondAuth), true);
  assert.equal(f.system.sessions.get(1)?.login ?? false, !sharedAuth);
  assert.equal(f.system.sessions.get(2), null);
  assert.equal(f.system.sessions.get(4).login, true);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [...(sharedAuth ? [[1, false]] : []), [3, false], [2, false]]);
});

test('an occupied nickname is protected while its first account lookup is still pending', async t => {
  let release, lookups = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const f = createFixture({ accountRepository: {
    async tryAutoLogin() { lookups++; return pending; },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', auth: `auth-${id}`, conn: 'same-ip', team: 0 };
    f.players.set(id, player);
    assert.equal(f.system.handlePlayerJoin(player), id === 1);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lookups, 1);
  assert.equal(f.system.sessions.get(1).login, false);
  assert.equal(f.system.sessions.get(2), null);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [[2, false]]);
  release({ status: 'authenticated', account: {
    uid: 'owner', displayName: 'Demo', normalizedName: 'demo', language: 'tr',
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(1).login, true);
});

test('a different auth can attempt password login only after the nickname leaves the room', async t => {
  const account = { uid: 'one-account', displayName: 'Demo', normalizedName: 'demo', language: 'tr' };
  const f = createFixture({ config: { replaceDuplicateAuth: true }, accountRepository: {
    async tryAutoLogin({ playerAuth }) {
      return playerAuth === 'owner-auth' ? { status: 'authenticated', account } : { status: 'password_required' };
    },
    async authenticateOrRegister({ password }) {
      if (password !== 'Deneme123') throw Object.assign(new Error('Invalid password'), { code: 'INVALID_PASSWORD' });
      return account;
    },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', auth: id === 1 ? 'owner-auth' : 'other-auth', conn: 'same-ip', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(2), null);
  assert.equal(f.system.sessions.get(1).login, true);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [[2, false]]);
  f.system.handlePlayerLeave(f.players.get(1));
  f.players.delete(1); f.players.delete(2);
  const returning = { id: 3, name: 'Demo', auth: 'other-auth', conn: 'same-ip', team: 0 };
  f.players.set(3, returning);
  assert.equal(f.system.handlePlayerJoin(returning), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(3).login, false);
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 3, text: '!login WrongPass123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(3).login, false);
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 3, text: '!login Deneme123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(3).login, true);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [[2, false]]);
});

for (const sharedUid of [false, true]) test(`the same auth with different nicknames replaces the old session (shared UID: ${sharedUid})`, async t => {
  const replacements = [];
  const f = createFixture({ config: { replaceDuplicateAuth: true }, accountRepository: {
    async tryAutoLogin({ nameKey }) {
      return { status: 'authenticated', account: {
        uid: sharedUid ? 'one-account' : `account-${nameKey}`, displayName: nameKey,
        normalizedName: nameKey, language: 'tr',
      } };
    },
  }, onSessionReplaced: event => replacements.push(event) });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: `Demo${id}`, auth: 'same-auth', conn: 'same-ip', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(1), null);
  assert.equal(f.system.sessions.get(2).login, true);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [[1, false]]);
  assert.equal(replacements.length, 1);
  assert.equal(replacements[0].oldSession.id, 1);
  assert.equal(replacements[0].newSession.id, 2);
});

test('a slow old auto-login cannot evict the newer authenticated connection', async t => {
  let release;
  const old = new Promise(resolve => { release = resolve; });
  let count = 0;
  const account = { uid: 'one-account', displayName: 'Demo', normalizedName: 'demo', language: 'tr' };
  const f = createFixture({ config: { replaceDuplicateAuth: true }, accountRepository: {
    async tryAutoLogin() { if (++count === 1) await old; return { status: 'authenticated', account }; },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const p = { id, name: 'Demo', auth: 'same-auth', conn: 'local', team: 0 };
    f.players.set(id, p); f.system.handlePlayerJoin(p);
    await new Promise(resolve => setImmediate(resolve));
  }
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(2).login, true);
  assert.equal(f.kicks.some(kick => kick.id === 2), false);
});

test('login verifies the password even when the nickname index is missing', async t => {
  let calls = 0;
  const f = createFixture({ accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: async () => false,
    authenticateOrRegister: async ({ mode, password }) => {
      calls++;
      assert.equal(mode, 'login'); assert.equal(password, 'Deneme123');
      return { uid: 'existing-auth-uid', displayName: 'Demo', created: false };
    },
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'test-auth', conn: 'local', team: { id: 0 }, flag: 'tr' };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!login Deneme123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(f.system.sessions.get(1).login, true);
});

test('network timeouts do not consume wrong-password attempts', async t => {
  const f = createFixture({ accountRepository: { tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: async () => true,
    authenticateOrRegister: async () => { throw Object.assign(new Error('timeout'), { code: 'request_timeout' }); } } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'test-auth', conn: 'local', team: { id: 0 }, flag: 'tr' };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 5; i++) {
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!giriş password123' });
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(f.system.sessions.get(1).failedAttempts, 0);
  assert.equal(f.kicks.length, 0);
});

function createFixture(options = {}) {
  const announcements = [];
  const rawAnnouncements = [];
  const adminChanges = [];
  const kicks = [];
  const teamChanges = [];
  const players = new Map();
  const room = {
    playerList: Object.create(null),
    getPlayer(id) {
      return players.get(id) ?? null;
    },
    kickPlayer(id, reason, ban) {
      kicks.push({ id, reason, ban });
    },
    sendAnnouncement(message, id, color, style, sound) {
      announcements.push({ id, message, color });
      rawAnnouncements.push({ id, message, color, style, sound });
    },
    setPlayerTeam(id, teamId) {
      teamChanges.push({ id, teamId });
    },
    setPlayerAdmin(id, isAdmin) {
      adminChanges.push({ id, isAdmin });
    },
  };
  const accountRepository =
    options.accountRepository ??
    {
      async accountExists() { return false; },
      async tryAutoLogin() {
        return { status: "unregistered" };
      },
      async authenticateOrRegister({ displayName, nameKey }) {
        return {
          uid: "firebase-uid-1",
          created: true,
          displayName,
          normalizedName: nameKey,
        };
      },
    };
  const system = createPlayerAccessSystem({
    getRoom: () => room,
    OperationType,
    accountRepository,
    getPlayerForAccess: options.getPlayerForAccess,
    onSessionReplaced: options.onSessionReplaced,
    onSessionAuthenticated: options.onSessionAuthenticated,
    onAuthenticated: options.onAuthenticated,
    getAfkReconnectBlockUntil: options.getAfkReconnectBlockUntil,
    getActiveBan: options.getActiveBan,
    registrationTimeoutMs: options.registrationTimeoutMs,
    config: { autoRegister: false, ...options.config },
    scheduleTimeout: options.scheduleTimeout,
    cancelTimeout: options.cancelTimeout,
  });

  return {
    accountRepository,
    adminChanges,
    announcements,
    rawAnnouncements,
    kicks,
    players,
    room,
    system,
    teamChanges,
  };
}

async function passwordLoginFixture(t, { language = 'tr', authenticate, autoRegister = false } = {}) {
  let clock = 0;
  const timers = new Set();
  const f = createFixture({ config: { autoRegister }, registrationTimeoutMs: 5,
    scheduleTimeout(callback, delay) {
      const timer = { callback, delay, at: clock + delay };
      timers.add(timer); return timer;
    },
    cancelTimeout(timer) { timers.delete(timer); },
    accountRepository: {
      tryAutoLogin: async () => ({ status: 'password_required', language }),
      accountExists: async () => true,
      authenticateOrRegister: authenticate ?? (async () => ({ uid: 'account-demos', displayName: 'Demos',
        normalizedName: 'demos', language, created: false })),
    },
  });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demos', auth: 'different-auth', conn: 'local', flag: language, team: 0 };
  f.players.set(1, player); f.players.set(2, { id: 2, name: 'Other', team: 0 });
  f.system.handlePlayerJoin(player);
  f.system.sessions.get(1).joinReady = true;
  await new Promise(resolve => setImmediate(resolve));
  return { ...f, player, timers, advance(ms) {
    clock += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) if (timers.has(timer) && timer.at <= clock) {
      timers.delete(timer); timer.callback();
    }
  } };
}

for (const language of ['tr', 'en']) test(`${language}: registered nickname gets private 30/20/10-second warnings then the exact kick reason`, async t => {
  const f = await passwordLoginFixture(t, { language, autoRegister: true });
  const warnings = () => f.announcements.filter(a => a.message.startsWith('▲'));
  assert.equal(f.announcements.length, 3);
  assert.ok(f.announcements.every(a => a.id === 1));
  assert.equal(warnings()[0].message, language === 'tr'
    ? translate('tr', 'access.loginCountdown', { name: 'Demos', seconds: 30 })
    : translate('en', 'access.loginCountdown', { name: 'Demos', seconds: 30 }));
  assert.deepEqual([...f.timers].map(timer => timer.delay), [10000, 20000, 30000]);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(f.kicks.length, 0, 'the old registration timeout must be cancelled');
  f.advance(9999); assert.equal(warnings().length, 1);
  f.advance(1); assert.match(warnings()[1].message, /20/);
  f.advance(10000); assert.match(warnings()[2].message, /10/);
  f.advance(9999); assert.equal(f.kicks.length, 0);
  f.advance(1);
  assert.deepEqual(f.kicks, [{ id: 1, ban: false, reason: language === 'tr'
    ? translate('tr', 'access.loginTimeout')
    : translate('en', 'access.loginTimeout') }]);
  assert.equal(f.timers.size, 0);
});

test('successful password login cancels all remaining warnings and expiry, including already queued callbacks', async t => {
  const f = await passwordLoginFixture(t);
  const stale = [...f.timers];
  f.advance(10000);
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!giriş abc19050' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(1).login, true);
  const messageCount = f.announcements.length;
  for (const timer of stale) timer.callback();
  f.advance(30000);
  assert.equal(f.kicks.length, 0);
  assert.equal(f.announcements.filter(a => a.message.startsWith('▲')).length, 2);
  assert.ok(f.announcements.length >= messageCount); // Only the ordinary help reminder may be added.
});

for (const action of ['leave', 'recycled-id', 'finalize']) test(`registered nickname expiry is harmless after ${action}`, async t => {
  const f = await passwordLoginFixture(t);
  const stale = [...f.timers];
  if (action === 'finalize') f.system.finalize();
  else {
    f.system.handlePlayerLeave(f.player); f.players.delete(1);
    if (action === 'recycled-id') {
      const player = { ...f.player, name: 'NewDemo', auth: 'other-auth' };
      f.players.set(1, player); f.system.handlePlayerJoin(player);
      f.system.sessions.get(1).joinReady = true;
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  const count = f.announcements.length;
  for (const timer of stale) timer.callback();
  assert.equal(f.kicks.length, 0);
  assert.equal(f.announcements.length, count);
});

test('wrong passwords do not extend the thirty-second login deadline or repeat the initial three notices', async t => {
  const f = await passwordLoginFixture(t, { authenticate: async () => {
    throw Object.assign(new Error('wrong password'), { code: 'INVALID_PASSWORD' });
  } });
  const initial = [...f.timers];
  f.advance(15000);
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!giriş incorrect123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...f.timers], initial.filter(timer => timer.delay > 15000));
  assert.equal(f.announcements.filter(a => a.message.includes('Örnek:')).length, 1);
  f.advance(15000);
  assert.equal(f.kicks.length, 1);
});

for (const enabled of [false, true]) test(`automatic test registration is explicitly configurable (${enabled})`, async t => {
  const requests = [];
  const f = createFixture({ config: { autoRegister: enabled }, accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: async () => false,
    async authenticateOrRegister(request) {
      requests.push(request);
      return { uid: `uid-${request.nameKey}`, displayName: request.displayName,
        normalizedName: request.nameKey, language: request.language, created: true };
    },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: `Demo${id}`, auth: `auth-${id}`, conn: 'local', team: 0, flag: 'tr' };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, enabled ? 2 : 0);
  for (const id of [1, 2]) assert.equal(f.system.sessions.get(id).login, enabled);
  if (!enabled) return;
  assert.notEqual(requests[0].password, requests[1].password);
  assert.ok(requests.every(r => r.mode === 'register' && /^[\w-]{32}$/u.test(r.password)));
  assert.equal(f.rawAnnouncements.length, 0, 'wait until native join is attached');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(f.rawAnnouncements.filter(a => a.message.startsWith('✔')).length, 2);
  assert.equal(f.rawAnnouncements.filter(a => /^▸ (?:Seviye|Level)/u.test(a.message)).length, 2);
  assert.ok(!f.rawAnnouncements.some(a => requests.some(r => a.message.includes(r.password))));
  assert.ok(!f.rawAnnouncements.some(a => /!kay[ıi]t|!register/u.test(a.message)));
});

test('test auto-registration never bypasses an existing nickname owned by another auth', async t => {
  let registrations = 0;
  const f = createFixture({ config: { autoRegister: true, replaceDuplicateAuth: true }, accountRepository: {
    tryAutoLogin: async () => ({ status: 'password_required', language: 'en' }),
    authenticateOrRegister: async () => { registrations++; },
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'different-auth', conn: 'local', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(registrations, 0);
  assert.equal(f.system.sessions.get(1).login, false);
  assert.equal(f.kicks.length, 0);
});

test('an auto-registration race recovers by matching auth and replaces only the old session', async t => {
  let lookups = 0, registrations = 0, existsChecks = 0;
  const account = { uid: 'u1', displayName: 'Demo', normalizedName: 'demo', language: 'tr' };
  const f = createFixture({ config: { autoRegister: true, replaceDuplicateAuth: true }, accountRepository: {
    async tryAutoLogin() {
      return ++lookups <= 2 ? { status: 'unregistered' } : { status: 'authenticated', account };
    },
    accountExists: async () => ++existsChecks > 1,
    async authenticateOrRegister() { registrations++; return { ...account, created: true }; },
  } });
  t.after(() => f.system.finalize());
  for (const id of [1, 2]) {
    const player = { id, name: 'Demo', auth: 'same-auth', conn: 'local', team: 0 };
    f.players.set(id, player); f.system.handlePlayerJoin(player);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(registrations, 1);
  assert.equal(lookups, 3);
  assert.equal(f.system.sessions.get(1), null);
  assert.equal(f.system.sessions.get(2).login, true);
  assert.equal(f.system.sessions.get(2).failedAttempts, 0);
  assert.deepEqual(f.kicks.map(k => [k.id, k.ban]), [[1, false]]);
});

test('automatic registration still enforces auth bans before creating any account', async t => {
  let requests = 0;
  const f = createFixture({ config: { autoRegister: true },
    getActiveBan: async () => ({ banTime: Date.now() + 60000 }),
    accountRepository: { tryAutoLogin: async () => { requests++; } },
  });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'banned-auth', conn: 'local', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 0);
  assert.equal(f.system.sessions.get(1).login, false);
  assert.equal(f.kicks.length, 1);
});

test('departure while checking a nickname prevents a late automatic account creation', async t => {
  let release, registrations = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const f = createFixture({ config: { autoRegister: true }, accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: () => pending,
    authenticateOrRegister: async () => { registrations++; },
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'auth', conn: 'local', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  f.system.handlePlayerLeave(player); f.players.delete(1);
  release(false); await new Promise(resolve => setImmediate(resolve));
  assert.equal(registrations, 0);
  assert.equal(f.system.sessions.get(1), null);
});

test('a backend failure during automatic registration never counts as a wrong password attempt', async t => {
  const f = createFixture({ config: { autoRegister: true }, accountRepository: {
    tryAutoLogin: async () => ({ status: 'unregistered' }),
    accountExists: async () => false,
    authenticateOrRegister: async () => { throw Object.assign(new Error('offline'), { code: 'database_error' }); },
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'auth', conn: 'local', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(1).failedAttempts, 0);
  assert.equal(f.system.sessions.get(1).pending, false);
  assert.equal(f.system.sessions.get(1).login, false);
  assert.equal(f.kicks.length, 0);
});

test("join oturumu kaçırılırsa kayıt komutu görünür addan oturumu kurar", async () => {
  const fixture = createFixture({
    getPlayerForAccess: player => ({ ...player, name: "Demo" }),
  });
  const player = {
    id: 13,
    name: "[13] Demo",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  const accepted = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: player.id, text: "!kayıt gucluSifre123" },
  );
  assert.equal(accepted, false);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(fixture.system.sessions.get(player.id)?.login, true);
  assert.ok(fixture.announcements.some(a => a.message === '✔ Aramıza hoş geldin, @Demo'));
  assert.match(fixture.announcements.at(-1).message, /^▸ Seviye 0/u);
  fixture.system.finalize();
});

test("listedeki auth odaya girince otomatik admin olur", async () => {
  const fixture = createFixture();
  const player = {
    id: 6,
    name: "Yonetici",
    auth: ADMIN_AUTHS[0],
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  assert.equal(fixture.system.handlePlayerJoin(player), true);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.deepEqual(fixture.adminChanges, [{ id: 6, isAdmin: true }]);
  fixture.system.finalize();
});

for (const auth of [ADMIN_AUTHS[0], 'ordinary-auth']) {
  test(`new sessions handle inherited admin rights: ${auth === ADMIN_AUTHS[0] ? 'preserve configured owner' : 'revoke ordinary player'}`, async t => {
    const f = createFixture();
    t.after(() => f.system.finalize());
    const player = { id: 6, name: 'Yonetici', auth, conn: '127.0.0.1',
      flag: 'TR', team: { id: 0 }, isAdmin: true };
    f.players.set(player.id, player);
    assert.equal(f.system.handlePlayerJoin(player), true);
    player.isAdmin = true;
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(f.adminChanges, auth === ADMIN_AUTHS[0] ? [] : [{ id: 6, isAdmin: false }]);
    f.adminChanges.length = 0;
    f.system.handlePlayerJoin(player);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(f.adminChanges, [], 'existing sessions are not repeatedly stripped of manually granted rights');
  });
}

test('the delayed join callback preserves admin explicitly granted after arrival', async t => {
  const f = createFixture(); t.after(() => f.system.finalize());
  const player = { id: 6, name: 'Yonetici', auth: ADMIN_AUTHS[0], conn: 'local',
    flag: 'TR', team: { id: 0 }, isAdmin: false };
  f.players.set(6, player); f.system.handlePlayerJoin(player);
  player.isAdmin = true;
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.deepEqual(f.adminChanges, []);
  assert.equal(player.isAdmin, true);
});

test("ilk sohbet mesaji sonradan degisen auth uzerinden adminlik vermez", () => {
  const fixture = createFixture();
  const player = {
    id: 17,
    name: "Oyuncu",
    auth: "normal-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);
  fixture.system.handlePlayerJoin(player);
  player.auth = ADMIN_AUTHS[0];

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: player.id,
    text: "merhaba",
  });

  assert.deepEqual(fixture.adminChanges, []);
  fixture.system.finalize();
});

test("gecersiz nick admin authunda olsa bile erisim kontrolunden gecemez", () => {
  const fixture = createFixture();
  const player = {
    id: 16,
    name: "De\u200Bmo",
    auth: ADMIN_AUTHS[0],
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  assert.equal(fixture.system.handlePlayerJoin(player), false);
  assert.deepEqual(fixture.adminChanges, []);
  assert.equal(fixture.kicks.length, 1);
  fixture.system.finalize();
});

test("oyuncu girişinde login=false oturumu oluşturur ve spectator yapar", () => {
  const fixture = createFixture();
  const player = {
    id: 7,
    name: "Demo",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 1 },
  };
  fixture.players.set(player.id, player);

  assert.equal(fixture.system.handlePlayerJoin(player), true);

  const session = fixture.system.sessions.get(player.id);
  assert.equal(session.login, false);
  assert.equal(session.auth, "hax-auth");
  assert.equal(session.conn, "127.0.0.1");
  assert.deepEqual(fixture.teamChanges, [{ id: 7, teamId: 0 }]);
  fixture.system.finalize();
});

for (const name of ['[Demo]-⚽', 'Demo👨‍👩‍👧‍👦', 'Demo./#[]$%']) {
  test(`emoji/symbol nicknames enter the account flow unchanged: ${name}`, async t => {
    const calls = [];
    const fixture = createFixture({ accountRepository: {
      async tryAutoLogin() { return { status: 'unregistered' }; },
      async accountExists() { return false; },
      async authenticateOrRegister(request) {
        calls.push(request);
        return { uid: 'emoji-user', displayName: request.displayName,
          normalizedName: request.nameKey, created: true };
      },
    } });
    t.after(() => fixture.system.finalize());
    const player = { id: 8, name, auth: 'hax-auth', conn: 'local', flag: 'tr', team: 0 };
    fixture.players.set(player.id, player);
    assert.equal(fixture.system.handlePlayerJoin(player), true);
    await new Promise(resolve => setImmediate(resolve));
    fixture.system.handleOperationReceived(OperationType.SendChat, { byId: 8, text: '!kayıt Deneme123' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls[0].displayName, name);
    assert.equal(calls[0].nameKey, name.toLocaleLowerCase('tr-TR'));
    assert.equal(fixture.system.sessions.get(8).login, true);
    assert.deepEqual(fixture.kicks, []);
  });
}

for (const [flag, reason] of [['tr', 'Nick en az 2 görünür karakter içermeli.'],
  ['gb', 'Nickname must contain at least 2 visible characters.']]) {
  test(`one-character nicknames receive the explicit length warning (${flag})`, t => {
    const fixture = createFixture(); t.after(() => fixture.system.finalize());
    assert.equal(fixture.system.handlePlayerJoin({ id: 8, name: 'o', flag,
      auth: 'hax-auth', conn: 'local', team: 0 }), false);
    assert.equal(fixture.kicks[0].reason, reason);
    assert.equal(fixture.kicks[0].ban, false);
  });
}

test("görünmez karakterli nicki doğrudan kickler", () => {
  const fixture = createFixture();
  const player = {
    id: 8,
    name: "De\u200Bmo",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };

  assert.equal(fixture.system.handlePlayerJoin(player), false);
  assert.equal(fixture.kicks.length, 1);
  assert.match(fixture.kicks[0].reason, /görünmez/iu);
  assert.equal(fixture.system.sessions.get(player.id), null);
});

test("!kayıt komutunu gizler, hesabı kaydeder ve session login=true yapar", async () => {
  const fixture = createFixture();
  const player = {
    id: 9,
    name: "Örnek",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);
  fixture.system.handlePlayerJoin(player);

  const accepted = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: player.id, text: "!kayıt gucluSifre123" },
  );

  assert.equal(accepted, false);
  await new Promise((resolve) => setImmediate(resolve));

  const session = fixture.system.sessions.get(player.id);
  assert.equal(session.login, true);
  assert.equal(session.uid, "firebase-uid-1");
  assert.ok(fixture.announcements.some(a => a.message === '✔ Aramıza hoş geldin, @Örnek'));
  assert.match(fixture.announcements.at(-1).message, /^▸ Seviye 0/u);
  fixture.system.finalize();
});

test("gercek oda nesnesi genisletilemese bile join, bildirim ve kayit calisir", async () => {
  const fixture = createFixture();
  delete fixture.room.playerList;
  Object.preventExtensions(fixture.room);
  const player = {
    id: 18,
    name: "Demo",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  assert.equal(fixture.system.handlePlayerJoin(player), true);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.match(fixture.announcements[0].message, /!kayıt.*!giriş/iu);

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: player.id,
    text: "!kayıt Deneme123",
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.system.sessions.get(player.id)?.login, true);
  fixture.system.finalize();
});

test("unregistered players stay spectators and receive private reminders until authenticated", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = createFixture({ config: { registrationReminderMs: 10 }, registrationTimeoutMs: 20 });
  t.after(() => fixture.system.finalize());
  const player = {
    id: 10,
    name: "Bekleyen",
    auth: "hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);
  fixture.system.handlePlayerJoin(player);

  await new Promise(resolve => setImmediate(resolve));
  for (let index = 0; index < 3; index++) t.mock.timers.tick(10);

  assert.equal(fixture.kicks.length, 0);
  assert.equal(fixture.system.sessions.get(player.id).registrationDeadlineAt, null);
  const reminders = fixture.announcements.filter(a => /oynamak için !kayıt/u.test(a.message));
  assert.ok(reminders.length >= 2);
  assert.ok(reminders.every(a => a.id === player.id));
  fixture.system.handlePlayerTeamChange(player.id, 1);
  assert.deepEqual(fixture.teamChanges.at(-1), { id: player.id, teamId: 0 });
  fixture.system.handleOperationReceived(OperationType.SendChat, { byId: player.id, text: '!kayıt Deneme123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.system.sessions.get(player.id).login, true);
  const count = fixture.announcements.filter(a => /oynamak için !kayıt/u.test(a.message)).length;
  t.mock.timers.tick(25);
  assert.equal(fixture.announcements.filter(a => /oynamak için !kayıt/u.test(a.message)).length, count);
  fixture.system.finalize();
});

test("kayıtlı nick ve aynı auth ile otomatik giriş yapar", async () => {
  const accountRepository = {
    async tryAutoLogin() {
      return {
        status: "authenticated",
        account: {
          uid: "firebase-uid-auto",
          displayName: "Demo",
          normalizedName: "demo",
        },
      };
    },
    async authenticateOrRegister() {
      throw new Error("Parolalı giriş çağrılmamalı.");
    },
  };
  const fixture = createFixture({ accountRepository });
  const player = {
    id: 11,
    name: "Demo",
    auth: "ayni-hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  fixture.system.handlePlayerJoin(player);
  await new Promise((resolve) => setTimeout(resolve, 120));

  const session = fixture.system.sessions.get(player.id);
  assert.equal(session.login, true);
  assert.equal(session.uid, "firebase-uid-auto");
  assert.equal(fixture.announcements.length, 2);
  assert.equal(fixture.announcements[0].message, "✔ Tekrar hoş geldin, @Demo");
  assert.equal(fixture.announcements[0].color, 0x3498db);
  assert.equal(fixture.announcements[1].message,
    `▸ Seviye 0  ${'▱'.repeat(20)}  %0  (0/1000 DP)`);
  fixture.system.finalize();
});

test("nick kayıtlı ama auth farklıysa şifre ister", async () => {
  const accountRepository = {
    async tryAutoLogin() {
      return { status: "password_required" };
    },
    async authenticateOrRegister() {
      throw new Error("Bu testte parolalı giriş yapılmamalı.");
    },
  };
  const fixture = createFixture({ accountRepository });
  const player = {
    id: 12,
    name: "Demo",
    auth: "farkli-hax-auth",
    conn: "127.0.0.1",
    flag: "TR",
    team: { id: 0 },
  };
  fixture.players.set(player.id, player);

  fixture.system.handlePlayerJoin(player);
  await new Promise((resolve) => setTimeout(resolve, 120));

  assert.equal(fixture.system.sessions.get(player.id).login, false);
  assert.deepEqual(fixture.announcements.map(a => a.message), [
    '▲ @Demo, 30 sn içinde giriş yapmalısın.',
    '▸ Giriş için !giriş [şifre] yaz. Örnek: !giriş abc1905',
    '✖ Bu nick daha önce kaydedilmiş · başka bir nick seç ya da giriş yap.',
  ]);
  fixture.system.finalize();
});


test('authenticated connections never schedule periodic account checks while playing', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let joins = 0, checks = 0;
  const f = createFixture({ accountRepository: {
    async tryAutoLogin() { joins++; return { status: 'authenticated', account: {
      uid: 'stable-uid', displayName: 'Demo', language: 'en' } }; },
    async verifySession() { checks++; throw Object.assign(new Error('offline'), { code: 'request_timeout' }); },
  } });
  t.after(() => f.system.finalize());
  const player = { id: 1, name: 'Demo', auth: 'auth', conn: 'conn', team: 0 };
  f.players.set(1, player); f.system.handlePlayerJoin(player);
  await new Promise(resolve => setImmediate(resolve));
  const session = f.system.sessions.get(1), moves = f.teamChanges.length;
  assert.equal(session.login, true); assert.equal(joins, 1);
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 0); assert.equal(joins, 1);
  assert.equal(session.login, true); assert.equal(f.kicks.length, 0);
  assert.equal(f.teamChanges.length, moves);
});

test('each new room connection still goes through account verification at entry', async t => {
  let joins = 0;
  const f = createFixture({ accountRepository: { async tryAutoLogin() {
    joins++;
    return joins === 1 ? { status: 'authenticated', account: { uid: 'stable-uid', displayName: 'Demo' } }
      : { status: 'password_required' };
  } } });
  t.after(() => f.system.finalize());
  const old = { id: 1, name: 'Demo', auth: 'old-auth', conn: 'conn', team: 0 };
  f.players.set(1, old); f.system.handlePlayerJoin(old);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.system.sessions.get(1).login, true);
  f.system.handlePlayerLeave(old); f.players.delete(1);
  const next = { ...old, id: 2, auth: 'new-auth' };
  f.players.set(2, next); f.system.handlePlayerJoin(next);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(joins, 2); assert.equal(f.system.sessions.get(2).login, false);
  assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 2, text: 'chat' }), false);
});
