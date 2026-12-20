const { createDefaultCommandRegistry } = require("./registry");
const { COLOR, announce } = require("./helpers");
const { t } = require("../i18n");
const { createAfkSystem } = require("../room/players/afk.system");
const { createBanVoteSystem } = require("../room/players/ban-vote.system");
const { createAdminBanSystem } = require('../room/players/admin-ban.system');
const { createTeamColorSystem } = require('../room/players/team-colors.system');
const { closeHelpMenu, handleHelpSelection } = require("./help-menu");
const { getPlayerDisplayName } = require('../room/players/player-display-name');
const { isOwnerAuth } = require('../../config/room/owner.config');
const {
  isConfiguredAdminAuth,
  hasAdminPermission,
} = require("../../config/room/admins.config");

const DEFAULT_COMMAND_COOLDOWN_MS = 2000;

function createCommandSystem({
  getRoom,
  OperationType,
  sessions,
  accountRepository,
  sharedAccountService,
  premiumService = null,
  registry,
  teamColors = null,
  centerBall = null,
  getCurrentMapType = () => "warmup",
  formationPositions = null,
  matchFlow = null,
  timedBans = null,
  adminBans = null,
  banVoteOptions = {},
  afkOptions = {},
  onRosterChange,
  restartRoom = null,
  botControl = null,
  roomCapacity = null,
  initialRoomPassword = null,
  commandCooldownMs = DEFAULT_COMMAND_COOLDOWN_MS,
  onTeamChatSent,
} = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");
  if (!OperationType) throw new TypeError("OperationType gereklidir.");
  if (!sessions) throw new TypeError("Oyuncu session deposu gereklidir.");
  const commandRegistry = registry ?? createDefaultCommandRegistry();
  const teamColorSystem = teamColors ?? createTeamColorSystem({ getRoom });
  const afkSystem = createAfkSystem({ ...afkOptions, getRoom, sessions, getCurrentMapType, onRosterChange,
    isMatchParticipant: id => Boolean(matchFlow?.state?.lockedMatchTeams?.has(id)),
  });
  const banVotes = createBanVoteSystem({ ...banVoteOptions, getRoom, sessions, getCurrentMapType, timedBans });
  const administratorBans = adminBans ?? createAdminBanSystem({ getRoom,
    getSession: id => sessions.get(id), getTimedBans: () => timedBans, OperationType });

  const state = {
    globalMute: false,
    roomPassword: initialRoomPassword || null,
  };
  let lazyAccountRepository = accountRepository ?? null;

  function getAccountRepository() {
    if (!lazyAccountRepository) {
      const {
        getConfiguredAccountRepository,
      } = require("../services/database");
      lazyAccountRepository = getConfiguredAccountRepository({ sharedAccountService });
    }
    return lazyAccountRepository;
  }

  function announceInvalidCommand(player, session) {
    announce(getRoom(), t(session.language, 'command.invalid', {
      name: getPlayerDisplayName(player, session),
    }), player.id, { color: 0xc1b9b9, style: 'normal' });
  }

  function consumeCommand(player, session) {
    const now = Date.now();
    if (Number(session.lastCommandAt || 0) + commandCooldownMs > now) {
      announceInvalidCommand(player, session);
      return false;
    }
    session.lastCommandAt = now;
    return true;
  }

  function reportError(player, commandName, error) {
    console.error(`[COMMAND ERROR] ${commandName}:`, error);
    announce(
      getRoom(),
      t(sessions.get(player.id)?.language, "command.failed"),
      player.id,
      { color: COLOR.ERROR, sound: 2 },
    );
  }

  function executeCommand(player, session, message, rawMessage = message) {
    const parts = message.trim().slice(1).split(/\s+/u);
    const commandName = parts.shift() || "";
    const command = commandRegistry.find(commandName);
    const room = getRoom();

    if (!command) {
      closeHelpMenu(session);
      announceInvalidCommand(player, session);
      return;
    }

    if (command.exactMessage && rawMessage !== command.exactMessage) {
      return;
    }

    if (command.ownerOnly && !isOwnerAuth(player.auth)) {
      announce(room, t(session.language, 'command.ownerOnly'), player.id, { color: COLOR.ERROR });
      return;
    }

    if (command.configuredAdminOnly && !isConfiguredAdminAuth(player.auth)) {
      announce(room, t(session.language, "command.adminOnly"), player.id, {
        color: COLOR.ERROR,
      });
      return;
    }

    if (command.trustedAdminOnly && !isConfiguredAdminAuth(player.auth) && !isOwnerAuth(player.auth)) {
      announce(room, t(session.language, 'command.adminOnly'), player.id, { color: COLOR.ERROR });
      return;
    }

    if (command.adminOnly && !player.isAdmin) {
      announce(room, t(session.language, "command.adminOnly"), player.id, {
        color: COLOR.ERROR,
      });
      return;
    }

    if (command.permission && !hasAdminPermission(player, command.permission)) {
      announce(room, t(session.language, 'command.adminOnly'), player.id, { color: COLOR.ERROR });
      return;
    }

    const context = {
      room,
      player,
      session,
      sessions,
      args: parts,
      command,
      registry: commandRegistry,
      state,
      teamColors: teamColorSystem,
      centerBall,
      afkSystem,
      getCurrentMapType,
      formationPositions,
      matchFlow,
      restartRoom,
      botControl,
      roomCapacity,
      onTeamChatSent,
      banVotes,
      timedBans,
      adminBans: administratorBans,
      accountRepository: getAccountRepository(),
      premiumService,
      isCurrentRoom: () => getRoom() === room,
      isCurrent: () => getRoom() === room && room?.getPlayer?.(player.id) === player
        && sessions.get(player.id) === session && session.login,
    };

    try {
      Promise.resolve(command.execute(context)).catch((error) => {
        reportError(player, command.name, error);
      });
    } catch (error) {
      reportError(player, command.name, error);
    }
  }

  function handleOperationReceived(type, operation) {
    if (type !== OperationType.SendChat) return true;

    const room = getRoom();
    const player = room?.getPlayer?.(operation.byId);
    if (!player) return false;

    const session = sessions.get(player.id);
    if (!session?.login) return true;

    const rawMessage = String(operation.text ?? "");
    let message = rawMessage.trim();
    // Premium choices have priority over help/roster numeric selections and are
    // consumed privately, including when chat is muted or on cooldown.
    const premiumCommand = commandRegistry.find('grantpremium');
    if (premiumCommand?.handleSelection?.({ room, player, session, sessions,
      isCurrentRoom: () => getRoom() === room,
      isCurrent: () => getRoom() === room && room?.getPlayer?.(player.id) === player
        && sessions.get(player.id) === session && session.login,
    }, message)) return false;
    const plainTeamChat = /^t(?:\s+([\s\S]*))?$/iu.exec(message);
    if (plainTeamChat) {
      message = `!t${plainTeamChat[1] ? ` ${plainTeamChat[1]}` : ""}`;
    }
    if (!message.startsWith("!")) {
      // Roster selection is a gameplay operation, not public chat. Muting must
      // not prevent the short team from completing its roster.
      const helpCategorySelection = session.helpMenuActive && /^[1-6]$/u.test(message);
      if (!helpCategorySelection && /^\d+$/u.test(message) && matchFlow?.canSelectPlayer?.(player.id)) return true;
      if (/^\++$/u.test(message) && matchFlow?.canVolunteerForCaptain?.(player.id)) return true;
      // Category numbers are navigation, not new commands. Open categories
      // immediately without consuming or extending the command cooldown.
      if (session.helpMenuActive && !helpCategorySelection && !consumeCommand(player, session)) return false;
      if (
        handleHelpSelection({
          room,
          player,
          session,
          message,
          registry: commandRegistry,
        })
      ) {
        return false;
      }

      if (state.globalMute && !player.isAdmin) {
        announce(room, t(session.language, "chat.closed"), player.id, {
          color: COLOR.WARNING,
        });
        return false;
      }

      const remainingMuteMs = Number(session.mutedUntil || 0) - Date.now();
      if (remainingMuteMs > 0 && !player.isAdmin) {
        announce(
          room,
          t(session.language, "chat.muted", {
            seconds: Math.ceil(remainingMuteMs / 1000),
          }),
          player.id,
          { color: COLOR.WARNING },
        );
        return false;
      }
      return true;
    }

    // The position claim must fail silently when another player filled the
    // slot, including repeated claims within the general command cooldown.
    if (/^!mevki(?:\s|$)/iu.test(message)) {
      executeCommand(player, session, message, rawMessage);
      return false;
    }
    if (!consumeCommand(player, session)) return false;
    executeCommand(player, session, message, rawMessage);
    return false;
  }

  return {
    afkSystem,
    banVotes,
    adminBans: administratorBans,
    finalize: () => {
      commandRegistry.find('grantpremium')?.finalize?.();
      afkSystem.finalize(); banVotes.finalize();
    },
    handleOperationReceived,
    registry: commandRegistry,
    state,
  };
}

module.exports = {
  DEFAULT_COMMAND_COOLDOWN_MS,
  createCommandSystem,
};
