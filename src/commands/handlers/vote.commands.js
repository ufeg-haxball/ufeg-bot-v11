const { COLOR, announce, translate } = require("../helpers");

module.exports = {
  name: "vote", aliases: ["v", "oyla"], category: "social",
  usage: "!oyla [ID] veya !v [ID]", usageEn: "!vote [ID] or !v [ID]",
  async execute(context) {
    const args = context.args[0] === "+" ? context.args.slice(1) : context.args;
    const reply = (key) => {
      if (context.sessions.get(context.player.id) !== context.session) return;
      announce(context.room, translate(context, key), context.player.id, { color: COLOR.WARNING });
    };
    if (args.length !== 1 || !/^\d+$/u.test(args[0]) || !Number.isSafeInteger(Number(args[0]))) {
      reply("voteBan.usage");
      return;
    }
    try {
      const result = await context.banVotes.castVote(context.player.id, Number(args[0]));
      if (!result.success) reply(`voteBan.${result.reason}`);
    } catch (error) {
      console.error("[BAN VOTE]", error?.code || "request_failed");
      reply("voteBan.failed");
    }
  },
};
