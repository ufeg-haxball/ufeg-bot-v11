const test = require('node:test');
const assert = require('node:assert/strict');
const { createAfkSystem } = require('../../src/room/players/afk.system');

for (const expiry of ['lookup', 'timer']) test(`AFK reconnect deadline survives departure and expires by ${expiry}`, () => {
  let clock = 60000, next = 0;
  const timers = new Map();
  const player = { id: 1, team: 0, auth: 'same-auth' };
  const session = { joinedAt: 0, language: 'tr', auth: player.auth };
  const sessions = new Map([[1, session]]);
  const system = createAfkSystem({ getRoom: () => ({ players: [player] }), sessions,
    now: () => clock, scheduleTimeout(fn, ms) { timers.set(++next, { fn, ms }); return next; },
    cancelTimeout(id) { timers.delete(id); } });
  try {
    assert.equal(system.toggle(player, session).success, true);
    assert.equal(system.getReconnectBlockUntil(player.auth), 120000);
    assert.equal(system.getReconnectBlockUntil('different-auth'), 0);
    system.forget(1); sessions.delete(1);
    assert.equal(timers.size, 1, 'departure clears AFK kick timer but preserves the short reconnect deadline');
    clock = 119999;
    for (let i = 0; i < 5; i++) assert.equal(system.getReconnectBlockUntil(player.auth), 120000);
    clock = 120000;
    if (expiry === 'timer') [...timers.values()][0].fn();
    assert.equal(system.getReconnectBlockUntil(player.auth), 0, 'exactly 60 seconds is allowed');
    assert.equal(timers.size, 0);
    session.joinedAt = 0; session.afk = false; sessions.set(1, session);
    assert.equal(system.toggle(player, session).success, true);
    assert.equal(timers.size, 2);
    system.finalize();
    assert.equal(timers.size, 0);
    assert.equal(system.getReconnectBlockUntil(player.auth), 0);
  } finally { system.finalize(); }
});

for (const phase of ['match', 'shootout', 'penalty']) for (const language of ['tr', 'en']) {
  test(`${phase} AFK warning mentions the player's account name in ${language}`, () => {
    const player = { id: 12, name: '[12] Demo', team: phase === 'match' ? 1 : 0 };
    const session = { name: 'Demo', joinedAt: 0, language, afk: false };
    const system = createAfkSystem({ getRoom: () => ({ players: [player] }),
      sessions: new Map([[12, session]]), getCurrentMapType: () => phase,
      isMatchParticipant: () => true, now: () => 60001 });
    try {
      assert.deepEqual(system.toggle(player, session), { success: false, message: language === 'tr'
        ? '✖ @Demo, maç içinde AFK olunmaz.' : '✖ @Demo, no going AFK during a match.' });
      assert.equal(session.afk, false);
    } finally { system.finalize(); }
  });
}

for (const phase of ['match', 'shootout', 'penalty']) {
  test(`AFK rejects logical ${phase} participants temporarily placed in spectators`, () => {
    const players = [{ id: 1, team: { id: 0 } }, { id: 2, team: 0 }];
    const sessions = new Map(players.map(p => [p.id, { joinedAt: 0, language: 'en', afk: false }]));
    const timers = [], changes = [];
    const system = createAfkSystem({ getRoom: () => ({ players, setPlayerTeam: (...args) => changes.push(args) }),
      sessions, getCurrentMapType: () => phase, isMatchParticipant: id => id === 1,
      now: () => 60001, scheduleTimeout(fn) { timers.push(fn); return 1; }, cancelTimeout() {} });
    try {
      assert.equal(system.toggle(players[0], sessions.get(1)).success, false);
      assert.equal(sessions.get(1).afk, false);
      assert.equal(timers.length, 0);
      assert.deepEqual(changes, []);
      assert.equal(system.toggle(players[1], sessions.get(2)).success, true,
        'an actual spectator may still go AFK');
    } finally { system.finalize(); }
  });
}

test('AFK enforces join, capacity, minimum stay, cooldown, phases and expiry', () => {
  let clock = 0, phase = 'warmup', roster = 0;
  const players = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, team: 0 }));
  const sessions = new Map(players.map(p => [p.id, { joinedAt: 0, language: 'tr', afk: false }]));
  const timers = new Map(), kicks = [];
  const room = { players, setPlayerTeam(id, team) { players[id - 1].team = team; }, kickPlayer: (...a) => kicks.push(a) };
  const s = createAfkSystem({ getRoom: () => room, sessions, getCurrentMapType: () => phase, now: () => clock,
    onRosterChange: () => roster++, scheduleTimeout(fn) { const id = Symbol(); timers.set(id, fn); return id; },
    cancelTimeout(id) { timers.delete(id); } });
  const toggle = id => s.toggle(players[id - 1], sessions.get(id));
  assert.equal(toggle(1).success, false);
  clock = 60000;
  for (const id of [1, 2, 3]) assert.equal(toggle(id).success, true);
  assert.equal(toggle(4).success, false);
  assert.equal(toggle(1).success, false);
  clock += 60000;
  assert.equal(toggle(1).success, true);
  assert.equal(toggle(1).success, false);
  clock += 60000; phase = 'match'; players[0].team = 1;
  assert.equal(toggle(1).success, false);
  players[0].team = 0;
  assert.equal(toggle(1).success, true);
  for (const callback of [...timers.values()]) callback();
  assert.equal(kicks.length, 3);
  assert.ok(kicks.every(k => k[2] === false));
  assert.equal(roster, 5);
  s.finalize();
});
