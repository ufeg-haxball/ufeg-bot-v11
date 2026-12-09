const { COLOR, announce, translate } = require("../helpers");
const { t } = require("../../i18n");

module.exports = function createLanguageCommand(language) {
  return {
    name: language,
    category: "general",
    description: "Changes the language of bot messages.",
    usage: `!${language}`,
    async execute(context) {
      const { args, player, session, room, accountRepository } = context;
      if (session.languageChangePending) return;
      if (args.length) {
        announce(room, translate(context, "language.usage"), player.id, {
          color: COLOR.ERROR,
        });
        return;
      }
      try {
        session.languageChangePending = true;
        const result = await accountRepository.setLanguagePreference({
          playerAuth: session.auth,
          playerConn: session.conn, uid: session.uid, nick: session.joinedName,
          isCurrent: () => context.sessions.get(player.id) === session && session.login,
          nameKey: session.normalizedName,
          language,
        });
        if (!result.success) throw new Error(result.reason);
        if (context.sessions.get(player.id) !== session || !session.login) return;
        session.language = language;
        announce(room, t(language, "language.changed"), player.id, {
          color: COLOR.SUCCESS,
        });
      } catch (error) {
        console.error('[LANGUAGE]', error?.code || 'request_failed');
        if (context.sessions.get(player.id) !== session) return;
        announce(room, translate(context, "language.failed"), player.id, {
          color: COLOR.ERROR,
        });
      } finally {
        session.languageChangePending = false;
      }
    },
  };
};
