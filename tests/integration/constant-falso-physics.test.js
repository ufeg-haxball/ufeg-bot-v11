const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const phase of ['match', 'little_match']) for (const sign of [-1, 1]) test(`${phase} constant falso native flight ${sign}: fixed gravity and independent frame-ordered client stay synchronized`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(phase === 'match' ? 14 : 6);
  if (phase === 'match') await f.draft();
  await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  const steps = async n => { for (let i = 0; i < n; i++) { await f.steps(1); mirror.check(); } };
  for (const [i, player] of f.room.players.entries()) {
    f.input(player.id, 0);
    f.room.setPlayerDiscProperties(player.id, { x: -800 + i * 100, y: 500, xspeed: 0, yspeed: 0 });
  }
  const actor = f.room.players.find(player => player.team.id === 1).id;
  f.input(actor, 8);
  const gap = f.room.getPlayer(actor).disc.radius + f.room.getBall().radius + 2;
  for (let i = 0; i < 65; i++) {
    const angle = sign * i * 0.008;
    f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
    f.room.setPlayerDiscProperties(actor, { x: -gap * Math.cos(angle), y: -gap * Math.sin(angle),
      xspeed: Math.sin(angle), yspeed: -Math.cos(angle) });
    await steps(1);
  }
  f.input(actor, 24); await steps(1); f.input(actor, 0);
  assert.ok(f.config.ballCurveSystem.getState().activeSpin);
  const gravity = { ...f.room.getBall().gravity };
  assert.ok(Math.hypot(gravity.x, gravity.y) > 0);
  f.room.setPlayerDiscProperties(actor, { x: -700, y: 500, xspeed: 0, yspeed: 0 });
  let frames = 0;
  while (f.config.ballCurveSystem.getState().activeSpin && frames < 195) {
    await steps(1); frames++;
    if (f.config.ballCurveSystem.getState().activeSpin)
      assert.deepEqual({ ...f.room.getBall().gravity }, gravity, 'native gravity is constant, not rotated each frame');
  }
  assert.ok(frames > 10 && frames < 195);
  assert.equal(f.config.ballCurveSystem.getState().activeSpin, null);
  assert.deepEqual({ ...f.room.getBall().gravity }, { x: 0, y: 0 });
  assert.deepEqual(f.errors, []);
});

test('the same charged turning kick preserves distinct native flight in little and V11 main matches', async t => {
  async function flight(phase) {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(phase === 'match' ? 14 : 6);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    for (const player of f.room.players) {
      f.input(player.id, 0);
      f.room.setPlayerDiscProperties(player.id, { x: 900, y: 450, xspeed: 0, yspeed: 0 });
    }
    const actor = f.room.players.find(p => p.team.id === 1).id;
    f.input(actor, 8);
    const gap = f.room.getPlayer(actor).disc.radius + f.room.getBall().radius + 2;
    for (let tick = 0; tick < 65; tick++) {
      const angle = tick * 0.008;
      f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
      f.room.setPlayerDiscProperties(actor, { x: -gap * Math.cos(angle), y: -gap * Math.sin(angle),
        xspeed: Math.sin(angle), yspeed: -Math.cos(angle) });
      await f.steps(1);
    }
    f.input(actor, 24); await f.steps(1); f.input(actor, 0);
    assert.ok(f.config.ballCurveSystem.getState().activeSpin);
    f.room.setPlayerDiscProperties(actor, { x: -700, y: 400, xspeed: 0, yspeed: 0 });
    const samples = [];
    for (let tick = 0; tick < 45; tick++) {
      const ball = f.room.getBall();
      samples.push({ pos: { ...ball.pos }, speed: { ...ball.speed }, gravity: { ...ball.gravity } });
      await f.steps(1);
    }
    assert.deepEqual(f.errors, []);
    return samples;
  }
  const little = await flight('little_match'), main = await flight('match');
  for (const samples of [little, main]) for (const sample of samples) {
    for (const vector of Object.values(sample)) assert.ok(Number.isFinite(vector.x) && Number.isFinite(vector.y));
  }
  assert.notDeepEqual(little, main, 'the two maps intentionally retain their own ball physics');
});
