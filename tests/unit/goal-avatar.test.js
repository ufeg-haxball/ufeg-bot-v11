const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerAvatarSystem } = require('../../src/football/players/player-avatar.system');
const { createGoalAvatarSystem } = require('../../src/football/players/goal-avatar.system');

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const players = [{ id: 1, avatar: 'A', team: 1 }, { id: 2, avatar: 'B', team: 1 }];
  const writes = [];
  let map = 'match';
  const room = { players, gameState: { state: 2 }, stadium: {},
    getPlayer: id => players.find(p => p.id === id),
    setPlayerAvatar(id, value) { this.getPlayer(id).headlessAvatar = value; writes.push([id, value]); },
  };
  const avatars = createPlayerAvatarSystem({ getRoom: () => room });
  avatars.syncJerseys([{ playerId: 1, slotKey: 'st' }, { playerId: 2, slotKey: 'ml' }]);
  avatars.setCustomAvatar(1, 'X');
  const system = createGoalAvatarSystem({ getRoom: () => room, getCurrentMapType: () => map, avatars });
  t.after(() => system.resetAll());
  return { room, players, writes, avatars, system, setMap: value => { map = value; } };
}

test('scorer and assister blink together every 500ms, preserving custom avatars and jersey numbers', t => {
  const f = fixture(t);
  f.system.handleGoal({ scorerId: 1, assistId: 2 });
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['\u26bd', '\ud83c\udd70']);
  t.mock.timers.tick(499);
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['\u26bd', '\ud83c\udd70']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['X', '7']);
  f.avatars.setCustomAvatar(1, 'Y');
  t.mock.timers.tick(500);
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['\u26bd', '\ud83c\udd70']);
  t.mock.timers.tick(500);
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['Y', '7']);
  assert.equal(f.avatars.getOriginalNumber(1), '9');
  f.system.resetAll();
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['Y', '7']);
  const count = f.writes.length;
  t.mock.timers.tick(5000); assert.equal(f.writes.length, count);
});

test('a scorer without an assist blinks alone, and cards retain priority over the celebration', t => {
  const f = fixture(t);
  f.avatars.set(1, 'cooldown', '\u231b');
  f.system.handleGoal({ scorerId: 1, assistId: null });
  assert.equal(f.players[1].headlessAvatar, '7');
  t.mock.timers.tick(500); assert.equal(f.players[0].headlessAvatar, 'X');
  f.avatars.set(1, 'card', 'C');
  t.mock.timers.tick(500); assert.equal(f.players[0].headlessAvatar, 'C');
  f.avatars.clear(1, 'card'); assert.equal(f.players[0].headlessAvatar, '\u26bd');
  f.system.resetAll(); assert.equal(f.players[0].headlessAvatar, '\u231b');
});

test('stale animations cannot touch a recycled player ID or a different game', t => {
  const f = fixture(t);
  f.system.handleGoal({ scorerId: 1 });
  f.system.forget(1); f.avatars.forget(1);
  f.players[0] = { id: 1, avatar: 'N', headlessAvatar: 'N' };
  t.mock.timers.tick(500); assert.equal(f.players[0].headlessAvatar, 'N');
  f.system.handleGoal({ scorerId: 2 });
  f.room.gameState = { state: 0 };
  t.mock.timers.tick(500); assert.equal(f.players[1].headlessAvatar, '7');
});

test('an unknown scorer never borrows another player and replacing a goal cancels its previous timer', t => {
  const f = fixture(t);
  f.system.handleGoal({ scorerId: null, assistId: null });
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['X', '7']);
  f.system.handleGoal({ scorerId: 1 });
  t.mock.timers.tick(250);
  f.system.handleGoal({ scorerId: 2 });
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['X', '\u26bd']);
  t.mock.timers.tick(250); assert.equal(f.players[1].headlessAvatar, '\u26bd');
  t.mock.timers.tick(250); assert.equal(f.players[1].headlessAvatar, '7');
});

test('little match never credits a pre-restart passer as an assist on a direct set-piece goal', t => {
  const f = fixture(t);
  f.setMap('little_match'); f.room.gameState.state = 1;
  f.system.handlePlayerBallKick(1); f.system.handlePlayerBallKick(2);
  f.system.handleRestartTaken(2);
  f.room.gameState.state = 2; f.system.handleUntrackedGoal(1);
  assert.deepEqual(f.players.map(p => p.headlessAvatar), ['X', '\u26bd']);
});
