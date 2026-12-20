const { normalizeLanguage, t } = require("../i18n");
const { COLOR, announce, getPlayers } = require("./helpers");
const { getPlayerDisplayName } = require('../room/players/player-display-name');
const { getPlayerAdminRole } = require('../../config/room/admins.config');
const { theme } = require('../i18n/message-theme');
const adminChatColor = Number.parseInt(theme.adminChat.color.slice(1), 16);

const TEAM = Object.freeze({
  SPECTATORS: 0,
  RED: 1,
  BLUE: 2,
});

const TEAM_DETAILS = Object.freeze({
  [TEAM.SPECTATORS]: {
    labelKey: "teamChat.team.spectators",
    color: 0xc1b9b9,
  },
  [TEAM.RED]: {
    labelKey: "teamChat.team.red",
    color: 0xe56b5d,
  },
  [TEAM.BLUE]: {
    labelKey: "teamChat.team.blue",
    color: 0x5b8def,
  },
});

function getTeamId(player) {
  const rawTeamId =
    typeof player?.team === "object" ? player.team?.id : player?.team;
  const teamId = Number(rawTeamId);
  return Object.hasOwn(TEAM_DETAILS, teamId) ? teamId : TEAM.SPECTATORS;
}

function sendTeamMessage(context, rawMessage) {
  const { room, player, session, sessions } = context;
  const message = String(rawMessage ?? "").trim();
  if (!message) {
    announce(
      room,
      t(normalizeLanguage(session?.language), "teamChat.usage"),
      player.id,
      { color: COLOR.ERROR, style: "normal" },
    );
    return false;
  }

  // Shootouts put both benches in native spectators. Keep their chat tied to
  // the frozen match roster, including the active taker and goalkeeper.
  const getChatTeamId = context.matchFlow?.state?.phase === 'shootout'
    ? current => {
      const assigned = context.matchFlow.state.lockedMatchTeams.get(current.id);
      return assigned === TEAM.RED || assigned === TEAM.BLUE ? assigned : TEAM.SPECTATORS;
    }
    : getTeamId;
  const teamId = getChatTeamId(player);
  const details = TEAM_DETAILS[teamId];
  const adminRole = getPlayerAdminRole(player);
  for (const recipient of getPlayers(room)) {
    if (getChatTeamId(recipient) !== teamId) continue;
    const language = normalizeLanguage(sessions.get(recipient.id)?.language);
    announce(
      room,
      t(language, adminRole ? 'teamChat.adminMessage' : 'teamChat.message', {
        team: t(language, details.labelKey),
        role: adminRole ? t(language, `chat.role.${adminRole}`) : '',
        name: getPlayerDisplayName(player, session),
        message,
      }),
      recipient.id,
      { color: adminRole ? adminChatColor : details.color, style: adminRole ? 'admin-chat-bold' : 'normal', sound: 1 },
    );
  }
  try { context.onTeamChatSent?.({ player, session, message, scope: 'team', teamId }); }
  catch { /* Chat delivery must remain independent of external observers. */ }
  return true;
}

module.exports = {
  TEAM,
  getTeamId,
  sendTeamMessage,
};
