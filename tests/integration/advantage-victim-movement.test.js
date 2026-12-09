const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const teamId of [1, 2]) for (const mode of ['no_advantage', 'attacking', 'settled', 'backward']) {
  const advantage = mode !== 'no_advantage';
  const attacking = mode === 'attacking';
  test(`native team ${teamId}: victim movement during ${mode}`, async t => {
    const decisions = [];
    const f = createFullFlowRoom({
      decideFoul: () => ({ isFoul: true, sanction: 'yellow' }),
      onRefereeDecision: event => decisions.push(event),
    });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const victim = f.room.players.find(p => p.team.id === teamId).id;
    const offender = f.room.players.find(p => p.team.id === 3 - teamId).id;
    const direction = teamId === 1 ? 1 : -1;
    for (const player of f.room.players) f.room.setPlayerDiscProperties(player.id,
      { x: 700, y: 400 + player.id * 10, xspeed: 0, yspeed: 0 });
    const speed = mode === 'settled' ? 0 : mode === 'backward' ? -0.5 : 1.5;
    f.room.setPlayerDiscProperties(victim, { x: 10 * direction, y: 0, xspeed: speed * direction, yspeed: 0 });
    f.room.setPlayerDiscProperties(offender, { x: -20 * direction, y: 0, xspeed: 6 * direction, yspeed: 0 });
    f.room.setDiscProperties(0, { x: 20 * direction, y: advantage ? 0 : 400, xspeed: 0, yspeed: 0 });
    f.config.foulSystem.handleSlideStart(offender);
    f.config.foulSystem.handleSlidePlayerCollision({ slidingPlayerId: offender, otherPlayerId: victim });
    await f.settle();
    const started = decisions.filter(event => event.type === 'advantage_started');
    assert.equal(started.length, advantage ? 1 : 0);
    assert.equal(f.config.foulSystem.isPlayerLocked(victim), !attacking);
    if (!attacking) assert.equal(f.config.foulSystem.getState().locks.get(victim).remainingTicks, 120,
      'a non-attacking team retains the full two-second stumble');
    if (advantage) {
      assert.equal(started[0].attacking, attacking);
      assert.equal(f.config.freeKickSystem.isRestartActive(), false);
      assert.equal(f.room.getPlayerDisc(victim).speed.x, speed * direction,
        'the decision must not cut the initial movement speed');
      // A teammate can initiate the attack later while the victim is still
      // stumbling. The remaining lock must then disappear on that tick.
      if (!attacking) {
        const teammate = f.room.players.find(p => p.team.id === teamId && p.id !== victim).id;
        f.room.setPlayerDiscProperties(teammate, { x: 10 * direction, y: -200, xspeed: 1.5 * direction, yspeed: 0 });
        f.room.setDiscProperties(0, { x: 20 * direction, y: -200, xspeed: 1.5 * direction, yspeed: 0 });
        await f.steps(1);
        assert.equal(decisions.filter(event => event.type === 'advantage_attack_started').length, 1);
        assert.equal(f.config.foulSystem.isPlayerLocked(victim), false);
      }
      f.room.setPlayerDiscProperties(victim, { x: -100 * direction, y: -400, xspeed: 1.5 * direction, yspeed: 0 });
      await f.steps(3);
      assert.ok(Math.hypot(f.room.getPlayerDisc(victim).speed.x, f.room.getPlayerDisc(victim).speed.y) > 0.55);
      assert.equal(f.config.foulSystem.isPlayerLocked(victim), false);
    } else assert.equal(f.config.freeKickSystem.isRestartActive(), true);
    assert.deepEqual(f.errors, []);
  });
}
