const test = require('node:test');
const assert = require('node:assert/strict');
const { createPenaltyShot } = require('../../src/football/rules/penalty-shot');

function fixture({ queued = false, onApplied = () => {} } = {}) {
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 7.8, invMass: 1.5 };
  const player = { id: 1, disc: { pos: { x: -22, y: 0 }, radius: 15 } };
  const writes = [], releases = [], jobs = [];
  const room = { stadium: { playerPhysics: { kickStrength: 4.7 } },
    getPlayer: id => id === 1 ? player : null, getDisc: () => ball,
    setDiscProperties(id, properties) {
      writes.push({ id, ...properties });
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      ball.speed = { x: properties.xspeed, y: properties.yspeed };
    } };
  const shot = createPenaltyShot({ getRoom: () => room, onReleased: event => releases.push(event),
    onApplied,
    runAfterGameTick: callback => queued ? jobs.push(callback) : callback() });
  shot.start({ playerId: 1, ballDiscId: 0, origin: { x: 0, y: 0 } });
  function move(x, y = 0) {
    ball.speed = { x: x - ball.pos.x, y: y - ball.pos.y };
    ball.pos = { x, y }; player.disc.pos = { x: x - 22, y };
  }
  return { ball, player, room, shot, writes, releases, jobs, move };
}

test('ten cumulative dribble units release an ordinary-speed automatic pass exactly once', () => {
  const f = fixture();
  f.move(9); f.shot.tick(); assert.equal(f.releases.length, 0);
  f.move(13); f.shot.tick();
  assert.equal(f.ball.pos.x, 10, 'clamp only the pre-shot dribble overshoot');
  assert.equal(f.releases[0].dribbledDistance, 10);
  assert.equal(f.releases[0].automatic, true);
  assert.ok(Math.abs(f.ball.speed.x - 7.05) < 1e-9);
  assert.equal(f.ball.speed.y, 0);
  f.shot.tick(); f.shot.kick(1);
  assert.equal(f.writes.length, 1);
  assert.equal(f.ball.invMass, 1.5);
  assert.ok(f.writes.every(p => !('invMass' in p)));
});

test('direction changes count travelled path and the automatic pass follows the latest movement', () => {
  const f = fixture();
  f.move(6); f.shot.tick();
  f.move(6, 3); f.shot.tick();
  assert.equal(f.releases.length, 0);
  f.move(6, 7); f.shot.tick();
  assert.deepEqual(f.ball.pos, { x: 6, y: 4 });
  assert.ok(Math.abs(f.ball.speed.x) < 1e-9);
  assert.ok(Math.abs(f.ball.speed.y - 7.05) < 1e-9);
});

for (const distance of [0, 2.5, 5, 10]) test(`manual kick after ${distance} units gets proportional extra power`, () => {
  const f = fixture(); f.move(distance);
  f.ball.speed = { x: 6, y: 8 }; // Native kick direction must be preserved.
  assert.equal(f.shot.kick(1), true);
  const expected = 10 * (1 + 0.1 * distance / 10);
  assert.ok(Math.abs(Math.hypot(f.ball.speed.x, f.ball.speed.y) - expected) < 1e-9);
  assert.ok(Math.abs(f.ball.speed.x / f.ball.speed.y - 0.75) < 1e-9);
  assert.equal(f.shot.kick(1), false);
  assert.equal(f.releases.length, 1);
});

test('a moved ball is passed automatically when contact is lost or the dribble stops', () => {
  for (const stopped of [false, true]) {
    const f = fixture(); f.move(5); f.shot.tick();
    if (stopped) f.ball.speed = { x: 0, y: 0 };
    else f.player.disc.pos.x = -100;
    for (let i = 0; i < 6; i++) f.shot.tick();
    assert.equal(f.releases.length, 1);
    assert.equal(f.releases[0].automatic, true);
    assert.equal(f.releases[0].dribbledDistance, 5);
  }
});

test('no movement is not an automatic shot, and remote helper-disc kicks are ignored', () => {
  const f = fixture();
  for (let i = 0; i < 60; i++) f.shot.tick();
  assert.equal(f.releases.length, 0);
  f.player.disc.pos.x = -100;
  assert.equal(f.shot.kick(1), false);
  assert.equal(f.shot.kick(2), false);
});

test('reset, another player touch and map changes invalidate a queued shot', () => {
  for (const change of ['reset', 'opponent', 'map']) {
    const f = fixture({ queued: true }); f.move(16); f.shot.tick();
    if (change === 'reset') f.shot.cancel();
    else if (change === 'opponent') f.shot.contact(2);
    else f.room.stadium = {};
    for (const callback of f.jobs) callback();
    assert.equal(f.writes.length, 0, change);
  }
});

test('automatic release is recorded only after its synchronized velocity write, never after cancellation', () => {
  const events = [];
  const f = fixture({ queued: true, onApplied: event => events.push({ event, speed: f.ball.speed.x }) });
  f.move(16); f.shot.tick();
  assert.equal(events.length, 0);
  f.jobs.shift()();
  assert.ok(Math.abs(events[0].speed - 7.05) < 1e-9);
  f.shot.start({ playerId: 1, ballDiscId: 0, origin: { ...f.ball.pos } });
  f.move(32); f.shot.tick(); f.shot.cancel();
  f.jobs.shift()();
  assert.equal(events.length, 1);
});
