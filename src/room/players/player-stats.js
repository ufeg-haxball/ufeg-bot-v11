const EMPTY_PLAYER_STATS = Object.freeze({
  seasonPoints: 0,
  averageRating: 0,
  rankPoints: 0,
  wins: 0,
  losses: 0,
  goals: 0,
  assists: 0,
  expectedGoals: 0,
  expectedAssists: 0,
  tackles: 0,
  saves: 0,
  cleanSheets: 0,
  playerOfTheMatch: 0,
  winStreak: 0,
  bestWinStreak: 0,
});

function normalizeNonNegativeInteger(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(Math.floor(number), Number.MAX_SAFE_INTEGER);
}

function normalizeRating(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(Math.round(number * 10) / 10, 10);
}

function normalizeNonNegativeMetric(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(Math.min(number, Number.MAX_SAFE_INTEGER) * 100) / 100;
}

function normalizePlayerStats(stats = {}) {
  stats = stats && typeof stats === 'object' ? stats : {};
  // SP and rank points are the same score. Keep the legacy field as an
  // alias, falling back to it only when an older account has no rankPoints.
  const rankPoints = normalizeNonNegativeInteger(stats.rankPoints ?? stats.seasonPoints);
  return {
    seasonPoints: rankPoints,
    averageRating: normalizeRating(stats.averageRating),
    rankPoints,
    wins: normalizeNonNegativeInteger(stats.wins),
    losses: normalizeNonNegativeInteger(stats.losses),
    goals: normalizeNonNegativeInteger(stats.goals),
    assists: normalizeNonNegativeInteger(stats.assists),
    expectedGoals: normalizeNonNegativeMetric(stats.expectedGoals),
    expectedAssists: normalizeNonNegativeMetric(stats.expectedAssists),
    tackles: normalizeNonNegativeInteger(stats.tackles),
    saves: normalizeNonNegativeInteger(stats.saves),
    cleanSheets: normalizeNonNegativeInteger(stats.cleanSheets),
    playerOfTheMatch: normalizeNonNegativeInteger(stats.playerOfTheMatch),
    winStreak: normalizeNonNegativeInteger(stats.winStreak),
    bestWinStreak: Math.max(normalizeNonNegativeInteger(stats.bestWinStreak),
      normalizeNonNegativeInteger(stats.winStreak)),
  };
}

function createEmptyPlayerStats() {
  return { ...EMPTY_PLAYER_STATS };
}

module.exports = {
  EMPTY_PLAYER_STATS,
  createEmptyPlayerStats,
  normalizePlayerStats,
};
