const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const tied of [false, true]) test(`native timed ${tied ? 'draw' : 'win'} finishes its current frame before result operations`, async t => {
  const finished = [];
  const f = createFullFlowRoom({ hostOperations: true, onMatchDataFinished: m => finished.push(m) });
  let peer; t.after(async () => { peer?.close(); await f.close(); });
  await f.boot(22); await f.draft(); await f.kickOff();
  if (!tied) {
    const scorer = f.room.players.find(p => p.team.id === 1).id;
    for (const [i, p] of f.room.players.entries()) {
      f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 65, y: 400, xspeed: 0, yspeed: 0 });
    }
    f.room.setDiscProperties(0, { x: 1603, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer, { x: 1578, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer, 16); await f.steps(4); f.input(scorer, 0);
    assert.equal(f.room.gameState.redScore, 1);
    await f.steps(185); await f.kickOff();
  }
  peer = mirrorRoom(f, { frameOrdered: true });
  const actor = f.room.players.find(p => p.team.id === 1).id;
  const runner = f.room.players.find(p => p.team.id === 2).id;
  f.room.setDiscProperties(0, { x: -100, y: -100, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(actor, { x: 0, y: 250, xspeed: 1, yspeed: 0 });
  f.input(actor, 24); await f.steps(33); peer.check();
  assert.equal(f.config.slideSystem.isPlayerLocked(actor), true);
  f.room.setPlayerDiscProperties(runner, { x: 300, y: -300, xspeed: .7, yspeed: .2 });
  f.input(runner, 8);
  f.config.matchClockSystem.handleTouch(1);
  f.config.matchClockSystem.state.realTicks = f.config.matchClockSystem.settings.durationSeconds * 60 - 1;
  await f.steps(1); peer.check();
  assert.equal(f.config.matchClockSystem.state.finished, true);
  assert.equal(f.config.shootoutSystem.isActive(), tied);
  assert.equal(finished.length, tied ? 0 : 1);
  for (let i = 0; i < 10; i++) { await f.steps(1); peer.check(); }
  assert.deepEqual(f.errors, []);
});

test('a queued timed result cannot finish a replacement native game', async t => {
  const finished = [];
  const f = createFullFlowRoom({ onMatchDataFinished: match => finished.push(match) });
  t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff();
  f.room.setDiscProperties(0, { x: -100, y: -100, xspeed: 0, yspeed: 0 });
  f.config.matchClockSystem.handleTouch(1);
  f.config.matchClockSystem.state.realTicks = f.config.matchClockSystem.settings.durationSeconds * 60 - 1;
  const oldGame = f.room.gameState;
  f.sandbox.runSteps(1);
  assert.equal(f.config.matchClockSystem.state.finished, true);
  f.room.stopGame(); f.room.startGame(); await f.settle();
  assert.notEqual(f.room.gameState, oldGame);
  assert.equal(f.config.isMatchFinished(), false);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0);
  assert.equal(f.config.shootoutSystem.isActive(), false);
  assert.equal(finished.filter(match => match.reason === 'ended').length, 0);
  assert.deepEqual(f.errors, []);
});
