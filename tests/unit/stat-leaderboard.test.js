const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStatLeaderboard } = require('../../src/services/supabase/stat-leaderboard');
const definitions = require('../../config/stat-leaderboards.config');
const { createPlayerAccountRepository } = require('../../src/services/supabase/player-account.repository');
const { normalizePlayerStats } = require('../../src/room/players/player-stats');

function accounts() {
  return Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`player${i + 1}`, {
    uid: `u${i + 1}`, displayName: `Player${i + 1}`, stats: Object.fromEntries(
      definitions.map(definition => [definition.stat, (9 - i) * 10])),
  }]));
}

test('every leaderboard sorts its own metric, limits the top to five, and returns an offline caller rank', () => {
  for (const { stat } of definitions) {
    const result = buildStatLeaderboard(accounts(), stat, { uid: 'u8', limit: 99 });
    assert.deepEqual(result.entries.map(entry => entry.value), [90, 80, 70, 60, 50]);
    assert.equal(result.entries.length, 5);
    assert.deepEqual(result.self, { uid: 'u8', displayName: 'Player8', value: 20, rank: 8 });
    assert.equal(result.totalPlayers, 9);
  }
  const mixed = { a: { uid: 'a', stats: { goals: 1, assists: 5 } },
    b: { uid: 'b', stats: { goals: 5, assists: 1 } } };
  assert.equal(buildStatLeaderboard(mixed, 'goals').entries[0].uid, 'b');
  assert.equal(buildStatLeaderboard(mixed, 'assists').entries[0].uid, 'a');
});

test('ties share their rank without showing more than five players; duplicate UIDs use the newest stats', () => {
  const data = accounts();
  data.oldAlias = { uid: 'u1', displayName: 'Old name', stats: { goals: 999 }, statsRevision: 0 };
  data.player1.statsRevision = 2;
  data.player2.stats.goals = 90;
  const result = buildStatLeaderboard(data, 'goals', { uid: 'u3' });
  assert.deepEqual(result.entries.map(entry => entry.rank), [1, 1, 3, 4, 5]);
  assert.equal(result.entries[0].displayName, 'Player1');
  assert.equal(result.totalPlayers, 9);
  assert.equal(result.self.rank, 3);
});

test('empty, malformed and older accounts remain safe and unknown metrics are rejected', () => {
  assert.deepEqual(buildStatLeaderboard(null, 'goals', { uid: 'missing' }), { entries: [], self: null, totalPlayers: 0 });
  const result = buildStatLeaderboard({ a: null, b: 'invalid', c: { uid: 'c', stats: null },
    d: { uid: 'd', stats: { goals: -1 } }, e: { uid: 'e', stats: { goals: '4' } } }, 'goals');
  assert.deepEqual(result.entries.map(entry => entry.value), [4, 0, 0]);
  assert.throws(() => buildStatLeaderboard({}, '../privateAuth'), /invalid_leaderboard_metric/);
  assert.equal(normalizePlayerStats(null).bestWinStreak, 0);
  assert.equal(normalizePlayerStats({ winStreak: 5, bestWinStreak: 2 }).bestWinStreak, 5);
});

test('Supabase leaderboard requests share a short cache across metrics and expire after ten seconds', async t => {
  let now = 1000, requests = 0;
  t.mock.method(Date, 'now', () => now);
  const data = accounts();
  const repository = createPlayerAccountRepository({ config: { key: 'sb_secret_test', url: 'https://example.test' },
    documentStore: { rpc: async (name, params) => {
      requests++;
      assert.equal(name, 'room_document_get');
      assert.equal(params.p_path, 'accountIndex');
      return structuredClone(data);
    } } });
  await Promise.all([repository.getStatLeaderboard('goals'), repository.getStatLeaderboard('assists')]);
  assert.equal(requests, 1);
  data.player9.stats.goals = 100;
  assert.equal((await repository.getStatLeaderboard('goals')).entries[0].uid, 'u1');
  now += 10_001;
  assert.equal((await repository.getStatLeaderboard('goals')).entries[0].uid, 'u9');
  assert.equal(requests, 2);
  await assert.rejects(repository.getStatLeaderboard('password'), /invalid_leaderboard_metric/);
  assert.equal(requests, 2);
});

test('a failed leaderboard read does not poison subsequent requests', async () => {
  let requests = 0;
  const repository = createPlayerAccountRepository({ config: { key: 'sb_secret_test', url: 'https://example.test' },
    documentStore: { rpc: async () => {
      if (++requests === 1) throw new Error('offline');
      return accounts();
    } } });
  await assert.rejects(repository.getStatLeaderboard('goals'));
  assert.equal((await repository.getStatLeaderboard('goals')).entries.length, 5);
  assert.equal(requests, 2);
});

test('Discord batch standings bypass both stale cached values and a stale in-flight command query with one fresh read', async () => {
  let requests = 0, release;
  const data = accounts();
  const repository = createPlayerAccountRepository({ config: { key: 'sb_secret_test', url: 'https://example.test' },
    documentStore: { rpc: async (name, params) => {
      requests++; assert.equal(params.p_path, 'accountIndex');
      const snapshot = structuredClone(data);
      if (requests === 1) return new Promise(resolve => { release = () => resolve(snapshot); });
      return snapshot;
    } } });
  const oldCommand = repository.getStatLeaderboard('goals');
  while (!release) await new Promise(resolve => setImmediate(resolve));
  data.player9.stats.goals = 999;
  const snapshot = await repository.getStatLeaderboards(['goals', 'assists'], { limit: 5 });
  assert.equal(requests, 2);
  assert.equal(snapshot.goals.entries[0].uid, 'u9'); assert.equal(snapshot.goals.entries[0].value, 999);
  release(); assert.equal((await oldCommand).entries[0].uid, 'u1');
  data.player9.stats.goals = 1000;
  const next = await repository.getStatLeaderboards(['goals']);
  assert.equal(next.goals.entries[0].value, 1000); assert.equal(requests, 3);
  await assert.rejects(repository.getStatLeaderboards(['goals', '../privateAuth']), /invalid_leaderboard_metric/u);
  assert.equal(requests, 3, 'validate every metric before reading the database');
});
