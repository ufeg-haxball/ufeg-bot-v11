const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { ADMIN_AUTHS } = require('../../config/room/admins.config');

for (const firstGoal of [false, true]) {
  test(`native deciding ${firstGoal ? 'miss' : 'goal'} displays the correct Victory without reloading`, async t => {
    const f = createFullFlowRoom({ shootoutConfig: { initialAttempts: 1, mapTransitionMs: 0 } });
    t.after(() => f.close());
    await f.boot(22); await f.draft(); await f.kickOff();
    f.room.getPlayer(1).auth = ADMIN_AUTHS[0];
    f.config.matchClockSystem.finish('full_time'); await f.advance(1001);
    const system = f.config.shootoutSystem;
    const wins = [], loads = [];
    const end = f.config.onGameEnd;
    f.config.onGameEnd = (...args) => { wins.push(args[0]); return end(...args); };
    const load = f.room.setCurrentStadium;
    f.room.setCurrentStadium = stadium => { loads.push(stadium); return load(stadium); };
    async function shoot(scored) {
      const attempt = system.state.current;
      f.room.setPlayerDiscProperties(attempt.keeper.playerId, { x: 455, y: 300 });
      f.room.setDiscProperties(0, scored
        ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
        : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
      await f.steps(10);
      assert.equal(attempt.status, 'resolved');
    }
    assert.equal(f.room.gameState.scoreLimit, 0);
    await shoot(firstGoal);
    await f.advance(2001);
    assert.equal(system.state.current.teamId, 2);
    assert.equal(f.room.gameState.scoreLimit, 1);
    const stadium = f.room.stadium, game = f.room.gameState, loadCount = loads.length;
    await shoot(!firstGoal);
    await f.steps(220);
    assert.deepEqual(wins, [firstGoal ? 1 : 2]);
    assert.equal(system.state.status, 'finished');
    assert.equal(f.room.stadium, stadium);
    assert.equal(f.room.gameState, game);
    assert.equal(loads.length, loadCount);
    assert.deepEqual(f.errors, []);
  });
}

test('a converted equalizer on match point continues the series without a Victory', async t => {
  const f = createFullFlowRoom({ shootoutConfig: { initialAttempts: 1, mapTransitionMs: 0 } });
  t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff(); f.room.getPlayer(1).auth = ADMIN_AUTHS[0];
  f.config.matchClockSystem.finish('full_time'); await f.advance(1001);
  const system = f.config.shootoutSystem;
  system.handleTeamGoal(1); await f.advance(2001);
  const wins = [], end = f.config.onGameEnd;
  f.config.onGameEnd = (...args) => { wins.push(args[0]); return end(...args); };
  f.room.setPlayerDiscProperties(system.state.current.keeper.playerId, { x: 455, y: 300 });
  f.room.setDiscProperties(0, { x: 445, y: 0, xspeed: 7, yspeed: 0 });
  await f.steps(220);
  assert.deepEqual(wins, []);
  assert.equal(system.isActive(), true);
  assert.deepEqual(system.state.score, { red: 1, blue: 1 });
  assert.equal(system.state.current.teamId, 1);
  assert.equal(f.room.gameState.scoreLimit, 0);
  assert.deepEqual(f.errors, []);
});
