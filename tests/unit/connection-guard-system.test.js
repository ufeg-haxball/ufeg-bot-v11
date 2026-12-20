const test = require('node:test');
const assert = require('node:assert/strict');
const { createConnectionGuardSystem } = require('../../src/room/players/connection-guard.system');
const { t } = require('../../src/i18n');

function fixture(overrides = {}) {
  const old = { id: 1, auth: 'first-auth', conn: 'same-ip', flag: 'tr', team: 0 };
  const incoming = { id: 2, auth: 'second-auth', conn: 'same-ip', flag: 'tr' };
  const kicks = [], room = { players: [old, incoming], kickPlayer: (...args) => kicks.push(args) };
  const guard = createConnectionGuardSystem({ getRoom: () => room, ...overrides });
  return { old, incoming, room, kicks, guard };
}

for (const [flag, language] of [['tr', 'tr'], ['gb', 'en']]) {
  test(`different auth on the same IP kicks only the new arrival without a ban (${language})`, () => {
    const f = fixture(), original = { ...f.old };
    f.incoming.flag = flag;
    assert.equal(f.guard.handlePlayerJoin(f.incoming), false);
    assert.deepEqual(f.kicks, [[2, t(language, 'access.ipOccupied'), false]]);
    assert.deepEqual(f.old, original);
    assert.ok(f.kicks[0][1].length <= 100);
    assert.equal(f.kicks[0][1].includes('same-ip'), false);
  });
}

test('same-auth reconnect and a different-IP arrival pass through to normal account verification', () => {
  const f = fixture();
  f.incoming.auth = f.old.auth;
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
  f.incoming.conn = 'different-ip';
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
  f.incoming.auth = 'other-auth';
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
  assert.deepEqual(f.kicks, []);
});

test('spectators, pending logins and AFK players occupy their IP regardless of team or flags', () => {
  for (const team of [0, 1, 2]) {
    const f = fixture();
    Object.assign(f.old, { team, login: false, afk: true });
    Object.assign(f.incoming, { nativeHint: true, isAdmin: true });
    assert.equal(f.guard.handlePlayerJoin(f.incoming), false);
  }
});

test('only server-owned internal bots are exempt, for both new and existing players', () => {
  const ids = new Set([1]);
  const f = fixture({ isInternalPlayer: player => ids.has(player.id) });
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
  ids.clear(); ids.add(2);
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
  ids.clear();
  assert.equal(f.guard.handlePlayerJoin(f.incoming), false);
});

test('missing credentials remain the existing account validator responsibility', () => {
  for (const field of ['auth', 'conn']) {
    const f = fixture();
    f.incoming[field] = null;
    assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
    assert.deepEqual(f.kicks, []);
  }
});

test('leaving releases the IP immediately, with no retained block or timer', () => {
  const f = fixture();
  assert.equal(f.guard.handlePlayerJoin(f.incoming), false);
  f.room.players = [f.incoming];
  assert.equal(f.guard.handlePlayerJoin(f.incoming), true);
});

test('native identity resolver and getPlayerList fallback use the actual connection', () => {
  const f = fixture({ getIdentity: player => ({ auth: player.sourceAuth, conn: player.sourceConn }) });
  for (const p of f.room.players) Object.assign(p, { sourceAuth: p.auth, sourceConn: p.conn,
    auth: `random-${p.id}`, conn: `random-${p.id}` });
  const peers = f.room.players;
  delete f.room.players;
  f.room.getPlayerList = () => peers;
  assert.equal(f.guard.handlePlayerJoin(f.incoming), false);
});
