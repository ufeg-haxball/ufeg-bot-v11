const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getKickoffPosition } = require('../../src/football/players/formation-layout');

function assertKickoffPositions(f) {
  for (const assignment of f.flow.state.lineup.assignments) {
    const slots = f.positions.config.formations[assignment.formationId].teams[assignment.teamId];
    const expected = getKickoffPosition(assignment, slots);
    const actual = f.room.getPlayerDisc(assignment.playerId);
    assert.ok(Math.hypot(actual.pos.x - expected.x, actual.pos.y - expected.y) < 0.001,
      `player ${assignment.playerId} must return to ${assignment.slotKey} on team ${assignment.teamId}`);
    assert.equal(actual.speed.x, 0);
    assert.equal(actual.speed.y, 0);
    assert.equal(actual.gravity.x, 0);
    assert.equal(actual.gravity.y, 0);
  }
}

for (const side of [1, 2]) test(`team ${side}: goal celebration and automatic kickoff replay on an independent engine`, async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  const direction = side === 1 ? 1 : -1;
  const scorer = f.room.players.find(p => p.team.id === side).id;
  for (const [i, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
  }
  f.room.setDiscProperties(0, { x: direction * 1603, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(scorer, { x: direction * 1578, y: 0, xspeed: 0, yspeed: 0 });
  f.input(scorer, 16);
  let sawGoal = false, sawReset = false;
  for (let i = 0; i < 220; i++) {
    await f.steps(1); mirror.check();
    sawGoal ||= f.room.gameState?.state === 2;
    if (!sawReset && sawGoal && f.room.gameState?.state === 0) assertKickoffPositions(f);
    sawReset ||= sawGoal && f.room.gameState?.state === 0;
    if (i === 5) f.input(scorer, 0);
  }
  assert.ok(sawGoal); assert.ok(sawReset);
  assert.deepEqual(f.errors, []);
});

test('a goal with fourteen active players survives celebration and kickoff without divergence', async t => {
  const reports = [];
  const f = createFullFlowRoom({ enableSyncDiagnostics: true,
    syncDiagnosticsOptions: { logger: { warn() {} }, writeReport: async (_file, report) => reports.push(report) },
    onSyncDiagnostic() {} });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  for (const [i, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
  }
  f.room.setDiscProperties(0, { x: 1603, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(3, { x: 1578, y: 0, xspeed: 0, yspeed: 0 });
  f.input(3, 16);
  let goal = false, kickoff = false;
  for (let i = 0; i < 260; i++) {
    await f.steps(1); mirror.check();
    goal ||= f.room.gameState?.state === 2;
    if (!kickoff && goal && f.room.gameState?.state === 0) assertKickoffPositions(f);
    kickoff ||= goal && f.room.gameState?.state === 0;
    if (i === 4) f.input(3, 0);
  }
  assert.ok(goal); assert.ok(kickoff);
  // Exercise the real native sync event, not a direct config callback call.
  f.sandbox.setPlayerSync(true, 3);
  await f.settle();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].snapshot.players.find(p => p.id === 3).sync, true);
  f.sandbox.setPlayerSync(false, 3); await f.settle();
  assert.equal(reports.length, 1, 'returning to sync must not create a failure report');
  assert.ok(reports[0].events.some(e => e.kind === 'onTeamGoal'));
  assert.ok(reports[0].events.some(e => e.kind === 'onPositionsReset'));
  assert.equal(reports[0].snapshot.players.length, 14);
  assert.deepEqual(f.errors, []);
});
