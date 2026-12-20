const test = require('node:test');
const assert = require('node:assert/strict');
const { createCenterBallSystem } = require('../../src/room/players/center-ball.system');

function fixture() {
  let room = { gameState: { state: 1 }, stadium: {} }, phase = 'match', closed = false, writes = 0;
  const scheduled = [], cancelled = [];
  const system = createCenterBallSystem({ getRoom: () => room, getCurrentMapType: () => phase,
    isClosed: () => closed, resetBall: () => writes++,
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; scheduled.push(timer); return timer; },
    cancelTimeout: timer => cancelled.push(timer) });
  return { system, scheduled, cancelled, get room() { return room; }, get writes() { return writes; },
    setRoom: value => { room = value; }, setPhase: value => { phase = value; }, setClosed: () => { closed = true; } };
}

test('one five-second timeout is coalesced and an obsolete callback cannot consume a newer request', () => {
  const f = fixture(); assert.equal(f.system.request(), 'scheduled');
  assert.equal(f.scheduled[0].delay, 5000); assert.equal(f.system.request(), 'pending');
  assert.equal(f.scheduled.length, 1); const old = f.scheduled[0];
  f.system.cancel(); assert.deepEqual(f.cancelled, [old]);
  assert.equal(f.system.request(), 'scheduled'); old.callback();
  assert.equal(f.system.isPending(), true); assert.equal(f.writes, 0);
  f.scheduled[1].callback(); assert.equal(f.writes, 1); assert.equal(f.system.isPending(), false);
  f.scheduled[1].callback(); assert.equal(f.writes, 1);
});

for (const change of ['room', 'game', 'stadium', 'phase', 'closed', 'goal', 'finalize']) {
  test(`five-second callback is inert after ${change}`, () => {
    const f = fixture(); f.system.request();
    if (change === 'room') f.setRoom({ gameState: { state: 1 }, stadium: {} });
    if (change === 'game') f.room.gameState = { state: 1 };
    if (change === 'stadium') f.room.stadium = {};
    if (change === 'phase') f.setPhase('little_match');
    if (change === 'closed') f.setClosed();
    if (change === 'goal') f.room.gameState.state = 2;
    if (change === 'finalize') f.system.finalize();
    f.scheduled[0].callback(); assert.equal(f.writes, 0); assert.equal(f.system.isPending(), false);
  });
}
