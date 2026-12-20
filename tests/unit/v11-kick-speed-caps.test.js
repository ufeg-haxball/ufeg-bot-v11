const test = require('node:test');
const assert = require('node:assert/strict');
const curveConfig = require('../../config/rules/ball-curve.config');
const goalConfig = require('../../config/rules/goal-kick.config');
const { getGoalKickTargetSpeed, getFreeKickTargetSpeed } = require('../../src/football/ball/goal-kick-power');
const { createBallCurveSystem } = require('../../src/football/ball/ball-curve.system');

const nativeSpeed = 4.7 * 1.7;
const context = { teamId: 1, spot: { x: -1450, y: 0 },
  field: { left: -1600, right: 1600 }, power: goalConfig.chargedKick };
const ballAfterNativeKick = () => ({ speed: { x: nativeSpeed, y: 0 }, damping: 0.99 });
const ordinarySpeed = ratio => Math.min(16,
  nativeSpeed * (1.06 + (1.58 - 1.06) * ratio ** 0.85));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9,
  `expected ${expected}, got ${actual}`);

test('V11 replay: full-charge goal kick from -1450 on the 3200-unit pitch saturates at 23.48', () => {
  close(nativeSpeed, 7.99);
  assert.equal(getGoalKickTargetSpeed(ballAfterNativeKick(), 1, ordinarySpeed(1), context), 23.48);
});

test('V11 replay scale 0.818: minimum-charge free kick is 13.57 on the supplied pitch', () => {
  const speed = getFreeKickTargetSpeed(ballAfterNativeKick(), 0, ordinarySpeed(0), context);
  close(speed, 13.5650576);
  assert.equal(speed.toFixed(2), '13.57');
});

test('V11 replay scale 0.818: full-charge free kick saturates at 19.21', () => {
  const speed = getFreeKickTargetSpeed(ballAfterNativeKick(), 1, ordinarySpeed(1), context);
  close(speed, 19.20664);
  assert.equal(speed.toFixed(2), '19.21');
});

function chargedKick({ corner = false, speed = nativeSpeed, config = curveConfig } = {}) {
  // Hold a stationary ball for the complete production charge interval, then
  // supply the velocity produced by the native kick before invoking its callback.
  const ball = { pos: { x: 0, y: 0 }, radius: 7.8, damping: 0.99,
    speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 } };
  const player = { id: 1, team: { id: 1 }, input: 24,
    disc: { pos: { x: -23, y: 0 }, radius: 15, speed: { x: 1, y: 0 } } };
  const pending = [];
  const room = { players: [player], getBall: () => ball, getPlayer: () => player,
    setDiscProperties(_id, props) {
      if (props.xspeed !== undefined) ball.speed.x = props.xspeed;
      if (props.yspeed !== undefined) ball.speed.y = props.yspeed;
      if (props.xgravity !== undefined) ball.gravity.x = props.xgravity;
      if (props.ygravity !== undefined) ball.gravity.y = props.ygravity;
    } };
  const system = createBallCurveSystem({ getRoom: () => room, config,
    runAfterGameTick: callback => pending.push(callback) });
  for (let tick = 0; tick < Math.round(config.contact.maxSeconds * config.ticksPerSecond); tick++) {
    system.handleGameTick();
  }
  ball.speed.x = speed;
  const result = system.handlePlayerBallKick(player.id, { isSetPiece: corner, corner });
  assert.equal(result.activated, true);
  assert.equal(ball.speed.x, speed, 'the native solver is not changed until its deferred write');
  for (const callback of pending) callback();
  close(Math.hypot(ball.speed.x, ball.speed.y), result.targetSpeed);
  assert.equal(result.spin, null, 'straight contact must not invent spin');
  return result.targetSpeed;
}

test('V11 replay: full-charge corner from a stationary ball reaches its own 17.61 speed cap', () => {
  close(chargedKick({ corner: true }), 17.61);
});

test('V11 replay corner cap leaves the normal charged shot at 12.6242 for native speed 7.99', () => {
  close(chargedKick(), 12.6242);
});

test('V11 replay corner cap does not raise the normal 16 limit when the ball already has momentum', () => {
  assert.equal(chargedKick({ speed: 20 }), 16);
});

test('V11 replay: an unset corner-profile cap falls back to the unchanged normal limit of 16', () => {
  const config = { ...curveConfig, chargedKick: { ...curveConfig.chargedKick,
    corner: { ...curveConfig.chargedKick.corner, maxBallSpeed: null } } };
  assert.equal(chargedKick({ corner: true, config }), 16);
});

test('V11 speed-cap update preserves every spin parameter and both existing bar/boost flags', () => {
  assert.deepEqual(curveConfig.spin, { gravityPerDegree: 0.00463, turnWindowTicks: 3,
    minTurnDegrees: 0.25, maxGravity: 0.056, goalKickGravityScale: 0.57,
    minForwardSpeed: 3.05, maxDurationSeconds: 3.2, endOnCollision: true, kickerCollisionGraceTicks: 2 });
  assert.equal(curveConfig.contact.waiveBarForSetPieces, false);
  assert.equal(curveConfig.freeKickBoostWithoutSpin, false);
  assert.equal(curveConfig.chargedKick.maxBallSpeed, 16);
});
