const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

test('an immovable free-kick wall and its release replay identically', async t => {
  const f = createFullFlowRoom({ enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(() => client.close());
  const taker = f.room.players.find(p => p.team.id === 1);
  const event = f.config.freeKickSystem.handleFoul({ victimId: taker.id,
    victimTeamId: 1, position: { x: 880, y: 0 } });
  assert.ok(event.wallPlayerIds.length > 0);
  const wallId = event.wallPlayerIds[0];
  const origin = { ...f.room.getPlayerDisc(wallId).pos };
  const attacker = f.room.players.find(p => p.team.id === 1 && p.id !== taker.id);
  f.room.setPlayerDiscProperties(attacker.id, { x: origin.x + 35, y: origin.y,
    xspeed: -8, yspeed: 0 });
  f.input(wallId, 31);
  for (let tick = 0; tick < 90; tick++) { await f.steps(1); client.check(); }
  assert.ok(Math.hypot(f.room.getPlayerDisc(wallId).pos.x - origin.x,
    f.room.getPlayerDisc(wallId).pos.y - origin.y) < 1e-8,
    'the near-zero inverse mass allows only negligible native collision drift');
  f.config.freeKickSystem.resetAll();
  await f.steps(2); client.check();
  assert.ok(f.room.getPlayerDisc(wallId).invMass > 0.0001);
  assert.deepEqual(f.errors, []);
});
