const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const phase of ['match', 'little_match']) {
  test(`${phase}: a real assisted goal blinks both avatars until the native kickoff, without changing physics`, async t => {
    const f = createFullFlowRoom({ isPremiumAuth: auth => auth === 'auth-1' });
    t.after(() => f.close());
    await f.boot(phase === 'match' ? 14 : 8);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    const steps = async n => {
      for (let i = 0; i < n; i++) { await f.steps(1); mirror.check(); }
    };
    for (const [i, p] of f.room.players.entries()) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -800 + i * 100, y: 450, xspeed: 0, yspeed: 0 });
    }
    const [passer, scorer] = f.room.players.filter(p => p.team.id === 1);
    const before = [passer.headlessAvatar, scorer.headlessAvatar];
    f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(passer.id, { x: -25, y: 0, xspeed: 0, yspeed: 0 });
    f.input(passer.id, 16); await steps(2); f.input(passer.id, 0);
    f.room.setPlayerDiscProperties(passer.id, { x: -500, y: 450, xspeed: 0, yspeed: 0 });
    const goalX = phase === 'match' ? 1603 : 1043;
    f.room.setDiscProperties(0, { x: goalX, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer.id, { x: goalX - 25, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer.id, 16);
    for (let i = 0; i < 20 && f.room.gameState.state !== 2; i++) await steps(1);
    f.input(scorer.id, 0);
    assert.equal(f.room.gameState.state, 2);
    assert.equal(scorer.headlessAvatar, '\u26bd');
    assert.equal(passer.headlessAvatar, '\ud83c\udd70');
    const remaining = f.room.gameState.goalTickCounter;
    await f.advance(500);
    assert.deepEqual([passer.headlessAvatar, scorer.headlessAvatar], before);
    await f.advance(500);
    assert.equal(scorer.headlessAvatar, '\u26bd'); assert.equal(passer.headlessAvatar, '\ud83c\udd70');
    await steps(remaining);
    assert.equal(f.room.gameState.state, 0);
    assert.deepEqual([passer.headlessAvatar, scorer.headlessAvatar], before);
    const stable = [passer.headlessAvatar, scorer.headlessAvatar];
    await f.advance(1500); assert.deepEqual([passer.headlessAvatar, scorer.headlessAvatar], stable);
    assert.deepEqual(f.errors, []);
    if (phase === 'little_match') {
      assert.equal(f.config.matchData.getState().status, 'idle');
      assert.equal(f.config.matchData.getLastMatch(), null);
      assert.equal(f.config.matchRecordingSystem.getState().active, false);
    }
  });
}
