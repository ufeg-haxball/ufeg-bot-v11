const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { getXpRequirement } = require('../../src/room/players/player-progression');

test('V11 themed public chat preserves XP, rank, market and trend without per-message database queries', async t => {
  const backend = createSupabaseFixture(), calls = [];
  const f = createFullFlowRoom({ accountRepository: backend.repository, onAnnouncement: (...a) => calls.push(a) });
  t.after(() => f.close()); await f.boot(2);
  const s = f.config.playerSessions.get(1);
  Object.assign(s, { name: 'Demo', language: 'tr', xp: getXpRequirement(12) });
  s.stats.rankPoints = 3000; s.career = { ...s.career, marketValue: 4500000, marketValueTrend: 'up' };
  const career = structuredClone(s.career), queries = backend.requests.length;
  calls.length = 0; assert.equal(f.chat(1, 'merhaba'), false);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ['[SV. 12] Altın ▪ Demo: merhaba', 1, 0xd1ca9d, 'normal', 0]);
  assert.equal(backend.requests.length, queries); assert.deepEqual(s.career, career);
  assert.equal(s.xp, getXpRequirement(12)); assert.equal(s.stats.rankPoints, 3000);
  calls.length = 0; f.chat(1, '!bonservis'); await f.settle();
  assert.ok(calls.length); assert.ok(calls.every(c => c[1] === 1));
  assert.ok(!calls.some(c => c[0].includes(': !bonservis')));
  assert.deepEqual(f.errors, []);
});

for (const premium of [false, true]) test(`V11 admin priority and private slow mode survive themed chat (premium=${premium})`, async t => {
  let now = 0; const calls = [];
  const f = createFullFlowRoom({ chatNow: () => now, isPremiumAuth: auth => premium && auth === 'auth-1',
    onAnnouncement: (...a) => calls.push(a) });
  t.after(() => f.close()); await f.boot(2);
  const s = f.config.playerSessions.get(1); s.name = 'Demo'; s.language = 'tr'; s.xp = getXpRequirement(34);
  s.stats.rankPoints = 3000; f.config.playerSessions.get(2).language = 'en';
  f.room.setPlayerAdmin(1, true); await f.settle(); calls.length = 0;
  f.chat(1, 'hello'); assert.equal(calls.length, 2);
  assert.ok(calls[0][0].includes('G. Yetkili')); assert.ok(calls[1][0].includes('Temporary Admin'));
  assert.equal(calls[0][0], '[SV. 34] G. Yetkili ▪ Demo: hello');
  assert.equal(calls[1][0], '[SV. 34] Temporary Admin ▪ Demo: hello');
  assert.ok(calls.every(c => c[2] === 0xdecbca && c[3] === 'bold' && c[4] === 0));
  now = 500; calls.length = 0; f.chat(1, 'fast');
  assert.equal(calls.length, 1); assert.equal(calls[0][1], 1); assert.equal(calls[0][3], 'bold');
  f.room.setPlayerAdmin(1, false); await f.settle(); now = 2000; calls.length = 0; f.chat(1, 'again');
  assert.equal(calls[0][0], premium ? '[SV. 34] Premium ▪ Demo: again' : '[SV. 34] Altın ▪ Demo: again');
  assert.equal(calls[0][2], premium ? 0xf2e16f : 0xd1ca9d);
  assert.deepEqual(f.errors, []);
});

