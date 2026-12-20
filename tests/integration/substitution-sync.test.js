const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const API = require('node-haxball')();

for (const restart of [false, true]) test(`spectator entry replays native mass and bench state (free kick=${restart})`, async t => {
  const f = createFullFlowRoom({ enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff(); await f.join(17);
  const leaving = f.room.players.find(p => p.team.id === 1 && p.id !== 1);
  f.room.kickPlayer(leaving.id); await f.settle();
  if (restart) f.config.freeKickSystem.handleFoul({ victimId: 1,
    victimTeamId: 1, position: { x: 880, y: 0 } });
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(() => client.close());
  f.chat(f.flow.state.captains[1], '17');
  assert.equal(f.room.getPlayer(17).team.id, 1);
  for (let i = 0; i < 10; i++) { await f.steps(1); client.check(); }
  if (restart) {
    f.config.freeKickSystem.resetAll();
    for (let i = 0; i < 3; i++) { await f.steps(1); client.check(); }
    assert.equal(f.room.getPlayerDisc(17).invMass, 0.5);
  }
  assert.deepEqual(f.errors, []);
});

for (const kind of ['openPlay', 'freeKick', 'corner', 'goalKick', 'paused']) test(`admin spectator entry is ordered after its team event (${kind})`, async t => {
  const f = createFullFlowRoom({ enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff(); await f.join(17);
  f.room.setPlayerAdmin(1, true);
  const leaving = f.room.players.find(p => p.team.id === 1 && p.id !== 1);
  f.room.kickPlayer(leaving.id); await f.settle();
  if (kind === 'freeKick') f.config.freeKickSystem.handleFoul({ victimId: 1,
    victimTeamId: 1, position: { x: 880, y: 0 } });
  if (kind === 'corner') f.config.cornerSystem.awardCorner({ side: 'right', vertical: 'top' });
  if (kind === 'goalKick') f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' });
  if (kind === 'paused') f.room.setGamePaused(true);
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(() => client.close());
  const operation = API.EventFactory.setPlayerTeam(17, 1); operation.byId = 1;
  assert.notEqual(f.config.onOperationReceived(API.OperationType.SetPlayerTeam, operation), false);
  f.sandbox.setPlayerTeam(17, 1, 1);
  client.native.setPlayerTeam(17, 1, 1);
  for (let i = 0; i < 10; i++) { await f.steps(1); client.check(); }
  assert.deepEqual(f.errors, []);
});

test('a queued entry update cannot modify a replacement stadium/game', async t => {
  const f = createFullFlowRoom({ enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff(); await f.join(17);
  const leaving = f.room.players.find(p => p.team.id === 1 && p.id !== 1);
  f.room.kickPlayer(leaving.id); await f.settle();
  f.chat(f.flow.state.captains[1], '17');
  f.room.stopGame(); f.room.startGame();
  await Promise.resolve(); await Promise.resolve();
  // The new game's own kickoff placement may run; old bench physics must not.
  assert.equal(f.room.getPlayerDisc(17).cGroup & 1048576, 0);
  assert.equal(f.room.getPlayerDisc(17).invMass, 0.5);
  assert.notEqual(f.room.getPlayerDisc(17).pos.y, 975);
  assert.deepEqual(f.errors, []);
});
