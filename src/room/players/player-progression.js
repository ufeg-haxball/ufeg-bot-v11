const { level: config } = require('../../../config/rules/career-progression.config');
const BASE_XP = config.baseXp;
const LEVEL_EXPONENT = config.exponent;

function getXpRequirement(level) {
  return Math.floor(BASE_XP * Math.pow(Math.max(0, Number(level) || 0), LEVEL_EXPONENT));
}

function normalizeXp(value) {
  const xp = Number(value);
  if (!Number.isFinite(xp) || xp < 0) return 0;
  return Math.min(Math.floor(xp), Number.MAX_SAFE_INTEGER);
}

function getLevelFromXP(value) {
  const xp = normalizeXp(value);
  let level = Math.floor(Math.pow(xp / BASE_XP, 1 / LEVEL_EXPONENT));
  while (xp >= getXpRequirement(level + 1)) level += 1;
  while (level > 0 && xp < getXpRequirement(level)) level -= 1;
  return level;
}

function getLevelProgress(value) {
  const xp = normalizeXp(value);
  const level = getLevelFromXP(xp);
  const currentLevelXp = getXpRequirement(level);
  const nextLevelXp = getXpRequirement(level + 1);
  const percent = Math.min(100, Math.floor((xp - currentLevelXp) / (nextLevelXp - currentLevelXp) * 100));
  const filled = Math.floor(percent / 100 * config.barLength);
  return { xp, level, currentLevelXp, nextLevelXp, percent,
    bar: '▰'.repeat(filled) + '▱'.repeat(config.barLength - filled) };
}

function calculateMatchRewards(player, winningTeamId, overrides = {}) {
  const settings = { ...require('../../../config/rules/career-progression.config').rewards, ...overrides };
  const seconds = Math.max(0, Number(player?.time?.inPlayTicks ?? player?.time?.onFieldTicks) || 0)
    / settings.ticksPerSecond;
  if (seconds < settings.minimumPlayedSeconds || player?.rating == null
    || !Number.isFinite(Number(player.rating)) || ![1, 2].includes(Number(player.teamId))) {
    return { xpGained: 0, rankDelta: 0 };
  }
  const rating = Math.max(1, Math.min(10, Number(player.rating)));
  const won = winningTeamId === Number(player.teamId);
  const lost = [1, 2].includes(winningTeamId) && !won;
  const participation = Math.min(1, seconds / settings.fullMatchSeconds);
  const resultRank = won ? settings.winRank : lost ? settings.lossRank : settings.drawRank;
  let rankDelta = resultRank + (rating - settings.baselineRating) * settings.rankPerRating;
  // A strong losing performance limits the loss, but cannot farm win points.
  if (lost) rankDelta = Math.min(0, rankDelta);
  if (won) rankDelta = Math.max(1, rankDelta);
  const xp = settings.xpBase + (rating - settings.xpBaselineRating) * settings.xpPerRating
    + (won ? settings.winXp : 0) + (player.stats?.playerOfTheMatch > 0 ? settings.motmXp : 0);
  return { xpGained: Math.round(Math.max(0, xp) * participation),
    rankDelta: Math.round(rankDelta * participation) };
}

module.exports = { getLevelFromXP, normalizeXp, getXpRequirement, getLevelProgress, calculateMatchRewards };
