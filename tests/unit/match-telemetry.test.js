const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatchTelemetry } = require('../../src/football/match/match-telemetry');
function fixture(config = {}) {
  let tick = 0;
  const ball = { pos: { x: 0, y: 100 }, speed: { x: 3, y: 0 }, radius: 8, damping: 0.99 };
  const players = [1, 2, 3].map(id => ({ id, team: id === 3 ? 2 : 1, auth: 'SECRET', conn: 'SECRET',
    disc: { pos: { x: id === 1 ? 0 : 200, y: 100 }, speed: { x: 0, y: 0 }, radius: 15 } }));
  const system = createMatchTelemetry({ getRoom: () => ({ players, getBall: () => ball }),
    getSession: id => ({ uid: `u${id}`, name: `p${id}`, password: 'SECRET', auth: 'SECRET' }),
    getRoles: () => ({ primaryPosition: 'CM' }), getTick: () => tick, config });
  system.begin();
  return { system, ball, players, tick: () => { tick++; system.tick(true); },
    release: () => { system.touch(1, 'kick'); tick++; system.tick(true); },
    travel: () => { for (let i = 0; i < 10; i++) { ball.pos.x += 20; tick++; system.tick(true); } } };
}

test('rating snapshots omit physics history while preserving every rating outcome and detached counters', () => {
  const f = fixture({ frameEveryTicks: 1 });
  f.tick();
  f.system.event('kick', { playerId: 1 });
  f.system.event('ball_release', { playerId: 1, classification: 'shot_candidate',
    prediction: { onTarget: true }, expectedGoals: 0.3, assistedById: 2, assistedByUid: 'u2' });
  f.system.event('pass_result', { playerId: 2, counted: true, completed: false });
  f.system.event('shot_result', { receiverId: 3, shotOutcome: 'save_candidate' });
  const full = f.system.getSnapshot();
  const rating = f.system.getRatingSnapshot();
  assert.deepEqual(rating.playerMetrics, full.playerMetrics);
  assert.deepEqual(rating.events.map(event => event.type), ['ball_release', 'pass_result', 'shot_result']);
  assert.equal(rating.frames, undefined);
  assert.ok(rating.events.every(event => event.snapshot === undefined));
  assert.equal(rating.events[0].expectedGoals, 0.3);
  assert.equal(rating.events[0].assistedByUid, 'u2');
  rating.events[0].prediction.onTarget = false;
  rating.playerMetrics[1].counters.kick = 999;
  assert.deepEqual(f.system.getSnapshot(), full);
  const finished = f.system.finish('ended');
  assert.ok(finished.frames.length > 0);
  assert.ok(finished.events.find(event => event.type === 'ball_release').snapshot.players.length > 0);
  assert.equal(f.system.getRatingSnapshot(), null);
});

test('completed pass records source, receiver, traffic, trajectory and detached roster snapshots', () => {
  const f = fixture(); f.release(); f.travel(); f.system.touch(2, 'contact');
  f.players[0].disc.pos.x = -500;
  const data = f.system.finish('ended');
  const result = data.events.find(e => e.type === 'pass_result');
  assert.equal(result.completed, true);
  assert.equal(result.pathLength, 200);
  assert.equal(data.passNetwork['1:2'].count, 1);
  assert.equal(data.playerMetrics['1'].counters.completedPasses, 1);
  assert.equal(data.events.find(e => e.type === 'kick').snapshot.players[0].position.x, 0);
  assert.ok(!JSON.stringify(data).includes('SECRET'));
});

test('manual ball placement drops pending kicks and flights without manufacturing passes, recoveries or erasing metrics', () => {
  const pending = fixture(); pending.system.touch(1, 'kick');
  pending.ball.pos = { x: 0, y: 0 }; pending.ball.speed = { x: 0, y: 0 };
  pending.system.handleBallPlacement(); pending.tick();
  assert.equal(pending.system.getSnapshot().events.some(e => e.type === 'ball_release'), false);
  const f = fixture(); f.release(); f.travel();
  const before = f.system.getRatingSnapshot();
  f.system.handleBallPlacement(); assert.deepEqual(f.system.getRatingSnapshot(), before);
  f.system.touch(3, 'contact'); f.tick();
  const events = f.system.getSnapshot().events;
  assert.equal(events.some(e => ['pass_result', 'shot_result', 'interception', 'recovery', 'tackle'].includes(e.type)), false);
  assert.equal(events.filter(e => e.type === 'admin_ball_center').length, 1);
});

test('first opponent deflection fails the pass even if a teammate touches next', () => {
  const f = fixture(); f.release(); f.travel();
  f.system.touch(3, 'contact'); f.system.touch(2, 'contact');
  const data = f.system.finish('ended');
  const results = data.events.filter(e => e.type === 'pass_result');
  assert.equal(results.length, 1);
  assert.equal(results[0].outcome, 'opponent_touch');
  assert.equal(results[0].completed, false);
  assert.deepEqual(data.passNetwork, {});
});

