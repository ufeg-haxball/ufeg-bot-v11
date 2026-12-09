const { COLOR, announce, translate } = require("../helpers");
const { isValidPassword } = require("../../room/players/password-policy");

function isCurrentSession(context) {
  return context.session?.login && context.session.uid
    && context.sessions.get(context.player.id) === context.session;
}

function reply(context, key, params = {}, color = COLOR.INFO) {
  if (!isCurrentSession(context)) return;
  announce(context.room, translate(context, key, params), context.player.id, { color, sound: 0 });
}

function identity(session) {
  return { uid: session.uid, nameKey: session.normalizedName, playerAuth: session.auth,
    playerConn: session.conn, nick: session.joinedName };
}

function reportFailure(context, error) {
  const key = ({
    INVALID_PASSWORD_FORMAT: "password.changeUsage",
    WEAK_PASSWORD: "access.weakPassword",
    PASSWORD_DOES_NOT_MEET_REQUIREMENTS: "access.weakPassword",
    identity_mismatch: "password.identityMismatch",
    PASSWORD_UNAVAILABLE: "password.unavailable",
    PASSWORD_BUSY: "password.busy",
    credential_operation_busy: "password.busy",
    credential_manual_repair_required: "password.manualRepair",
    credential_protocol_not_activated: "password.protocolUnavailable",
    credential_protocol_upgrade_required: "password.protocolUnavailable",
    PASSWORD_SAVE_FAILED: "password.saveFailed",
    PASSWORD_CHANGE_PARTIAL: "password.partial",
    TOO_MANY_ATTEMPTS_TRY_LATER: "access.tooManyAttempts",
  })[error?.code] || "password.failed";
  // Do not log the command arguments, password, or provider response body.
  console.error("[ACCOUNT PASSWORD]", error?.code || "request_failed");
  reply(context, key, {}, COLOR.ERROR);
}

module.exports = function createAccountCommands() {
  return [
    {
      name: "changepassword",
      aliases: ["şifredeğiş", "sifredegis"],
      category: "account",
      usage: "!şifredeğiş [yeni şifre]",
      usageEn: "!changepassword [new password]",
      async execute(context) {
        if (!isCurrentSession(context)) return;
        if (context.args.length !== 1 || !isValidPassword(context.args[0])) {
          reply(context, "password.changeUsage", {}, COLOR.ERROR);
          return;
        }
        try {
          await context.accountRepository.changePassword(identity(context.session), context.args[0]);
          reply(context, "password.changed", {}, COLOR.SUCCESS);
        } catch (error) {
          reportFailure(context, error);
        }
      },
    },
    {
      name: "forgotpassword",
      aliases: ["şifremiunuttum", "sifremiunuttum"],
      category: "account",
      usage: "!şifremiunuttum",
      usageEn: "!forgotpassword",
      async execute(context) {
        if (!isCurrentSession(context)) return;
        if (context.args.length) {
          reply(context, "password.recoveryUsage", {}, COLOR.ERROR);
          return;
        }
        try {
          const password = await context.accountRepository.getSavedPassword(identity(context.session));
          reply(context, "password.recovered", { password });
        } catch (error) {
          reportFailure(context, error);
        }
      },
    },
  ];
};
