const test = require('node:test');
const assert = require('node:assert/strict');
const { entries, placeholders } = require('../../src/i18n/announcement-catalog');
const contract = require('../../src/i18n/announcement-contract.json');
const { t } = require('../../src/i18n');
const { announceGameplay } = require('../../src/i18n/gameplay');

test('editable grouped announcements retain every translation and required placeholder', () => {
  for (const language of ['tr', 'en']) {
    const catalog = require(`../../src/i18n/locales/${language}`);
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(require('../../src/i18n/locales/en')).sort());
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(entries).sort());
    for (const [key, entry] of Object.entries(entries)) {
      assert.equal(catalog[key], entry[language], `${language}:${key}`);
      assert.deepEqual(placeholders(catalog[key]), contract[key], `${language}:${key}`);
    }
  }
});

test('gameplay key routing preserves per-recipient language, visibility, style, color and sound', () => {
  const calls = [];
  const room = { players: [{ id: 1 }, { id: 2 }], sendAnnouncement: (...args) => calls.push(args) };
  const language = id => id === 1 ? 'tr' : 'en';
  announceGameplay(room, language, 'gameplay.penalty.approach', { name: 'Demo @ Vega' },
    null, 0x123456, 'normal', 0);
  assert.deepEqual(calls, [1, 2].map(id => [
    t(language(id), 'gameplay.penalty.approach', { name: 'Demo @ Vega' }), id, 0x123456, 'normal', 0,
  ]));
  calls.length = 0;
  announceGameplay(room, language, 'gameplay.sub.enter', {}, 2);
  assert.deepEqual(calls, [[t('en', 'gameplay.sub.enter'), 2, 0xffcc55, 'normal', 1]]);
});

test('gameplay routing rejects unknown keys instead of silently leaking untranslated prose', () => {
  const room = { players: [{ id: 1 }], sendAnnouncement() { assert.fail('must not send'); } };
  assert.throws(() => announceGameplay(room, () => 'en', 'unknown.announcement'), /Eksik çeviri/u);
});

test('rank redesign keeps all seven active thresholds while applying package colors', () => {
  const { ranks, barLength } = require('../../src/config/rank-progression');
  assert.equal(barLength, 16);
  assert.deepEqual(ranks.map(rank => [rank.minPoints, rank.color]), [
    [0, 0xc2a79f], [1, 0xc2a79f], [1500, 0xc1b9b9], [3000, 0xd1ca9d],
    [4500, 0xb4d8e0], [6000, 0xe6aeae], [7500, 0x87e6ac],
  ]);
});
