const {
  COLOR,
  announce,
  announceLocalizedToAll,
  getPlayers,
  translate,
} = require("../helpers");
const { normalizeLanguage, t } = require("../../i18n");
const { openHelpMenu } = require("../help-menu");
const { sendTeamMessage } = require("../team-chat");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

function createHelpCommand() {
  return {
    name: "help",
    aliases: ["yardim", "yardım", "komutlar"],
    category: "general",
    description: "Kullanılabilir komutları gösterir.",
    usage: "!help",
    execute: openHelpMenu,
  };
}

module.exports = function createGeneralCommands() {
  return [
    createHelpCommand(),
    ...[
      { name: 'dc', aliases: ['discord'], key: 'community.discord' },
      { name: 'premium', aliases: [], key: 'community.premium' },
    ].map(({ name, aliases, key }) => ({
      name, aliases, category: 'social', usage: `!${name}`, usageEn: `!${name}`,
      execute(context) {
        announce(context.room, translate(context, key), context.player.id,
          { color: COLOR.INFO, style: 'normal' });
      },
    })),
    {
      name: "players",
      aliases: ["oyuncular", "ids", "idlistesi"],
      category: "general",
      description: "Odadaki oyuncuları ve ID'lerini gösterir.",
      usage: "!oyuncular",
      usageEn: "!players",
      execute(context) {
        const { room, player } = context;
        const text = getPlayers(room)
          .map((current) => `[${current.id}] ${getPlayerDisplayName(current, context.sessions.get(current.id))}`)
          .join("  ·  ");
        announce(room, `👥 ${text || translate(context, "players.empty")}`, player.id);
      },
    },
    {
      name: "auth",
      aliases: ["kimlik"],
      category: "general",
      description: "HaxBall auth değerini yalnızca sana gösterir.",
      usage: "!auth",
      usageEn: "!auth",
      execute(context) {
        const { room, player, session } = context;
        announce(
          room,
          translate(context, "auth.info", {
            name: session.name,
            auth: session.auth || player.auth || "-",
          }),
          player.id,
        );
      },
    },
    {
      name: "afk",
      aliases: [],
      category: "general",
      description: "AFK durumunu açar veya kapatır.",
      usage: "!afk",
      execute(context) {
        const { room, player, session } = context;
        const result = context.afkSystem.toggle(player, session);
        if (!result.success) {
          announce(room, result.message, player.id, { color: COLOR.WARNING, style: 'normal' });
          return;
        }
        const params = { name: getPlayerDisplayName(player, session) };
        if (session.afk) {
          announce(room, translate(context, 'afk.self', params), player.id,
            { color: COLOR.INFO, style: 'normal', sound: 0 });
        }
        announceLocalizedToAll(
          context,
          session.afk ? "afk.on" : "afk.off",
          params,
          { color: COLOR.WHITE, style: 'normal' },
        );
      },
    },
    {
      name: "mevki",
      aliases: [],
      category: "game",
      description: "Premium position change into an unoccupied jersey number.",
      usage: "!mevki numara",
      execute({ matchFlow, player, args }) {
        if (args.length === 1) matchFlow?.changePremiumPosition?.(player.id, args[0]);
      },
    },
    {
      name: "mevkim",
      aliases: ["position", "myposition"],
      category: "game",
      description: "Shows your selected formation position.",
      usage: "!mevkim",
      usageEn: "!position",
      execute(context) {
        const { session, player, room } = context;
        const role = context.getCurrentMapType?.() === "formation"
          ? context.formationPositions?.state.assignments.get(player.id)?.role
          : session.matchData ? session.matchData.primaryPosition : session.primaryPosition;
        if (!role) {
          announce(room, translate(context, "position.none", { name: getPlayerDisplayName(player, session) }), player.id, {
            color: COLOR.WARNING,
          });
          return;
        }
        const assignment = context.getCurrentMapType?.() === 'formation'
          ? context.formationPositions?.state.assignments.get(player.id)
          : context.matchFlow?.state.lineup?.assignments?.find(a => a.playerId === player.id);
        const roleName = assignment?.formationId === '4-2-3-1'
          ? translate(context, `formation.role.${assignment.slotKey}`) : translate(context, `position.role.${role}`);
        announce(room, translate(context, "position.selected", {
          name: getPlayerDisplayName(player, session),
          role: roleName,
        }), player.id, { color: COLOR.INFO });
      },
    },
    {
      name: "t",
      aliases: ["team", "takim", "takım"],
      category: "social",
      description: "Yalnızca aynı takımdaki oyunculara mesaj gönderir.",
      usage: "!t [mesaj] / t [mesaj]",
      execute(context) {
        sendTeamMessage(context, context.args.join(" "));
      },
    },
    {
      name: "admin",
      aliases: ["yetkili"],
      category: "social",
      description: "Odadaki yöneticileri çağırır.",
      usage: "!admin [sebep]",
      execute(context) {
        const { room, player, args, sessions } = context;
        const reason = args.join(" ").trim() || translate(context, "admin.noReason");
        const admins = getPlayers(room).filter((current) => current.isAdmin);
        for (const admin of admins) {
          announce(
            room,
            t(normalizeLanguage(sessions.get(admin.id)?.language), "admin.alert", {
              name: getPlayerDisplayName(player, context.session),
              reason,
            }),
            admin.id,
            { color: COLOR.ERROR, sound: 2 },
          );
        }
        announce(room, translate(context, admins.length ? "admin.sent" : "admin.none"), player.id, { color: admins.length ? COLOR.SUCCESS : COLOR.WARNING });
      },
    },
  ];
};