test('V11 Premium theme stays fixed across messages, reconnect and same-auth session transfer', async t => {
  let now = 0, draws = 0; const calls = [], backend = createSupabaseFixture();
  const f = createFullFlowRoom({ chatNow: () => now, premiumChatRandom: () => { draws++; return 0; },
    isPremiumAuth: auth => auth === 'auth-1', accountRepository: backend.repository,
    playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true }, onAnnouncement: (...a) => calls.push(a) });
  t.after(() => f.close()); await f.boot(2);
  const first = f.config.playerSessions.get(1), uid = first.uid;
  for (const timestamp of [0, 1000]) {
    calls.length = 0; now = timestamp; f.chat(1, 'hello');
    assert.equal(calls.length, 2); assert.ok(calls.every(c => c[2] === 0xf2e16f));
  }
  f.sandbox.playerLeave(1); await f.settle(); await f.join(1);
  const returning = f.config.playerSessions.get(1);
  assert.equal(returning.uid, uid); assert.equal(returning.premiumChatColor, 0xf2e16f);
  const [[visible]] = f.config.modifyPlayerDataBefore(25, returning.joinedName, 'tr', null, 'conn-25', 'auth-1');
  f.sandbox.playerJoin(25, visible, 'tr', null, 'conn-25', 'auth-1'); await f.settle();
  assert.equal(f.room.getPlayer(1), undefined); assert.equal(f.config.playerSessions.get(25).uid, uid);
  calls.length = 0; now = 6000; f.chat(25, 'ghost');
  assert.ok(calls.every(c => c[2] === 0xf2e16f && !c[0].includes('[25]')));
  assert.equal(draws, 0); assert.deepEqual(f.errors, []);
});

for (const language of ['tr', 'en']) test(`V11 ${language} slow mode restarts its wait and remains private`, async t => {
  let now = 0; const calls = [];
  const f = createFullFlowRoom({ chatNow: () => now, onAnnouncement: (...a) => calls.push(a) });
  t.after(() => f.close()); await f.boot(2);
  Object.assign(f.config.playerSessions.get(1), { language, xp: getXpRequirement(34), name: 'Demo' });
  f.config.playerSessions.get(1).stats.rankPoints = 3200;
  f.chat(1, 'first'); calls.length = 0;
  for (const timestamp of [500, 999, 1000, 1999]) {
    now = timestamp; calls.length = 0; f.chat(1, 'fast');
    assert.equal(calls.length, 1); assert.equal(calls[0][1], 1);
    assert.equal(calls[0][2], 0x666666); assert.equal(f.config.playerSessions.get(1).lastChatAt, timestamp);
    assert.ok(calls[0][0].includes(language === 'tr' ? 'mesaj gitmedi' : 'message not sent'));
  }
  calls.length = 0; now = 2999; f.chat(1, 'delivered'); assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c[0].endsWith('Demo: delivered') && c[2] === 0xd1ca9d));
  assert.deepEqual(f.errors, []);
});

test('V11 all seven rank tiers and package-external Academy retain their thresholds and recipient language', async t => {
  const calls = []; const f = createFullFlowRoom({ onAnnouncement: (...a) => calls.push(a) });
  t.after(() => f.close()); await f.boot(7);
  f.config.playerSessions.get(1).language = 'tr'; f.config.playerSessions.get(2).language = 'en';
  for (const [index, [points, color, tr, en, gap]] of [
    [0, 0xc2a79f, 'Rütbesiz', 'Unranked', 1], [1, 0xc2a79f, 'Bronz', 'Bronze', 1],
    [1500, 0xc1b9b9, 'Altyapı', 'Academy', null], [3000, 0xd1ca9d, 'Altın', 'Gold', 1],
    [4500, 0xb4d8e0, 'Seçkin', 'Elite', 1], [6000, 0xe6aeae, 'Efsane', 'Legend', 1],
    [7500, 0x87e6ac, 'Ulaşılamaz', 'Unreachable', 1],
  ].entries()) {
    const id = index + 1, s = f.config.playerSessions.get(id); s.stats.rankPoints = points; s.xp = getXpRequirement(1);
    calls.length = 0; const message = `tier-${id}`; f.chat(id, message);
    assert.equal(calls.length, 7); assert.ok(calls.every(c => c[2] === color && c[3] === 'normal' && c[4] === 0));
    if (gap != null) {
      assert.equal(calls.find(c => c[1] === 1)[0], `[SV. 1] ${tr} ▪ ${s.name}: ${message}`);
      assert.equal(calls.find(c => c[1] === 2)[0], `[SV. 1] ${en} ▪ ${s.name}: ${message}`);
    } else assert.ok(calls[0][0].includes('⟦Lv.1 · €100K⟧ Altyapı'));
  }
  assert.deepEqual(f.errors, []);
});
