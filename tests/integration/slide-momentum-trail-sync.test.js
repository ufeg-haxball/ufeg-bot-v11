const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getSlideTrailSlots } = require('../../src/football/players/slide-trail.system');
const config = require('../../config/rules/slide.config');

for (const dashed of [false, true]) test(`native momentum slide and ${dashed ? 'optional dashed' : 'solid'} axial trail stay synchronized through recovery`, async t => {
  const trail = { ...config.trail, ...(dashed ? { segmentCount: 3, pattern: 'auto', slotCount: 6 } : {}) };
  const f = createFullFlowRoom({ enableFouls: false, slideConfig: { trail } });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const client = mirrorRoom(f, { frameOrdered: true }); t.after(() => client.close());
  const steps = async n => { for (let i = 0; i < n; i++) { await f.steps(1); client.check(); } };
  const actor = f.room.players.find(p => p.team.id === 1).id;
  f.room.setDiscProperties(0, { x: -700, y: -400, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(actor, { x: 0, y: 250, xspeed: 1, yspeed: 0 });
  f.input(actor, 24);
  await steps(Math.round(config.holdSeconds * config.ticksPerSecond));
  const axis = f.config.slideSystem.getState().players.get(actor).direction;
  assert.ok(axis.x > 0.99 && Math.abs(axis.y) < 1e-6);
  const slot = getSlideTrailSlots(f.room.stadium, trail)[0];
  assert.equal(slot.discIds.length, dashed ? 12 : 4);
  const discs = () => slot.discIds.map(id => f.room.getDisc(id));
  const extent = () => {
    const points = discs();
    return Math.hypot(points[trail.segmentCount * 2 - 1].pos.x - points[0].pos.x,
      points[trail.segmentCount * 2 - 1].pos.y - points[0].pos.y);
  };
  await steps(2);
  assert.ok(extent() > 0);
  f.input(actor, 17);
  for (let i = 0; i < 12; i++) {
    await steps(1);
    const speed = f.room.getPlayerDisc(actor).speed;
    if (Math.abs(Math.atan2(speed.y, speed.x)) > 2 * Math.PI / 180) break;
  }
  await steps(1);
  const turnFootprint = discs().map(d => ({ pos: { ...d.pos }, speed: { ...d.speed } }));
  await steps(12);
  assert.equal(f.config.slideSystem.getState().players.get(actor).correctionStarted, true);
  assert.ok(f.room.getPlayerDisc(actor).speed.y < 0, 'player can steer away from the trace');
  assert.deepEqual(discs().map(d => ({ pos: { ...d.pos }, speed: { ...d.speed } })), turnFootprint,
    'trace freezes immediately at the first actual direction change');
  assert.ok(discs().every(d => d.speed.x === 0 && d.speed.y === 0));
  for (const disc of discs()) {
    assert.ok(Math.abs(disc.speed.x * axis.y - disc.speed.y * axis.x) < 1e-5,
      'extrapolation velocity must be axial');
  }
  for (let line = 0; line < 2; line++) {
    const points = discs().slice(line * trail.segmentCount * 2, (line + 1) * trail.segmentCount * 2);
    for (const disc of points) {
      const dx = disc.pos.x - points[0].pos.x, dy = disc.pos.y - points[0].pos.y;
      assert.ok(Math.abs(dx * axis.y - dy * axis.x) < 1e-4, 'all joints retain the initial straight axis');
    }
    if (dashed) assert.ok(points[1].pos.x < points[2].pos.x, 'auto pattern creates a real gap');
  }
  await steps(180);
  assert.equal(f.config.slideSystem.isPlayerLocked(actor), false);
  const footprint = discs().map(d => ({ pos: { ...d.pos }, speed: { ...d.speed } }));
  assert.ok(footprint.every(d => d.speed.x === 0 && d.speed.y === 0));
  f.input(actor, 0);
  f.room.setPlayerDiscProperties(actor, { x: 600, y: 400, xspeed: 1, yspeed: 0 });
  await steps(20);
  assert.deepEqual(discs().map(d => ({ pos: { ...d.pos }, speed: { ...d.speed } })), footprint);
  assert.deepEqual(f.errors, []);
});
