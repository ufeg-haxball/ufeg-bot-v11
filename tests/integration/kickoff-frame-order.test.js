const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getKickoffPosition } = require('../../src/football/players/formation-layout');

for (const side of [1, 2]) test(`team ${side}: post-goal formation writes survive frame-ordered client replay`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  for (const [i, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
  }
  const direction = side === 1 ? 1 : -1;
  f.room.setDiscProperties(0, { x: direction * 1606, y: 0, xspeed: direction * 4, yspeed: 0 });
  let sawGoal = false, sawReset = false;
  for (let i = 0; i < 220; i++) {
    await f.steps(1); mirror.check();
    sawGoal ||= f.room.gameState.state === 2;
    if (!sawReset && sawGoal && f.room.gameState.state === 0) {
      sawReset = true;
      for (const a of f.flow.state.lineup.assignments) {
        const expected = getKickoffPosition(a, f.positions.config.formations[a.formationId].teams[a.teamId]);
        const d = f.room.getPlayerDisc(a.playerId);
        assert.ok(Math.hypot(d.pos.x - expected.x, d.pos.y - expected.y) < 0.001);
      }
    }
  }
  assert.ok(sawGoal); assert.ok(sawReset);
  assert.deepEqual(f.errors, []);
});
