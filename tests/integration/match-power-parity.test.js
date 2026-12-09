const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const curveConfig = require('../../config/rules/ball-curve.config');

async function launch(phase, kind, team, charge, vertical = 'top') {
  const f = createFullFlowRoom({ hostOperations: true, enableSlide: false, enableFouls: false,
    refereeConfig: { positions: { enabled: false } } });
  try {
    await f.boot(phase === 'match' ? 14 : 6);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    for (const [i, p] of f.room.players.entries()) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -600 + i * 70, y: 450, xspeed: 0, yspeed: 0 });
    }
    const actor = f.room.players.find(p => p.team.id === team).id;
    const sign = team === 1 ? 1 : -1;
    if (kind === 'goalKick') f.config.goalKickSystem.awardGoalKick({
      side: team === 1 ? 'left' : 'right', vertical });
    else f.config.freeKickSystem.handleFoul({ victimId: actor, victimTeamId: team,
      position: { x: 0, y: 0 } });
    const spot = { ...f.room.getBall().pos };
    f.room.setPlayerDiscProperties(actor, { x: spot.x - sign * 25, y: spot.y, xspeed: 0, yspeed: 0 });
    const minimum = Math.round(curveConfig.contact.minSeconds * 60);
    const maximum = Math.round(curveConfig.contact.maxSeconds * 60);
    await f.steps(minimum + Math.round(charge * (maximum - minimum)));
    let result;
    const original = f.config.ballCurveSystem.handlePlayerBallKick;
    f.config.ballCurveSystem.handlePlayerBallKick = (...args) => (result = original(...args));
    f.input(actor, 16);
    await f.steps(1);
    assert.equal(result?.activated, true);
    assert.deepEqual(f.errors, []);
    const ball = f.room.getBall();
    return { targetSpeed: result.targetSpeed, chargeRatio: result.chargeRatio,
      speed: { ...ball.speed }, gravity: { ...ball.gravity } };
  } finally { await f.close(); }
}

for (const team of [1, 2]) test(`bottom goalKick team ${team}: main power reference keeps the real restart placement`, async () => {
  assert.deepEqual(await launch('little_match', 'goalKick', team, .5, 'bottom'),
    await launch('match', 'goalKick', team, .5, 'bottom'));
});

for (const kind of ['goalKick', 'freeKick']) for (const team of [1, 2]) {
  for (const charge of [0, .5, 1]) {
    test(`${kind} team ${team}, charge ${charge}: little and main power are identical`, async () => {
      const main = await launch('match', kind, team, charge);
      const little = await launch('little_match', kind, team, charge);
      assert.deepEqual(little, main);
    });
  }
}
