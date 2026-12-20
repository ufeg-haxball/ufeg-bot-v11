const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { getKickoffPosition } = require('../../src/football/players/formation-layout');

test('initial and post-goal kickoffs restore the chosen formation on the match pitch', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft();
  const check = () => {
    for (const a of f.flow.state.lineup.assignments) {
      const slots = f.positions.config.formations[a.formationId].teams[a.teamId];
      const expected = getKickoffPosition(a, slots), actual = f.room.getPlayerDisc(a.playerId).pos;
      assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 1, JSON.stringify({ a, expected, actual }));
    }
  };
  check(); await f.kickOff();
  f.room.setDiscProperties(0, { x: 1595, y: 0, xspeed: 8, yspeed: 0 });
  await f.steps(200);
  assert.equal(f.room.gameState.redScore, 1);
  assert.equal(f.room.gameState.state, 0);
  check();
  assert.ok(!f.messages.some(m => m.text.includes('Ana maç başlıyor')));
});

test('only a walled free kick moves the defending goalkeeper; non-wall outfield players stay put', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const assignments = f.flow.state.lineup.assignments;
  const victim = assignments.find(a => a.teamId === 1 && a.role === 'forward');
  const defendingKeeper = assignments.find(a => a.teamId === 2 && a.role === 'goalkeeper');
  const defendingBack = assignments.find(a => a.teamId === 2 && a.role === 'defender');
  for (const a of assignments) f.room.setPlayerDiscProperties(a.playerId,
    { x: a.teamId === 1 ? -800 : 200, y: (a.playerId % 3 - 1) * 300, xspeed: 0, yspeed: 0 });
  const before = { ...f.room.getPlayerDisc(defendingBack.playerId).pos };
  const free = f.config.freeKickSystem;
  free.handleFoul({ victimTeamId: 1, victimId: victim.playerId, position: { x: -300, y: 0 } });
  assert.equal(free.isRepositioning(defendingBack.playerId), false);
  assert.deepEqual({ ...f.room.getPlayerDisc(defendingBack.playerId).pos }, before);
  free.resetAll();
  const event = free.handleFoul({ victimTeamId: 1, victimId: victim.playerId, position: { x: 800, y: 0 } });
  assert.ok(event.wallCount > 0);
  assert.equal(free.isRepositioning(defendingKeeper.playerId), true);
  assert.equal(free.isRepositioning(defendingBack.playerId), false);
  assert.deepEqual({ ...f.room.getPlayerDisc(defendingBack.playerId).pos }, before);
  await f.steps(50);
  assert.ok(Math.abs(f.room.getPlayerDisc(defendingKeeper.playerId).pos.x - 1575) < 3);
  const back = f.room.getPlayerDisc(defendingBack.playerId);
  assert.deepEqual({ ...back.pos }, before, 'defenders are not moved toward the foul');
  assert.equal(free.isRepositioning(defendingBack.playerId), false);
  assert.ok(Number.isFinite(back.pos.x) && Number.isFinite(back.pos.y));
});
