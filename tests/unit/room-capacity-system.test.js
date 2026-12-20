const test = require('node:test');
const assert = require('node:assert/strict');
const { createRoomCapacitySystem } = require('../../src/room/players/room-capacity.system');
const { ADMIN_AUTHS } = require('../../config/room/admins.config');

function fixture(count = 0, config = {}) {
  let time = 0;
  const timers = [], kicks = [];
  const room = { players: Array.from({ length: count }, (_, i) => ({ id: i + 1 })),
    getPlayer(id) { return this.players.find(p => p.id === id); },
    kickPlayer(...args) { kicks.push(args); } };
  const system = createRoomCapacitySystem({ getRoom: () => room, publicLimit: 21, adminReservedSlots: 3,
    premiumDiscordUrl: 'https://example.com/vip',
    now: () => time, scheduleTimeout(callback) { timers.push(callback); return { unref() {} }; }, ...config });
  return { room, system, timers, kicks, advance(ms) { time += ms; } };
}

for (const deferPremium of [false, true]) {
  test(`reservation toggle opens reserved slots to everyone but retains the hard limit (deferred=${deferPremium})`, () => {
    const f = fixture(23, { premiumReservedSlots: 3, deferPremium });
    assert.equal(f.system.getState().reservedSlotsEnabled, true);
    assert.equal(f.system.reserve(24, 'ordinary'), false);
    assert.equal(f.system.toggleReservedSlots(), false);
    assert.equal(f.system.reserve(24, 'ordinary'), true);
    const player = { id: 24, auth: 'ordinary', flag: 'tr' }; f.room.players.push(player);
    assert.equal(f.system.handlePlayerJoin(player), true);
    assert.equal(f.system.admit(player, player.auth, false), true);
    assert.equal(f.system.reserve(25, 'another-ordinary'), false);
    assert.equal(f.system.toggleReservedSlots(), true);
    assert.equal(f.system.handlePlayerJoin(player), true, 'already admitted players are not expelled');
    assert.deepEqual(f.kicks, []);
  });

  test(`turning protection back on rechecks in-flight reservations (deferred=${deferPremium})`, () => {
    const f = fixture(23, { premiumReservedSlots: 3, deferPremium });
    f.system.setReservedSlotsEnabled(false);
    assert.equal(f.system.reserve(24, 'ordinary'), true);
    f.system.setReservedSlotsEnabled(true);
    const player = { id: 24, auth: 'ordinary', flag: 'tr' }; f.room.players.push(player);
    assert.equal(f.system.admit(player, player.auth, false), false);
    f.timers[0]();
    assert.equal(f.kicks[0][0], 24);
  });
}

test('the final public slot accepts ordinary users; overflow requires configured auth, not an admin flag or nickname', () => {
  const f = fixture(20);
  assert.equal(f.system.reserve(21, 'ordinary'), true);
  assert.equal(f.system.reserve(22, 'ordinary'), false);
  assert.equal(f.system.reserve(22, null), false);
  assert.equal(f.system.reserve(22, ADMIN_AUTHS[0]), true);
  assert.equal(f.system.reserve(23, ADMIN_AUTHS[0]), true);
  assert.equal(f.system.reserve(24, ADMIN_AUTHS[0]), true);
  assert.equal(f.system.reserve(25, ADMIN_AUTHS[0]), false);
  const denied = { id: 26, name: 'Admin', isAdmin: true, auth: 'ordinary', flag: 'tr' };
  f.room.players.push(denied);
  assert.equal(f.system.handlePlayerJoin(denied), false);
  f.timers[0]();
  assert.equal(f.kicks[0][0], 26);
  assert.match(f.kicks[0][1], /Oda dolu/u);
  assert.equal(f.kicks[0][2], false);
});

test('simultaneous reservations cannot overbook and a valid earlier public admission survives later admin joins', () => {
  const f = fixture(20);
  assert.equal(f.system.reserve(21, 'ordinary'), true);
  assert.equal(f.system.reserve(22, ADMIN_AUTHS[0]), true);
  const admin = { id: 22, auth: ADMIN_AUTHS[0] };
  f.room.players.push(admin);
  assert.equal(f.system.handlePlayerJoin(admin), true);
  const ordinary = { id: 21, auth: 'ordinary' };
  f.room.players.push(ordinary);
  assert.equal(f.system.handlePlayerJoin(ordinary), true);
  assert.equal(f.system.reserve(23, 'ordinary'), false);
  assert.equal(f.system.reserve(23, ADMIN_AUTHS[0]), true);
  assert.equal(f.system.reserve(24, ADMIN_AUTHS[0]), true);
  assert.equal(f.system.reserve(25, ADMIN_AUTHS[0]), false);
});

