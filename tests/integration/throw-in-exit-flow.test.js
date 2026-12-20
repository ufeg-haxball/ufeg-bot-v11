const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const entrySide of ['top', 'bottom']) for (const throwTeam of [1, 2]) for (const side of ['left', 'right']) {
  test(`${entrySide} throw-in by team ${throwTeam} retains last touch on a direct ${side} goal-line exit`, async t => {
    const f = createFullFlowRoom({ enableFouls: false, enableSlide: false, enableOffside: false });
    t.after(() => f.close());
    await f.boot(14); await f.draft(); await f.kickOff();
    const { throwInSystem: throws, cornerSystem: corners, goalKickSystem: goalKicks } = f.config;
    const vertical = entrySide === 'top' ? -1 : 1;
    throws.awardThrowIn({ teamId: throwTeam, side: entrySide, x: 0 });
    const taker = f.room.players.find(p => p.team.id === throwTeam);
    f.room.setPlayerDiscProperties(taker.id, { x: 0, y: vertical * 961, xspeed: 0, yspeed: 0 });
    f.config.onPlayerBallKick(taker.id);
    f.room.setDiscProperties(0, { x: 0, y: vertical * 899, xspeed: 0, yspeed: 0 });
    throws.handleGameTick();
    assert.equal(throws.state.restart, null);
    // No further touch: the thrower remains the last player to touch it.
    const sign = side === 'left' ? -1 : 1;
    f.room.setDiscProperties(0, { x: sign * 1590, y: 300 });
    f.config.onGameTick();
    f.room.setDiscProperties(0, { x: sign * 1610, y: 300 });
    f.config.onGameTick();
    const attacking = side === 'left' ? 2 : 1;
    if (throwTeam === attacking) {
      assert.ok(goalKicks.state.restart, 'attacker last touched: goal kick, not a corner');
      assert.equal(corners.state.restart, null);
    } else {
      assert.ok(corners.state.restart, 'defender last touched: corner');
      assert.equal(goalKicks.state.restart, null);
    }
    const event = goalKicks.state.restart ?? corners.state.lastEvent;
    assert.equal(event.lastTouch?.playerId, taker.id);
    assert.deepEqual(f.errors, []);
  });
}
