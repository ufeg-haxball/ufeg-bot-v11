const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium, loadLittleMatchStadium } = require('../../src/room/maps/stadium-loader');
const { getChargeBarLayers } = require('../../src/football/ball/charge-bar.system');

for (const settings of [
  { name: 'main', load: loadMatchStadium, postStart: 9, anchorStart: 1, netStart: 5,
    barStart: 13, ballInvMass: 1.7, x: 1600, y: 160,
    vertices: [30, 31, 35, 36, 41, 42, 43, 44, 70, 71, 72, 73] },
  { name: 'little', load: loadLittleMatchStadium, postStart: 1, anchorStart: 12, netStart: 5,
    barStart: 9, ballInvMass: 1.5, x: 1040, y: 110,
    vertices: [30, 31, 35, 36, 42, 43, 44, 45, 69, 70, 71, 72] },
]) {
test(`${settings.name} map has the compact ball, net, bar and spring-anchor layout`, () => {
  const stadium = settings.load(API.Utils);
  assert.equal(stadium.discs[0].radius, 7.8);
  assert.equal(stadium.discs[0].invMass, settings.ballInvMass);
  assert.deepEqual(getChargeBarLayers(stadium), [{ startDiscId: settings.barStart, offsetY: 0 }]);
  const { x, y } = settings;
  const positions = [[-x, -y], [-x, y], [x, y], [x, -y]];
  for (let i = 0; i < 4; i++) {
    const id = settings.postStart + i, anchor = settings.anchorStart + i;
    const post = stadium.discs[id], fixed = stadium.discs[anchor];
    assert.deepEqual([post.pos.x, post.pos.y], positions[i]);
    assert.deepEqual([fixed.pos.x, fixed.pos.y], positions[i]);
    assert.equal(post.invMass, 0.04); assert.equal(post.damping, 0.99);
    assert.equal(fixed.invMass, 0); assert.equal(fixed.cMask, 0); assert.equal(fixed.cGroup, 0);
    const joint = stadium.joints.find(j => j.d0 === anchor && j.d1 === id);
    assert.ok(joint); assert.equal(joint.strength, 0.99);
    assert.equal(joint.minLength, 0); assert.equal(joint.maxLength, 0);
  }
  for (let id = settings.netStart; id < settings.netStart + 4; id++) {
    assert.equal(stadium.discs[id].radius, 2.5);
    assert.equal(stadium.discs[id].invMass, 0);
  }
});

test(`${settings.name} net walls still stop players and balls without obstructing moving posts`, () => {
  const stadium = settings.load(API.Utils), post = stadium.discs[settings.postStart], ball = stadium.discs[0];
  const collides = a => Boolean(a.cMask & post.cGroup) && Boolean(a.cGroup & post.cMask);
  for (const id of settings.vertices) {
    const vertex = stadium.vertices[id];
    assert.equal(vertex.cGroup, API.CollisionFlags.wall);
    assert.equal(collides(vertex), false);
  }
  const net = stadium.segments.filter(s => s.cGroup === API.CollisionFlags.wall && s.bCoef === 0.2);
  assert.equal(net.length, 8);
  for (const segment of net) {
    assert.equal(collides(segment), false);
    for (const flag of ['red', 'blue', 'ball']) assert.ok(segment.cMask & API.CollisionFlags[flag]);
    assert.ok(ball.cMask & segment.cGroup);
  }
});

test(`${settings.name} spring map survives the native replay codec with 21 players and an intact bar`, () => {
  const room = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  room.setSimulationSpeed(0);
  try {
    room.setCurrentStadium(settings.load(API.Utils), 0);
    for (let id = 1; id <= 21; id++) {
      room.playerJoin(id, `Spring map ${id}`, 'tr', null, 'local', `test-${id}`);
      room.setPlayerTeam(id, id % 2 + 1, 0);
    }
    room.startGame(0);
    const replay = new API.Replay.ReplayData();
    Object.assign(replay, { roomData: room.takeSnapshot(), events: [], goalMarkers: [], totalFrames: 1, version: 3 });
    const copy = API.Replay.readAll(API.Replay.writeAll(replay)).roomData;
    assert.equal(copy.players.length, 21);
    assert.equal(copy.stadium.discs.length, room.state.stadium.discs.length);
    assert.deepEqual(getChargeBarLayers(copy.stadium), [{ startDiscId: settings.barStart, offsetY: 0 }]);
    for (let id = settings.postStart; id < settings.postStart + 4; id++) assert.equal(copy.stadium.discs[id].invMass, 0.04);
    assert.ok(copy.gameState.physicsState.discs.length <= 255);
  } finally { room.destroy(); }
});
}