test('short contested touches are excluded and the same player touching does not finish a pass', () => {
  const f = fixture(); f.release();
  f.ball.pos.x = 20; f.tick(); f.system.touch(1, 'contact');
  f.system.touch(2, 'contact');
  const data = f.system.finish('ended');
  const results = data.events.filter(e => e.type === 'pass_result');
  assert.equal(results.length, 1);
  assert.equal(results[0].counted, false);
  assert.equal(results[0].outcome, 'excluded_short_or_contested');
});

test('stoppages fail outstanding passes and mark the next release as a set piece', () => {
  const f = fixture(); f.release(); f.travel(); f.system.stoppage('corner');
  f.ball.pos.x = 0; f.system.touch(1, 'kick'); f.tick();
  const data = f.system.finish('ended');
  assert.equal(data.events.find(e => e.type === 'pass_result').outcome, 'stoppage');
  assert.equal(data.events.filter(e => e.type === 'ball_release').at(-1).restart, 'corner');
});

test('the recorded pass endpoint is the exit location, not the teleported restart spot', () => {
  const f = fixture(); f.release(); f.travel();
  f.ball.pos.x = 220;
  f.system.observeBall();
  f.ball.pos = { x: -1450, y: 200 };
  f.system.stoppage('goal_kick');
  const data = f.system.finish('ended');
  const result = data.events.find(event => event.type === 'pass_result');
  assert.deepEqual(result.end, { x: 220, y: 100 });
  assert.equal(result.pathLength, 220);
});

test('shots are versioned estimates and not counted as passes', () => {
  const f = fixture(); f.ball.pos = { x: 1300, y: 0 }; f.ball.speed.x = 5;
  f.release(); f.system.stoppage('goal', { teamId: 1 });
  const data = f.system.finish('ended');
  assert.ok(data.events.some(e => e.type === 'ball_release' && e.prediction?.onTarget));
  assert.equal(data.events.find(e => e.type === 'shot_result').outcome, 'goal');
  assert.equal(data.events.filter(e => e.type === 'pass_result').length, 0);
});

test('kick and goal in the same tick retain one shot, on-target prediction and xG', () => {
  const f = fixture(); f.ball.pos = { x: 1603, y: 0 }; f.ball.speed.x = 0;
  f.system.touch(1, 'kick');
  f.ball.speed.x = 8; f.ball.pos.x = 1611;
  f.system.stoppage('goal', { teamId: 1 });
  f.tick();
  const data = f.system.finish('ended');
  const releases = data.events.filter(e => e.type === 'ball_release');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].prediction.onTarget, true);
  assert.ok(releases[0].expectedGoals > 0);
  assert.equal(data.events.filter(e => e.type === 'shot_result').length, 1);
  assert.equal(data.playerMetrics[1].counters.estimatedShots, 1);
});

test('an own-goal kick in the same tick does not fabricate an attacking shot or xG', () => {
  const f = fixture(); f.ball.pos = { x: -1603, y: 0 };
  f.system.touch(1, 'kick'); f.ball.speed.x = -8; f.ball.pos.x = -1611;
  f.system.stoppage('goal', { teamId: 2 });
  const data = f.system.finish('ended');
  assert.equal(data.events.filter(e => e.type === 'shot_result').length, 0);
  assert.equal(data.events.find(e => e.type === 'ball_release').expectedGoals, null);
});

test('a same-tick finish still attributes xA to the completed-pass provider', () => {
  const f = fixture(); f.release(); f.travel(); f.system.touch(2, 'contact');
  f.ball.pos = { x: 1603, y: 0 }; f.ball.speed.x = 0;
  f.system.touch(2, 'kick'); f.ball.speed.x = 8; f.ball.pos.x = 1611;
  f.system.stoppage('goal', { teamId: 1 });
  const data = f.system.finish('ended');
  const shot = data.events.find(e => e.type === 'ball_release' && e.playerId === 2);
  assert.equal(shot.assistedById, 1);
  assert.ok(shot.expectedGoals > 0);
});

test('a completed pass receives the xG value of the receiver next shot as xA', () => {
  const f = fixture();
  f.release();
  f.travel();
  f.system.touch(2, 'contact');
  f.ball.pos = { x: 1250, y: 0 };
  f.ball.speed = { x: 5, y: 0 };
  f.players[1].disc.pos = { x: 1240, y: 0 };
  f.system.touch(2, 'kick');
  f.tick();
  const data = f.system.finish('ended');
  const shot = data.events.find(event => event.type === 'ball_release'
    && event.playerId === 2 && event.classification === 'shot_candidate');
  assert.ok(shot.expectedGoals > 0 && shot.expectedGoals <= 1);
  assert.equal(shot.expectedGoalsModel.modelVersion, 'geometric-v1');
  assert.equal(shot.assistedById, 1);
  assert.ok(Number.isInteger(shot.sourcePassEventId));
});

test('successful slide recovery and storage caps remain explicit', () => {
  const f = fixture({ maxEvents: 3, maxFrames: 1, frameEveryTicks: 1 });
  f.system.slide(1); f.system.touch(1, 'contact'); f.tick(); f.tick();
  const data = f.system.finish('ended');
  assert.equal(data.playerMetrics['1'].counters.slide_recovery, 1);
  assert.equal(data.events.length, 3);
  assert.ok(data.dropped.events > 0);
  assert.equal(data.frames.length, 1);
  assert.equal(data.dropped.frames, 1);
});
