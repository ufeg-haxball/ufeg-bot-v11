const test = require('node:test'), assert = require('node:assert/strict');
const settings = require('../../config/rules/season-best-eleven.config');
const { selectSeasonBestEleven: select } = require('../../src/football/match/season-best-eleven');
const { createCareerRepository } = require('../../src/services/career/repository');
const now = Date.parse('2026-12-07T12:00:00Z');
const account = uid => ({ uid, displayName: uid });
function rows(uid, position, rating = 8, stats = {}) {
  return Array.from({ length: 3 }, (_, i) => ({ uid, performance: { uid, matchId: `${uid}-${position}-${i}`,
    playedAt: now - i * 1000, matchRating: rating, seconds: 900, position, stats,
    slotTicks: { [position]: 54000 } } }));
}
test('only this season, valid ratings and sufficient actual slot time qualify; empty slots stay empty', () => {
  const history = [...rows('valid', 'st'), ...rows('old', 'gk').map(r => ({ ...r,
    performance: { ...r.performance, playedAt: Date.parse('2025-12-01') } })),
    ...rows('short', 'ml').slice(0, 2), ...rows('future', 'mr').map(r => ({ ...r,
      performance: { ...r.performance, playedAt: now + 100000 } }))];
  const result = select(history, ['valid','old','short','future'].map(account), settings, now);
  assert.equal(result.entries.filter(e => e.player).length, 1);
  assert.equal(result.entries.find(e => e.slotKey === 'st').player.uid, 'valid');
  assert.equal(select([...history, ...history], ['valid'].map(account), settings, now)
    .entries.find(e => e.slotKey === 'st').player.matches, 3);
});
test('keeper selection rewards saves and fewer conceded goals at equal ratings', () => {
  const result = select([...rows('keeper-a','gk',8,{saves:5,goalsConceded:0,cleanSheets:1}),
    ...rows('keeper-b','gk',8,{saves:1,goalsConceded:3})], ['keeper-a','keeper-b'].map(account), settings, now);
  assert.equal(result.entries.find(e => e.slotKey === 'gk').player.uid, 'keeper-a');
});
test('matching fills scarce positions, never duplicates a UID and is deterministic', () => {
  const history = [...rows('versatile','st',9), ...rows('versatile','ml',8), ...rows('striker','st',8)];
  const accounts = ['versatile','striker'].map(account);
  const result = select(history, accounts, settings, now);
  assert.equal(result.entries.find(e => e.slotKey === 'st').player.uid, 'striker');
  assert.equal(result.entries.find(e => e.slotKey === 'ml').player.uid, 'versatile');
  assert.deepEqual(select([...history].reverse(), accounts, settings, now), result);
});
test('repository reads permanent receipts within season dates across the shared document interface', async () => {
  const records = { accountIndex: { striker: { displayName: 'striker' } }, careerResults: Object.fromEntries(
    rows('striker','st').map((r,i) => [i,r])) };
  const repo = createCareerRepository({ read: async path => records[path], invalidate() {} });
  const result = await repo.getSeasonBestEleven({ settings, now });
  assert.equal(result.entries.find(e => e.slotKey === 'st').player.uid, 'striker');
  const fast = createCareerRepository({ read: async path => records[path], invalidate() {},
    query: async range => { assert.equal(range.start, Date.parse(settings.season.start));
      assert.equal(range.end, now+1); return Object.values(records.careerResults); } });
  assert.deepEqual(await fast.getSeasonBestEleven({ settings, now }), result);
});
