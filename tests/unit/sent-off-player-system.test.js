const test = require('node:test');
const assert = require('node:assert/strict');
const { createSentOffPlayerSystem } = require('../../src/football/players/sent-off-player.system');

function fixture() {
  const calls = [], timers = new Map();
  let sequence = 0;
  const players = [1, 2].map(id => ({ id, team: id, auth: `auth-${id}`,
    disc: { pos: { x: 0, y: 0 }, speed: { x: 2, y: 1 }, gravity: { x: 0.1, y: 0 }, invMass: 0.5 } }));
  const room = { players, getPlayer: id => players.find(p => p.id === id),
    fakeSendPlayerInput: (...args) => calls.push(['input', ...args]),
    setPlayerDiscProperties(id, values) {
      calls.push(['disc', id, values]);
      const disc = this.getPlayer(id).disc;
      disc.pos = { x: values.x, y: values.y };
      disc.speed = { x: values.xspeed, y: values.yspeed };
      disc.gravity = { x: values.xgravity, y: values.ygravity };
    },
    kickPlayer: (...args) => calls.push(['kick', ...args]) };
  const system = createSentOffPlayerSystem({ getRoom: () => room, OperationType: { SendInput: 1 },
    scheduleTimeout(callback, ms) { timers.set(++sequence, { callback, ms }); return sequence; },
    cancelTimeout(id) { timers.delete(id); } });
  return { system, room, calls, players, timers,
    expire() { for (const [id, { callback }] of [...timers]) { timers.delete(id); callback(); } } };
}

test('both teams go to their own bench before the kick, without changing mass', () => {
  const f = fixture();
  for (const id of [1, 2]) {
    f.system.start(id, id);
    assert.deepEqual(f.players[id - 1].disc.pos, { x: id === 1 ? -700 : 700, y: 975 });
    assert.equal(f.players[id - 1].disc.invMass, 0.5);
    assert.ok(f.system.isLocked(id));
  }
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 0);
  assert.deepEqual(f.calls.filter(c => c[0] === 'input'), [['input', 0, 1], ['input', 0, 2]]);
  assert.ok([...f.timers.values()].every(timer => timer.ms === 2000));
  f.expire();
  assert.deepEqual(f.calls.filter(c => c[0] === 'kick').map(c => c[1]), [1, 2]);
});

test('direction and kick inputs are neutralized, but chat and departure are not blocked', () => {
  const f = fixture();
  f.system.start(1, 1);
  const input = { byId: 1, input: 31 };
  assert.equal(f.system.handleOperationReceived(1, input), true);
  assert.equal(input.input, 0);
  const otherPlayer = { byId: 2, input: 31 };
  f.system.handleOperationReceived(1, otherPlayer);
  assert.equal(otherPlayer.input, 31);
  const chat = { byId: 1, text: 'hello' };
  assert.equal(f.system.handleOperationReceived(2, chat), true);
  assert.deepEqual(chat, { byId: 1, text: 'hello' });
  f.system.forget(1);
  f.players.shift();
  f.expire();
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 0);
  assert.equal(f.system.isLocked(1), false);
});

test('external disc writes and held movement cannot move a sent-off player back onto the pitch', () => {
  const f = fixture();
  f.system.start(1, 1);
  f.players[0].disc.pos.x = 100;
  f.players[0].disc.speed.y = 3;
  f.system.syncPlayers();
  assert.deepEqual(f.players[0].disc.pos, { x: -700, y: 975 });
  assert.deepEqual(f.players[0].disc.speed, { x: 0, y: 0 });
  const writes = f.calls.length;
  f.system.syncPlayers();
  assert.equal(f.calls.length, writes);
  f.system.finalize();
  assert.equal(f.timers.size, 0);
});

test('match-end flush removes pending red cards immediately and only once', () => {
  const f = fixture(); f.system.start(1, 1);
  f.system.expelAll(); f.system.expelAll(); f.expire();
  assert.equal(f.timers.size, 0);
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 1);
  assert.equal(f.system.isLocked(1), true, 'keep excluded until the native leave arrives');
});

test('a card first shown at match end needs no bench teleport or timer', () => {
  const f = fixture(); f.system.start(1, 1, 2, { display: false });
  assert.equal(f.calls.filter(c => c[0] === 'disc').length, 0);
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 0, 'allow ban persistence before leaving');
  assert.equal(f.timers.size, 0);
  f.system.expelAll();
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 1);
});

test('a stale exit timer cannot kick a replacement player object', () => {
  const f = fixture();
  f.system.start(1, 1);
  f.players[0] = { ...f.players[0], auth: 'different' };
  f.expire();
  assert.equal(f.calls.filter(c => c[0] === 'kick').length, 0);
});
