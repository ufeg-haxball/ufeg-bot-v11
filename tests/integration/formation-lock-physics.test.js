const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const teamId of [1, 2]) test(`formation team ${teamId}: kick stays usable, selected player resists pushes without per-frame writes`, async t => {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(22); await f.advance(10001);
  const id = f.flow.state.captains[teamId];
  assert.ok(id);
  const client = mirrorRoom(f, { frameOrdered: true }); t.after(() => client.close());
  const originalDamping = f.room.getPlayerDisc(id).damping;
  const placements = [], place = f.room.setPlayerDiscProperties;
  f.room.setPlayerDiscProperties = (target, props) => {
    if (target === id) placements.push(props);
    return place(target, props);
  };
  await f.select(id); client.check();
  const p = f.room.getPlayer(id), pos = { ...p.disc.pos }, writes = [], set = f.room.setPlayerDiscProperties;
  f.room.setPlayerDiscProperties = (target, props) => { if (target === id) writes.push(props); return set(target, props); };
  assert.equal(p.disc.invMass, Math.fround(0.00000001));
  assert.ok(placements.some(props => props.damping === 0 && props.xspeed === 0 && props.yspeed === 0));
  assert.equal(p.disc.damping, originalDamping, 'native player physics reapplies stadium damping');
  assert.deepEqual({ ...p.disc.speed }, { x: 0, y: 0 });
  for (let input = 0; input < 32; input++) {
    f.input(id, input); assert.equal(p.input, input & 16);
    await f.steps(3); client.check();
  }
  assert.equal(writes.length, 0, 'float32 inverse mass must not cause a write every tick');
  const other = f.flow.state.captains[3 - teamId];
  f.room.setPlayerDiscProperties(other, { x: pos.x - 38, y: pos.y, xspeed: 7, yspeed: 0 });
  await f.steps(30); client.check();
  assert.ok(Math.hypot(p.disc.pos.x - pos.x, p.disc.pos.y - pos.y) < 0.01);
  assert.equal(writes.length, 0, 'tiny collision drift does not trigger repeated anchoring');

  f.room.setPlayerDiscProperties(id, { x: pos.x + 5, y: pos.y }); writes.length = 0;
  await f.steps(1); client.check(); assert.equal(writes.length, 1);
  writes.length = 0; await f.steps(30); client.check(); assert.equal(writes.length, 0);
  f.room.setPlayerDiscProperties(id, { invMass: 0.5 }); writes.length = 0;
  await f.steps(1); client.check(); assert.deepEqual(writes, [{ invMass: 0.00000001 }]);
  writes.length = 0; await f.steps(30); client.check(); assert.equal(writes.length, 0);

  assert.equal(f.positions.changePosition(id), true); client.check();
  assert.equal(p.disc.invMass, f.room.stadium.playerPhysics.invMass);
  assert.equal(p.disc.damping, Math.fround(originalDamping));
  const direction = teamId === 1 ? 1 : -1, movement = teamId === 1 ? 8 : 4;
  f.input(id, movement); assert.equal(p.input, movement);
  const x = p.disc.pos.x; await f.steps(20); client.check();
  assert.ok((p.disc.pos.x - x) * direction > 5);
  assert.deepEqual(f.errors, []);
});
