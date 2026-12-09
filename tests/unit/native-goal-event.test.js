const test = require('node:test');
const assert = require('node:assert/strict');
const { createNativeGoalEventSystem } = require('../../src/room/native-goal-event');
const { minuteLabel } = require('../../src/football/match/match-rating-announcement');

function fixture() {
  const discs = [1603, -4000, -3990].map(x => ({ pos: { x, y: 0 }, cGroup: 128 }));
  const room = { gameState: { physicsState: { discs } } };
  const system = createNativeGoalEventSystem({ getRoom: () => room });
  const goal = { p0: { x: 1609.3, y: -160 }, p1: { x: 1609.3, y: 160 } };
  return { discs, room, system, goal };
}

test('the actual main-ball crossing corrects the next-score-disc callback', () => {
  const f = fixture(); f.system.observe(); f.discs[0].pos.x = 1611;
  const args = f.system.normalize([1, 0, f.goal, 1, f.discs[1], 'custom']);
  assert.equal(args[3], 0); assert.equal(args[4], f.discs[0]);
  assert.equal(args[5], 'custom');
});

test('a helper crossing is never relabeled as a main-ball goal', () => {
  const f = fixture(); f.discs[1].pos.x = 1603;
  f.system.observe(); f.discs[1].pos.x = 1611;
  const args = f.system.normalize([1, 0, f.goal, 2, f.discs[2]]);
  assert.equal(args[3], 1);
});

test('stationary balls, misses, synthetic events and stale stadium frames do not invent a crossing', () => {
  const f = fixture(); f.system.observe();
  const args = [1, 0, f.goal, 1, f.discs[1]];
  assert.equal(f.system.normalize(args), args);
  f.discs[0].pos.y = 300; f.discs[0].pos.x = 1611;
  assert.equal(f.system.normalize(args), args);
  f.room.gameState.physicsState = { discs: f.discs };
  assert.equal(f.system.normalize(args), args);
});

test('displayed minutes never round a sub-two-minute appearance up to two', () => {
  assert.equal(minuteLabel(119 * 60), '1.9');
  assert.equal(minuteLabel(120 * 60 - 1), '1.9');
  assert.equal(minuteLabel(120 * 60), '2');
  assert.equal(minuteLabel(420 * 60), '7');
});
