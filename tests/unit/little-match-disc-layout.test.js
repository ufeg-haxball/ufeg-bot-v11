const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const API = require('node-haxball')();
const { LITTLE_MATCH_MAP_PATH, loadLittleMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createChargeBarSystem, getChargeBarLayers } = require('../../src/football/ball/charge-bar.system');
const { getCornerDiscId } = require('../../src/football/rules/corner.system');
const { getFreeKickDiscId } = require('../../src/football/rules/free-kick.system');
const { getPenaltyDiscId } = require('../../src/football/rules/penalty.system');
const source = () => JSON.parse(fs.readFileSync(LITTLE_MATCH_MAP_PATH, 'utf8'));

test('little match retains the ball, eight physical posts, four anchors and three bar discs', () => {
  const map = source();
  assert.equal(map.discs.length, 16);
  assert.equal(map.ballPhysics, 'disc0');
  assert.equal(map.discs[0].invMass, 1.5);
  assert.equal(map.discs[0].radius, 7.8);
  const positions = [[-1040, -110], [-1040, 110], [1040, 110], [1040, -110]];
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(map.discs[1 + i].pos, positions[i]);
    assert.deepEqual(map.discs[12 + i].pos, positions[i]);
    assert.equal(map.discs[1 + i].radius, 4.5);
    assert.equal(map.discs[1 + i].invMass, 0.04);
    assert.equal(map.discs[12 + i].radius, 2);
    assert.equal(map.discs[12 + i].invMass, 0);
    assert.deepEqual(map.joints[i], { d0: 12 + i, d1: 1 + i,
      strength: 0.99, color: 'transparent', length: 0 });
  }
  const used = new Set(Array.from({ length: 9 }, (_, i) => i));
  for (const joint of map.joints) for (const id of [joint.d0, joint.d1]) {
    assert.ok(Number.isInteger(id) && id >= 0 && id < map.discs.length);
    used.add(id);
  }
  assert.equal(used.size, 16, 'no unreferenced ghost discs remain');
});

test('little match bar resolves discs 9-11 and stays separate from generated restart discs', () => {
  const stadium = loadLittleMatchStadium(API.Utils);
  assert.deepEqual(getChargeBarLayers(stadium), [{ startDiscId: 9, offsetY: 0 }]);
  for (const id of [9, 10, 11]) {
    const disc = stadium.discs[id];
    assert.equal(disc.radius, 0); assert.equal(disc.invMass, 0);
    assert.equal(disc.cMask, 0); assert.equal(disc.cGroup, 0);
  }
  assert.deepEqual(stadium.joints.filter(j => j.d0 === 9).map(j => [j.d0, j.d1, j.color, j.strength, j.maxLength]),
    [[9, 10, 0, 0, 30], [9, 11, 0xff0000, 0, 30]]);
  const ids = [getCornerDiscId(stadium), getFreeKickDiscId(stadium), getPenaltyDiscId(stadium)];
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every(id => Number.isInteger(id) && id >= 16));
});

test('little compact layout preserves native physics and bar motion compared with the old 41-disc layout', async t => {
  const compact = source(), legacy = structuredClone(compact);
  legacy.discs.splice(9, 0, ...Array.from({ length: 25 }, () => structuredClone(compact.discs[9])));
  legacy.joints = legacy.joints.map(j => ({ ...j, d0: j.d0 < 9 ? j.d0 : j.d0 + 25,
    d1: j.d1 < 9 ? j.d1 : j.d1 + 25 }));
  const load = map => loadLittleMatchStadium({ ...API.Utils, parseStadium: () => API.Utils.parseStadium(JSON.stringify(map)) });
  const rooms = [compact, legacy].map(map => {
    const native = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    native.setSimulationSpeed(0); native.setCurrentStadium(load(map), 0);
    for (let id = 1; id <= 8; id++) {
      native.playerJoin(id, `Player ${id}`, 'tr', null, 'local', `little-${id}`);
      native.setPlayerTeam(id, id % 2 + 1, 0);
    }
    native.startGame(0);
    return native;
  });
  t.after(() => rooms.forEach(room => room.destroy()));
  const wrappers = rooms.map(native => ({
    get stadium() { return native.state.stadium; }, get gameState() { return native.gameState; },
    getBall: () => native.gameState.physicsState.discs[0],
    getDisc: id => native.gameState.physicsState.discs[id],
    getPlayer: id => native.state.getPlayer(id),
    setDiscProperties: (id, props) => native.setDiscProperties(id, 0, props, 0),
  }));
  const bars = wrappers.map(room => createChargeBarSystem({ getRoom: () => room }));
  for (const room of rooms) {
    room.setDiscProperties(1, 1, { x: -24, y: 0 }, 0);
    room.playerInput(16, 1); room.runSteps(2); room.playerInput(0, 1);
  }
  const physics = d => Object.fromEntries(['pos', 'speed', 'gravity', 'radius', 'invMass', 'bCoef', 'damping', 'cMask', 'cGroup']
    .map(key => [key, typeof d[key] === 'object' ? { ...d[key] } : d[key]]));
  for (let tick = 0; tick < 600; tick++) {
    if (tick % 90 === 0) bars.forEach(bar => bar.update(tick % 180 === 0 ? 1 : 2, (tick % 240) / 240));
    if (tick % 90 === 60) bars.forEach(bar => bar.hide());
    await Promise.resolve();
    rooms.forEach(room => room.runSteps(1));
    for (let id = 0; id < 16; id++) {
      assert.deepEqual(physics(wrappers[0].getDisc(id)), physics(wrappers[1].getDisc(id < 9 ? id : id + 25)));
    }
    for (let id = 1; id <= 8; id++) assert.deepEqual(physics(rooms[0].state.getPlayer(id).disc), physics(rooms[1].state.getPlayer(id).disc));
  }
  const replay = new API.Replay.ReplayData();
  Object.assign(replay, { roomData: rooms[0].takeSnapshot(), events: [], goalMarkers: [], totalFrames: 1, version: 3 });
  const copy = API.Replay.readAll(API.Replay.writeAll(replay)).roomData;
  assert.equal(copy.players.length, 8);
  assert.deepEqual(getChargeBarLayers(copy.stadium), [{ startDiscId: 9, offsetY: 0 }]);
});
