const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const mode of ['charge', 'curve', 'slide']) test(`a goal during active ${mode} replays through kickoff`, async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  const steps = async count => {
    for (let i = 0; i < count; i++) { await f.steps(1); mirror.check(); }
  };
  for (const [i, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -700 + i * 90, y: 500, xspeed: 0, yspeed: 0 });
  }
  const actor = f.room.players.find(p => p.team.id === 1).id;
  if (mode === 'slide') {
    f.room.setDiscProperties(0, { x: -600, y: -400, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(actor, { x: 0, y: 200, xspeed: 1, yspeed: 0 });
    f.input(actor, 24);
    await steps(Math.round(require('../../config/rules/slide.config').holdSeconds * 60) + 1);
    assert.ok(f.config.slideSystem.isPlayerLocked(actor));
  } else {
    f.input(actor, 8);
    const gap = f.room.getPlayer(actor).disc.radius + f.room.getBall().radius + 2;
    for (let i = 0; i < 65; i++) {
      const angle = i * 0.008;
      f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
      f.room.setPlayerDiscProperties(actor, { x: -gap * Math.cos(angle), y: -gap * Math.sin(angle),
        xspeed: Math.sin(angle), yspeed: -Math.cos(angle) });
      await steps(1);
    }
    if (mode === 'curve') {
      f.input(actor, 24); await steps(3); f.input(actor, 0);
      assert.ok(f.config.ballCurveSystem.getState().activeSpin);
    } else assert.ok(f.config.ballCurveSystem.getState().players.get(actor).contactTicks > 39);
  }
  // A native goal while the mechanic is still active, not after its cleanup.
  f.room.setDiscProperties(0, { x: 1606, y: 0, xspeed: 4, yspeed: 0 });
  let goal = false, reset = false;
  for (let i = 0; i < 250; i++) {
    await steps(1);
    goal ||= f.room.gameState?.state === 2;
    reset ||= goal && f.room.gameState?.state === 0;
    if (i === 2) f.input(actor, 0);
  }
  assert.ok(goal); assert.ok(reset);
  assert.deepEqual(f.errors, []);
});

test('active player input stays synchronized before and after successive goals on both sides', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  for (let goal = 0; goal < 6; goal++) {
    for (let i = 0; i < 30; i++) { await f.steps(1); mirror.check(); }
    // Native goal celebration and kickoff are replayed by the second engine.
    for (let i = 0; i < 180 && f.room.gameState.state === 2; i++) { await f.steps(1); mirror.check(); }
    for (const key of ['throwInSystem', 'cornerSystem', 'goalKickSystem', 'freeKickSystem', 'penaltySystem']) f.config[key].resetAll();
    const sign = goal % 2 === 0 ? 1 : -1;
    const scorer = f.room.players.find(p => p.team.id === (sign === 1 ? 1 : 2)).id;
    for (const [i, p] of f.room.players.entries()) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -700 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
    }
    if (f.room.gameState.state === 0) {
      f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
      f.room.setPlayerDiscProperties(scorer, { x: -sign * 24, y: 0, xspeed: 0, yspeed: 0 });
      f.input(scorer, 16); await f.steps(2); f.input(scorer, 0); mirror.check();
    }
    assert.equal(f.room.gameState.state, 1);
    const score = (f.room.gameState.redScore ?? 0) + (f.room.gameState.blueScore ?? 0);
    f.room.setDiscProperties(0, { x: sign * 1603, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer, { x: sign * 1578, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer, 16);
    for (let i = 0; i < 20 && (f.room.gameState.redScore ?? 0) + (f.room.gameState.blueScore ?? 0) === score; i++) {
      await f.steps(1); mirror.check();
    }
    f.input(scorer, 0);
    assert.equal((f.room.gameState.redScore ?? 0) + (f.room.gameState.blueScore ?? 0), score + 1);
    for (let i = 0; i < 155; i++) { await f.steps(1); mirror.check(); }
  }
  assert.deepEqual(f.errors, []);
});
