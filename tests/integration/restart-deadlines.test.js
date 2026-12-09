const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function fixture(t, phase) {
  const expired = { corner: [], goalKick: [] }, taken = [];
  const f = createFullFlowRoom({ onCornerExpired: e => expired.corner.push(e),
    onGoalKickExpired: e => expired.goalKick.push(e), onCornerTaken: e => taken.push(e),
    onGoalKickTaken: e => taken.push(e), onThrowInTaken: e => taken.push(e) });
  t.after(() => f.close());
  await f.boot(phase === 'match' ? 14 : 8);
  if (phase === 'match') await f.draft();
  await f.kickOff();
  for (const [index, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -400 + index * 50, y: 300, xspeed: 0, yspeed: 0 });
  }
  return { ...f, expired, taken };
}

for (const phase of ['match', 'little_match']) {
  test(`native ${phase}: throw-ins alternate after each twenty seconds, warning only the owning team`, async t => {
    const f = await fixture(t, phase), rule = f.config.throwInSystem;
    rule.awardThrowIn({ teamId: 1, side: 'top', x: 0, reason: 'ball_out' });
    f.messages.length = 0;
    await f.steps(899);
    assert.equal(f.messages.some(m => m.text.includes('5 saniye')), false);
    await f.steps(1);
    const warnings = f.messages.filter(m => m.text.includes('5 saniye içinde taç'));
    assert.deepEqual(warnings.map(m => m.id).sort((a, b) => a - b),
      f.room.players.filter(p => p.team.id === 1).map(p => p.id).sort((a, b) => a - b));
    await f.steps(300); assert.equal(rule.state.restart.teamId, 2);
    assert.equal(rule.state.restart.elapsedTicks, 0);
    await f.steps(1200); assert.equal(rule.state.restart.teamId, 1);
    assert.equal(f.taken.length, 0); assert.deepEqual(f.errors, []);
  });

  for (const side of ['left', 'right']) test(`native ${phase} ${side}: expired corner becomes opponent goal kick, then ordinary play`, async t => {
    const f = await fixture(t, phase), corner = f.config.cornerSystem, goal = f.config.goalKickSystem;
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    const steps = async n => { for (let i = 0; i < n; i++) { await f.steps(1); mirror.check(); } };
    corner.awardCorner({ side, vertical: 'bottom' });
    const attackingTeam = corner.state.restart.teamId;
    await steps(1199); assert.equal(goal.isRestartActive(), false);
    await steps(1);
    assert.equal(corner.isRestartActive(), false); assert.equal(goal.isRestartActive(), true);
    assert.equal(goal.state.restart.teamId, 3 - attackingTeam);
    assert.equal(goal.state.restart.side, side); assert.equal(goal.state.restart.vertical, 'bottom');
    assert.equal(goal.state.restart.elapsedTicks, 0);
    const ball = f.room.getBall(), spot = { ...ball.pos };
    await steps(1199); assert.equal(goal.isRestartActive(), true);
    await steps(1); assert.equal(goal.isRestartActive(), false);
    assert.deepEqual({ ...ball.pos }, spot);
    const flag = side === 'left' ? goal.settings.defenderBarrier.redGoalDefenderFlag
      : goal.settings.defenderBarrier.blueGoalDefenderFlag;
    for (const p of f.room.players.filter(p => p.disc)) {
      assert.equal(p.disc.cGroup & flag, 0);
      assert.ok(p.disc.invMass > 0.001, 'normal player mass is restored');
    }
    assert.equal(f.expired.corner.length, 1); assert.equal(f.expired.goalKick.length, 1);
    assert.equal(f.taken.length, 0, 'timeouts do not count as actual kicks');
    const attacker = f.room.players.find(p => p.team.id === attackingTeam);
    f.room.setPlayerDiscProperties(attacker.id, { x: spot.x, y: spot.y + 50, xspeed: 0, yspeed: 0 });
    await steps(2);
    assert.ok(Math.abs(attacker.disc.pos.x - spot.x) < 1, 'opponent can remain inside the penalty area');
    assert.equal(goal.isRestartActive(), false); assert.deepEqual(f.errors, []);
  });
}
