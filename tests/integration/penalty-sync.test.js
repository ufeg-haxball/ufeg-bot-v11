const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const teamId of [1, 2]) test(`crowded in-match penalty first contact and kick stay synchronized for team ${teamId}`, async t => {
  const f = createFullFlowRoom({ enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const client = mirrorRoom(f); t.after(() => client.close());
  const taker = f.room.players.find(p => p.team.id === teamId);
  assert.ok(f.config.penaltySystem.awardPenalty({ teamId, victimId: taker.id }));
  for (let i = 0; i < 301; i++) { await f.steps(1); client.check(); }
  const ball = f.room.getBall(), direction = teamId === 1 ? 1 : -1;
  f.room.setPlayerDiscProperties(taker.id, { x: ball.pos.x - direction * 22, y: ball.pos.y,
    xspeed: direction * 0.3, yspeed: 0 });
  const other = f.room.players.find(p => p.id !== taker.id && p.team.id === teamId);
  f.room.setPlayerDiscProperties(other.id, { x: ball.pos.x + 20, y: ball.pos.y + 10, xspeed: -1, yspeed: -1 });
  await f.steps(1); client.check();
  f.input(taker.id, 16);
  for (let i = 0; i < 90; i++) { await f.steps(1); client.check(); }
  assert.deepEqual(f.errors, []);
});

test('shootout contacts, manual/automatic shots, misses and next maps replay identically', async t => {
  const f = createFullFlowRoom({ matchClockConfig: { durationSeconds: 1 }, enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff(); await f.steps(65); await f.advance(1001);
  const client = mirrorRoom(f); t.after(() => client.close());
  const sh = f.config.shootoutSystem;
  for (const automatic of [false, true]) {
    const taker = sh.state.current.taker.playerId;
    const ballId = sh.getBallDiscId(), ball = f.room.getDisc(ballId);
    f.room.setPlayerDiscProperties(taker, { x: ball.pos.x - 22, y: ball.pos.y, xspeed: 0.3, yspeed: 0 });
    await f.steps(1); client.check();
    if (automatic) f.room.setDiscProperties(ballId, { x: ball.pos.x + 11, yspeed: 0.5, xspeed: 0.2 });
    else f.input(taker, 16);
    for (let i = 0; i < 300; i++) { await f.steps(1); client.check(); }
    f.input(taker, 0);
    if (sh.state.current.status === 'playing') sh.handleTeamGoal(3 - sh.state.current.teamId, 0, {}, ballId);
    await f.advance(3001); await f.advance(1001); await f.steps(2); client.check();
  }
});

test('fourteen players replay a shootout save and next attempt without drift', async t => {
  const f = createFullFlowRoom({ matchClockConfig: { durationSeconds: 1 } });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  await f.steps(65); await f.advance(1001);
  const sh = f.config.shootoutSystem;
  assert.equal(sh.isActive(), true);
  const client = mirrorRoom(f); t.after(() => client.close());
  const ballId = sh.getBallDiscId(), taker = sh.state.current.taker.playerId;
  const b = f.room.getDisc(ballId);
  f.room.setPlayerDiscProperties(taker, { x: b.pos.x - 22, y: b.pos.y, xspeed: 0.3, yspeed: 0 });
  await f.steps(1); client.check();
  f.input(taker, 16); await f.steps(2); f.input(taker, 0); client.check();
  // Actual solver contact with the keeper, rather than calling a goal handler.
  const keeper = sh.state.current.keeper.playerId;
  f.room.setPlayerDiscProperties(keeper, { x: 455, y: 0, xspeed: -6, yspeed: 0 });
  f.room.setDiscProperties(ballId, { x: 432, y: 0, xspeed: 5, yspeed: 0 });
  await f.steps(3); client.check();
  // The map owns rebounds and miss goals. A keeper contact alone is not a
  // scripted miss; complete the save by crossing its native miss goal.
  f.room.setDiscProperties(ballId, { x: 330, y: -70, xspeed: 0, yspeed: -5 });
  for (let i = 0; i < 20 && !sh.state.history.length; i++) { await f.steps(1); client.check(); }
  assert.equal(sh.state.history[0].scored, false);
  await f.advance(3001); await f.advance(1001); await f.steps(5); client.check();
  assert.equal(sh.state.current.teamId, 2);
  assert.deepEqual(f.errors, []);
});
