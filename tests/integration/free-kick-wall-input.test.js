const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const teamId of [1, 2]) test(`team ${teamId} wall keeps kick, filters every direction and emits no stationary wall updates`, async t => {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const originalDamping = new Map(f.room.players.filter(p => p.disc).map(p => [p.id, p.disc.damping]));
  for (const p of f.room.players) {
    f.input(p.id, 31);
    f.room.setPlayerDiscProperties(p.id, { xspeed: 2, yspeed: -2 });
  }
  const victim = f.room.players.find(p => p.team.id === teamId).id;
  const direction = teamId === 1 ? 1 : -1;
  const event = f.config.freeKickSystem.handleFoul({ victimId: victim, victimTeamId: teamId,
    position: { x: direction * 880, y: 0 } });
  assert.ok(event.wallPlayerIds.length);
  for (const id of event.wallPlayerIds) {
    assert.equal(f.room.getPlayerDisc(id).damping, 0);
    assert.deepEqual({ ...f.room.getPlayerDisc(id).speed }, { x: 0, y: 0 });
  }
  await f.settle();
  for (const id of event.wallPlayerIds) assert.equal(f.room.getPlayer(id).input, 16, 'initial placement preserves an already held kick');
  // Let the short goalkeeper placement complete before measuring idle writes.
  await f.steps(60);
  const origins = new Map(event.wallPlayerIds.map(id => [id, { ...f.room.getPlayerDisc(id).pos }]));
  const writes = [], original = f.room.setPlayerDiscProperties;
  f.room.setPlayerDiscProperties = (id, props) => {
    if (origins.has(id)) writes.push({ id, ...props });
    return original(id, props);
  };
  const client = mirrorRoom(f, { frameOrdered: true }); t.after(() => client.close());
  for (let input = 0; input < 32; input++) {
    for (const id of event.wallPlayerIds) {
      f.input(id, input);
      assert.equal(f.room.getPlayer(id).input, input & 16);
    }
    await f.steps(5); client.check();
  }
  assert.equal(writes.length, 0, 'standing wall must not broadcast position, velocity or inverse mass each frame');
  for (const [id, pos] of origins) {
    const d = f.room.getPlayerDisc(id);
    assert.ok(Math.hypot(d.pos.x - pos.x, d.pos.y - pos.y) < 0.01);
    assert.equal(d.invMass, Math.fround(0.00000001));
    assert.equal(d.damping, originalDamping.get(id), 'native player physics reapplies stadium damping');
    assert.ok(Math.hypot(d.speed.x, d.speed.y) < 1e-8,
      'near-zero inverse mass permits only negligible native collision drift');
  }
  // A genuine external displacement gets one correction, then stays quiet.
  const id = event.wallPlayerIds[0], pos = origins.get(id);
  f.room.setPlayerDiscProperties(id, { x: pos.x + 5, y: pos.y });
  writes.length = 0;
  await f.steps(1); client.check();
  assert.equal(writes.length, 1);
  assert.ok(Math.hypot(f.room.getPlayerDisc(id).pos.x - pos.x, f.room.getPlayerDisc(id).pos.y - pos.y) < 0.01);
  writes.length = 0; await f.steps(60); client.check(); assert.equal(writes.length, 0);
  f.config.freeKickSystem.resetAll(); client.check();
  for (const wallId of event.wallPlayerIds) {
    f.input(wallId, 31);
    assert.equal(f.room.getPlayer(wallId).input, 31);
    assert.equal(f.room.getPlayerDisc(wallId).invMass, f.room.stadium.playerPhysics.invMass);
    assert.equal(f.room.getPlayerDisc(wallId).damping, Math.fround(originalDamping.get(wallId)));
  }
  assert.deepEqual(f.errors, []);
});
