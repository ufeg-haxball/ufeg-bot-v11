const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const request = { playerAuth: 'auth-career-test', playerConn: 'conn-career-test', nick: 'CareerPlayer', flag: 'tr' };
const player = uid => ({ uid, teamId: 1, rating: 7.5, primaryPosition: 'forward',
  stats: { goals: 2, assists: 1 }, time: { onFieldTicks: 25200, inPlayTicks: 25200 } });

test('a late position switch records the longest played role once without changing career data', async () => {
  const f = createSupabaseFixture(), { account } = await f.repository.tryAutoLogin(request);
  const p = { ...player(account.uid), primaryPosition: 'goalkeeper', extra: { positionTicks: { forward: 24000, goalkeeper: 1200 } } };
  await f.repository.recordPositionAppearances([p], { matchId: 'match-premium-role-switch' });
  await f.repository.recordPositionAppearances([p], { matchId: 'match-premium-role-switch' });
  assert.deepEqual(f.root.users[account.uid].profile.positionHistory, { matches: 1, byRole: { forward: 1 } });
});

test('atomic career/index write rolls back on interruption and retries without duplicate XP or goals', async () => {
  let failIndex = false;
  const f = createSupabaseFixture({ beforeRequest: ({ url, body }) => {
    if (failIndex && url.endsWith('/room_document_compare_apply') && Object.keys(body.p_changes||{}).some(path=>path.startsWith('careerResults/'))) {
      failIndex = false; throw new Error('test_network_interruption');
    }
  } });
  const { account } = await f.repository.tryAutoLogin(request);
  const p = player(account.uid), options = { matchId: 'match-career-retry', winningTeamId: 1 };
  failIndex = true;
  await assert.rejects(f.repository.recordMatchResults([p], options));
  assert.equal(f.root.users[account.uid].profile.xp,0,'nothing commits before the atomic call succeeds');
  await f.repository.recordMatchResults([p], options);
  const committed = structuredClone(f.root.users[account.uid].profile);
  await f.repository.recordMatchResults([p], options);
  const profile = f.root.users[account.uid].profile, index = f.root.accountIndex[account.uid];
  assert.equal(profile.stats.goals, 2); assert.equal(profile.stats.assists, 1);
  assert.equal(profile.xp, committed.xp); assert.ok(profile.xp > 0);
  assert.equal(index.xp, profile.xp); assert.deepEqual(index.stats, profile.stats);
  assert.equal(profile.ratedMatchCount, 1);
});

test('concurrent appearance writes count a match once and preserve local font and XP', async () => {
  const f = createSupabaseFixture(), { account } = await f.repository.tryAutoLogin(request);
  f.root.users[account.uid].profile.xp = 1234;
  f.root.users[account.uid].profile.font = 'small';
  await Promise.all([1, 2].map(() => f.repository.recordPositionAppearances([player(account.uid)], { matchId: 'match-appearance-once' })));
  const profile = f.root.users[account.uid].profile;
  assert.deepEqual(profile.positionHistory, { matches: 1, byRole: { forward: 1 } });
  assert.equal(profile.font, 'small'); assert.equal(profile.xp, 1234);
});

test('newer bans survive stale expiry cleanup and current expiry preserves career fields', async () => {
  const f = createSupabaseFixture(), { account } = await f.repository.tryAutoLogin(request);
  const ban = { uid: account.uid, auth: request.playerAuth, banTime: 20000, explainBan: 'test' };
  await f.repository.saveTimedBan(ban);
  assert.equal(await f.repository.clearTimedBan({ ...ban, banTime: 10000 }), false);
  assert.equal(f.root.users[account.uid].profile.banTime, 20000);
  f.root.users[account.uid].profile.xp = 900;
  assert.equal(await f.repository.clearTimedBan(ban), true);
  assert.equal(f.root.users[account.uid].profile.banTime, 0);
  assert.equal(f.root.users[account.uid].profile.xp, 900);
});

test('archive failure never publishes a partial archive as complete', async () => {
  const f = createSupabaseFixture({ beforeRequest: ({ body }) => {
    if (Object.keys(body.p_changes || {}).some(path => path.includes('/events/'))) throw new Error('archive_upload_interrupted');
  } });
  await assert.rejects(f.repository.saveMatchArchive({ matchId: 'match-partial-upload', status: 'finished',
    reason: 'ended', players: [], telemetry: { events: [{ type: 'goal' }], frames: [] } }));
  assert.equal(f.root.matchArchives['match-partial-upload'].manifest.complete, false);
  assert.equal(f.root.matchArchiveIndex?.['match-partial-upload'], undefined);
});
