const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const phase of ['match', 'little_match']) for (const wall of [true, false]) {
  test(`${phase}: twenty-second ${wall ? 'walled' : 'unwalled'} free-kick expiry resumes native open play`, async t => {
    const expired = [], taken = [];
    const f = createFullFlowRoom({ enableFouls: false, enableSlide: false, enableOffside: false,
      enableMatchData: false, refereeConfig: { positions: { enabled: false } },
      onFreeKickExpired: event => expired.push(event), onFreeKickTaken: event => taken.push(event) });
    t.after(() => f.close());
    await f.boot(phase === 'match' ? 14 : 6);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    assert.equal(f.flow.state.phase, phase);
    for (const [index, p] of f.room.players.entries()) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -850 + index * 100, y: 400, xspeed: 0, yspeed: 0 });
    }
    const originals = f.room.players.map(p => ({ id: p.id, invMass: p.disc.invMass, cGroup: p.disc.cGroup }));
    const victim = f.room.players.find(p => p.team.id === 1).id;
    const award = f.config.freeKickSystem.handleFoul({ victimId: victim, victimTeamId: 1,
      position: { x: wall ? (phase === 'match' ? 880 : 650) : 0, y: 0 } });
    assert.equal(award.wallCount > 0, wall);
    await f.steps(1199);
    assert.equal(f.config.freeKickSystem.isRestartActive(), true);
    const mirror = mirrorRoom(f, { frameOrdered: true });
    t.after(() => mirror.close());
    f.room.setDiscProperties(0, { x: award.spot.x - 35, y: 20, xspeed: 0, yspeed: 0 });
    const ballPosition = { ...f.room.getBall().pos };
    await f.steps(1); mirror.check();
    assert.equal(f.config.freeKickSystem.isRestartActive(), false);
    assert.deepEqual({ ...f.room.getBall().pos }, ballPosition);
    for (const p of originals) {
      assert.equal(f.room.getPlayerDisc(p.id).invMass, p.invMass);
      assert.equal(f.room.getPlayerDisc(p.id).cGroup, p.cGroup);
    }
    assert.equal(expired.length, 1);
    assert.equal(taken.length, 0);
    // The opponent can immediately use the ball after the restriction expires.
    const opponent = f.room.players.find(p => p.team.id === 2).id;
    f.room.setPlayerDiscProperties(opponent, { x: ballPosition.x - 24, y: ballPosition.y, xspeed: 0, yspeed: 0 });
    f.input(opponent, 16);
    for (let tick = 0; tick < 2; tick++) { await f.steps(1); mirror.check(); }
    f.input(opponent, 0);
    assert.ok(Math.hypot(f.room.getBall().speed.x, f.room.getBall().speed.y) > 0);
    assert.equal(taken.length, 0);
    assert.deepEqual(f.errors, []);
  });
}
