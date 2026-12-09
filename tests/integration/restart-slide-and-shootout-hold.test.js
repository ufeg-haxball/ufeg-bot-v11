const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const kind of ['throw_in', 'corner', 'goal_kick', 'free_kick']) {
  test(`an existing slide completes naturally during ${kind}`, async t => {
    const f = createFullFlowRoom({ enableFouls: false, slideConfig: {
      holdSeconds: 0.05, slideSeconds: 0.5, recoverySeconds: 0.5,
    } }); t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const id = f.room.players.find(p => p.team.id === 2).id;
    f.room.setPlayerDiscProperties(id, { x: 0, y: 300, xspeed: 1, yspeed: 0 });
    f.input(id, 24); await f.steps(5);
    assert.equal(f.config.slideSystem.getState().players.get(id)?.phase, 'sliding');
    if (kind === 'throw_in') f.config.throwInSystem.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    if (kind === 'corner') f.config.cornerSystem.awardCorner({ side: 'right', vertical: 'top' });
    if (kind === 'goal_kick') f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' });
    if (kind === 'free_kick') f.config.freeKickSystem.handleFoul({ victimId: 1, victimTeamId: 1,
      position: { x: 880, y: 0 } });
    assert.equal(f.config.slideSystem.getState().players.get(id)?.phase, 'sliding');
    await f.steps(1);
    assert.ok(f.config.slideSystem.isPlayerLocked(id));
    await f.steps(90);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), false);
    assert.deepEqual(f.errors, []);
  });
}

test('the decisive shootout map remains running until the formation transition', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.config.matchClockSystem.finish('time'); await f.advance(1001);
  const sh = f.config.shootoutSystem;
  assert.equal(sh.state.current.teamId, 1);
  const stadium = f.room.stadium;
  sh.state.score = { red: 3, blue: 0 }; sh.state.attempts = { red: 3, blue: 3 };
  sh.handleTeamGoal(1, 0, {}, 1);
  await f.advance(2000);
  assert.equal(sh.state.status, 'finished');
  assert.equal(f.room.stadium, stadium);
  assert.ok(f.room.gameState, 'do not stop the final penalty stadium');
  await f.advance(4999);
  assert.equal(f.room.stadium, stadium);
  await f.advance(1);
  assert.equal(f.flow.state.phase, 'formation');
  assert.notEqual(f.room.stadium, stadium);
  assert.deepEqual(f.errors, []);
});

for (const scored of [true, false]) test(`a native decisive shootout ${scored ? 'goal' : 'miss'} keeps the existing game running unpaused until formation`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.config.matchClockSystem.finish('time'); await f.advance(1001);
  const sh = f.config.shootoutSystem;
  const stadium = f.room.stadium;
  const game = f.room.gameState;
  sh.state.score = scored ? { red: 2, blue: 0 } : { red: 0, blue: 3 };
  sh.state.attempts = { red: 2, blue: 3 };
  const operations = [];
  for (const name of ['startGame', 'stopGame', 'setCurrentStadium', 'setGamePaused']) {
    const original = f.room[name];
    f.room[name] = (...args) => { operations.push(name); return original(...args); };
  }
  await f.steps(7);
  f.room.setPlayerDiscProperties(sh.state.current.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(sh.getBallDiscId(), scored
    ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
    : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
  for (let i = 0; i < 30 && !sh.state.history.length; i++) await f.steps(1);
  assert.equal(sh.state.history.at(-1)?.scored, scored, JSON.stringify(sh.state.history));
  await f.steps(165); // Includes the native helper goal when the last attempt misses.
  assert.equal(sh.state.status, 'finished');
  await f.steps(120);
  assert.equal(f.room.stadium, stadium);
  assert.equal(f.room.gameState, game);
  assert.equal(game.pauseGameTickCounter, 0, 'keep the final penalty map running normally');
  assert.deepEqual(operations, [], 'do not pause, restart or reload the deciding attempt');
  assert.equal(sh.state.history.length, 1, 'do not prepare or score another attempt');
  await f.steps(215);
  assert.equal(f.flow.state.phase, 'formation');
  assert.notEqual(f.room.stadium, stadium);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0, 'the next formation starts unpaused');
  assert.deepEqual(f.errors, []);
});
