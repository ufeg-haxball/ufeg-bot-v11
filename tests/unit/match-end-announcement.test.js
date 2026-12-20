const test = require('node:test');
const assert = require('node:assert/strict');
const { announceMatchWinner, announceMatchScore } = require('../../src/football/match/match-end-announcement');

test('regulation draw displays only the localized score without a draw or winner message', () => {
  const messages = [];
  assert.equal(announceMatchScore({
    room: { players: [{ id: 1 }, { id: 2 }], sendAnnouncement: (...args) => messages.push(args) },
    score: { red: 1, blue: 1 }, getLanguage: id => id === 1 ? 'tr' : 'en',
  }), true);
  assert.equal(messages.length, 2);
  assert.equal(messages[0][0], '🏁 MAÇ SONU · 🟥 Kırmızı 1 – 1 Mavi 🟦');
  assert.equal(messages[1][0], '🏁 FULL TIME · 🟥 Red 1 – 1 Blue 🟦');
  assert.deepEqual(messages.map(m => m.slice(1)), [
    [1, 0xffffff, 'bold', 0], [2, 0xffffff, 'bold', 0],
  ]);
});

for (const winner of [1, 2]) test(`winner ${winner} is announced with the score to every player`, () => {
  const messages = [];
  const room = { players: [{ id: 1 }, { id: 2 }, { id: 3 }],
    sendAnnouncement: (...args) => messages.push(args) };
  assert.equal(announceMatchWinner({ room, winningTeamId: winner, score: { red: 3, blue: 1 } }), true);
  assert.equal(messages.length, 6);
  assert.deepEqual(messages.map(m => m[1]), [1, 1, 2, 2, 3, 3]);
  for (let i = 0; i < messages.length; i += 2) {
    assert.deepEqual(messages[i], [
      '🏁 MAÇ SONU · 🟥 Kırmızı 3 – 1 Mavi 🟦',
      i / 2 + 1, 0xffffff, 'bold', 0,
    ]);
    assert.deepEqual(messages[i + 1], [
      `${winner === 1 ? 'Red' : 'Blue'} team has won the match`,
      i / 2 + 1, 0x7ed6a5, 'normal', 0,
    ]);
  }
});

test('shootout goals are displayed separately and a draw does not announce a winner', () => {
  const messages = [];
  const room = { players: [{ id: 1 }], sendAnnouncement: message => messages.push(message) };
  assert.equal(announceMatchWinner({ room, winningTeamId: 0, score: { red: 2, blue: 2 } }), false);
  assert.equal(messages.length, 0);
  announceMatchWinner({ room, winningTeamId: 2, score: { red: 2, blue: 2 }, shootoutScore: { red: 3, blue: 4 } });
  assert.match(messages[0], /🟥 Kırmızı 2 – 2 Mavi 🟦/);
  assert.match(messages[0], / · Penaltılar 3–4/);
  assert.equal(messages[1], 'Blue team has won the match');
});

test('end-of-match score follows each recipient language and keeps the native-looking winner line', () => {
  const messages = [];
  announceMatchWinner({ room: { players: [{ id: 1 }, { id: 2 }],
    sendAnnouncement: (...args) => messages.push(args) }, winningTeamId: 2,
    score: { red: 2, blue: 3 }, getLanguage: id => id === 1 ? 'tr' : 'en' });
  assert.equal(messages[0][0], '🏁 MAÇ SONU · 🟥 Kırmızı 2 – 3 Mavi 🟦');
  assert.equal(messages[2][0], '🏁 FULL TIME · 🟥 Red 2 – 3 Blue 🟦');
  assert.equal(messages[2][3], 'bold');
  assert.equal(messages[1][0], 'Blue team has won the match');
  assert.equal(messages[3][0], 'Blue team has won the match');
  assert.deepEqual(messages[1].slice(2), [0x7ed6a5, 'normal', 0]);
});
