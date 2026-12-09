const { COLOR, announce, translate } = require("../helpers");
const { normalizeFont } = require("../../room/players/player-font");

const INPUTS = new Map([["küçük", "small"], ["kucuk", "small"], ["small", "small"], ["normal", "normal"]]);

module.exports = {
  name: "font",
  category: "chat",
  usage: "!font küçük / !font normal",
  usageEn: "!font small / !font normal",
  async execute(context) {
    const { args, session, sessions, player, room, accountRepository } = context;
    const respond = (key, params = {}, color = COLOR.INFO) => {
      if (sessions.get(player.id) !== session) return;
      announce(room, translate(context, key, params), player.id, { color });
    };
    if (!args.length) {
      respond("font.current", { font: translate(context, `font.size.${normalizeFont(session.font)}`) });
      return;
    }
    const font = INPUTS.get(String(args[0]).toLocaleLowerCase("tr-TR"));
    if (args.length !== 1 || !font) {
      respond("font.usage", {}, COLOR.ERROR);
      return;
    }
    if (session.fontChangePending) {
      respond("font.busy", {}, COLOR.WARNING);
      return;
    }
    session.fontChangePending = true;
    try {
      const result = await accountRepository.setFontPreference({
        uid: session.uid, playerAuth: session.auth, nameKey: session.normalizedName, font,
        playerConn: session.conn, nick: session.joinedName,
        isCurrent: () => sessions.get(player.id) === session && session.login,
      });
      if (!result.success) throw new Error(result.reason);
      if (sessions.get(player.id) !== session || !session.login) return;
      session.font = font;
      respond("font.changed", { font: translate(context, `font.size.${font}`) }, COLOR.SUCCESS);
    } catch (error) {
      console.error("[FONT]", error?.code || "save_failed");
      respond("font.failed", {}, COLOR.ERROR);
    } finally {
      session.fontChangePending = false;
    }
  },
};
