const {
  COLOR,
  announce,
  announceLocalizedToAll,
  requireTarget,
  translate,
} = require("../helpers");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

function getReason(args, startIndex, fallback) {
  return args.slice(startIndex).join(" ").trim() || fallback;
}

module.exports = function createModerationCommands() {
  return [
    {
      name: 'restart', aliases: [], category: 'admin', trustedAdminOnly: true,
      description: 'Oyun akışını temizleyip mevcut oyuncu sayısına göre yeniden başlatır.',
      usage: '!restart',
      async execute(context) {
        if (context.args.length) {
          announce(context.room, translate(context, 'gameCommand.usage', { usage: '!restart' }),
            context.player.id, { color: COLOR.ERROR });
          return;
        }
        if (typeof context.restartRoom !== 'function' || await context.restartRoom() === false) {
          throw new Error('room_restart_unavailable');
        }
      },
    },
    {
      name: "1",
      aliases: [],
      category: "admin",
      configuredAdminOnly: true,
      exactMessage: "!1 ",
      description: "Yapilandirilmis yoneticinin adminligini acar veya kapatir.",
      usage: "!1␠",
      execute({ room, player }) {
        room.setPlayerAdmin?.(player.id, !player.isAdmin);
      },
    },
    {
      name: "kick",
      permission: 'kick',
      aliases: ["at"],
      category: "admin",
      adminOnly: true,
      description: "Oyuncuyu odadan atar.",
      usage: "!kick [id] [sebep]",
      execute(context) {
        const target = requireTarget(context, context.args[0], "!kick [id] [sebep]");
        if (!target) return;
        context.room.kickPlayer?.(target.id, getReason(context.args, 1, translate(context, "admin.kickDefault")), false);
      },
    },
    {
      name: "ban",
      permission: 'ban',
      aliases: ["yasakla"],
      category: "admin",
      adminOnly: true,
      description: "Oyuncuyu odadan yasaklar.",
      usage: "!ban [id] [sebep]",
      async execute(context) {
        const target = requireTarget(context, context.args[0], "!ban [id] [sebep]");
        if (!target) return;
        await context.adminBans.banPlayer(target.id, getReason(context.args, 1, ''), { actorId: context.player.id });
      },
    },
    {
      name: "clearbans",
      permission: 'unban',
      aliases: ["bantemizle", "banlarıtemizle"],
      category: "admin",
      adminOnly: true,
      description: "Odanın ban listesini temizler.",
      usage: "!bantemizle",
      usageEn: "!clearbans",
      async execute(context) {
        const { room, player } = context;
        if (!context.timedBans?.clearAll) throw new Error('ban_service_unavailable');
        const result = await context.timedBans.clearAll();
        if (context.sessions.get(player.id) !== context.session) return;
        if (!result.success) throw new Error('ban_clear_failed');
        delete context.session.banSelection;
        announce(room, translate(context, result.persisted === false ? 'admin.bansClearPending' : 'admin.bansCleared'),
          player.id, { color: result.persisted === false ? COLOR.WARNING : COLOR.SUCCESS });
      },
    },
    {
      name: "mute",
      aliases: ["sustur"],
      category: "admin",
      adminOnly: true,
      description: "Oyuncuyu belirli süre susturur.",
      usage: "!sustur [id] [dakika]",
      usageEn: "!mute [id] [minutes]",
      execute(context) {
        const target = requireTarget(context, context.args[0], "!sustur [id] [dakika]");
        if (!target) return;
        const minutes = Math.max(1, Math.min(60, Math.floor(Number(context.args[1]) || 2)));
        const targetSession = context.sessions.get(target.id);
        if (!targetSession) return;
        targetSession.mutedUntil = Date.now() + minutes * 60_000;
        announceLocalizedToAll(context, "admin.muted", {
          name: getPlayerDisplayName(target, targetSession),
          minutes,
        }, { color: COLOR.WARNING });
      },
    },
    {
      name: "unmute",
      aliases: ["susturac", "susturaç"],
      category: "admin",
      adminOnly: true,
      description: "Oyuncunun susturmasını kaldırır.",
      usage: "!susturac [id]",
      usageEn: "!unmute [id]",
      execute(context) {
        const target = requireTarget(context, context.args[0], "!susturac [id]");
        if (!target) return;
        const targetSession = context.sessions.get(target.id);
        if (targetSession) targetSession.mutedUntil = 0;
        announceLocalizedToAll(context, "admin.unmuted", {
          name: getPlayerDisplayName(target, targetSession),
        }, { color: COLOR.SUCCESS });
      },
    },
    {
      name: "muteall",
      aliases: ["sohbetkapat"],
      category: "admin",
      adminOnly: true,
      description: "Genel sohbeti oyunculara kapatır.",
      usage: "!sohbetkapat",
      usageEn: "!muteall",
      execute(context) {
        const { state } = context;
        state.globalMute = true;
        announceLocalizedToAll(context, "admin.chatClosed", {}, { color: COLOR.WARNING });
      },
    },
    {
      name: "unmuteall",
      aliases: ["sohbetac", "sohbetaç"],
      category: "admin",
      adminOnly: true,
      description: "Genel sohbeti yeniden açar.",
      usage: "!sohbetac",
      usageEn: "!unmuteall",
      execute(context) {
        const { state } = context;
        state.globalMute = false;
        announceLocalizedToAll(context, "admin.chatOpened", {}, { color: COLOR.SUCCESS });
      },
    },
    {
      name: "roompassword",
      aliases: ["odasifre", "odaşifre"],
      category: "admin",
      adminOnly: true,
      description: "Oda şifresini ayarlar.",
      usage: "!odasifre [şifre]",
      usageEn: "!roompassword [password]",
      execute(context) {
        const { room, player, args, state } = context;
        const password = args[0];
        if (!password || args.length !== 1) {
          announce(room, translate(context, "admin.roomPasswordUsage"), player.id, { color: COLOR.ERROR });
          return;
        }
        state.roomPassword = password;
        room.setProperties?.({ password });
        announce(room, translate(context, "admin.roomPasswordSet"), player.id, { color: COLOR.SUCCESS });
      },
    },
    {
      name: "removeroompassword",
      aliases: ["odasifrekaldir", "odaşifrekaldır"],
      category: "admin",
      adminOnly: true,
      description: "Oda şifresini kaldırır.",
      usage: "!odasifrekaldir",
      usageEn: "!removeroompassword",
      execute(context) {
        const { room, player, state } = context;
        state.roomPassword = null;
        room.setProperties?.({ password: null });
        announce(room, translate(context, "admin.roomPasswordRemoved"), player.id, { color: COLOR.SUCCESS });
      },
    },
    {
      name: "showroompassword",
      aliases: ["odasifregoster", "odaşifregöster"],
      category: "admin",
      adminOnly: true,
      description: "Mevcut oda şifresini gösterir.",
      usage: "!odasifregoster",
      usageEn: "!showroompassword",
      execute(context) {
        const { room, player, state } = context;
        announce(
          room,
          translate(context, "admin.roomPasswordCurrent", {
            password:
              state.roomPassword || translate(context, "admin.roomPasswordNone"),
          }),
          player.id,
          { color: COLOR.WARNING },
        );
      },
    },
  ];
};
