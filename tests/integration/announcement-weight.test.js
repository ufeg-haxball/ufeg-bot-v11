const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('real restarts use regular weight and themed goals use bold weight in TR/EN and both font sizes', async t => {
  const calls = [];
  const f = createFullFlowRoom({ onAnnouncement: (...args) => calls.push(args) });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  Object.assign(f.config.playerSessions.get(1), { language: 'tr', font: 'small' });
  Object.assign(f.config.playerSessions.get(2), { language: 'en', font: 'normal' });
  const victimId = f.room.players.find(p => p.team.id === 1).id;
  for (const [award, reset, tr, en] of [
    [() => f.config.throwInSystem.awardThrowIn({ teamId: 1, side: 'top', x: 0 }),
      () => f.config.throwInSystem.resetAll(), 'Taç atışı.', 'Throw-in.'],
    [() => f.config.cornerSystem.awardCorner({ side: 'left', vertical: 'top' }),
      () => f.config.cornerSystem.resetAll(), 'Köşe vuruşu.', 'Corner kick.'],
    [() => f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' }),
      () => f.config.goalKickSystem.resetAll(), 'Kale vuruşu.', 'Goal kick.'],
    [() => f.config.freeKickSystem.handleFoul({ victimId, victimTeamId: 1, position: { x: 600, y: 300 } }),
      () => f.config.freeKickSystem.resetAll(), 'serbest vuruş', 'free kick'],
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
  assert.ok(calls.some(([text, id, , style]) => id === 1 && text.includes('𝙂𝙊𝙇') && style === 'small-bold'));
  assert.ok(calls.some(([text, id, , style]) => id === 2 && text.includes('𝙂𝙊𝘼𝙇') && style === 'bold'));
  assert.ok(calls.some(([text]) => text === 'Red team has won the match'));
  assert.equal(calls.filter(([text]) => text.split('\n').length === 3).length, f.room.players.length);
  assert.deepEqual(f.errors, []);
});
