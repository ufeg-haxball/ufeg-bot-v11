const { createRankCard } = require("../rank-card");
const { COLOR, announce, requireTarget, translate } = require("../helpers");
const createLeaderboardCommands = require('./leaderboard.commands');

function sendRankCard(room, playerId, session, language) {
  const card = createRankCard(session, language);
  for (const [index, line] of card.lines.entries()) {
    announce(room, line, playerId, {
      color: card.color,
      style: 'bold',
      sound: index === 1 ? 2 : 0,
    });
  }
}

module.exports = function createStatsCommands() {
  return [
    ...require('./career.commands')(),
    ...createLeaderboardCommands(),
    {
      name: "rank",
      aliases: ["rutbe", "rütbe", "istatistik", "stats"],
      category: "stats",
      description: "Kendinin veya odadaki bir oyuncunun rank kartını gösterir.",
      usage: "!rank [id]",
      execute(context) {
        const { room, player, args, sessions } = context;
        if (args.length > 1) {
          announce(room, translate(context, "rank.usage"), player.id, { color: COLOR.ERROR });
          return;
        }

        const target = args.length
          ? requireTarget(context, args[0], "!rank [id]")
          : player;
        if (!target) return;

        const targetSession = sessions.get(target.id);
        if (!targetSession?.login) {
          announce(room, translate(context, "rank.loading"), player.id, { color: COLOR.ERROR });
          return;
        }
        sendRankCard(room, player.id, targetSession, context.session.language);
      },
    },
  ];
};

module.exports.sendRankCard = sendRankCard;
