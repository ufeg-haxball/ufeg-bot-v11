const definitions = require('../../../config/stat-leaderboards.config');
const { announce, COLOR, translate } = require('../helpers');
const { formatNumber } = require('../../i18n');
const { normalizePlayerStats } = require('../../room/players/player-stats');

module.exports = function createLeaderboardCommands() {
  return definitions.map(definition => ({
    name: definition.name, aliases: definition.aliases, category: 'stats',
    description: `Top five: ${definition.stat}`, usage: `!${definition.aliases[0] || definition.name}`,
    usageEn: `!${definition.name}`,
    async execute(context) {
      const { room, player, session, sessions, accountRepository } = context;
      if (context.args.length) {
        announce(room, translate(context, 'leaderboard.usage', { command: session.language === 'en'
          ? `!${definition.name}` : `!${definition.aliases[0] || definition.name}` }), player.id);
        return;
      }
      const uid = session.uid;
      const result = await accountRepository.getStatLeaderboard(definition.stat, { uid, limit: 5 });
      // An asynchronous response belongs to this login, not a later occupant.
      if (sessions.get(player.id) !== session || !session.login || session.uid !== uid
        || (room.getPlayer && room.getPlayer(player.id) !== player)) return;
      const unit = translate(context, `leaderboard.unit.${definition.unit}`);
      const row = entry => translate(context, 'leaderboard.row', { rank: entry.rank, name: entry.displayName,
        value: formatNumber(entry.value, session.language), unit });
      const lines = [translate(context, 'leaderboard.title', {
        title: translate(context, `leaderboard.${definition.title}`),
      })];
      if (!result.entries.length) lines.push(translate(context, 'leaderboard.empty'));
      else lines.push(...result.entries.map(row));
      if (!result.entries.some(entry => entry.uid === uid)) {
        lines.push('────────────────────────');
        lines.push(result.self ? translate(context, 'leaderboard.self', { row: row(result.self) })
          : translate(context, 'leaderboard.unranked', {
            value: formatNumber(normalizePlayerStats(session.stats)[definition.stat], session.language), unit,
          }));
      }
      announce(room, lines.join('\n'), player.id, { color: COLOR.INFO, style: 'normal', sound: 1 });
    },
  }));
};
