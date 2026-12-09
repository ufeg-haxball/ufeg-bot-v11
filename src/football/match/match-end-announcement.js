const { normalizeLanguage, t } = require('../../i18n');

function announceMatchResult({ room, winningTeamId, score, shootoutScore, getLanguage = () => 'tr' } = {}) {
  if (!room) return false;
  const red = Number.isFinite(score?.red) ? score.red : 0;
  const blue = Number.isFinite(score?.blue) ? score.blue : 0;
  // Separate announcements let the score stay white/bold while the winner
  // matches the native-looking green, regular-weight system line.
  for (const recipient of room.players ?? room.getPlayerList?.() ?? []) {
    const language = normalizeLanguage(getLanguage(recipient.id));
    const penalties = shootoutScore
      ? t(language, 'matchEnd.penalties', shootoutScore) : '';
    const summary = `🏁 ${t(language, 'matchEnd.title')} · 🟥 `
      + `${t(language, 'matchEnd.team.red')} ${red} – ${blue} `
      + `${t(language, 'matchEnd.team.blue')} 🟦${penalties}`;
    room.sendAnnouncement?.(summary, recipient.id, 0xffffff, 'bold', 0);
    if ([1, 2].includes(winningTeamId)) {
      const winner = t(language, 'matchEnd.winner', {
        team: t('en', winningTeamId === 1 ? 'matchEnd.team.red' : 'matchEnd.team.blue'),
      });
      room.sendAnnouncement?.(winner, recipient.id, 0x8ed2ab, 'normal', 2);
    }
  }
  return true;
}

function announceMatchWinner(options = {}) {
  if (![1, 2].includes(options.winningTeamId)) return false;
  return announceMatchResult(options);
}

function announceMatchScore(options = {}) {
  return announceMatchResult({ ...options, winningTeamId: null });
}

module.exports = { announceMatchWinner, announceMatchScore };
