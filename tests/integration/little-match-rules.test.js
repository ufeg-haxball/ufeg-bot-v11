const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { getCornerDiscId } = require('../../src/football/rules/corner.system');
const { getChargeBarLayers } = require('../../src/football/ball/charge-bar.system');
const { getSlideTrailSlots } = require('../../src/football/players/slide-trail.system');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function fixture(t, count = 8) {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(count);
  assert.equal(f.flow.state.phase, 'little_match');
  await f.kickOff();
  return f;
}

test('little match assigns arrivals immediately and moves the latest arrival from the oversized team', async t => {
  const f = await fixture(t, 6);
  const original = f.room.getPlayer(1).team.id;
  const same = f.room.players.filter(p => p.team.id === original);
  const latest = same.at(-1).id;
  f.room.setPlayerTeam(f.room.players.find(p => p.team.id !== original).id, original);
  await f.settle();
  assert.equal(f.room.getPlayer(latest).team.id, 3 - original);
  await f.join(7);
  assert.ok([1, 2].includes(f.room.getPlayer(7).team.id));
  f.sandbox.playerLeave(1); await f.settle();
  const count = team => f.room.players.filter(p => p.team.id === team).length;
  assert.ok(Math.abs(count(1) - count(2)) <= 1);
  assert.deepEqual(f.errors, []);
});

