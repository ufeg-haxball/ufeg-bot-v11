const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminBanSystem, ADMIN_BAN_DURATION_MS } = require('../../src/room/players/admin-ban.system');
const { createTimedBanSystem } = require('../../src/room/players/timed-ban.system');
const { createCommandSystem } = require('../../src/commands');
const OperationType = { SendChat: 4, KickBanPlayer: 6 };
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { registered = true, admin = true } = {}) {
  let time = 1_000_000;
  const records = [], cleared = [], kicks = [], native = new Map(), timers = new Set();
  let nextBanId = 1;
  const players = [{ id: 1, name: 'Admin', isAdmin: admin, auth: 'admin-auth' },
    { id: 2, name: '[2] Target', auth: 'target-auth' }];
  const sessions = new Map([[1, { uid: 'admin-uid', auth: 'admin-auth', name: 'Admin', login: true, language: 'tr' }],
    [2, { uid: registered ? 'target-uid' : null, auth: 'target-auth', name: 'Target', language: 'en' }]]);
  const room = { players, getPlayer: id => players.find(p => p.id === id), sendAnnouncement() {},
    addAuthBan(auth) { const id = nextBanId++; native.set(id, auth); return [id]; },
    removeBan(id) { native.delete(id); },
    kickPlayer: (...args) => kicks.push(args) };
  const bans = createTimedBanSystem({ getRoom: () => room, getSession: id => sessions.get(id),
    now: () => time, getRepository: () => ({
      async listTimedBans() { return []; }, async saveTimedBan(record) { records.push(record); },
      async clearTimedBan(record) { cleared.push(record); return true; },
    }), scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.add(timer); return timer; },
    cancelTimeout: timer => timers.delete(timer) });
  const adminBans = createAdminBanSystem({ getRoom: () => room, getSession: id => sessions.get(id),
    getTimedBans: () => bans, now: () => time, OperationType });
  t.after(() => bans.finalize());
  return { room, sessions, records, cleared, kicks, native, timers, bans, adminBans,
    setTime(value) { time = value; } };
}

test('admin command uses the shared one-hour ban service, not a permanent native kick ban', async t => {
  const f = fixture(t);
  const commands = createCommandSystem({ getRoom: () => f.room, sessions: f.sessions,
    OperationType, accountRepository: {}, adminBans: f.adminBans, timedBans: f.bans, commandCooldownMs: 0 });
  t.after(() => commands.finalize());
  assert.equal(commands.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!ban 2 Spam' }), false);
  await settle();
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].banTime - f.records[0].createdAt, ADMIN_BAN_DURATION_MS);
  assert.equal(f.records[0].explainBan, 'Spam');
  assert.equal(f.records[0].name, 'Target');
  assert.deepEqual(f.kicks[0], [2, 'Spam', false]);
  assert.equal(f.native.size, 1);
});

for (const registered of [true, false]) test(`menu ban expires after one hour (registered: ${registered})`, async t => {
  const f = fixture(t, { registered });
  assert.equal(f.adminBans.handleOperationReceived(OperationType.KickBanPlayer,
    { byId: 1, id: 2, ban: true, reason: '' }), false);
  await settle();
  const ban = (await f.bans.listActiveBans()).entries[0];
  assert.equal(ban.uid, registered ? 'target-uid' : null);
  assert.equal(ban.banTime, 4_600_000);
  assert.match(f.kicks[0][1], /1 hour/);
  assert.equal(f.kicks[0][2], false);
  const expiry = [...f.timers].find(timer => timer.delay === ADMIN_BAN_DURATION_MS);
  assert.ok(expiry);
  f.setTime(ban.banTime); expiry.callback(); await settle();
  assert.equal(f.native.size, 0);
  assert.equal((await f.bans.listActiveBans()).entries.length, 0);
  assert.equal(f.cleared.length, 1);
});

test('ordinary kick and player departure pass through; a non-admin cannot promote a packet into a host ban', async t => {
  const f = fixture(t, { admin: false });
  assert.equal(f.adminBans.handleOperationReceived(OperationType.KickBanPlayer,
    { byId: 1, id: 2, ban: false, reason: 'Kick' }), true);
  assert.equal(f.adminBans.handleOperationReceived(OperationType.KickBanPlayer,
    { byId: 2, id: 2, ban: true, reason: null }), true);
  assert.equal(f.adminBans.handleOperationReceived(OperationType.KickBanPlayer,
    { byId: 1, id: 2, ban: true, reason: 'Fake' }), false);
  await settle();
  assert.equal(f.records.length, 0); assert.equal(f.kicks.length, 0);
});

test('duplicate pending bans do not create additional native entries or reset the deadline', async t => {
  const f = fixture(t);
  const first = f.adminBans.banPlayer(2);
  f.setTime(1_001_000);
  const second = f.adminBans.banPlayer(2);
  await Promise.all([first, second]);
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].banTime, 4_600_000);
  assert.equal(f.native.size, 1);
});

test('the room intercepts a menu ban before normal access/command dispatch', async t => {
  const API = require('node-haxball')();
  const FootballRoomConfig = require('../../src/room/football-room.config');
  const f = fixture(t);
  const saved = [];
  const config = new FootballRoomConfig(API, {
    enableBanReports: false,
    accountRepository: { async listTimedBans() { return []; }, async saveTimedBan(r) { saved.push(r); } },
    enableMatchResults: false, enableMatchFlow: false,
    enableMatchData: false, enableBallCurve: false, enableSlide: false,
  });
  config.room = f.room;
  t.after(() => config.finalize());
  config.playerSessions.sessions = f.sessions;
  assert.equal(config.onOperationReceived(API.OperationType.KickBanPlayer,
    { byId: 1, id: 2, ban: true, reason: 'Menu' }), false);
  await settle();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].banTime - saved[0].createdAt, ADMIN_BAN_DURATION_MS);
  assert.deepEqual(f.kicks[0], [2, 'Menu', false]);
});
