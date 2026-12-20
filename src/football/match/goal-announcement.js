const { t, normalizeLanguage } = require('../../i18n');
const { theme } = require('../../i18n/message-theme');
const singleLine = value => String(value).replace(/[\r\n\t]/gu, ' ');
function scorerName(event) {
  const value = String(event.scorerName ?? '');
  const id = event.scorerId;
  return singleLine(Number.isSafeInteger(id)
    ? value.replace(new RegExp(`^\\[${id}\\]\\s+`, 'u'), '')
    : value);
}
function assistName(event) {
  const value = String(event.assistName ?? '');
  const id = event.assistId;
  return singleLine(Number.isSafeInteger(id)
    ? value.replace(new RegExp(`^\\[${id}\\]\\s+`, 'u'), '')
    : value);
}

function createGoalAnnouncement(event, seconds, language, { showTime = true } = {}) {
  language = normalizeLanguage(language);
  const scorer = scorerName(event) || t(language, 'goal.unknown');
  return require('../../i18n/message-format').format('goal', {
    team: event.teamId === 1 ? 'red' : 'blue', scorer,
    unknownScorer: !scorerName(event),
    assist: event.ownGoal ? null : assistName(event), ownGoal: event.ownGoal,
    penalty: event.penalty, red: event.score.red, blue: event.score.blue, language,
  }).text;
}

function announceGoal({ room, event, seconds, getSession = () => null, showTime = true }) {
  if (!event || !room?.sendAnnouncement) return;
  const players = room.players ?? room.getPlayerList?.() ?? [];
  for (const player of players) {
    const language = normalizeLanguage(getSession(player.id)?.language);
    // One private multiline announcement per recipient keeps the whole panel
    // together and triggers one sound; their language/font preference survives.
    room.sendAnnouncement(
      createGoalAnnouncement(event, seconds, language, { showTime }),
      player.id, Number.parseInt(theme.events.goal.color[event.teamId === 1 ? 'red' : 'blue'].slice(1), 16), 'theme-bold', theme.events.goal.sound,
    );
  }
}

module.exports = { announceGoal, createGoalAnnouncement };
