const test = require('node:test');
const assert = require('node:assert/strict');
const { replaceMapKey, replacePlayerReferences, rebindPlayerMap } = require('../../src/room/players/player-transfer');

test('player transfer preserves roster order and never rewrites numeric team, disc or timing fields', () => {
  const slots = new Map([[1, 'a'], [2, 'b'], [3, 'c']]);
  replaceMapKey(slots, 2, 25);
  assert.deepEqual([...slots], [[1, 'a'], [25, 'b'], [3, 'c']]);
  const state = { id: 2, teamId: 2, ballDiscId: 2, tick: 2, keeperId: 2, passerId: 2,
    wallIds: [2, 3], unavailableIds: new Set([2]),
    snapshot: { players: new Map([[2, { id: 2, teamId: 2, position: { x: 2, y: 2 } }]]) },
    disc: { id: 2 }, room: { playerId: 2 } };
  replacePlayerReferences(state, 2, 25);
  assert.equal(state.keeperId, 25);
  assert.equal(state.passerId, 25);
  assert.deepEqual(state.wallIds, [25, 3]);
  assert.deepEqual([...state.unavailableIds], [25]);
  assert.equal(state.snapshot.players.get(25).id, 25);
  assert.equal(state.snapshot.players.get(25).teamId, 2);
  for (const field of ['id', 'teamId', 'ballDiscId', 'tick']) assert.equal(state[field], 2);
  assert.deepEqual(state.disc, { id: 2 });
  assert.equal(state.room.playerId, 2);
});

test('runtime bindings adopt the new native player/disc while retaining original restore properties', () => {
  const player = {}, disc = {};
  const record = { playerId: 2, player: {}, disc: {}, cGroup: 6, invMass: 0.5 };
  const bindings = new Map([[2, record]]);
  rebindPlayerMap(bindings, 2, 25, player, disc);
  assert.equal(bindings.get(25), record);
  assert.equal(record.playerId, 25);
  assert.equal(record.player, player);
  assert.equal(record.disc, disc);
  assert.equal(record.cGroup, 6);
  assert.equal(record.invMass, 0.5);
});
