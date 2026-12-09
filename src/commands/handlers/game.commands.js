const { COLOR, announce, getPlayers, translate } = require("../helpers");
const { matchDurationMinutes } = require("../../../config/rules/match-flow.config");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

function validArguments(context) {
  if (!context.args.length) return true;
  announce(context.room, translate(context, "gameCommand.usage", {
    usage: context.session.language === "en"
      ? context.command.usageEn || context.command.usage
      : context.command.usage,
  }), context.player.id, { color: COLOR.ERROR });
  return false;
}

module.exports = function createGameCommands() {
  return [
    {
      name: "change", aliases: ["değiş", "degis"], category: "game",
      usage: "!değiş", usageEn: "!change",
      execute(context) {
        if (!validArguments(context)) return;
        const { room, player, session, formationPositions } = context;
        if (context.getCurrentMapType() !== "formation" || !formationPositions?.state.selectionOpen) {
          announce(room, translate(context, "gameCommand.changeFormationOnly"), player.id, { color: COLOR.WARNING });
          return;
        }
        const flowState = context.matchFlow?.state;
        if (flowState?.matchStartTimer != null || flowState?.formationClosing) {
          announce(room, translate(context, "gameCommand.formationComplete"), player.id, { color: COLOR.WARNING });
          return;
        }
        if (!formationPositions.changePosition(player.id)) {
          announce(room, translate(context, "position.none", { name: getPlayerDisplayName(player, session) }), player.id, { color: COLOR.WARNING });
          return;
        }
        session.primaryPosition = "";
        announce(room, translate(context, "gameCommand.positionReleased"), player.id);
      },
    },
    {
      name: "time", aliases: ["dk"], category: "game",
      usage: "!dk", usageEn: "!time",
      execute(context) {
        if (!validArguments(context)) return;
        announce(context.room, translate(context, "gameCommand.duration", { minutes: matchDurationMinutes }), context.player.id);
      },
    },
    {
      name: "afks", aliases: [], category: "game", usage: "!afks", usageEn: "!afks",
      execute(context) {
        if (!validArguments(context)) return;
        const count = getPlayers(context.room).filter((player) => context.sessions.get(player.id)?.afk).length;
        announce(context.room, translate(context, "gameCommand.afkCount", { count }), context.player.id);
      },
    },
    {
      name: "streak", aliases: ["seri"], category: "game", usage: "!seri", usageEn: "!streak",
      execute(context) {
        if (!validArguments(context)) return;
        const streak = context.matchFlow?.state.winStreak;
        if (!streak?.count || ![1, 2].includes(streak.teamId)) {
          announce(context.room, translate(context, "gameCommand.noStreak", {
            name: getPlayerDisplayName(context.player, context.session),
          }), context.player.id);
          return;
        }
        announce(context.room, translate(context, "gameCommand.streak", {
          avatar: streak.teamId === 1 ? '🔴' : '🔵',
          team: translate(context, streak.teamId === 1 ? "flow.team.red" : "flow.team.blue"), count: streak.count,
        }), context.player.id);
      },
    },
    {
      name: 'streakrecord', aliases: ['serirekoru'], category: 'stats',
      usage: '!serirekoru', usageEn: '!streakrecord',
      async execute(context) {
        if (!validArguments(context)) return;
        const record = await context.matchFlow?.getStreakRecord?.();
        if (context.sessions.get(context.player.id) !== context.session) return;
        announce(context.room, translate(context, record?.count ? 'gameCommand.streakRecord' : 'gameCommand.noStreakRecord', {
          count: record?.count ?? 0, names: (record?.players ?? []).join(', '),
        }), context.player.id, { color: COLOR.WHITE, style: 'normal' });
      },
    },
  ];
};
