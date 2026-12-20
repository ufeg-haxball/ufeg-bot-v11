const assert = require("node:assert/strict");
const test = require("node:test");

const { getInitialLanguage, t } = require("../../src/i18n");
const { createRankCard } = require("../../src/commands/rank-card");

test('the entrance-only XP progress line remains localized', () => {
  for (const language of ['tr', 'en']) {
    const message = t(language, 'career.levelProgress',
      { level: 0, xp: 0, nextLevelXp: 1000, bar: '▱'.repeat(20), percent: 0 });
    assert.equal(message, language === 'tr'
      ? `▸ Seviye 0  ${'▱'.repeat(20)}  %0  (0/1000 DP)`
      : `▸ Level 0  ${'▱'.repeat(20)}  0%  (0/1000 XP)`);
    assert.doesNotMatch(message, /\{\w+\}/u);
  }
});

test("TR bayrağı Türkçeyi, diğer bayraklar İngilizceyi varsayılan seçer", () => {
  assert.equal(getInitialLanguage({ flag: "TR" }), "tr");
  assert.equal(getInitialLanguage({ flag: "GB" }), "en");
  assert.equal(getInitialLanguage({}), "en");
});

test("mesaj anahtarları Türkçe ve İngilizce oluşturulur", () => {
  assert.match(t("tr", "access.checking"), /Hesabın/u);
  assert.match(t("en", "access.checking"), /Checking/u);
});

test('duran top eylemleri oyuncunun diline gore adlandirilir', () => {
  for (const [key, tr, en] of [
    ['corner.awarded', 'Köşe vuruşu.', 'Corner kick.'],
    ['throwIn.awarded', 'Taç atışı.', 'Throw-in.'],
    ['goalKick.awarded', 'Kale vuruşu.', 'Goal kick.'],
    ['freeKick.awarded', 'serbest vuruş', 'free kick'],
  ]) {
    assert.ok(t('tr', key, { avatar: '🔴', victim: 'Demo' }).includes(tr));
    assert.ok(t('en', key, { avatar: '🔴', victim: 'Demo' }).includes(en));
  }
  assert.equal(t('tr', 'gameplay.penalty.approach', { name: 'Demo' }),
    '▲ @Demo, topa yaklaşırken duraklayamazsın.');
  assert.equal(t('en', 'gameplay.penalty.approach', { name: 'Demo' }),
    '▲ @Demo, no stopping during the run-up.');
});

test("rank kartı İngilizce dilinde gösterilebilir", () => {
  const card = createRankCard({
    name: "Player",
    language: "en",
    primaryPosition: "GK",
    positionHistory: { matches: 10, byRole: { goalkeeper: 10 } },
    stats: { rankPoints: 100, seasonPoints: 100 },
  });

  assert.match(card.lines.join("\n"), /POSITION GK/u);
  assert.match(card.lines.join("\n"), /Next rank › Academy/u);
});
