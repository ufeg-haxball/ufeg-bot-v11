const { normalizeLanguage, t } = require('../../i18n');

// Per-award playing time: pauses, new takers and reconnects cannot consume or
// reset another restart's deadline. Called only by the active restart system.
function advanceRestartDeadline(restart, { settings, getRoom, getSession, warningKey }) {
  if (getRoom()?.gameState?.pauseGameTickCounter > 0) return false;
  restart.elapsedTicks = (restart.elapsedTicks ?? 0) + 1;
  const timeout = Math.round(settings.takeTimeoutSeconds * settings.ticksPerSecond);
  if (restart.elapsedTicks >= timeout) return true;
  const warning = Math.round((settings.takeTimeoutSeconds - settings.takeWarningSeconds) * settings.ticksPerSecond);
  if (!restart.warningSent && restart.elapsedTicks >= warning) {
    restart.warningSent = true;
    const room = getRoom();
    for (const player of room?.players ?? room?.getPlayerList?.() ?? []) {
      if ((player.team?.id ?? player.team) !== restart.teamId) continue;
      const language = normalizeLanguage(getSession(player.id)?.language);
      room.sendAnnouncement?.(t(language, warningKey, {
        team: t(language, restart.teamId === 1 ? 'flow.team.red' : 'flow.team.blue'),
        seconds: settings.takeWarningSeconds,
      }), player.id, settings.announcementColor, 'normal', 2);
    }
  }
  return false;
}
module.exports = { advanceRestartDeadline };
