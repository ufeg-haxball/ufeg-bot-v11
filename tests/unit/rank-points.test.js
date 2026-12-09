const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePlayerStats } = require('../../src/room/players/player-stats');
const { createRankCard } = require('../../src/commands/rank-card');
const { buildStatLeaderboard } = require('../../src/services/supabase/stat-leaderboard');
const definitions = require('../../config/stat-leaderboards.config');

test('SP is an alias of rank points, with a fallback for old seasonPoints-only accounts', () => {
  for (const [input, expected] of [
    [{ rankPoints: 1200, seasonPoints: 9999 }, 1200],
    [{ rankPoints: 0, seasonPoints: 9999 }, 0],
    [{ seasonPoints: 750 }, 750],
    [{ rankPoints: 1106 }, 1106],
    [{ rankPoints: -5 }, 0],
    [{}, 0],
  ]) {
    const stats = normalizePlayerStats(input);
    assert.equal(stats.rankPoints, expected);
    assert.equal(stats.seasonPoints, expected);
    assert.deepEqual(normalizePlayerStats(stats), stats);
  }
});

test('SP leaderboard and rank-card SP use the same canonical score, not a stale legacy value', () => {
  const definition = definitions.find(entry => entry.aliases.includes('sp'));
  assert.equal(definition.stat, 'rankPoints');
  const accounts = { first: { uid: 'first', displayName: 'First', stats: { rankPoints: 1200, seasonPoints: 10 } },
    second: { uid: 'second', displayName: 'Second', stats: { rankPoints: 1100, seasonPoints: 9999 } } };
  const result = buildStatLeaderboard(accounts, definition.stat, { uid: 'second' });
  assert.deepEqual(result.entries.map(entry => entry.value), [1200, 1100]);
  assert.equal(result.self.rank, 2);
  const card = createRankCard({ name: 'Second', language: 'en', stats: accounts.second.stats });
  assert.match(card.lines.join('\n'), /SP 1100/);
  assert.match(card.lines.join('\n'), /1100\/1500 SP/);
  assert.ok(!card.lines.join('\n').includes('9999'));
});
