const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerAvatarSystem } = require('../../src/football/players/player-avatar.system');
const { JERSEY_NUMBERS, canUseAvatar } = require('../../src/football/players/jersey-numbers');
for (const original of Object.values(JERSEY_NUMBERS)) {
  test(`jersey ${original} accepts its own number but rejects the other six`, () => {
    for (const number of Object.values(JERSEY_NUMBERS)) assert.equal(canUseAvatar(number, original), number === original);
    for (const avatar of ['A', 'GK', '12', '99', '😀', '', null]) assert.equal(canUseAvatar(avatar, original), true);
    for (const avatar of [undefined, {}, 1, 'abc', '\n']) assert.equal(canUseAvatar(avatar, original), false);
  });
}
test('normalized and zero-padded position numbers cannot disguise another role', () => {
  for (const value of ['１','¹','01',' 1']) assert.equal(canUseAvatar(value, '9'), false);
  assert.equal(canUseAvatar('１', '1'), true);
  for (const value of Object.values(JERSEY_NUMBERS)) assert.equal(canUseAvatar(value, null), false);
});
function fixture() {
  let allowed = true;
  const players = [{ id: 1, avatar: 'A' }, { id: 2, avatar: 'B' }], calls = [];
  const avatars = createPlayerAvatarSystem({ canCustomize: () => allowed,
    getRoom: () => ({ players, setPlayerAvatar(id, value) { players.find(p => p.id === id).headlessAvatar = value; calls.push([id, value]); } }) });
  avatars.syncJerseys([{ playerId: 1, slotKey: 'st' }]);
  return { avatars, players, calls, revoke: () => { allowed = false; } };
}
test('custom avatars survive every temporary overlay and do not change the logical number', () => {
  const f = fixture();
  assert.equal(f.avatars.setCustomAvatar(1, '😀'), true);
  for (const [layer, icon] of [['cooldown','5'], ['slide','S'], ['position','P'], ['card','C']]) {
    f.avatars.set(1, layer, icon); assert.equal(f.players[0].headlessAvatar, icon);
    assert.equal(f.avatars.setCustomAvatar(1, 'X'), true);
    assert.equal(f.players[0].headlessAvatar, icon);
    f.avatars.clear(1, layer); assert.equal(f.players[0].headlessAvatar, 'X');
    assert.equal(f.avatars.getOriginalNumber(1), '9');
  }
  const count = f.calls.length;
  for (let i = 0; i < 100; i++) f.avatars.syncJerseys([{ playerId: 1, slotKey: 'st' }]);
  assert.equal(f.calls.length, count, 'unchanged ticks do not broadcast avatar writes');
  f.avatars.setCustomAvatar(1, ''); assert.equal(f.players[0].headlessAvatar, '9');
});
test('role switches remove a former own number but retain unrestricted custom avatars', () => {
  const f = fixture(); f.avatars.setCustomAvatar(1, '9');
  f.calls.length = 0;
  f.avatars.syncJerseys([{ playerId: 1, slotKey: 'dl' }]);
  assert.deepEqual(f.calls, [[1, '2']], 'never briefly renders the now-forbidden previous number');
  assert.equal(f.avatars.getOriginalNumber(1), '2');
  f.avatars.setCustomAvatar(1, 'X');
  f.avatars.syncJerseys([{ playerId: 1, slotKey: 'gk' }]);
  assert.equal(f.players[0].headlessAvatar, 'X'); assert.equal(f.avatars.getOriginalNumber(1), '1');
  f.avatars.setCustomAvatar(1, null); assert.equal(f.players[0].headlessAvatar, '1');
});
test('premium revocation restores the jersey, and departing a role removes a reserved custom number', () => {
  const f = fixture(); f.avatars.setCustomAvatar(1, 'X'); f.revoke();
  f.avatars.syncJerseys([{ playerId: 1, slotKey: 'st' }]);
  assert.equal(f.players[0].headlessAvatar, '9');
  assert.equal(f.avatars.setCustomAvatar(1, 'X'), false);
  const other = fixture(); other.avatars.setCustomAvatar(1, '9'); other.avatars.syncJerseys([]);
  assert.equal(other.players[0].headlessAvatar, 'A'); assert.equal(other.avatars.getOriginalNumber(1), null);
});
test('ghost transfer carries only the custom preference and original slot, not temporary overlays', () => {
  const f = fixture(); f.avatars.setCustomAvatar(1, 'X'); f.avatars.set(1, 'card', 'C');
  f.avatars.replacePlayer(1, 2, 'st'); f.avatars.forget(1);
  f.avatars.syncJerseys([{ playerId: 2, slotKey: 'st' }]);
  assert.equal(f.players[1].headlessAvatar, 'X'); assert.equal(f.avatars.getOriginalNumber(2), '9');
  assert.equal(f.avatars.getOriginalNumber(1), null);
});
