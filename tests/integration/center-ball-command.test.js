const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function fixture(t, phase = 'match', options = {}) {
  const announcements = [];
  const f = createFullFlowRoom({ hostOperations: true, onAnnouncement: (...args) => announcements.push(args), ...options });
  t.after(() => f.close());
  await f.boot(phase === 'match' ? 14 : phase === 'little_match' ? 6 : 2);
  if (phase === 'match') await f.draft();
  if (['match', 'little_match'].includes(phase)) await f.kickOff();
  f.room.setPlayerAdmin(1, true);
  return { ...f, announcements };
}
const ballAt = f => ({ ...f.room.getBall().pos });
const positions = f => f.room.players.map(p => [p.id, p.disc && { ...p.disc.pos }]);
function invariant(f) {
  const g = f.room.gameState;
  return { red: g.redScore, blue: g.blueScore, time: g.timeElapsed, phase: g.state,
    pause: g.pauseGameTickCounter, lineup: structuredClone(f.flow.state.lineup),
    teams: f.room.players.map(p => [p.id, p.team.id]), positions: positions(f) };
}
function commandTimer(f, text = '!santra') {
  const before = new Set(f.timers.keys()); f.chat(1, text);
  const added = [...f.timers.values()].filter(timer => !before.has(timer.id));
  assert.equal(added.length, 1); return added[0];
}

for (const phase of ['match', 'little_match']) for (const paused of [true, false]) {
  test(`${phase} !santra: five wall-clock seconds, only the ball moves, paused=${paused}`, async t => {
    const f = await fixture(t, phase);
    if (paused) f.room.setGamePaused(true);
    f.room.setDiscProperties(0, { x: 250, y: 150, xspeed: 3, yspeed: 2, xgravity: .02, ygravity: .01 });
    f.config.playerSessions.get(2).language = 'en'; f.config.playerSessions.get(2).font = 'small';
    const game = f.room.gameState, before = invariant(f), c = mirrorRoom(f, { frameOrdered: true });
    t.after(() => c.close());
    commandTimer(f);
    const notice = f.announcements.find(args => args[1] === 1 && args[0].includes('top 5 saniye'));
    assert.equal(notice[0], '⚽ top 5 saniye sonra santra pozisyonuna konumlandırılacak.');
    assert.equal(notice[2], 0xffffff); assert.equal(notice[3], 'bold');
    const en = f.announcements.find(args => args[1] === 2 && args[0].includes('centre spot'));
    assert.equal(en[2], 0xffffff); assert.equal(en[3], 'small-bold');
    await f.advance(4999); assert.deepEqual(ballAt(f), { x: 250, y: 150 }); c.check();
    await f.advance(1); assert.deepEqual(ballAt(f), { x: 0, y: 0 }); c.check();
    assert.deepEqual({ ...f.room.getBall().speed }, { x: 0, y: 0 });
    assert.deepEqual({ ...f.room.getBall().gravity }, { x: 0, y: 0 });
    assert.equal(f.room.gameState, game); assert.deepEqual(invariant(f), before);
    assert.equal(f.config.centerBallSystem.isPending(), false); assert.deepEqual(f.errors, []);
  });
}

for (const phase of ['match', 'little_match']) for (const kind of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) {
  test(`${phase} !santra clears ${kind} restrictions without resuming, moving players or resetting data`, async t => {
    const f = await fixture(t, phase), rule = f.config[`${kind}System`];
    const actor = f.room.players.find(p => p.team.id === 1).id;
    if (kind === 'throwIn') rule.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'corner') rule.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goalKick') rule.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'freeKick') rule.handleFoul({ victimId: actor, victimTeamId: 1, position: { x: phase === 'match' ? 880 : 600, y: 0 } });
    if (kind === 'penalty') assert.ok(rule.awardPenalty({ side: 'right', victimId: actor, teamId: 1 }));
    assert.ok(rule.state.restart); f.room.setGamePaused(true);
    const before = invariant(f), ledger = f.config.refereeSystem.getState();
    f.config.matchDataSystem?.store.recordCard(actor, 'yellow');
    const cards = f.config.matchDataSystem?.store.get(actor)?.stats.yellowCards;
    const c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
    commandTimer(f); await f.advance(5000); c.check();
    for (const name of ['throwIn', 'corner', 'goalKick', 'freeKick', 'penalty'])
      assert.equal(f.config[`${name}System`].isRestartActive(), false);
    assert.equal(f.config.offsideSystem.state.active, false);
    assert.deepEqual(ballAt(f), { x: 0, y: 0 }); assert.deepEqual(invariant(f), before);
    assert.deepEqual(f.config.refereeSystem.getState().discipline, ledger.discipline);
    if (cards != null) assert.equal(f.config.matchDataSystem.store.get(actor).stats.yellowCards, cards);
    for (const key of ['radius', 'invMass', 'damping', 'bCoef'])
      assert.ok(Math.abs(f.room.getBall()[key] - f.room.stadium.discs[0][key]) < 1e-6, key);
    for (const key of ['cMask', 'cGroup', 'color'])
      assert.equal(f.room.getBall()[key], f.room.stadium.discs[0][key], key);
    f.room.setGamePaused(false); await f.steps(185); c.check();
    assert.equal(f.room.gameState.pauseGameTickCounter, 0); assert.deepEqual(f.errors, []);
  });
}

