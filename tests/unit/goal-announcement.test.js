const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerMatchStore } = require('../../src/football/match/player-match.store');
const { announceGoal, createGoalAnnouncement } = require('../../src/football/match/goal-announcement');

function fixture() {
  const players = [
    { id: 1, name: 'Passer', team: 1 },
    { id: 2, name: 'Scorer', team: 1 },
    { id: 3, name: 'Defender', team: 2 },
  ];
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players });
  return store;
}
test('consecutive teammate touches award an assist despite repeated scorer touches', () => {
  const store = fixture();
  store.recordTouch(1);
  store.recordTouch(2);
  store.recordTouch(2);
  store.recordGoal(1);
  assert.equal(store.getState().lastGoal.assistName, 'Passer');
  assert.equal(store.get(1).stats.assists, 1);
  assert.equal(store.get(2).stats.goals, 1);
});
test('opponent touch breaks an assist and own goals never award assists', () => {
  const store = fixture();
  store.recordTouch(1);
  store.recordTouch(3);
  store.recordTouch(2);
  store.recordGoal(1);
  assert.equal(store.getState().lastGoal.assistName, null);
  store.recordTouch(3);
  store.recordGoal(1);
  assert.equal(store.getState().lastGoal.ownGoal, true);
  assert.equal(store.getState().lastGoal.assistName, null);
});
test('localized goal announcement includes time, scorer, assist and updated score', () => {
  const store = fixture();
  store.recordTouch(1);
  store.recordTouch(2);
  store.recordGoal(1);
  const messages = [];
  announceGoal({
    room: { players: [{ id: 1 }, { id: 2 }], sendAnnouncement: (...args) => messages.push(args) },
    event: store.getState().lastGoal, seconds: 125.9,
    getSession: id => ({ language: id === 1 ? 'tr' : 'en' }),
  });
  assert.equal(messages[0][0], '⚽ GOL · Scorer (Passer) · 🟥 Kırmızı 1 – 0 Mavi 🟦 · 02:05');
  assert.equal(messages[1][0], '⚽ GOAL · Scorer (Passer) · 🟥 Red 1 – 0 Blue 🟦 · 02:05');
  assert.ok(!messages[0][0].includes('Asist:'));
  store.begin({ phase: 'match', players: [] });
  assert.equal(store.getState().lastGoal, null);
});

test('in-match penalty goals include pen in both languages without changing regular or own-goal labels', () => {
  const event = { teamId: 1, scorerName: 'Demo', penalty: true, score: { red: 1, blue: 0 } };
  for (const language of ['tr', 'en']) {
    assert.match(createGoalAnnouncement(event, 60, language), /· Demo \(pen\)/u);
    assert.doesNotMatch(createGoalAnnouncement({ ...event, penalty: false }, 60, language), /\(pen\)/u);
    assert.doesNotMatch(createGoalAnnouncement({ ...event, ownGoal: true }, 60, language), /\(pen\)/u);
  }
});

test('goal announcement strips the runtime ID prefix from scorer and assister names', () => {
  const message = createGoalAnnouncement({ teamId: 1, scorerId: 7, scorerName: '[7] Demo',
    assistId: 9, assistName: '[9] Ali', ownGoal: false, score: { red: 1, blue: 0 } }, 5, 'tr');
  assert.match(message, /· Demo \(Ali\)/u);
  assert.doesNotMatch(message, /\[7\]|\[9\]/u);
});

test('own goals append kk to the scorer name (og in English) without awarding a normal goal or assist', () => {
  for (const [playerId, scoringTeamId, name] of [[3, 1, 'Defender'], [2, 2, 'Scorer']]) {
    const store = fixture();
    store.recordTouch(playerId);
    store.recordGoal(scoringTeamId);
    const messages = [];
    announceGoal({ room: { players: [{ id: 1 }, { id: 2 }],
      sendAnnouncement: (...args) => messages.push(args) },
      event: store.getState().lastGoal, seconds: 90,
      getSession: id => ({ language: id === 1 ? 'tr' : 'en' }) });
    assert.ok(messages[0][0].includes(`${name} (kk) · 🟥`));
    assert.ok(messages[1][0].includes(`${name} (og) · 🟥`));
    assert.ok(!messages[0][0].includes('Asist:'));
    assert.ok(!messages[1][0].includes('Assist:'));
    assert.equal(store.get(playerId).stats.ownGoals, 1);
    assert.equal(store.get(playerId).stats.goals, 0);
  }
});

test('goal panel has one unframed line and no empty assist parentheses', () => {
  const event = { teamId: 2, scorerName: 'Demo', ownGoal: false, assistName: null, score: { red: 1, blue: 2 } };
  const lines = createGoalAnnouncement(event, 420, 'tr').split('\n');
  assert.equal(lines.length, 1);
  assert.equal(lines[0], '⚽ GOL · Demo · 🟥 Kırmızı 1 – 2 Mavi 🟦 · 07:00');
  assert.doesNotMatch(lines[0], /[▾▴「」]/u);
  assert.ok(!lines[0].includes('()'));
});

test('own-goal marker takes precedence over assist and imported name line breaks cannot split the panel', () => {
  const message = createGoalAnnouncement({ teamId: 1, scorerName: 'Demo\nName', ownGoal: true,
    assistName: 'Ignored', score: { red: 1, blue: 0 } }, -2, 'tr');
  assert.equal(message.split('\n').length, 1);
  assert.match(message, /Demo Name \(kk\)/);
  assert.ok(!message.includes('Ignored'));
  assert.ok(message.includes('00:00'));
});

test('one panel and one sound are sent privately to each player in the scoring team color', () => {
  for (const [teamId, color] of [[1, 0xff6060], [2, 0x609fff]]) {
    const calls = [];
    announceGoal({ room: { getPlayerList: () => [{ id: 1 }, { id: 2 }],
      sendAnnouncement: (...args) => calls.push(args) },
      event: { teamId, scorerName: 'Demo', ownGoal: false, score: { red: 1, blue: 1 } }, seconds: 60,
      getSession: id => ({ language: id === 1 ? 'tr' : 'en' }) });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(call => call[1]), [1, 2]);
    assert.ok(calls.every(call => call[2] === color && call[3] === 'bold' && call[4] === 1));
  }
});

test('an unknown scorer and invalid elapsed time still produce a valid localized panel', () => {
  const message = createGoalAnnouncement({ teamId: 2, scorerName: null,
    score: { red: 0, blue: 1 } }, Infinity, 'en');
  assert.ok(message.includes('Unknown scorer'));
  assert.ok(message.includes('00:00'));
});

test('shootout can omit only the time while sharing the normal goal panel and team colors', () => {
  for (const teamId of [1, 2]) {
    const event = { teamId, scorerId: 7, scorerName: '[7] Demo', score: { red: 3, blue: 2 } };
    const calls = [];
    announceGoal({ room: { players: [{ id: 1 }, { id: 2 }],
      sendAnnouncement: (...args) => calls.push(args) }, event, showTime: false,
      getSession: id => ({ language: id === 1 ? 'tr' : 'en' }) });
    for (const [index, language] of ['tr', 'en'].entries()) {
      assert.equal(calls[index][0], createGoalAnnouncement(event, 65, language).replace(' · 01:05', ''));
      assert.equal(calls[index][0].split('\n').length, 1);
      assert.doesNotMatch(calls[index][0], /\d+:\d+|\(pen\)|\[7\]/u);
      assert.equal(calls[index][2], teamId === 1 ? 0xff6060 : 0x609fff);
      assert.equal(calls[index][3], 'bold');
      assert.equal(calls[index][4], 1);
    }
  }
});
