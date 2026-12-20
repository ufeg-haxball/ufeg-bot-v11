const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { getChargeBarLayers } = require('../../src/football/ball/charge-bar.system');
const { getCornerDiscId } = require('../../src/football/rules/corner.system');
const { getFreeKickDiscId } = require('../../src/football/rules/free-kick.system');
const { getPenaltyDiscId } = require('../../src/football/rules/penalty.system');

test('V11 compact source retains only the ball, net posts and discs referenced by post/bar joints', () => {
  const map = JSON.parse(fs.readFileSync(path.resolve(__dirname,
    '../../assets/maps/match/ufeg-real-soccer.hbs'), 'utf8'));
  assert.equal(map.discs.length, 16);
  assert.equal(map.discs[0].invMass, 1.7);
  const used = new Set([0, 5, 6, 7, 8]);
  const netPositions = [[-1720, 200], [1720, 200], [-1720, -200], [1720, -200]];
  for (let i = 0; i < 4; i++) {
    const net = map.discs[5 + i];
    assert.deepEqual(net.pos, netPositions[i]);
    assert.equal(net.radius, 2.5); assert.equal(net.invMass, 0);
    assert.deepEqual(net.cMask, ['red', 'blue']); assert.deepEqual(net.cGroup, ['wall']);
  }
  for (const joint of map.joints) {
    for (const id of [joint.d0, joint.d1]) {
      assert.ok(Number.isInteger(id) && id >= 0 && id < map.discs.length);
      used.add(id);
    }
  }
  assert.deepEqual([...used].sort((a, b) => a - b), Array.from({ length: 16 }, (_, id) => id));
  const positions = [[-1600, -160], [-1600, 160], [1600, 160], [1600, -160]];
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(map.discs[1 + i].pos, positions[i]);
    assert.deepEqual(map.discs[9 + i].pos, positions[i]);
    assert.equal(map.discs[9 + i].radius, 5);
    assert.equal(map.discs[9 + i].invMass, 0.04);
    assert.deepEqual(map.joints[i], { d0: 1 + i, d1: 9 + i,
      strength: 0.99, color: 'transparent', length: 0 });
  }
});

test('V11 compact bar uses discs 13-15 while restart selectors use separate discs', () => {
  const stadium = loadMatchStadium(API.Utils);
  assert.deepEqual(getChargeBarLayers(stadium), [{ startDiscId: 13, offsetY: 0 }]);
  for (const id of [13, 14, 15]) {
    const disc = stadium.discs[id];
    assert.equal(disc.radius, 0); assert.equal(disc.invMass, 0);
    assert.equal(disc.cMask, 0); assert.equal(disc.cGroup, 0);
    assert.deepEqual({ ...disc.pos }, { x: 0, y: 0 });
  }
  const restartIds = [getCornerDiscId(stadium), getFreeKickDiscId(stadium), getPenaltyDiscId(stadium)];
  assert.equal(new Set(restartIds).size, 3);
  for (const id of restartIds) assert.ok(Number.isInteger(id) && id >= 16);
});

test('V11 compact map and remapped joints survive replay serialization with 22 players', () => {
  const room = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  room.setSimulationSpeed(0);
  try {
    room.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    for (let id = 1; id <= 22; id++) {
      room.playerJoin(id, `Player ${id}`, 'tr', null, 'local', `test-${id}`);
      room.setPlayerTeam(id, id % 2 + 1, 0);
    }
    room.startGame(0);
    const replay = new API.Replay.ReplayData();
    Object.assign(replay, { roomData: room.takeSnapshot(), events: [], goalMarkers: [], totalFrames: 1, version: 3 });
    const copy = API.Replay.readAll(API.Replay.writeAll(replay)).roomData;
    assert.equal(copy.players.length, 22);
    assert.deepEqual(getChargeBarLayers(copy.stadium), [{ startDiscId: 13, offsetY: 0 }]);
    assert.deepEqual(copy.stadium.joints.slice(0, 4).map(joint => [joint.d0, joint.d1]),
      [[1, 9], [2, 10], [3, 11], [4, 12]]);
    assert.ok(copy.gameState.physicsState.discs.length <= 255);
  } finally { room.destroy(); }
});
