const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateExpectedGoals } = require('../../src/football/match/expected-goals');

const goal = { x: 1600, minY: -130, maxY: 130 };
const shooter = { id: 1, teamId: 1, position: { x: 1000, y: 0 }, radius: 15 };
const goalkeeper = {
  id: 2, teamId: 2, isGoalkeeper: true, position: { x: 1580, y: 0 }, radius: 15,
};

function xg(origin, players = [shooter, goalkeeper], extra = {}) {
  return calculateExpectedGoals({
    origin, goal, crossingY: 0, speed: 4.7, shooterId: 1, shooterTeamId: 1,
    players, ...extra,
  });
}

test('xG rises for closer and wider-angle chances', () => {
  const close = xg({ x: 1150, y: 0 });
  const far = xg({ x: 300, y: 0 });
  const narrow = xg({ x: 1150, y: 500 }, [
    { ...shooter, position: { x: 1150, y: 500 } }, goalkeeper,
  ], { crossingY: 100 });
  assert.ok(close.value > far.value);
  assert.ok(close.value > narrow.value);
  assert.ok(close.angleDegrees > narrow.angleDegrees);
});

test('goalkeeper, blocking defenders and pressure reduce xG while an open goal raises it', () => {
  const open = xg({ x: 1000, y: 0 }, [shooter]);
  const guarded = xg({ x: 1000, y: 0 });
  const blocked = xg({ x: 1000, y: 0 }, [shooter, goalkeeper,
    { id: 3, teamId: 2, position: { x: 1200, y: 0 }, radius: 15 }],
  { underPressure: true });
  assert.ok(open.value > guarded.value);
  assert.ok(guarded.value > blocked.value);
  assert.deepEqual(blocked.blockers, [3]);
  assert.equal(blocked.goalkeeperId, 2);
});

test('in-match penalties stay in a realistic fixed probability band', () => {
  const penalty = xg({ x: 1295, y: 0 }, [
    { ...shooter, position: { x: 1295, y: 0 } }, goalkeeper,
  ], { restart: 'penalty' });
  assert.ok(penalty.value >= 0.72 && penalty.value <= 0.82);
});
