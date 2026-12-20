const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getFreeKickDiscId } = require('../../src/football/rules/free-kick.system');

test('little-match repeated free-kick cleanup skips only exact native no-ops', async t => {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(8); await f.kickOff();
  const client = mirrorRoom(f, { frameOrdered: true });
  t.after(() => client.close());
  let writes = 0;
  const original = f.room.setDiscProperties;
  f.room.setDiscProperties = (...args) => { writes++; return original(...args); };
  for (let i = 0; i < 100; i++) f.config.freeKickSystem.resetAll();
  assert.equal(writes, 0);
  const id = getFreeKickDiscId(f.room.stadium);
  for (const properties of [{ x: 5 }, { xspeed: 1 }, { xgravity: 1 }, { damping: .9 }, { radius: 185 }]) {
    f.room.setDiscProperties(id, properties);
    const before = writes;
    f.config.freeKickSystem.resetAll();
    assert.equal(writes, before + 1, 'native changes invalidate the no-op check');
    client.check();
  }
  await f.steps(2); client.check();
});

for (const phase of ['little_match', 'match']) for (const team of [1, 2]) {
  for (const contact of ['kick', 'body', 'goal']) {
    test(`${phase}: team ${team} advantage recalled by native ${contact} stays synchronized`, async t => {
      const decisions = [];
      const f = createFullFlowRoom({ hostOperations: true,
        decideFoul: () => ({ isFoul: true, sanction: 'yellow' }),
        onRefereeDecision: event => decisions.push(event) });
      t.after(() => f.close());
      await f.boot(phase === 'match' ? 14 : 8);
      if (phase === 'match') await f.draft();
      await f.kickOff();
      const client = mirrorRoom(f, { frameOrdered: true });
      t.after(() => client.close());
      const direction = team === 1 ? 1 : -1;
      const victim = f.room.players.find(p => p.team.id === team);
      const offender = f.room.players.find(p => p.team.id === 3 - team);
      for (const [index, p] of f.room.players.entries()) {
        f.input(p.id, 0);
        f.room.setPlayerDiscProperties(p.id, { x: -650 + index * 80, y: 350,
          xspeed: 0, yspeed: 0 });
      }
      f.room.setPlayerDiscProperties(victim.id, { x: 10 * direction, y: 0, xspeed: 0 });
      f.room.setPlayerDiscProperties(offender.id, { x: 0, y: 0, xspeed: 5 * direction });
      f.room.setDiscProperties(0, { x: 10 * direction, y: 0, xspeed: 0, yspeed: 0 });
      f.config.foulSystem.handleSlideStart(offender.id);
      f.config.foulSystem.handleSlidePlayerCollision({ slidingPlayerId: offender.id, otherPlayerId: victim.id });
      await f.settle();
      assert.ok(decisions.some(e => e.type === 'advantage_started'));
      assert.ok(f.config.refereeSystem.getPendingFoul());
      client.check();
      // The opposing player's kick callback runs inside the native solver.
      // Recalling a restart there must not relocate discs mid-physics.
      f.room.setPlayerDiscProperties(victim.id, { x: -200 * direction, y: 0, xspeed: 0 });
      const ballX = contact === 'goal' ? -direction * (phase === 'match' ? 1606 : 1046) : 100 * direction;
      f.room.setPlayerDiscProperties(offender.id, { x: contact === 'goal' ? ballX + 24 * direction
        : (contact === 'kick' ? 76 : 78) * direction,
        y: 0, xspeed: contact === 'body' ? direction : 0, yspeed: 0 });
      f.room.setDiscProperties(0, { x: ballX, y: 0, xspeed: 0, yspeed: 0 });
      f.input(offender.id, contact === 'body' ? 0 : 16);
      for (let tick = 0; tick < 5; tick++) { await f.steps(1); client.check(); }
      if (contact === 'body') {
        assert.ok(f.config.refereeSystem.getPendingFoul(), 'a deflection alone is not possession');
        for (let i=0; i<45 && f.config.refereeSystem.getPendingFoul(); i++) {
          await f.steps(1); client.check();
        }
      }
      assert.ok(decisions.some(e => e.type === 'advantage_recalled'
        && e.reason === (contact === 'goal' ? 'opponent_goal' : contact === 'body' ? 'lost_advantage' : 'opponent_touch')));
      assert.equal(f.config.freeKickSystem.isRestartActive(), true);
      f.input(offender.id, 0);
      if (contact === 'goal') {
        assert.ok(f.room.gameState.pauseGameTickCounter > 0, 'native score discrepancy must pause play');
        for (let tick = 0; tick < 200; tick++) { await f.steps(1); client.check(); }
        assert.deepEqual(f.errors, []);
        return;
      }
      f.room.setGamePaused(true);
      for (let tick = 0; tick < 10; tick++) { await f.steps(1); client.check(); }
      f.room.setGamePaused(false);
      for (let tick = 0; tick < 120; tick++) { await f.steps(1); client.check(); }
      for (let tick = 0; tick < 120; tick++) { await f.steps(1); client.check(); }
      const spot = { ...f.room.getBall().pos };
      // A legal kick still releases the restart and every temporary mass/mask.
      f.config.foulSystem.releaseVictim(victim.id);
      f.room.setPlayerDiscProperties(victim.id, { x: spot.x - direction * 24,
        y: spot.y, xspeed: 0, yspeed: 0 });
      f.input(victim.id, 16);
      await f.steps(1); client.check();
      f.input(victim.id, 0);
      assert.equal(f.config.freeKickSystem.isRestartActive(), false);
      for (let tick = 0; tick < 30; tick++) { await f.steps(1); client.check(); }
      assert.deepEqual(f.errors, []);
    });
  }
}
