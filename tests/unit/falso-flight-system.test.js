const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../config/rules/ball-curve.config');
const { createBallCurveSystem } = require('../../src/football/ball/ball-curve.system');
const { createPenaltyCurveSystem } = require('../../src/football/ball/penalty-curve.system');

function fixture(customConfig = config) {
  const pending = [], writes = [];
  const ball = { pos: { x: 0, y: 0 }, radius: 10, speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 }, damping: 0.99 };
  const player = { id: 7, team: { id: 1 }, input: 24,
    disc: { pos: { x: 25, y: 0 }, radius: 15, speed: { x: 1, y: 0 } } };
  const room = { players: [player], getBall: () => ball, getPlayer: () => player,
    setDiscProperties(id, props) {
      writes.push({ ...props });
      for (const [key, target, axis] of [['xspeed', 'speed', 'x'], ['yspeed', 'speed', 'y'],
        ['xgravity', 'gravity', 'x'], ['ygravity', 'gravity', 'y']]) {
        if (key in props) ball[target][axis] = props[key];
      }
    } };
  const system = createBallCurveSystem({ getRoom: () => room, config: customConfig,
    runAfterGameTick: callback => pending.push(callback) });
  const flush = () => { while (pending.length) pending.shift()(); };
  let angle = 0;
  const orbit = delta => {
    angle += delta;
    player.disc.pos = { x: 25 * Math.cos(angle), y: 25 * Math.sin(angle) };
    player.disc.speed = { x: -Math.sin(angle), y: Math.cos(angle) };
  };
  const tick = (delta = 0) => { orbit(delta); system.handleGameTick(); flush(); };
  const charge = (count = 45) => { for (let i = 0; i < count; i++) tick(); };
  const kick = (options = {}) => {
    ball.speed = { x: 7.05, y: 0 };
    return system.handlePlayerBallKick(7, options);
  };
  return { ball, player, room, system, pending, writes, flush, orbit, tick, charge, kick };
}

for (const gap of [1, 4, 6, 7]) test(`charge tolerates ${gap} missed frames without inventing a turn`, () => {
  const f = fixture();
  f.charge();
  for (let i = 0; i < gap; i++) {
    f.player.disc.pos.x = 45;
    f.system.handleGameTick();
    f.flush();
  }
  f.tick(Math.PI / 12);
  assert.equal(f.system.getState().players.get(7).contactTicks, gap <= 6 ? 46 : 1);
  const result = f.kick();
  assert.equal(result.activated, gap <= 6);
  assert.ok(!result.spin);
});

test('a fresh turn after recontact still generates the signed real curve', () => {
  for (const direction of [-1, 1]) {
    const f = fixture();
    f.charge();
    f.player.disc.pos.x = 50;
    f.system.handleGameTick();
    f.tick(Math.PI / 12);
    f.tick(direction * 0.02);
    const { spin } = f.kick();
    assert.ok(Math.abs(spin.curveGravity.y - direction * 0.02 * 180 / Math.PI * 0.00463) < 1e-12);
  }
});

test('constant falso: fixed launch gravity, synchronized writes only at launch and finish', () => {
  const f = fixture(); f.charge();
  for (const delta of [0.01, 0.02, 0.03]) f.tick(delta);
  const result = f.kick();
  assert.ok(result.spin);
  assert.deepEqual(f.ball.gravity, { x: 0, y: 0 }, 'no direct collision-solver mutation');
  f.flush();
  const expected = 0.06 * 180 / Math.PI * 0.00463;
  assert.ok(Math.abs(f.ball.gravity.y - expected) < 1e-12);
  assert.ok(Math.abs(f.ball.gravity.x) < 1e-12);
  const initial = { ...f.ball.gravity }, writeCount = f.writes.length;
  for (let i = 0; i < 30; i++) f.tick();
  assert.deepEqual(f.ball.gravity, initial);
  assert.equal(f.writes.length, writeCount, 'no gravity or speed rewrites in flight');
  f.ball.speed = { x: 3, y: 9 }; f.tick();
  assert.equal(f.system.getState().activeSpin, null, 'ends on forward speed, not total speed');
  assert.deepEqual(f.ball.gravity, { x: 0, y: 0 });
});

test('constant falso: recent-frame window expires and same-frame kick does not dilute it', () => {
  const f = fixture(); f.charge();
  f.tick(0.01); f.tick(0.02); f.tick(0.03);
  const spin = f.kick().spin;
  assert.ok(Math.abs(spin.turnAmount - 0.06) < 1e-12);
  const stale = fixture(); stale.charge(); stale.tick(0.05);
  stale.tick(); stale.tick(); stale.tick();
  assert.equal(stale.kick().spin, null, 'a three-frame-old turn cannot activate falso');
});

