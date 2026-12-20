const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerMatchStore } = require('../../src/football/match/player-match.store');
const { announceGoal, createGoalAnnouncement } = require('../../src/football/match/goal-announcement');

function fixture() {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [{ id: 1, name: 'Passer', team: 1 },
    { id: 2, name: 'Scorer', team: 1 }, { id: 3, name: 'Defender', team: 2 }] });
  return store;
}
test('consecutive teammate touches award an assist despite repeated scorer touches', () => {
  const store = fixture(); store.recordTouch(1); store.recordTouch(2); store.recordTouch(2); store.recordGoal(1);
  assert.equal(store.getState().lastGoal.assistName, 'Passer');
  assert.equal(store.get(1).stats.assists, 1); assert.equal(store.get(2).stats.goals, 1);
});
test('opponent touch breaks an assist and own goals never award assists', () => {
  const store = fixture(); store.recordTouch(1); store.recordTouch(3); store.recordTouch(2); store.recordGoal(1);
  assert.equal(store.getState().lastGoal.assistName, null);
  store.recordTouch(3); store.recordGoal(1);
  assert.equal(store.getState().lastGoal.ownGoal, true); assert.equal(store.getState().lastGoal.assistName, null);
});
test('localized goal panels contain scorer, assist and live score in one decorated announcement', () => {
  const store = fixture(), messages = [];
  store.recordTouch(1); store.recordTouch(2); store.recordGoal(1);
  announceGoal({ room: { players: [{ id: 1 }, { id: 2 }], sendAnnouncement: (...a) => messages.push(a) },
    event: store.getState().lastGoal, seconds: 125.9, getSession: id => ({ language: id === 1 ? 'tr' : 'en' }) });
  assert.equal(messages.length, 2);
  assert.equal(messages[0][0].split('\n')[1], ' ⌜    𝙂𝙊𝙇    ⌟  ⚽️  Scorer   (Passer)    ⌊ K. Takım ⌋ 🟥 1 - 0 🟦 ⌊ Mavi Takım ⌋');
  assert.equal(messages[1][0].split('\n')[1], ' ⌜    𝙂𝙊𝘼𝙇    ⌟  ⚽️  Scorer   (Passer)    ⌊ Red Team ⌋ 🟥 1 - 0 🟦 ⌊ Blue Team ⌋');
  assert.ok(messages.every(m => m[0].split('\n').length === 3 && m[4] === 1));
  store.begin({ phase: 'match', players: [] }); assert.equal(store.getState().lastGoal, null);
});
for (const language of ['tr', 'en']) test(`special goal attribution remains intact (${language})`, () => {
  const event = { teamId: 1, scorerId: 7, scorerName: '[7] Demo', assistId: 9, assistName: '[9] Mate',
    penalty: true, score: { red: 1, blue: 0 } };
  assert.match(createGoalAnnouncement(event, 60, language), /Demo   \(Mate\) \(pen\)/u);
  assert.doesNotMatch(createGoalAnnouncement({ ...event, penalty: false }, 60, language), /\(pen\)|\[7\]|\[9\]/u);
  const own = createGoalAnnouncement({ ...event, ownGoal: true }, 60, language);
  assert.ok(own.includes(language === 'tr' ? 'Demo (kk)' : 'Demo (og)'));
  assert.doesNotMatch(own, /Mate|\(pen\)/u);
});
test('own goals still update only own-goal statistics', () => {
  const store = fixture(); store.recordTouch(3); store.recordGoal(1);
  assert.equal(store.get(3).stats.ownGoals, 1); assert.equal(store.get(3).stats.goals, 0);
});
test('assistless and imported multiline names preserve three-line boundaries', () => {
  const event = { teamId: 2, scorerName: 'Demo\nName', score: { red: 1, blue: 2 } };
  const message = createGoalAnnouncement(event, Infinity, 'tr');
  assert.equal(message.split('\n').length, 3); assert.ok(message.includes('Demo Name'));
  assert.doesNotMatch(message, /\(\)|Infinity|NaN/u);
  assert.ok(createGoalAnnouncement({ ...event, scorerName: null }, 0, 'en').includes('Unknown scorer'));
});
test('both teams use the package colors and one private panel/sound per recipient', () => {
  for (const [teamId, color] of [[1, 0xff2f2f], [2, 0x2f97ff]]) {
    const calls = [];
    announceGoal({ room: { getPlayerList: () => [{ id: 1 }, { id: 2 }], sendAnnouncement: (...a) => calls.push(a) },
      event: { teamId, scorerName: 'Demo', score: { red: 1, blue: 1 } }, seconds: 60 });
    assert.equal(calls.length, 2); assert.deepEqual(calls.map(c => c[1]), [1, 2]);
    assert.ok(calls.every(c => c[2] === color && c[3] === 'theme-bold' && c[4] === 1));
  }
});
test('shootout panels share the design without regulation time or changed scores', () => {
  const event = { teamId: 2, scorerName: 'Demo', score: { red: 3, blue: 2 } };
  assert.equal(createGoalAnnouncement(event, 65, 'en', { showTime: false }), createGoalAnnouncement(event, 65, 'en'));
  assert.ok(createGoalAnnouncement(event, 65, 'en').includes('🟥 3 - 2 🟦'));
});
