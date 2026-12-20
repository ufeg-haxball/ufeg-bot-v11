const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const paused of [false, true]) test(`V11 continuous replay from empty warmup through draft cancellation, match, shootout and reset; paused=${paused}`, async t => {
  const finished = [];
  const f = createFullFlowRoom({ hostOperations: true, shootoutConfig: { initialAttempts: 1 },
    onMatchDataFinished: match => { if (match.reason === 'ended') finished.push(match); } });
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(async () => { client.close(); await f.close(); });
  let checks = 0;
  const check = () => { client.check(); checks++; assert.deepEqual(f.errors, []); };
  async function step(count) { for (let i = 0; i < count; i++) { await f.steps(1); check(); } }
  async function join(id) { await f.join(id); await f.advance(1001); await step(2); }
  async function leave(id) { f.room.kickPlayer(id); await f.settle(); await f.advance(1001); await step(2); }

  check();
  for (let id = 1; id <= 3; id++) await join(id);
  assert.equal(f.flow.state.phase, 'warmup');
  for (const p of f.room.players) f.input(p.id, 24);
  await step(120);
  assert.equal(f.config.ballCurveSystem.getState().activeSpin, null);
  assert.equal(f.config.slideSystem.getState().players.size, 0);
  for (const p of f.room.players) f.input(p.id, 0);
  await join(4); assert.equal(f.flow.state.phase, 'little_match');
  await f.kickOff(); check();
  for (let id = 5; id <= 13; id++) await join(id);
  assert.equal(f.flow.state.phase, 'little_match');
  if (paused) { f.room.setGamePaused(true); check(); }
  await join(14); assert.equal(f.flow.state.phase, 'formation');
  for (let id = 14; id >= 6; id--) await leave(id);
  assert.equal(f.room.players.length, 5);
  assert.equal(f.flow.state.phase, 'little_match');
  assert.equal(f.positions.state.selectionOpen, false);
  assert.equal(f.flow.state.captainTimer, null);
  assert.equal(f.flow.state.matchStartTimer, null);
  for (let id = 15; id <= 23; id++) await join(id);
  assert.equal(f.flow.state.phase, 'formation');
  for (let id = 24; id <= 31; id++) await join(id);
  assert.equal(f.room.players.length, 22);
  await f.draft(); check();
  assert.equal(f.flow.state.phase, 'match');
  assert.equal(f.room.gameState.pauseGameTickCounter, 0);
  for (const teamId of [1, 2]) {
    const lineup = f.flow.state.lineup.assignments.filter(a => a.teamId === teamId);
    assert.equal(lineup.length, 11); assert.equal(new Set(lineup.map(a => a.slotKey)).size, 11);
  }
  await f.kickOff(); check(); await step(10);
  // Long real-duration gameplay is covered by v11-gameplay-stress. Here the
  // clock is placed one frame before the deadline to isolate map transitions.
  f.config.matchClockSystem.state.realTicks = 53999;
  f.room.setDiscProperties(0, { x: -100, y: -100, xspeed: 0, yspeed: 0 });
  await step(1); await f.advance(4001); check();
  const series = f.config.shootoutSystem;
  assert.equal(f.flow.state.phase, 'shootout');
  assert.equal(series.isActive(), true); assert.equal(finished.length, 0);
  for (const teamId of [1, 2]) {
    const attempt = series.state.current;
    assert.equal(attempt.teamId, teamId);
    f.room.setPlayerDiscProperties(attempt.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, teamId === 1 ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
      : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
    await step(10); assert.equal(attempt.status, 'resolved');
    if (teamId === 1) { await f.advance(2001); await f.advance(1001); check(); }
    else await step(220);
  }
  assert.equal(series.state.status, 'finished');
  assert.deepEqual(series.state.score, { red: 1, blue: 0 });
  assert.equal(finished.length, 1);
  await f.advance(5001); await f.advance(1001); await step(3);
  assert.equal(f.flow.state.phase, 'formation');
  for (const p of [...f.room.players]) await leave(p.id);
  assert.equal(f.flow.state.phase, 'warmup'); assert.equal(f.room.players.length, 0);
  assert.equal(f.config.playerSessions.sessions.size, 0);
  await step(120);
  t.diagnostic(`${checks} complete host/client comparisons, one initial snapshot, no resnapshot across joins, departures or maps.`);
});
