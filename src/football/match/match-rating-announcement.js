const { normalizeLanguage, t } = require('../../i18n');
const { alignStatColumns } = require('./stat-column-layout');
const { getMostPlayedPosition, getMostPlayedSlot } = require('./played-position');
const { isPositionSlot } = require('../players/position-label');

function roleLabel(language, role) {
  const normalized = String(role ?? '').toLowerCase();
  if (isPositionSlot(normalized)) return t(language, `formation.role.${normalized}`);
  if (normalized === 'goalkeeper') return t(language, 'matchRating.role.goalkeeper');
  if (normalized === 'defender') return t(language, 'matchRating.role.defender');
  if (normalized === 'midfielder') return t(language, 'matchRating.role.midfielder');
  if (normalized === 'forward') return t(language, 'matchRating.role.forward');
  return '-';
}

function minuteLabel(ticks, ticksPerSecond = 60) {
  const minutes = Math.max(0, Number(ticks) || 0) / ticksPerSecond / 60;
  // Never display two minutes for a player who has not reached 120 seconds.
  return String(Math.floor(minutes * 10) / 10);
}

function announceMatchRatings({ room, match, winStreak = null, getSession = () => null, ticksPerSecond = 60 } = {}) {
  if (!room || !match || !Array.isArray(match.players)) return false;
  const connected = room.getPlayerList?.() ?? room.players ?? [];
  const connectedIds = new Set(connected.map(player => player.id));
  const participants = match.players.filter(player => connectedIds.has(player.playerId)
    && [1, 2].includes(player.teamId));

  for (const player of participants) {
    const language = normalizeLanguage(getSession(player.playerId)?.language);
    const stats = player.stats ?? {};
    const positionScore = Number(player.extra?.positioning?.averageScore);
    const ratingColor = !Number.isFinite(player.rating) ? 0xd7d7d7
      : player.rating >= 7 ? 0x00ff80 : player.rating >= 5 ? 0xffcc00 : 0xff3333;
    room.sendAnnouncement?.(alignStatColumns(t(language, 'matchRating.summary', {
      rating: Number.isFinite(player.rating) ? player.rating.toFixed(1) : '??',
      minutes: minuteLabel(player.time?.inPlayTicks ?? player.time?.onFieldTicks, ticksPerSecond),
      position: roleLabel(language, getMostPlayedSlot(player) ?? getMostPlayedPosition(player)),
      compliance: Number.isFinite(positionScore) ? Math.round(positionScore) : '-',
      goals: stats.goals ?? 0,
      assists: stats.assists ?? 0,
      shotsOnTarget: stats.shotsOnTarget ?? 0,
      shots: stats.shots ?? 0,
      completedPasses: stats.completedPasses ?? 0,
      passes: stats.passes ?? 0,
      tackles: (stats.tackles ?? 0) + (stats.interceptions ?? 0),
      losses: stats.ballLosses ?? 0,
      saves: stats.saves ?? 0,
      shotSummary: t(language, getMostPlayedPosition(player) === 'goalkeeper'
        ? 'matchRating.saves' : 'matchRating.shots', {
          saves: stats.saves ?? 0, shotsOnTarget: stats.shotsOnTarget ?? 0, shots: stats.shots ?? 0,
        }),
      fouls: stats.foulsCommitted ?? 0,
      expectedGoals: Number(stats.expectedGoals ?? 0).toFixed(2),
      expectedAssists: Number(stats.expectedAssists ?? 0).toFixed(2),
    })), player.playerId, ratingColor, 'rating-bold', 1);
  }

  const best = match.players.find(player => player.stats?.playerOfTheMatch > 0
    && Number.isFinite(player.rating));
  if (best) {
    for (const recipient of connected) {
      const language = normalizeLanguage(getSession(recipient.id)?.language);
      room.sendAnnouncement?.(t(language, 'matchRating.playerOfTheMatch', {
        name: best.name,
        rating: best.rating.toFixed(1),
      }), recipient.id, 0xffffff, 'potm-bold', 2);
    }
  }
  if ([1, 2].includes(winStreak?.teamId) && winStreak.teamId === match.winningTeamId
    && Number.isSafeInteger(winStreak.count) && winStreak.count > 0) {
    for (const recipient of connected) {
      const language = normalizeLanguage(getSession(recipient.id)?.language);
      room.sendAnnouncement?.(t(language, 'matchEnd.winStreak', {
        team: t(language, winStreak.teamId === 1 ? 'matchEnd.team.red' : 'matchEnd.team.blue'),
        count: winStreak.count,
      }), recipient.id, winStreak.teamId === 1 ? 0xe74c3c : 0x3498db, 'normal', 0);
    }
  }
  return true;
}

module.exports = { announceMatchRatings, minuteLabel, roleLabel };
