const { normalizePlayerStats } = require('../../room/players/player-stats');
const metrics = new Set(require('../../../config/stat-leaderboards.config').map(entry => entry.stat));
// Historical individual career records remain readable by repository clients.
// The chat command now presents the room's team record instead.
metrics.add('bestWinStreak');

function buildStatLeaderboard(accounts, metric, { uid = null, limit = 5 } = {}) {
  if (!metrics.has(metric)) throw new Error('invalid_leaderboard_metric');
  const byUid = new Map();
  // Deduplicate legacy nickname entries: one account can only occupy one row.
  for (const [, account] of Object.entries(accounts ?? {}).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    if (!account || typeof account.uid !== 'string' || !account.uid) continue;
    const revision = Number(account.statsRevision) || 0;
    if (byUid.has(account.uid) && byUid.get(account.uid).revision >= revision) continue;
    byUid.set(account.uid, { uid: account.uid, displayName: String(account.displayName || account.uid),
      value: normalizePlayerStats(account.stats)[metric], revision });
  }
  const sorted = [...byUid.values()].sort((a, b) => b.value - a.value
    || a.displayName.localeCompare(b.displayName, 'tr') || a.uid.localeCompare(b.uid, 'en'));
  let rank = 0;
  const rows = sorted.map((entry, index) => {
    // Equal scores share a place (1, 1, 3), but show at most five players.
    if (index === 0 || entry.value !== sorted[index - 1].value) rank = index + 1;
    return { uid: entry.uid, displayName: entry.displayName, value: entry.value, rank };
  });
  return { entries: rows.slice(0, Math.max(1, Math.min(5, Math.floor(Number(limit) || 5)))),
    self: rows.find(entry => entry.uid === uid) ?? null, totalPlayers: rows.length };
}

module.exports = { buildStatLeaderboard };
