const test = require('node:test');
const assert = require('node:assert/strict');
const { createFoulSystem } = require('../../src/football/rules/foul.system');

function collision({ velocity, victimVelocity = { x: 0, y: 0 }, axis = { x: 30, y: 0 }, ball = false }) {
  const players = [
    { id: 1, team: 1, disc: { pos: { x: 0, y: 0 }, speed: velocity } },
    { id: 2, team: 2, disc: { pos: axis, speed: victimVelocity } },
  ];
  const pending = [];
  const fouls = [];
  const room = { players, getPlayer: id => players.find(p => p.id === id), setPlayerDiscProperties() {} };
  const system = createFoulSystem({
    getRoom: () => room, getCurrentMapType: () => 'match',
    runAfterGameTick: cb => pending.push(cb), onFoul: event => fouls.push(event),
  });
  system.handleSlideStart(1);
  // Simulate the native collision having already removed all approach speed.
  players[0].disc.speed = { x: 0, y: 0 };
  system.handleSlidePlayerCollision({ slidingPlayerId: 1, otherPlayerId: 2 });
  if (ball) system.handleSlideBallContact({ slidingPlayerId: 1 });
  pending.forEach(cb => cb());
  return fouls;
}

test('card decision receives the detached pre-collision movement snapshot', () => {
  const players = [
    { id: 1, team: 1, disc: { pos: { x: 0, y: 0 }, speed: { x: 3, y: 0 } } },
    { id: 2, team: 2, disc: { pos: { x: 30, y: 0 }, speed: { x: 0, y: 0 } } },
  ];
  const ball = { pos: { x: 35, y: 0 }, speed: { x: 2.5, y: 0 } };
  const pending = [];
  let snapshot;
  const room = { players, getPlayer: id => players.find(p => p.id === id),
    getBall: () => ball, setPlayerDiscProperties() {} };
  const system = createFoulSystem({
    getRoom: () => room, getCurrentMapType: () => 'match',
    runAfterGameTick: cb => pending.push(cb),
    decideFoul: candidate => { snapshot = candidate.snapshot; return { isFoul: true, sanction: 'yellow' }; },
  });
  system.handleSlideStart(1);
  players[0].disc.speed = { x: 0, y: 0 };
  players[1].disc.speed = { x: -1, y: 0 };
  ball.speed = { x: 0, y: 0 };
  system.handleSlidePlayerCollision({ slidingPlayerId: 1, otherPlayerId: 2 });
  pending.forEach(cb => cb());

  assert.deepEqual(snapshot.players.find(p => p.id === 2).speed, { x: 0, y: 0 });
  assert.deepEqual(snapshot.ball.speed, { x: 2.5, y: 0 });
});

test('direct impact uses pre-collision speed despite native deceleration', () => {
  const fouls = collision({ velocity: { x: 3, y: 0 } });
  assert.equal(fouls.length, 1);
  assert.equal(fouls[0].impactSpeed, 3);
  assert.equal(fouls[0].impactSource, 'previous_tick');
});
test('glancing contact, light contact and separating motion are not fouls', () => {
  for (const velocity of [{ x: 0.1, y: 5 }, { x: 1, y: 0 }, { x: -3, y: 0 }]) {
    assert.equal(collision({ velocity }).length, 0);
  }
});
test('impact threshold is independent of field direction', () => {
  assert.equal(collision({ velocity: { x: 0, y: -3 }, axis: { x: 0, y: -30 } }).length, 1);
  assert.equal(collision({ velocity: { x: 2, y: 2 }, axis: { x: 30, y: 30 } }).length, 1);
});
test('matching velocities do not create impact and same-tick ball contact still exempts', () => {
  assert.equal(collision({ velocity: { x: 4, y: 0 }, victimVelocity: { x: 4, y: 0 } }).length, 0);
  assert.equal(collision({ velocity: { x: 4, y: 0 }, ball: true }).length, 0);
});
