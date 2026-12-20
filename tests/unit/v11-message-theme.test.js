const test = require('node:test');
const assert = require('node:assert/strict');
const { format, send } = require('../../src/i18n/message-format');
const { theme, sendTranslated, validateMessageTheme } = require('../../src/i18n/message-theme');
const { getAnnouncementStyle } = require('../../src/room/players/player-font');

for (const [label, gap, after, color] of [
  ['Rütbesiz', 1, 1, 0xc2a79f], ['Bronz', 1, 1, 0xc2a79f],
  ['Altın', 1, 1, 0xd1ca9d], ['Seçkin', 1, 1, 0xb4d8e0],
  ['Efsane', 1, 1, 0xe6aeae], ['Premium', 1, 1, 0xf2e16f], ['Ulaşılamaz', 1, 1, 0x87e6ac],
]) test(`V11 theme: exact ${label} spacing and presentation`, () => {
  assert.deepEqual(format('chat', { label, level: 32, name: 'Demo', message: 'merhaba' }), {
    text: `[SV. 32] ${label}${' '.repeat(gap)}▪${' '.repeat(after)}Demo: merhaba`,
    color, style: 'normal', sound: 0,
  });
});

test('unreachable aliases, unknown labels, invalid input and explicit API parameter order', () => {
  for (const label of ['Ulaşılamaz', 'ulaşılamaz', 'ULAŞILAMAZ']) {
    assert.equal(format('chat', { label, level: 85, name: 'Demo', message: 'x' }).color, 0x87e6ac);
  }
  assert.equal(format('chat', { label: 'Altyapı', level: 1, name: 'Demo', message: 'x' }), null);
  assert.equal(format('yellow', { name: 'A\nB' }), null);
  assert.equal(format('goal', { team: 'red', scorer: 'A', red: NaN, blue: 1 }), null);
  assert.equal(format('leadEnd', { team: 'red', lead: 2 }), null);
  const calls = [], room = { sendAnnouncement: (...args) => calls.push(args) };
  assert.equal(send(room, 'headless', 'offside', {}, 2), true);
  assert.equal(send(room, 'node-haxball', 'offside', {}, 2), true);
  assert.deepEqual(calls, [['🚩 Ofsayt.', 2, 0xff4242, 'normal', 1], ['🚩 Ofsayt.', 0xff4242, 0, 1, 2]]);
  assert.equal(send(room, 'headless', 'offside', {}), false);
});

for (const team of ['red', 'blue']) test(`V11 theme ${team}: single three-line goal, exact decorations and dimensions`, () => {
  const result = format('goal', { team, scorer: 'Demo', assist: 'Mate', red: 2, blue: 1 });
  assert.equal(result.text.split('\n').length, 3);
  assert.equal(result.text.split('\n')[0], '▾▾▾   '.repeat(13) + '▾▾▾');
  assert.equal(result.text.split('\n')[1], ' ⌜    𝙂𝙊𝙇    ⌟  ⚽️  Demo   (Mate)    ⌊ K. Takım ⌋ 🟥 2 - 1 🟦 ⌊ Mavi Takım ⌋');
  assert.equal(result.text.split('\n')[2], '▴▴▴   '.repeat(13) + '▴▴▴');
  assert.equal(result.color, team === 'red' ? 0xff2f2f : 0x2f97ff);
  assert.equal(result.style, 'bold'); assert.equal(result.sound, 1);
  assert.equal(format('goal', { team, scorer: 'ABCDEFGHIJK', assist: 'ABCDEFGHIJ', red: 0, blue: 0 }).text.includes('ABCDEFGHIJ...   (ABCDEFGHI...)'), true);
});

test('keyed routing retains language, targets, vote duration and bold font handling', () => {
  const calls = [], room = { sendAnnouncement: (...args) => calls.push(args) };
  sendTranslated(room, 'tr', 'throwIn.awarded', { teamId: 1 }, 7);
  sendTranslated(room, 'en', 'throwIn.awarded', { teamId: 2 }, 8);
  sendTranslated(room, 'tr', 'voteBan.progress', { id: 4, name: 'Demo', percent: 38, filled: 6, remainingSeconds: 598 }, 7);
  assert.deepEqual(calls.slice(0, 2), [['🔴 Taç atışı.', 7, 0xfefefe, 'normal', 1], ['🔵 Throw-in.', 8, 0xfefefe, 'normal', 1]]);
  assert.equal(calls[2][0], '🗳️ [4] Demo için ban oylaması:    ▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱ %38    (9 dakika 58 saniye  sonra kapanacak.)');
  assert.deepEqual(calls[2].slice(1), [7, 0xcb8f51, 'normal', 1]);
  assert.equal(getAnnouncementStyle('normal', 'theme-bold'), 'bold');
  assert.equal(getAnnouncementStyle('small', 'theme-bold'), 'small-bold');
  assert.equal(theme.highestRank, 'Ulaşılamaz');
});

test('theme validation rejects missing labels, malformed colors and unbounded spacing at startup', () => {
  assert.equal(validateMessageTheme(), true);
  for (const change of [v => { v.highestRank = 'missing'; },
    v => { v.labels.Premium.color = '#nope'; }, v => { v.labels.Premium.before = 1e9; },
    v => { delete v.events.goal.templateEN; }]) {
    const value = structuredClone(theme); change(value);
    assert.throws(() => validateMessageTheme(value), { code: 'invalid_announcement_configuration' });
  }
});
