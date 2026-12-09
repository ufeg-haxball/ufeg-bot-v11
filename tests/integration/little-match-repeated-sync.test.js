const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

test('five successive little matches replay goals, final whistles and remixed teams', async t => {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(8);
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(() => client.close());
  const step = async count => {
    for (let i = 0; i < count; i++) { await f.steps(1); client.check(); }
  };
  for (let match = 0; match < 5; match++) {
    const game = f.room.gameState;
    const limit = game.scoreLimit;
    assert.ok(limit > 0);
    const team = match % 2 + 1, sign = team === 1 ? 1 : -1;
    for (let goal = 0; goal < limit; goal++) {
      for (const [index, p] of f.room.players.entries()) {
        f.input(p.id, 0);
        f.room.setPlayerDiscProperties(p.id, { x: -650 + index * 100, y: 350, xspeed: 0, yspeed: 0 });
      }
      const scorer = f.room.players.find(p => p.team.id === team);
      if (game.state === 0) {
        f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
        f.room.setPlayerDiscProperties(scorer.id, { x: -sign * 24, y: 0, xspeed: 0, yspeed: 0 });
        f.input(scorer.id, 16); await step(2); f.input(scorer.id, 0);
      }
      f.room.setDiscProperties(0, { x: sign * 1043, y: 0, xspeed: 0, yspeed: 0 });
      f.room.setPlayerDiscProperties(scorer.id, { x: sign * 1018, y: 0, xspeed: 0, yspeed: 0 });
      f.input(scorer.id, 16); await step(4); f.input(scorer.id, 0);
      await step(180);
    }
    assert.notEqual(f.room.gameState, game);
    assert.equal(f.flow.state.phase, 'little_match');
    assert.equal(f.room.players.length, 8);
    assert.equal(f.config.playerSessions.sessions.size, 8);
    assert.deepEqual(f.errors, []);
  }
});