test('constant falso: two samples in one physics frame add without evicting older frames', () => {
  const f = fixture(); f.charge(); f.tick(0.01); f.tick(0.02); f.tick(0.03);
  f.orbit(0.04);
  const spin = f.kick().spin;
  assert.ok(Math.abs(spin.turnAmount - 0.10) < 1e-12);
});

test('constant falso: strength is charge independent, goal-kick scaling and opposite turns are correct', () => {
  const results = [];
  for (const count of [40, 187]) {
    const f = fixture(); f.charge(count); f.tick(0.01); f.tick(0.02); f.tick(0.03);
    results.push(f.kick().spin.magnitude);
  }
  assert.ok(Math.abs(results[0] - results[1]) < 1e-12);
  const f = fixture(); f.charge(); f.tick(-0.01); f.tick(-0.02); f.tick(-0.03);
  const spin = f.kick({ isSetPiece: true, goalKick: {} }).spin;
  assert.equal(spin.direction, -1);
  assert.ok(spin.curveGravity.y < 0);
  assert.ok(Math.abs(spin.magnitude - results[0] * 0.57) < 1e-12);
});

for (const surface of [false, true]) test(`constant falso: ${surface ? 'surface' : 'player'} collision stops without fading and restores base gravity`, () => {
  const f = fixture(); f.ball.gravity = { x: 0.002, y: -0.001 };
  f.charge(); f.tick(0.03); f.kick(); f.flush();
  if (surface) f.system.handleCollisionDiscVsSurface(0);
  else f.system.handleCollisionDiscVsDisc(0, null, 8, 8);
  assert.equal(f.system.getState().activeSpin, null);
  f.flush();
  assert.deepEqual(f.ball.gravity, { x: 0.002, y: -0.001 });
});

test('constant falso: maximum duration, pause, and kicker collision grace', () => {
  const f = fixture(); f.charge(); f.tick(0.03); f.kick(); f.flush();
  f.system.handleCollisionDiscVsDisc(0, null, 7, 7);
  assert.ok(f.system.getState().activeSpin);
  f.system.handleGamePauseChange(true);
  for (let i = 0; i < 200; i++) f.tick();
  assert.equal(f.system.getState().activeSpin.elapsedTicks, 0);
  f.system.handleGamePauseChange(false);
  for (let i = 0; i < 192; i++) f.tick();
  assert.equal(f.system.getState().activeSpin, null);
  assert.deepEqual(f.ball.gravity, { x: 0, y: 0 });
});

test('constant falso: reset invalidates pending launch; straight charged kicks and direction release remain distinct', () => {
  const f = fixture(); f.charge(); f.tick(0.03); f.kick();
  f.system.resetAll(); f.flush();
  assert.deepEqual(f.ball.speed, { x: 7.05, y: 0 });
  assert.deepEqual(f.ball.gravity, { x: 0, y: 0 });
  f.charge(); assert.equal(f.kick().spin, null); f.flush();
  assert.ok(f.ball.speed.x > 7.05);
  f.charge(); f.tick(0.03); f.player.input = 16;
  assert.equal(f.kick().reason, 'direction_released'); f.flush();
  assert.deepEqual(f.ball.speed, { x: 7.05, y: 0 });
});

test('constant falso: snapshots do not expose mutable turn samples', () => {
  const f = fixture(); f.charge(); f.tick(0.03);
  f.system.getState().players.get(7).turnSamples[0].delta = 99;
  assert.ok(f.kick().spin.magnitude < config.spin.maxGravity);
});

test('constant falso: penalty multiplier scales gravity without altering release speed', () => {
  const f = fixture();
  const penalty = createPenaltyCurveSystem({ getRoom: () => f.room, getBall: () => f.ball,
    getBallDiscId: () => 0, runAfterGameTick: callback => f.pending.push(callback) });
  penalty.startDribble(7);
  for (let i = 0; i < 3; i++) { f.orbit(0.01); penalty.handleGameTick(); f.flush(); }
  f.ball.speed = { x: 9, y: 0 };
  const result = penalty.handleShotApplied({ playerId: 7 }); f.flush();
  assert.ok(result.spin);
  assert.ok(Math.abs(result.spin.magnitude - 0.03 * 180 / Math.PI * 0.00463 * 0.35) < 1e-12);
  assert.deepEqual(f.ball.speed, { x: 9, y: 0 });
});