test('only logged-in admins can schedule; the English alias works and repeated requests keep the original deadline', async t => {
  const f = await fixture(t);
  f.room.setDiscProperties(0, { x: 250, y: 150, xspeed: 0, yspeed: 0 });
  f.chat(2, '!santra'); assert.equal(f.config.centerBallSystem.isPending(), false);
  f.config.playerSessions.get(1).login = false; f.chat(1, '!santra');
  assert.equal(f.config.centerBallSystem.isPending(), false); f.config.playerSessions.get(1).login = true;
  f.chat(1, '!santra extra'); assert.equal(f.config.centerBallSystem.isPending(), false);
  commandTimer(f, '!centerball'); await f.advance(3000);
  const size = f.timers.size; f.chat(1, '!santra'); assert.equal(f.timers.size, size);
  await f.advance(2000); assert.deepEqual(ballAt(f), { x: 0, y: 0 });
});

test('a real goal cancels the placement, while helper-disc goal callbacks do not', async t => {
  const f = await fixture(t), c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
  const timer = commandTimer(f);
  f.config.onTeamGoal(1, 0, {}, 9); assert.equal(f.config.centerBallSystem.isPending(), true);
  const scorer = f.room.players.find(p => p.team.id === 1).id;
  for (const [i, p] of f.room.players.entries())
    f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, { x: 1603, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(scorer, { x: 1578, y: 0, xspeed: 0, yspeed: 0 });
  f.input(scorer, 16); await f.steps(5); f.input(scorer, 0); c.check();
  assert.equal(f.room.gameState.redScore, 1); assert.equal(f.config.centerBallSystem.isPending(), false);
  await f.steps(190); await f.kickOff();
  f.room.setDiscProperties(0, { x: 123, y: 90, xspeed: 0, yspeed: 0 });
  await f.advance(6000); timer.callback(); c.check();
  assert.deepEqual(ballAt(f), { x: 123, y: 90 });
});

test('a new stoppage during the countdown is cleared at the original deadline even if the requesting admin leaves', async t => {
  const f = await fixture(t); f.room.setGamePaused(true);
  commandTimer(f); await f.advance(2000);
  f.config.cornerSystem.awardCorner({ side: 'left', vertical: 'bottom' });
  f.room.kickPlayer(1); await f.settle();
  assert.ok(f.config.cornerSystem.state.restart);
  await f.advance(2999); assert.ok(f.config.cornerSystem.state.restart);
  await f.advance(1); assert.equal(f.config.cornerSystem.state.restart, null);
  assert.deepEqual(ballAt(f), { x: 0, y: 0 });
  assert.ok(f.room.gameState.pauseGameTickCounter > 0);
});

test('!santra cancels an owned penalty retry without an automatic resume or stale respawn', async t => {
  const f = await fixture(t, 'match', { penaltyConfig: { runup: { retryPauseSeconds: 10 } } });
  const p = f.config.penaltySystem;
  p.awardPenalty({ side: 'right', victimId: 1, teamId: 1 }); await f.steps(300);
  const taker = p.state.restart.takerId, ball = f.room.getBall();
  f.room.setPlayerDiscProperties(taker, { x: ball.pos.x - 60, y: ball.pos.y, xspeed: 2, yspeed: 0 });
  await f.steps(2); f.room.setPlayerDiscProperties(taker, { xspeed: .4, yspeed: 0 }); await f.steps(7);
  assert.equal(p.state.restart.phase, 'retry');
  const before = invariant(f), c = mirrorRoom(f, { frameOrdered: true }); t.after(() => c.close());
  commandTimer(f); await f.advance(5000); c.check();
  assert.equal(p.state.restart, null); assert.deepEqual(invariant(f), before);
  assert.deepEqual(ballAt(f), { x: 0, y: 0 });
  await f.advance(11000); c.check();
  assert.deepEqual(ballAt(f), { x: 0, y: 0 }); assert.deepEqual(invariant(f), before);
});

for (const action of ['stop-start', 'map', 'finalize']) test(`stale !santra timer cannot affect a replacement game after ${action}`, async t => {
  const f = await fixture(t), timer = commandTimer(f);
  if (action === 'stop-start') { f.room.stopGame(); f.room.startGame(); }
  if (action === 'map') { await f.config.restartRoom(); await f.settle(); }
  if (action === 'finalize') f.config.finalize();
  assert.equal(f.config.centerBallSystem.isPending(), false);
  const before = ballAt(f); timer.callback(); assert.deepEqual(ballAt(f), before);
});

for (const phase of ['warmup', 'formation', 'shootout']) test(`!santra does not disrupt ${phase}`, async t => {
  const f = await fixture(t, phase === 'warmup' ? 'warmup' : 'match');
  if (phase === 'formation') { await f.config.restartRoom(); await f.settle(); }
  if (phase === 'shootout') { f.config.matchClockSystem.finish('full_time'); await f.advance(1001); await f.steps(1); }
  assert.equal(f.flow.state.phase, phase);
  f.chat(1, '!santra'); assert.equal(f.config.centerBallSystem.isPending(), false);
});
