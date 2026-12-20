const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function retryFixture(t, retryPauseSeconds = 2) {
  const f = createFullFlowRoom({ shootoutRunupConfig: {
    radius: 160, minApproachSpeed: 0.5, minSpeedDrop: 0.1, speedRatio: 0.8,
    memorySeconds: 2, confirmationSeconds: 1 / 60,
    ...(retryPauseSeconds == null ? {} : { retryPauseSeconds }),
  } });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  f.config.matchClockSystem.finish('full_time');
  await f.advance(1001); await f.steps(1);
  const series = f.config.shootoutSystem, attempt = series.state.current;
  const id = attempt.taker.playerId;
  f.room.setPlayerDiscProperties(id, { x: 50, y: 0, xspeed: 1, yspeed: 0 });
  await f.steps(1);
  f.room.setPlayerDiscProperties(id, { xspeed: 0, yspeed: 0 });
  await f.steps(2);
  assert.equal(series.state.status, 'retry');
  assert.equal(attempt.runupWarnings, 1);
  const client = mirrorRoom(f); t.after(() => client.close());
  return { ...f, client, series, attempt };
}

function assertRetried(f) {
  assert.notEqual(f.series.state.current, f.attempt);
  assert.equal(f.series.state.current.taker.playerId, f.attempt.taker.playerId);
  assert.equal(f.series.state.current.runupWarnings, 1);
  assert.deepEqual(f.series.state.attempts, { red: 0, blue: 0 });
  assert.equal(f.series.state.status, 'playing');
  assert.equal(f.series.state.paused, false);
  assert.deepEqual(f.errors, []);
  f.client.check();
}

test('default retry displays its chat warning for one second then reloads without an extra transition', async t => {
  const f = await retryFixture(t, null);
  assert.ok(f.messages.some(m => m.id === f.attempt.taker.playerId
    && /duraklayamazsın|no stopping/u.test(m.text)));
  const stadium = f.room.stadium;
  const game = f.room.gameState;
  // Triggering the violation has already consumed up to two native frames.
  await f.advance(900);
  assert.equal(f.room.stadium, stadium);
  assert.equal(f.series.state.current, f.attempt);
  await f.advance(101);
  assert.notEqual(f.room.gameState, game, 'cached stadium is reloaded into a new native game');
  assertRetried(f);
});

test('owned shootout retry pause expires and reopens the same taker exactly once', async t => {
  const f = await retryFixture(t);
  await f.advance(1900);
  assert.equal(f.series.state.current, f.attempt);
  await f.advance(101);
  assertRetried(f);
  const retry = f.series.state.current;
  await f.advance(3000);
  assert.equal(f.series.state.current, retry);
});

test('shootout retry respects a new admin pause until the admin resumes', async t => {
  const f = await retryFixture(t);
  f.room.setGamePaused(false); f.room.setGamePaused(true);
  const elapsed = f.attempt.elapsedTicks;
  await f.advance(2001); await f.advance(1001);
  await f.steps(180); f.client.check();
  assert.equal(f.series.state.current, f.attempt, 'retry must not restart a manually paused game');
  assert.equal(f.series.state.status, 'retry');
  assert.equal(f.series.state.paused, true);
  assert.ok(f.room.gameState.pauseGameTickCounter > 0);
  assert.equal(f.attempt.elapsedTicks, elapsed);

  f.room.setGamePaused(false);
  await f.steps(180); await f.advance(1001);
  assertRetried(f);
  const retry = f.series.state.current;
  await f.advance(3000);
  assert.equal(f.series.state.current, retry, 'no stale timer may restart the attempt twice');
});

test('resuming an owned shootout pause early does not shorten its retry delay', async t => {
  const f = await retryFixture(t);
  f.room.setGamePaused(false);
  await f.steps(90);
  assert.equal(f.series.state.current, f.attempt);
  await f.steps(90); await f.advance(1001);
  assertRetried(f);
});

test('cancelling a retry waiting for admin resume invalidates timers without unpausing', async t => {
  const f = await retryFixture(t);
  f.room.setGamePaused(false); f.room.setGamePaused(true);
  await f.advance(2001);
  assert.equal(f.series.state.current, f.attempt);
  f.series.cancel('test_cancel');
  await f.advance(10000);
  assert.equal(f.series.state.active, false);
  assert.equal(f.series.state.status, 'cancelled');
  assert.equal(f.series.state.current, f.attempt);
  assert.ok(f.room.gameState.pauseGameTickCounter > 0);
  assert.deepEqual(f.errors, []);
  f.client.check();
});
