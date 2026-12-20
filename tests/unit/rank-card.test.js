const assert = require("node:assert/strict");
const test = require("node:test");

const {
  BORDER,
  createRankCard,
  getRankProgress,
} = require("../../src/commands/rank-card");
const { sendRankCard } = require('../../src/commands/handlers/stats.commands');

test("rank kartı futbol istatistiklerini ve ilerleme barını gösterir", () => {
  const card = createRankCard({
    name: "Demo",
    language: "tr",
    primaryPosition: "CB",
    positionHistory: { matches: 29, byRole: { defender: 20, forward: 9 } },
    stats: {
      seasonPoints: 1106,
      rankPoints: 1106,
      averageRating: 7.2,
      wins: 14,
      losses: 15,
      goals: 5,
      assists: 8,
      tackles: 137,
      saves: 10,
      cleanSheets: 1,
      playerOfTheMatch: 1,
    },
  });

  assert.equal(card.lines.length, 6);
  assert.match(card.lines.join("\n"), /MEVKİ CB/u);
  assert.match(card.lines.join("\n"), /SP 1106/u);
  assert.match(card.lines.join("\n"), /ORT\. PUAN 7\.2/u);
  assert.match(card.lines.join("\n"), /GALİBİYET 14/u);
  assert.match(card.lines.join("\n"), /Sonraki rütbe › Altyapı \(1106\/1500 SP\)/u);
  assert.match(card.lines.at(-2), /%73/u);
  assert.match(card.lines.at(-2), /▰{11}▱{5}/u);
  assert.equal(card.color, 0xffffff);
  assert.equal(card.lines[0], BORDER);
  assert.equal(card.lines.at(-1), BORDER);
  assert.ok(card.lines[4].startsWith('▸ '));
  assert.ok(card.lines.every(line => !line.includes('\t')));
});

test("rütbe ilerlemesi eşiklere göre hesaplanır", () => {
  const progress = getRankProgress(3200);

  assert.equal(progress.currentRank.key, "gold");
  assert.equal(progress.nextRank.key, "elite");
  assert.equal(progress.percent, 13);
  assert.equal(progress.bar, "▰".repeat(2) + "▱".repeat(14));
});

test('compact rank card keeps identity, results and lifetime metrics in separate rows', () => {
  for (const language of ['tr', 'en']) {
    const card = createRankCard({ name: 'Demo', language,
      positionHistory: { matches: 10, byRole: { defender: 10 } },
      stats: { rankPoints: 1106, wins: 14, losses: 15, tackles: 137, saves: 10, playerOfTheMatch: 1 } });
    assert.match(card.lines[1], /^👤 Demo  ·  (?:Bronz|Bronze)  ·  SP 1106  ·  (?:MEVKİ|POSITION) CB$/u);
    assert.equal(card.lines[2].split('  ·  ').length, 3);
    assert.equal(card.lines[3].split('  ·  ').length, 6);
    assert.match(card.lines[2], /14.*15/u);
    assert.match(card.lines[3], /137.*10.*1$/u);
    assert.doesNotMatch(card.lines.join('\n'), /\t|━/u);
  }
});

test('long names and very large counters remain complete in the unaligned compact rows', () => {
  const card = createRankCard({ name: 'WWWWWWWWWWWWWWWWWW', language: 'tr',
    stats: { rankPoints: 100_000_000, wins: 123_456_789, losses: 123_456_789, tackles: 987_654_321 } });
  assert.ok(card.lines[1].includes('WWWWWWWWWWWWWWWWWW'));
  assert.ok(card.lines[1].includes('SP 100000000'));
  assert.ok(card.lines[2].includes('123456789'));
  assert.ok(card.lines[3].includes('987654321'));
  assert.equal(card.lines[3].split('  ·  ').length, 6);
});

test('rank card remains private, white and bold with just one notification sound', () => {
  const calls = [];
  sendRankCard({ sendAnnouncement: (...args) => calls.push(args) }, 42, { name: 'Demo', stats: { rankPoints: 1106 } }, 'tr');
  assert.equal(calls.length, 6);
  assert.ok(calls.every(call => call[1] === 42 && call[2] === 0xffffff && call[3] === 'bold'));
  assert.equal(calls.filter(call => call[4] !== 0).length, 1);
});

test('position still requires ten played matches and top rank has a full progress bar', () => {
  const card = createRankCard({ language: 'tr', positionHistory: { matches: 9, byRole: { defender: 9 } }, stats: { rankPoints: 15_000 } });
  assert.match(card.lines[1], /MEVKİ -/);
  assert.match(card.lines[4], /En yüksek rütbe › Ulaşılamaz/);
  assert.match(card.lines[4], /▰{16} %100/);
});

test('unreachable starts at 7500 SP with the requested color and localized progress', () => {
  assert.equal(getRankProgress(7499).currentRank.key, 'legend');
  assert.equal(getRankProgress(7499).nextRank.key, 'unreachable');
  assert.equal(getRankProgress(7500).currentRank.key, 'unreachable');
  assert.equal(getRankProgress(7500).currentRank.color, 0x87e6ac);
  assert.equal(getRankProgress(7500).nextRank, null);
  assert.match(createRankCard({ language: 'en', stats: { rankPoints: 7500 } }).lines.join('\n'), /Top rank › Unreachable/);
});
