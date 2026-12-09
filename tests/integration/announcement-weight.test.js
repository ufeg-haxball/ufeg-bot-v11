const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('real restart, goal and full-time announcements use regular weight in TR/EN and both font sizes', async t => {
  const calls = [];
  const f = createFullFlowRoom({ onAnnouncement: (...args) => calls.push(args) });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  Object.assign(f.config.playerSessions.get(1), { language: 'tr', font: 'small' });
  Object.assign(f.config.playerSessions.get(2), { language: 'en', font: 'normal' });
  const victimId = f.room.players.find(p => p.team.id === 1).id;
  for (const [award, reset, tr, en] of [
    [() => f.config.throwInSystem.awardThrowIn({ teamId: 1, side: 'top', x: 0 }),
      () => f.config.throwInSystem.resetAll(), 'TAÇ', 'THROW-IN'],
    [() => f.config.cornerSystem.awardCorner({ side: 'left', vertical: 'top' }),
      () => f.config.cornerSystem.resetAll(), 'KÖŞE VURUŞU', 'CORNER KICK'],
    [() => f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' }),
      () => f.config.goalKickSystem.resetAll(), 'KALE VURUŞU', 'GOAL KICK'],
    [() => f.config.freeKickSystem.handleFoul({ victimId, victimTeamId: 1, position: { x: 600, y: 300 } }),
      () => f.config.freeKickSystem.resetAll(), 'FRİKİK', 'FREE KICK'],
  ]) {
    calls.length = 0;
    award(); await f.settle();
    assert.ok(calls.some(([text, id, , style]) => id === 1 && text.includes(tr) && style === 'small'), tr);
    assert.ok(calls.some(([text, id, , style]) => id === 2 && text.includes(en) && style === 'normal'), en);
    assert.ok(calls.every(([, , , style]) => !style.includes('bold')));
    reset(); await f.settle();
  }
  calls.length = 0;
  f.config.onTeamGoal(1, 0, {}, 0);
  f.config.matchClockSystem.finish('time');
  assert.ok(calls.some(([text, id, , style]) => id === 1 && text.startsWith('⚽ GOL ·') && style === 'small'));
  assert.ok(calls.some(([text, id, , style]) => id === 2 && text.startsWith('⚽ GOAL ·') && style === 'normal'));
  assert.ok(calls.some(([text]) => text === 'Red team won the match'));
  assert.ok(calls.every(([, , , style]) => !style.includes('bold')));
  assert.deepEqual(f.errors, []);
});
