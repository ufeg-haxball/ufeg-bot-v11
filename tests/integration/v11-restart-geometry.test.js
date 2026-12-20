const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const pitch = require('../../config/rules/pitch.config');
const { distanceToRectangle } = require('../../src/football/rules/free-kick.system');
const { penaltyDistance } = require('../../src/football/rules/referee-geometry');

async function match(t) {
  const f = createFullFlowRoom({ enableFouls: false, refereeConfig: { positions: { enabled: false } } });
  t.after(() => f.close()); await f.boot(22); await f.draft(); await f.kickOff();
  return f;
}

test('V11 all restart and penalty rules use the supplied pitch and penalty rectangles', () => {
  const penalty = require('../../config/rules/penalty.config');
  for (const name of ['throw-in', 'corner', 'goal-kick', 'referee']) {
    assert.equal(require(`../../config/rules/${name}.config`).field, pitch.field);
  }
  assert.deepEqual(pitch.penaltyAreas.left, { minX: -1740, maxX: -1120, minY: -550, maxY: 550 });
  assert.deepEqual(pitch.penaltyAreas.right, { minX: 1120, maxX: 1740, minY: -550, maxY: 550 });
  assert.equal(require('../../config/rules/goal-kick.config').areas, pitch.penaltyAreas);
  assert.equal(require('../../config/rules/free-kick.config').penaltyAreas, pitch.penaltyAreas);
  for (const side of ['left', 'right']) {
    assert.equal(penalty.sides[side].area, pitch.penaltyAreas[side]);
    assert.equal(penalty.sides[side].ball, pitch.penaltySpots[side]);
    assert.equal(penalty.sides[side].keeper, pitch.goalkeeperSpots[side]);
  }
  assert.equal(require('../../config/rules/offside.config').restartArea.radius, 275);
});

test('referee penalty distance defaults to V11 and accepts the little-match rectangles', () => {
  for (const teamId of [1, 2]) {
    const direction = teamId === 1 ? 1 : -1;
    assert.equal(penaltyDistance({ x: direction * 1100, y: 0 }, teamId), 20);
    assert.equal(penaltyDistance({ x: direction * 1300, y: 550 }, teamId), 0);
    assert.equal(penaltyDistance({ x: direction * 1750, y: 560 }, teamId), Math.hypot(10, 10));
    const little = require('../../config/rules/little-match.config').referee;
    assert.equal(penaltyDistance({ x: direction * 710, y: 0 }, teamId, little), 10);
  }
});

