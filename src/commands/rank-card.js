const rankConfig = require("../config/rank-progression");
const { normalizePlayerStats } = require("../room/players/player-stats");
const { normalizeLanguage, t } = require("../i18n");
const { isPositionSlot } = require('../football/players/position-label');

const PROGRESS_BAR_LENGTH = rankConfig.barLength;
const BORDER = "─".repeat(30);
const POSITION_CODES = Object.freeze({ goalkeeper: 'GK', defender: 'CB', midfielder: 'CM', forward: 'ST',
  gk: 'GK', cb: 'CB', lb: 'LB', rb: 'RB', cm: 'CM', lm: 'LM', rm: 'RM', lw: 'LW', rw: 'RW', st: 'ST',
  dl: 'LB', dr: 'RB', dcl: 'LCB', dcr: 'RCB', dml: 'LDM', dmr: 'RDM', ml: 'LM', mc: 'CAM', mr: 'RM' });

function getRankProgress(value) {
  const points = Math.max(0, Math.floor(Number(value) || 0));
  let rankIndex = 0;

  while (
    rankIndex + 1 < rankConfig.ranks.length &&
    points >= rankConfig.ranks[rankIndex + 1].minPoints
  ) {
    rankIndex += 1;
  }

  const currentRank = rankConfig.ranks[rankIndex];
  const nextRank = rankConfig.ranks[rankIndex + 1] ?? null;
  const currentFloor = currentRank.minPoints;
  const target = nextRank?.minPoints ?? Math.max(points, currentFloor);
  const range = target - currentFloor;
  const percent = nextRank
    ? Math.floor(Math.min(1, (points - currentFloor) / range) * 100)
    : 100;
  const filled = Math.floor((percent / 100) * PROGRESS_BAR_LENGTH);

  return {
    points,
    currentRank,
    nextRank,
    target,
    percent,
    bar: "▰".repeat(filled) + "▱".repeat(PROGRESS_BAR_LENGTH - filled),
  };
}

function getMostPlayedPosition(positionHistory) {
  if (!positionHistory || Number(positionHistory.matches) < 10) return null;
  const slots = Object.entries(positionHistory.bySlot || {})
    .filter(([slot, count]) => isPositionSlot(slot) && Number.isSafeInteger(count) && count > 0)
    .sort((a, b) => b[1] - a[1]);
  if (slots.length) return slots[0][0];
  const entries = Object.entries(positionHistory.byRole || {})
    .filter(([, count]) => Number.isFinite(Number(count)) && Number(count) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  return entries[0]?.[0] || null;
}

function createRankCard(session, language = session?.language) {
  language = normalizeLanguage(language);
  const stats = normalizePlayerStats(session?.stats);
  const progression = getRankProgress(stats.rankPoints);
  const mostPlayedPosition = getMostPlayedPosition(session?.positionHistory);
  const position = POSITION_CODES[mostPlayedPosition?.toLowerCase()] ?? '-';
  const name = String(session?.name || (language === 'tr' ? 'Oyuncu' : 'Player')).replace(/[\r\n\t]/gu, ' ');

  const progressText = progression.nextRank
    ? t(language, "rank.next", {
        rank: t(language, `rank.${progression.nextRank.key}`),
        points: String(progression.points),
        target: String(progression.target),
      })
    : t(language, "rank.highest", {
        rank: t(language, `rank.${progression.currentRank.key}`),
        points: String(progression.points),
      });

  const stat = (key, value) => `${t(language, `rank.${key}`)} ${value}`;
  const identity = `👤 ${name}  ·  ${t(language, `rank.${progression.currentRank.key}`)}`
    + `  ·  SP ${stats.rankPoints}  ·  ${stat('position', position)}`;
  const record = [stat('wins', stats.wins), stat('losses', stats.losses),
    stat('average', stats.averageRating.toFixed(1))].join('  ·  ');
  const details = [stat('goals', stats.goals), stat('assists', stats.assists),
    stat('tackles', stats.tackles), stat('saves', stats.saves),
    stat('cleanSheets', stats.cleanSheets), stat('motm', stats.playerOfTheMatch)].join('  ·  ');

  return {
    color: 0xffffff,
    lines: [
      BORDER,
      identity,
      record,
      details,
      `${progressText}   ${progression.bar} %${progression.percent}`,
      BORDER,
    ],
  };
}

module.exports = {
  BORDER,
  createRankCard,
  getMostPlayedPosition,
  getRankProgress,
};