test('expired or disconnected reservations release slots without bypassing the final join check', () => {
  const f = fixture(20);
  assert.equal(f.system.reserve(21, 'ordinary'), true);
  assert.equal(f.system.reserve(22, 'ordinary'), false);
  f.advance(30000);
  assert.equal(f.system.reserve(22, 'ordinary'), true);
  f.system.forget(22);
  assert.equal(f.system.reserve(23, 'ordinary'), true);
  f.room.players.push({ id: 23, auth: 'ordinary' });
  f.system.handlePlayerJoin(f.room.getPlayer(23));
  const late = { id: 21, auth: 'ordinary' };
  f.room.players.push(late);
  assert.equal(f.system.handlePlayerJoin(late), false);
});

test('the final check rejects a 25th player even with configured admin auth', () => {
  const f = fixture(24);
  const player = { id: 25, auth: ADMIN_AUTHS[0], flag: 'en' };
  f.room.players.push(player);
  assert.equal(f.system.handlePlayerJoin(player), false);
  f.timers[0]();
  assert.deepEqual(f.kicks, [[25, 'The room is full.', false]]);
});

test('delayed rejection cannot kick a replacement player or execute after room finalization', () => {
  const f = fixture(21);
  const player = { id: 22, auth: 'ordinary' };
  f.room.players.push(player);
  assert.equal(f.system.handlePlayerJoin(player), false);
  f.room.players[f.room.players.indexOf(player)] = { ...player };
  f.timers[0]();
  assert.equal(f.kicks.length, 0);
  const next = { id: 23, auth: 'ordinary' };
  f.room.players.push(next);
  f.system.handlePlayerJoin(next);
  f.system.finalize(); f.timers[1]();
  assert.equal(f.kicks.length, 0);
  assert.equal(f.system.reserve(24, ADMIN_AUTHS[0]), false);
});

test('no reserved slots enforce the ordinary advertised limit', () => {
  const f = fixture(21, { adminReservedSlots: 0 });
  assert.equal(f.system.reserve(22, ADMIN_AUTHS[0]), false);
});

test('eighteen public slots remain available, the last three require premium, and overflow requires admin', () => {
  const f = fixture(17, { premiumReservedSlots: 3, isPremiumAuth: auth => auth === 'premium-auth' });
  assert.equal(f.system.reserve(18, 'ordinary'), true);
  const publicPlayer = { id: 18, auth: 'ordinary' };
  f.room.players.push(publicPlayer);
  assert.equal(f.system.handlePlayerJoin(publicPlayer), true);

  assert.equal(f.system.reserve(19, 'ordinary'), true, 'must join to receive the premium kick reason');
  const denied = { id: 19, auth: 'ordinary', flag: 'tr' };
  f.room.players.push(denied);
  assert.equal(f.system.handlePlayerJoin(denied), false);
  f.timers[0]();
  assert.equal(f.kicks[0][1], 'Son 3 yer Premium üyelere ayrıldı. Premium için: https://example.com/vip');
  assert.ok(f.kicks[0][1].endsWith('https://example.com/vip'));
  assert.ok(f.kicks[0][1].length <= 100);
  assert.equal(f.kicks[0][2], false);
  f.room.players = f.room.players.filter(p => p !== denied);
  for (const id of [20, 21, 22]) {
    assert.equal(f.system.reserve(id, 'premium-auth'), true);
    const p = { id, auth: 'premium-auth' };
    f.room.players.push(p);
    assert.equal(f.system.handlePlayerJoin(p), true);
  }
  assert.equal(f.room.players.length, 21);
  assert.equal(f.system.reserve(23, 'premium-auth'), false);
  for (const id of [24, 25, 26]) {
    assert.equal(f.system.reserve(id, ADMIN_AUTHS[0]), true);
    const p = { id, auth: ADMIN_AUTHS[0] };
    f.room.players.push(p);
    assert.equal(f.system.handlePlayerJoin(p), true);
  }
  assert.equal(f.room.players.length, 24);
  assert.equal(f.system.reserve(27, ADMIN_AUTHS[0]), false);
});

for (const flag of ['tr', 'en']) test(`premium rejection sends full private text and a complete invite in the short ${flag} kick`, () => {
  const f = fixture(18, { premiumReservedSlots: 3 });
  const messages = [];
  f.room.sendAnnouncement = (...args) => messages.push(args);
  f.system.reserve(19, 'ordinary');
  const p = { id: 19, name: 'Premium', auth: 'ordinary', isAdmin: true, flag };
  f.room.players.push(p);
  assert.equal(f.system.handlePlayerJoin(p), false);
  f.timers[0]();
  assert.equal(messages.length, 1);
  assert.equal(messages[0][1], 19);
  assert.ok(messages[0][0].includes('https://example.com/vip'));
  assert.ok(f.kicks[0][1].length <= 100);
  assert.ok(f.kicks[0][1].includes('https://example.com/vip'));
});