for (const teamId of [1, 2]) for (const [distance, count] of [
  [0.01, 5], [150, 5], [150.01, 4], [275, 4], [275.01, 3], [400, 3], [400.01, 0],
]) test(`V11 team ${teamId}: foul ${distance} units from the penalty area has ${count} wall players`, async t => {
  const f = await match(t), direction = teamId === 1 ? 1 : -1;
  const victim = f.flow.state.lineup.assignments.find(a => a.teamId === teamId && a.slotKey === 'st');
  const spot = { x: direction * (1120 - distance), y: 0 };
  f.config.freeKickSystem.handleFoul({ victimTeamId: teamId, victimId: victim.playerId, position: spot });
  const restart = f.config.freeKickSystem.state.restart;
  assert.equal(restart.wallPlayerIds.length, count);
  assert.equal(restart.exclusiveToVictim, distance <= 400);
  assert.equal(f.room.getDisc(restart.areaDiscId).radius, 275);
  for (const id of restart.wallPlayerIds) {
    assert.notEqual(f.flow.state.lineup.assignments.find(a => a.playerId === id).role, 'goalkeeper');
  }
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) test(`V11 team ${teamId}: diagonal rectangle distance includes the exact 400-unit limit`, async t => {
  const f = await match(t), direction = teamId === 1 ? 1 : -1;
  const victim = f.room.players.find(p => p.team.id === teamId);
  const spot = { x: direction * 880, y: 870 };
  assert.equal(distanceToRectangle(spot, pitch.penaltyAreas[teamId === 1 ? 'right' : 'left']), 400);
  f.config.freeKickSystem.handleFoul({ victimTeamId: teamId, victimId: victim.id, position: spot });
  assert.equal(f.config.freeKickSystem.state.restart.wallPlayerIds.length, 3);
});

for (const teamId of [1, 2]) test(`V11 team ${teamId}: diagonal wall remains outside radius 275 and replays without drift`, async t => {
  const f = await match(t), direction = teamId === 1 ? 1 : -1;
  const victim = f.room.players.find(p => p.team.id === teamId);
  const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
  const spot = { x: direction * 1050, y: 700 };
  f.config.freeKickSystem.handleFoul({ victimTeamId: teamId, victimId: victim.id, position: spot });
  const restart = f.config.freeKickSystem.state.restart;
  assert.equal(restart.wallPlayerIds.length, 4);
  const positions = restart.wallPlayerIds.map(id => ({ ...f.room.getPlayer(id).disc.pos }));
  for (const id of restart.wallPlayerIds) {
    const disc = f.room.getPlayer(id).disc;
    assert.ok(Math.hypot(disc.pos.x - spot.x, disc.pos.y - spot.y) >= 275 + disc.radius);
  }
  for (let i = 0; i < 50; i++) { await f.steps(1); peer.check(); }
  assert.deepEqual(restart.wallPlayerIds.map(id => ({ ...f.room.getPlayer(id).disc.pos })), positions);
  f.room.setPlayerDiscProperties(victim.id, { x: spot.x - direction * 24, y: spot.y, xspeed: 0, yspeed: 0 });
  f.input(victim.id, 16); await f.steps(2); f.input(victim.id, 0); peer.check();
  assert.equal(f.config.freeKickSystem.state.restart, null);
  assert.equal(f.room.getDisc(restart.areaDiscId).radius, 0);
  assert.deepEqual(f.errors, []);
});

for (const side of ['left', 'right']) for (const vertical of ['top', 'bottom']) {
  for (const kind of ['corner', 'goal_kick']) test(`V11 ${side}/${vertical}: real goal-line exit awards ${kind} at the correct point`, async t => {
    const f = await match(t), direction = side === 'left' ? -1 : 1;
    const defenderTeam = side === 'left' ? 1 : 2;
    const lastTeam = kind === 'corner' ? defenderTeam : 3 - defenderTeam;
    const player = f.room.players.find(p => p.team.id === lastTeam);
    const inside = { x: direction * 1590, y: vertical === 'top' ? -700 : 700 };
    f.room.setDiscProperties(0, { ...inside, xspeed: 0, yspeed: 0 });
    for (const system of [f.config.cornerSystem, f.config.goalKickSystem]) {
      system.handleExternalRestartTaken({ playerId: player.id, kind: 'pass', spot: inside });
    }
    const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
    f.room.setDiscProperties(0, { x: direction * 1615, y: inside.y, xspeed: 0, yspeed: 0 });
    await f.steps(1); peer.check();
    const system = kind === 'corner' ? f.config.cornerSystem : f.config.goalKickSystem;
    const restart = system.state.restart;
    assert.ok(restart);
    assert.equal(restart.teamId, kind === 'corner' ? 3 - defenderTeam : defenderTeam);
    const expected = kind === 'corner' ? { x: direction * 1581, y: vertical === 'top' ? -875 : 875 }
      : { x: direction * 1450, y: vertical === 'top' ? -200 : 200 };
    assert.deepEqual({ ...f.room.getBall().pos }, expected);
    if (kind === 'corner') assert.equal(f.room.getDisc(restart.areaDiscId).radius, 450);
    for (let i = 0; i < 8; i++) { await f.steps(1); peer.check(); }
    assert.deepEqual({ ...f.room.getBall().pos }, expected);
    assert.deepEqual(f.errors, []);
  });
}

for (const side of ['top', 'bottom']) test(`V11 ${side}: the full ball crossing y=900 awards the opponent a throw-in`, async t => {
  const f = await match(t), direction = side === 'top' ? -1 : 1;
  const lastToucher = f.room.players.find(p => p.team.id === 2);
  f.room.setPlayerDiscProperties(lastToucher.id, { x: 250, y: direction * 866, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, { x: 250, y: direction * 890, xspeed: 0, yspeed: 0 });
  const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
  f.input(lastToucher.id, 16); await f.steps(1); f.input(lastToucher.id, 0); peer.check();
  f.room.setDiscProperties(0, { x: 250, y: direction * 905, xspeed: 0, yspeed: 0 });
  await f.steps(1); peer.check();
  assert.equal(f.config.throwInSystem.state.restart, null);
  f.room.setDiscProperties(0, { x: 250, y: direction * 912, xspeed: 0, yspeed: 0 });
  await f.steps(1); peer.check();
  assert.equal(f.config.throwInSystem.state.restart.teamId, 1);
  assert.equal(f.config.throwInSystem.state.restart.side, side);
  assert.deepEqual({ ...f.room.getBall().pos }, { x: 250, y: direction * 938 });
  assert.deepEqual(f.errors, []);
});
