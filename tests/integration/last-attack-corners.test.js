const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const attacker of [1, 2]) test(`native team ${attacker}: successive corners preserve the last attack and a defensive goal kick ends it`, async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const direction = attacker === 1 ? 1 : -1;
  const id = f.room.players.find(p => p.team.id === attacker).id;
  const clock = f.config.matchClockSystem;
  f.room.setDiscProperties(0, { x: 600 * direction, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(id, { x: 576 * direction, y: 0, xspeed: 0, yspeed: 0 });
  clock.state.realTicks = clock.settings.durationSeconds * clock.settings.ticksPerSecond - 1;
  f.config.onPlayerBallKick(id);
  await f.steps(2);
  assert.equal(clock.state.lastAttackTeam, attacker);
  const side = attacker === 1 ? 'right' : 'left';
  for (let i = 0; i < 6; i++) {
    const corner = f.config.cornerSystem.awardCorner({ side, vertical: i % 2 ? 'top' : 'bottom' });
    assert.equal(corner.teamId, attacker);
    await f.steps(2); await f.settle();
    assert.equal(clock.state.finished, false);
    assert.equal(clock.state.pendingEnd, null);
    assert.equal(f.config.shootoutSystem.isActive(), false);
    f.config.cornerSystem.resetAll(); await f.settle();
  }
  const goalKick = f.config.goalKickSystem.awardGoalKick({ side, vertical: 'top' });
  assert.equal(goalKick.teamId, 3 - attacker);
  await f.settle();
  assert.equal(clock.state.finished, true);
  assert.equal(clock.state.pendingEnd, 'defending_restart');
  assert.equal(f.config.shootoutSystem.isActive(), true, 'a tied result advances only after the defensive restart');
  assert.deepEqual(f.errors, []);
});

for (const attacker of [1, 2]) test(`native team ${attacker}: even an attacking throw-in ends the last attack`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const direction = attacker === 1 ? 1 : -1;
  const id = f.room.players.find(p => p.team.id === attacker).id;
  const clock = f.config.matchClockSystem;
  f.room.setDiscProperties(0, { x: 1000 * direction, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(id, { x: 976 * direction, y: 0, xspeed: 0, yspeed: 0 });
  clock.state.realTicks = clock.settings.durationSeconds * clock.settings.ticksPerSecond - 1;
  f.config.onPlayerBallKick(id); await f.steps(2);
  assert.equal(clock.state.lastAttackTeam, attacker);
  f.config.throwInSystem.awardThrowIn({ teamId: attacker, side: 'top', x: 1000 * direction });
  await f.settle();
  assert.equal(clock.state.finished, true);
  assert.equal(clock.state.pendingEnd, 'attack_stopped');
  assert.deepEqual(f.errors, []);
});
