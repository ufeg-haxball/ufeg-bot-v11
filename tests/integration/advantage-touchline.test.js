const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const teamId of [1, 2]) for (const side of [-1, 1]) for (const mode of ['native_kick', 'throw_in_callback']) {
  test(`team ${teamId}: immediate touchline ${side} exit via ${mode} recalls the free kick`, async t => {
    const decisions = [];
    const f = createFullFlowRoom({ onRefereeDecision: event => decisions.push(event) });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const victim = f.room.players.find(p => p.team.id === teamId).id;
    const offender = f.room.players.find(p => p.team.id !== teamId).id;
    for (const player of f.room.players) {
      f.input(player.id, 0);
      f.room.setPlayerDiscProperties(player.id, { x: -600, y: player.id * 20,
        xspeed: 0, yspeed: 0 });
    }
    f.room.setPlayerDiscProperties(victim, { x: 0, y: side * 675, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, { x: 0, y: side * 700, xspeed: 0, yspeed: 0 });
    await f.steps(1);
    const foul = { id: 123, offenderId: offender, offenderTeamId: 3 - teamId,
      victimId: victim, victimTeamId: teamId, position: { x: 0, y: side * 675 },
      decision: { sanction: 'yellow' } };
    f.config.refereeSystem.handleFoul(foul);
    assert.ok(f.config.refereeSystem.getPendingFoul(), 'the foul starts advantage');
    const messageStart = f.messages.length;
    if (mode === 'native_kick') f.input(victim, 16 | (side === 1 ? 2 : 1));
    else f.config.throwInSystem.awardThrowIn({ teamId: 3 - teamId,
      side: side === 1 ? 'bottom' : 'top', x: 0, reason: 'ball_out' });
    for (let tick = 0; tick < 90 && !f.config.freeKickSystem.isRestartActive(); tick++) await f.steps(1);
    assert.ok(f.config.freeKickSystem.isRestartActive(), JSON.stringify(decisions));
    assert.equal(f.config.throwInSystem.isRestartActive(), false);
    assert.equal(decisions.filter(event => event.type === 'advantage_completed').length, 0);
    assert.equal(f.messages.slice(messageStart).some(message => /TAÇ|THROW.IN/u.test(message.text)), false);
    assert.deepEqual(f.errors, []);
  });
}