test('little-match throw-ins use the new touchline and native defender barriers', async t => {
  const f = await fixture(t);
  const rule = f.config.throwInSystem;
  f.room.setDiscProperties(0, { x: 50, y: -530, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(1, { x: 50, y: -510 });
  rule.handlePlayerBallKick(1);
  await f.steps(1);
  f.room.setDiscProperties(0, { x: 50, y: -552, xspeed: 0, yspeed: -2 });
  await f.steps(2);
  assert.ok(rule.state.restart);
  assert.equal(rule.state.restart.teamId, 3 - f.room.getPlayer(1).team.id);
  assert.equal(f.room.getBall().pos.y, -582);
  assert.equal(rule.settings.defenderBarrier.topY, -400);
  assert.deepEqual(f.errors, []);
});

test('all four little-match corners have a 270-unit exclusion disc', async t => {
  const f = await fixture(t);
  const rule = f.config.cornerSystem;
  for (const side of ['left', 'right']) for (const vertical of ['top', 'bottom']) {
    const event = rule.awardCorner({ side, vertical });
    assert.ok(event);
    assert.ok(Math.abs(f.room.getBall().pos.x) < 1040);
    assert.ok(Math.abs(f.room.getBall().pos.y) < 540);
    await f.steps(1);
    assert.equal(f.room.getDisc(getCornerDiscId(f.room.stadium)).radius, 270);
    rule.resetAll();
  }
  assert.deepEqual(f.errors, []);
});

test('little-match fouls set scaled walls and route both penalty areas to the correct spot', async t => {
  const f = await fixture(t);
  const rule = f.config.freeKickSystem;
  const red = f.room.players.find(p => p.team.id === 1).id;
  const blue = f.room.players.find(p => p.team.id === 2).id;
  const foul = (id, team, x) => ({ victimId: id, victimTeamId: team, offenderId: team === 1 ? blue : red,
    offenderTeamId: 3 - team, position: { x, y: 0 }, decision: { sanction: 'none' } });
  const event = rule.handleFoul(foul(red, 1, 670));
  assert.ok(event);
  assert.equal(rule.state.restart.wallPlayerIds.length, 3);
  assert.equal(rule.settings.exclusionArea.radius, 185);
  rule.resetAll();
  for (const [id, team, x] of [[red, 1, 800], [blue, 2, -800]]) {
    rule.handleFoul(foul(id, team, x));
    const penalty = f.config.penaltySystem.state.restart;
    assert.ok(penalty);
    assert.deepEqual({ ...f.room.getBall().pos }, { x: team === 1 ? 830 : -830, y: 0 });
    assert.deepEqual({ ...f.room.getPlayer(penalty.keeperId).disc.pos },
      { x: team === 1 ? 1040 : -1040, y: 0 });
    f.config.penaltySystem.resetAll();
  }
  assert.deepEqual(f.errors, []);
});

test('little-match referee evaluates cards for nearby fouls and restores full-match geometry', async t => {
  const f = await fixture(t);
  const ref = f.config.refereeSystem;
  f.room.setDiscProperties(0, { x: 650, y: 0 });
  f.room.setPlayerDiscProperties(1, { x: 640, y: 0, xspeed: 1 });
  f.room.setPlayerDiscProperties(2, { x: 650, y: 20 });
  // Late arrivals now spawn on the bench. This yellow-card scenario needs
  // two covering defenders on the pitch rather than relying on native spawns.
  f.room.setPlayerDiscProperties(6, { x: 800, y: -50, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(8, { x: 800, y: 50, xspeed: 0, yspeed: 0 });
  const decision = ref.decideFoul({ victimId: 1, offenderId: 2 });
  assert.equal(decision.isFoul, true);
  assert.equal(decision.sanction, 'yellow');
  assert.equal(ref.settings.field.right, 1040);
  f.config.currentMapType = 'match';
  assert.equal(ref.settings.field.right, 1600);
  assert.equal(f.config.cornerSystem.settings.exclusionArea.radius, 450);
  assert.equal(f.config.penaltySystem.settings.sides.left.ball.x, -1295);
  assert.deepEqual(f.errors, []);
});

test('little-match defenders on the bench do not count as covering a clear goal opportunity', async t => {
  const f = await fixture(t);
  // Keep the on-pitch goalkeeper out of the shot corridor. Only the two
  // benched defenders below are candidates for the exclusion check.
  f.room.setPlayerDiscProperties(4, { x: 900, y: -450, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, { x: 650, y: 0 });
  f.room.setPlayerDiscProperties(1, { x: 640, y: 0, xspeed: 1 });
  f.room.setPlayerDiscProperties(2, { x: 650, y: 20 });
  for (const id of [6, 8]) {
    f.room.setPlayerDiscProperties(id, { x: 384, y: 560, xspeed: 0, yspeed: 0 });
    assert.ok(f.room.getPlayerDisc(id).pos.y > 540);
  }
  const decision = f.config.refereeSystem.decideFoul({ victimId: 1, offenderId: 2 });
  assert.equal(decision.isFoul, true);
  assert.equal(decision.sanction, 'red');
  assert.equal(decision.assessment.coveringDefenders, 0);
  assert.deepEqual(f.errors, []);
});

test('native little-match input can launch a slide and charge the curve bar', async t => {
  const f = createFullFlowRoom({ slideConfig: { holdSeconds: 0.05 } });
  t.after(() => f.close());
  await f.boot(6); await f.kickOff();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  f.room.setPlayerDiscProperties(1, { x: 0, y: 300, xspeed: 1, yspeed: 0 });
  f.input(1, 24); await f.steps(5);
  mirror.check();
  assert.equal(f.config.slideSystem.getState().players.get(1)?.phase, 'sliding');
  const slots = getSlideTrailSlots(f.room.stadium);
  assert.equal(slots.length, 18);
  assert.ok(slots.some(slot => slot.discIds.some(id => f.room.getDisc(id).pos.y !== -2000)));
  f.input(1, 0);
  f.room.setDiscProperties(0, { x: -200, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(2, { x: -222, y: 0, xspeed: 0, yspeed: 0 });
  await f.steps(35);
  mirror.check();
  assert.ok(f.config.ballCurveSystem.getState().players.get(2)?.contactTicks >= 30);
  const layers = getChargeBarLayers(f.room.stadium);
  assert.equal(layers.length, 1);
  assert.notEqual(f.room.getDisc(layers[0].startDiscId).pos.y, -2000);
  assert.ok(f.room.stadium.discs.length + 21 <= 255);
  assert.deepEqual(f.errors, []);
});

test('little match never arms an offside pass', async t => {
  const f = await fixture(t);
  f.room.setDiscProperties(0, { x: 0, y: 0 });
  f.room.setPlayerDiscProperties(1, { x: -22, y: 0 });
  f.room.setPlayerDiscProperties(3, { x: 950, y: 0 });
  f.config.offsideSystem.handlePlayerBallKick(1);
  await f.steps(3);
  assert.equal(f.config.offsideSystem.state.pendingPass, null);
  assert.equal(f.config.offsideSystem.state.active, false);
  assert.deepEqual(f.errors, []);
});
