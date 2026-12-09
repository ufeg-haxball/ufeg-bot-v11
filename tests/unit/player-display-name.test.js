const test = require('node:test');
const assert = require('node:assert/strict');
const { getPlayerDisplayName } = require('../../src/room/players/player-display-name');

test('display names prefer original session names, preserving user-chosen brackets and full length', () => {
  assert.equal(getPlayerDisplayName({ id: 1, name: '[1] Demo' }, { name: 'Demo' }), 'Demo');
  assert.equal(getPlayerDisplayName({ id: 1, name: '[1] [1] Demo' }, { name: '[1] Demo' }), '[1] Demo');
  assert.equal(getPlayerDisplayName({ id: 1, name: '[1] Truncated' }, { name: 'Full original nickname 🎉' }), 'Full original nickname 🎉');
});

test('fallback removes only one matching runtime prefix, including shootout roster snapshots', () => {
  assert.equal(getPlayerDisplayName({ id: 1, name: '[1] Demo' }), 'Demo');
  assert.equal(getPlayerDisplayName({ playerId: 1, name: '[1] Demo' }), 'Demo');
  assert.equal(getPlayerDisplayName({ id: 1, name: '[2] Demo' }), '[2] Demo');
  assert.equal(getPlayerDisplayName({ id: 1, name: '[1] [1] Demo' }), '[1] Demo');
  assert.equal(getPlayerDisplayName({ id: 1, name: 'Demo 🎉' }), 'Demo 🎉');
});
