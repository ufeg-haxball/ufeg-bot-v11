const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerMatchStore } = require('../../src/football/match/player-match.store');
const { getMostPlayedPosition, getMostPlayedSlot } = require('../../src/football/match/played-position');
const { announceMatchRatings } = require('../../src/football/match/match-rating-announcement');
const { createRankCard } = require('../../src/commands/rank-card');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { t } = require('../../src/i18n');

test('V11 slot time follows substitutions and switches, excludes benches, and resets next match', () => {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [{ id: 1, team: 1, name: 'Demo' }] });
  store.setRole(1, { primaryPosition: 'midfielder', positionSlot: 'dml' });
  for (let i = 0; i < 100; i++) store.advanceTick({ inPlay: true });
  store.setRole(1, { primaryPosition: 'forward', positionSlot: 'st' });
  for (let i = 0; i < 20; i++) store.advanceTick({ inPlay: true });
  store.advanceTick({ inPlay: true, excludedPlayerIds: new Set([1]) });
  store.advanceTick({ trackPlayers: false });
  const p = store.get(1);
  assert.equal(p.time.onFieldTicks, 120);
  assert.deepEqual(p.extra.slotTicks, { dml: 100, st: 20 });
  assert.equal(getMostPlayedPosition(p), 'midfielder');
  assert.equal(getMostPlayedSlot(p), 'dml');
  const messages = [];
  p.rating = 7;
  announceMatchRatings({ room: { players: [{ id: 1 }], sendAnnouncement: text => messages.push(text) }, match: { players: [p] },
    getSession: () => ({ language: 'tr' }) });
  assert.ok(messages[0].includes(t('tr', 'formation.role.dml')));
  store.begin({ players: [{ id: 1, team: 1 }] });
  assert.equal(store.get(1).extra.slotTicks, undefined);
  assert.equal(store.get(1).positionSlot, '');
});

test('V11 detailed position appearances survive repeated writes and account login', async () => {
  const f = createSupabaseFixture();
  const request = { playerAuth: 'v11-history', playerConn: 'v11-history', nick: 'V11History', flag: 'tr' };
  const { account } = await f.repository.tryAutoLogin(request);
  const player = { uid: account.uid, primaryPosition: 'forward', positionSlot: 'st', time: { onFieldTicks: 120 },
    extra: { positionTicks: { midfielder: 100, forward: 20 }, slotTicks: { dmr: 100, st: 20 } } };
  for (let i = 0; i < 2; i++) await f.repository.recordPositionAppearances([player], { matchId: 'match-v11-history' });
  const login = await f.repository.tryAutoLogin(request);
  assert.deepEqual(login.account.positionHistory, { matches: 1, byRole: { midfielder: 1 }, bySlot: { dmr: 1 } });
});

for (const [slot, code] of Object.entries({ gk: 'GK', dl: 'LB', dr: 'RB', dcl: 'LCB', dcr: 'RCB',
  dml: 'LDM', dmr: 'RDM', ml: 'LM', mc: 'CAM', mr: 'RM', st: 'ST' })) {
  test(`V11 rank card displays ${slot} as ${code} after ten matches`, () => {
    const card = createRankCard({ positionHistory: { matches: 10, byRole: { midfielder: 10 }, bySlot: { [slot]: 10 } } }, 'en');
    assert.ok(card.lines[1].endsWith(`POSITION ${code}`));
    const early = createRankCard({ positionHistory: { matches: 9, bySlot: { [slot]: 9 } } }, 'en');
    assert.ok(early.lines[1].endsWith('POSITION -'));
  });
}
