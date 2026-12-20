const { PlayerSessionStore } = require('./player-session.store');
const { isValidPassword } = require('./password-policy');
const { validatePlayerName } = require('./player-name.validator');
const { normalizeCommandName } = require('../../commands/command-registry');
const { getInitialLanguage, normalizeLanguage, t } = require('../../i18n');
const { getLevelProgress } = require('./player-progression');
const accessDefaults = require('../../../config/room/player-access.config');
const { randomBytes } = require('node:crypto');
const { createLoginGate: defaultCreateLoginGate } = require('./login-gate');
const { isConfiguredAdminAuth } = require('../../../config/room/admins.config');

const DEFAULT_REGISTRATION_TIMEOUT_MS = 20_000;
const PASSWORD_COMMAND_PATTERN = /^!\S+\s+([^\s]{8,64})\s*$/u;

function passwordCommandMode(message) {
  const command = normalizeCommandName(/^!([^\s]+)/u.exec(message)?.[1]);
  if (['kayıt', 'kayit', 'register'].includes(command)) return 'register';
  if (['giriş', 'giris', 'login'].includes(command)) return 'login';
  if (['şifredeğiş', 'sifredegis', 'changepassword'].includes(command)) return 'change';
  if (['şifremiunuttum', 'sifremiunuttum', 'forgotpassword'].includes(command)) return 'recover';
  return null;
}

const MESSAGE_COLOR = Object.freeze({
  WELCOME: 0x3498db,
  ERROR: 0xe74c3c,
  SUCCESS: 0x2ecc71,
  WARNING: 0xf1c40f,
});

function getTeamId(player) {
  return typeof player?.team === 'object' ? player.team?.id : player?.team;
}

function getAccountErrorMessage(error, language) {
  const code = typeof error?.code === 'string' ? error.code : 'unknown';

  switch (code) {
    case 'INVALID_PASSWORD':
    case 'INVALID_LOGIN_CREDENTIALS':
    case 'invalid_credentials':
      return t(language, 'access.wrongPassword');
    case 'EMAIL_NOT_FOUND':
      return t(language, 'access.accountNotFound');
    case 'ACCOUNT_EXISTS':
    case 'EMAIL_EXISTS':
    case 'already_protected':
    case 'nickname_taken':
      return t(language, 'access.accountExists');
    case 'PASSWORD_BUSY':
    case 'pending_or_protected':
    case 'operation_pending':
    case 'credential_operation_busy':
      return t(language, 'password.busy');
    case 'credential_manual_repair_required':
      return t(language, 'password.manualRepair');
    case 'credential_protocol_not_activated':
    case 'credential_protocol_upgrade_required':
      return t(language, 'password.protocolUnavailable');
    case 'WEAK_PASSWORD':
      return t(language, 'access.weakPassword');
    case 'OPERATION_NOT_ALLOWED':
      return t(language, 'access.providerDisabled');
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
    case 'rate_limited':
      return t(language, 'access.tooManyAttempts');
    case 'database_error':
    case 'backend_request_failed':
      return t(language, 'access.databaseUnavailable');
    case 'supabase_config_missing':
    case 'supabase_configuration_missing':
    case 'service_credentials_invalid':
    case 'AUTH_HTTP_401':
    case 'AUTH_HTTP_403':
      return t(language, 'access.serverCredentialsUnavailable');
    case 'request_timeout':
      return t(language, 'network.timeout');
    case 'session_binding_changed':
    case 'auth_bound_to_other_protected_account':
    case 'identity_mismatch':
      return t(language, 'password.identityMismatch');
    case 'not_authenticated_or_protected':
    case 'password_copy_missing':
    case 'account_not_protected':
      return t(language, 'password.unavailable');
    default:
      return t(language, 'access.failed');
  }
}

function getInvalidNameKickReason(reason, language) {
  if (reason === 'length') return t(language, 'access.invalidName.length');
  if (reason === 'mixed_scripts') {
    return t(language, 'access.invalidName.mixed');
  }
  return t(language, 'access.invalidName.other');
}

function createPlayerAccessSystem({
  getRoom,
  OperationType,
  accountRepository,
  sharedAccountService,
  createLoginGate = defaultCreateLoginGate,
  now = Date.now,
  getPlayerForAccess = player => player,
  onAuthenticated,
  beforeAuthenticate,
  onSessionAuthenticated = () => {},
  onSessionReplaced = () => {},
  getAfkReconnectBlockUntil = () => 0,
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  getActiveBan = async () => null,
  registrationTimeoutMs = DEFAULT_REGISTRATION_TIMEOUT_MS,
  sessions = new PlayerSessionStore(),
  config = {},
} = {}) {
  if (typeof getRoom !== 'function') {
    throw new TypeError('getRoom fonksiyonu gereklidir.');
  }
  if (!OperationType) throw new TypeError('OperationType gereklidir.');

  let lazyAccountRepository = accountRepository ?? null;
  const helpReminders = new Map();
  const loginGates = new Map();
  const settings = { ...accessDefaults, ...config };

  function gateFor(player, session) {
    const existing = loginGates.get(player.id);
    if (existing?.session === session) return existing.gate;
    existing?.gate.close();
    const room = getRoom(), nativePlayer = room?.getPlayer?.(player.id);
    const gate = createLoginGate({ now, scheduleTimeout, cancelTimeout,
      isCurrent: () => getRoom() === room && sessions.get(player.id) === session
        && Boolean(room?.getPlayer?.(player.id))
        && (!nativePlayer || nativePlayer === room.getPlayer(player.id)),
      isAuthenticated: () => session.login,
      onCountdown: seconds => {
        session.registrationDeadlineAt = now() + seconds * 1000;
        const message = t(session.language, 'access.loginCountdown', { name: session.name, seconds });
        if (session.joinReady) announce(player.id, message, MESSAGE_COLOR.WARNING, 'normal');
        else session.countdownAnnouncement = message;
      },
      onKick: code => {
        session.failedAttempts = gate.failedAttempts;
        kick(player.id, t(session.language, code === 'too_many_failed_attempts'
          ? 'access.tooManyFailed' : 'access.loginTimeout'));
      },
    });
    loginGates.set(player.id, { session, gate });
    return gate;
  }

  function liveRequest(player, session) {
    const gate = gateFor(player, session), room = getRoom(), nativePlayer = room?.getPlayer?.(player.id);
    return { playerAuth: session.auth, playerConn: session.conn,
      nick: session.joinedName, displayName: session.joinedName, nameKey: session.normalizedName,
      uid: session.uid, flag: session.flag, language: session.language,
      isCurrent: () => getRoom() === room && sessions.get(player.id) === session
        && room?.getPlayer?.(player.id) === nativePlayer && !gate.isClosed,
    };
  }

  function isCurrent(player, session) {
    const record = loginGates.get(player.id);
    return sessions.get(player.id) === session && Boolean(getRoom()?.getPlayer?.(player.id))
      && (!record || !record.gate.isClosed);
  }

  function beginRegistrationReminders(playerId, session) {
    sessions.clearTimer(session);
    session.registrationDeadlineAt = null;
    const room = getRoom();
    const repeat = () => {
      session.registrationTimer = setTimeout(() => {
        session.registrationTimer = null;
        if (sessions.get(playerId) !== session || session.login || getRoom() !== room
          || !room?.getPlayer?.(playerId) || loginGates.get(playerId)?.gate.deadlineAt) return;
        if (!session.pending && !session.autoLoginPending) {
          announce(playerId, t(session.language, 'access.registrationReminder', { name: session.name }),
            MESSAGE_COLOR.WARNING, 'normal');
        }
        repeat();
      }, settings.registrationReminderMs);
      session.registrationTimer.unref?.();
    };
    repeat();
  }

  function clearPasswordLogin(id) {
    loginGates.get(id)?.gate.authenticated();
  }

  function requirePasswordLogin(player, session) {
    if (session.login || sessions.get(player.id) !== session) return;
    // Stop the original registration deadline before waiting for the native join.
    sessions.clearTimer(session);
    gateFor(player, session).beginPasswordWindow();
    if (session.joinReady) {
      announce(player.id, t(session.language, 'access.loginInstructions'), MESSAGE_COLOR.WELCOME, 'normal');
      announce(player.id, t(session.language, 'access.nicknameRegistered'), MESSAGE_COLOR.ERROR, 'normal');
    } else session.joinAnnouncement = { passwordRequired: true };
  }

  function clearHelpReminder(id) {
    const reminder = helpReminders.get(id);
    if (reminder) cancelTimeout(reminder.timer);
    helpReminders.delete(id);
  }

  function scheduleHelpReminder(player, session) {
    clearHelpReminder(player.id);
    const reminder = { room: getRoom(), session, timer: null };
    helpReminders.set(player.id, reminder);
    reminder.timer = scheduleTimeout(() => {
      if (helpReminders.get(player.id) !== reminder) return;
      helpReminders.delete(player.id);
      if (getRoom() !== reminder.room || sessions.get(player.id) !== session
        || !session.login || !reminder.room?.getPlayer?.(player.id)) return;
      reminder.room.sendAnnouncement?.(t(session.language, 'help.reminder'),
        player.id, 0xd7d7d7, 'normal', 0);
    }, 10_000);
    reminder.timer?.unref?.();
  }

  function hasNicknameConflict(playerId, name, auth) {
    return [...sessions.sessions.values()].some(other => other.id !== playerId
      && other.joinedName === name && other.auth !== auth
      && getRoom()?.getPlayer?.(other.id));
  }

  function takeOverAuth(player, session, account) {
    const others = [...sessions.sessions.values()].filter(other => other !== session
      && ((settings.replaceDuplicateAuth && other.auth === session.auth)
        || (other.auth !== session.auth && other.login && account.uid && other.uid === account.uid))
      && getRoom()?.getPlayer?.(other.id));
    // A slow older auto-login must never evict a newer authenticated login.
    if (others.some(other => other.login && other.id > player.id)) {
      kick(player.id, t(session.language, 'access.sessionReplaced'));
      return null;
    }
    return others.filter(other => other.id < player.id);
  }

  async function authenticateAndReplace(player, session, account) {
    if (!isCurrent(player, session)) return null;
    gateFor(player, session).assertCurrent();
    if (beforeAuthenticate && !await beforeAuthenticate(player, session, account)) return null;
    if (!isCurrent(player, session)) return null;
    gateFor(player, session).assertCurrent();
    const others = takeOverAuth(player, session, account);
    if (!others) return null;
    // Check only after successful account verification. A failed login must
    // never evict the original player, even while that player is AFK.
    if (getAfkReconnectBlockUntil(session.auth)) {
      for (const other of others) {
        handlePlayerLeave(other);
        kick(other.id, t(other.language, 'access.sessionReplaced'));
      }
      handlePlayerLeave(player);
      kick(player.id, t(session.language, 'afk.reconnectKick'));
      return null;
    }
    clearPasswordLogin(player.id);
    const authenticated = sessions.authenticate(player.id, account);
    onSessionAuthenticated(player, authenticated);
    const source = [...others].reverse().find(other => other.login && getTeamId(getRoom()?.getPlayer?.(other.id)) !== 0)
      ?? [...others].reverse().find(other => other.login);
    if (source) onSessionReplaced({ oldPlayer: getRoom()?.getPlayer?.(source.id),
      newPlayer: getRoom()?.getPlayer?.(player.id) ?? player, oldSession: source, newSession: authenticated });
    for (const other of others) {
      clearPasswordLogin(other.id);
      clearHelpReminder(other.id);
      sessions.delete(other.id);
      loginGates.get(other.id)?.gate.close();
      loginGates.delete(other.id);
      kick(other.id, t(other.language, 'access.sessionReplaced'));
    }
    return authenticated;
  }

  function notifyAuthenticated(player, session) {
    const repository = getAccountRepository();
    if (repository.rememberIdentity) {
      void Promise.resolve().then(() => repository.rememberIdentity({
        playerAuth: session.auth, playerConn: session.conn, displayName: session.name,
        nameKey: session.normalizedName, uid: session.uid,
      })).catch(error => console.error('[IDENTITY SAVE]', error?.code ?? 'failed'));
    }
    scheduleHelpReminder(player, session);
    if (typeof onAuthenticated !== 'function') return;

    try {
      onAuthenticated(player, session);
    } catch (error) {
      console.error(
        `[AUTH CALLBACK] ${session.name}:`,
        error?.message || error,
      );
    }
  }

  function getAccountRepository() {
    if (!lazyAccountRepository) {
      const {
        getConfiguredAccountRepository,
      } = require('../../services/database');
      lazyAccountRepository = getConfiguredAccountRepository({ sharedAccountService });
    }
    return lazyAccountRepository;
  }

  function announce(playerId, message, color = MESSAGE_COLOR.WARNING, style = 'bold', sound = 1) {
    const room = getRoom();
    // Access replies are private announcements. `sendChat` is not a safe
    // fallback here: depending on the room adapter it may become a public bot
    // message or be discarded while the joining player is being attached.
    room?.sendAnnouncement?.(message, playerId, color, style, sound);
  }

  function sendJoinAnnouncement(playerId, session, { message, color, welcome = false, passwordRequired = false }) {
    if (passwordRequired) {
      announce(playerId, t(session.language, 'access.loginInstructions'), MESSAGE_COLOR.WELCOME, 'normal');
      announce(playerId, t(session.language, 'access.nicknameRegistered'), MESSAGE_COLOR.ERROR, 'normal');
      return;
    }
    announce(playerId, message, color, welcome ? 'normal' : 'bold');
    if (welcome) {
      announce(playerId, t(session.language, 'career.levelProgress', getLevelProgress(session.xp)),
        0xeeeeee, 'bold', 0);
    }
  }

  function flushIdentityNotices(playerId, session) {
    if (!session.joinReady || sessions.get(playerId) !== session || !getRoom()?.getPlayer?.(playerId)) return;
    for (const notice of session.identityNotices ?? []) {
      for (const recipient of getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? []) {
        const language = sessions.get(recipient.id)?.language ?? 'en';
        getRoom()?.sendAnnouncement?.(t(language, 'access.previousName', { ...notice,
          source: t(language, `access.identitySource.${notice.source}`) }),
          recipient.id, 0xd7d7d7, 'normal', 0);
      }
    }
    session.identityNotices = [];
  }

  async function checkPreviousNames(player, session) {
    const repository = getAccountRepository();
    if (!repository.findPreviousNames) return;
    const currentName = session.name;
    try {
      const names = await repository.findPreviousNames({ playerAuth: session.auth, playerConn: session.conn });
      if (sessions.get(player.id) !== session) return;
      session.identityNotices = Object.entries(names ?? {})
        .filter(([source, name]) => ['auth', 'ip'].includes(source) && typeof name === 'string' && name !== currentName)
        .map(([source, previousName]) => ({ name: currentName, previousName, source }));
      flushIdentityNotices(player.id, session);
    } catch (error) { console.error('[IDENTITY LOOKUP]', error?.code ?? 'failed'); }
  }

  function announceAfterJoinReady(player, session, message, color = MESSAGE_COLOR.WARNING, welcome = false) {
    if (sessions.get(player.id) !== session) return;
    const announcement = { message, color, welcome };
    if (session.joinReady && getRoom()?.getPlayer?.(player.id)) {
      sendJoinAnnouncement(player.id, session, announcement);
      return;
    }
    session.joinAnnouncement = announcement;
  }

  function kick(playerId, reason) {
    getRoom()?.kickPlayer?.(playerId, reason.slice(0, 100), false);
  }

  function handlePlayerJoin(player) {
    const room = getRoom();
    const joinedWithAdmin = player?.isAdmin === true;

    if (sessions.get(player?.id)) return true;

    const nameData = validatePlayerName(player?.name);
    const initialLanguage = getInitialLanguage(player);

    if (!nameData.valid) {
      kick(player.id, getInvalidNameKickReason(nameData.reason, initialLanguage));
      return false;
    }

    if (!player.auth || !player.conn) {
      kick(
        player.id,
        t(initialLanguage, 'access.credentialsMissing'),
      );
      return false;
    }

    if (hasNicknameConflict(player.id, nameData.displayName, player.auth)) {
      kick(player.id, t(initialLanguage, 'access.nicknameOccupied'));
      return false;
    }

    if (getTeamId(player) !== 0) {
      room?.setPlayerTeam?.(player.id, 0);
    }

    const session = sessions.create(player, nameData, registrationTimeoutMs);
    gateFor(player, session);

    session.registrationDeadlineAt = null;
    const configuredAdmin = isConfiguredAdminAuth(player.auth);
    if (configuredAdmin) {
      const joiningNativePlayer = room?.getPlayer?.(player.id);
      // Let the native PlayerJoin finish before sending the admin event.
      // This depends only on the connection auth, never on account/DB login.
      queueMicrotask(() => {
        const attached = room?.getPlayer?.(player.id);
        if (getRoom() !== room || sessions.get(player.id) !== session || !attached ||
          (joiningNativePlayer && attached !== joiningNativePlayer)) return;
        if (attached.isAdmin !== true) room.setPlayerAdmin?.(player.id, true);
      });
    }

    // The native room may still be applying PlayerJoin while this callback is
    // running. Sending an announcement inside that same event
    // can consequently be discarded. Send it once the player is fully
    // attached, without waiting for their first chat operation.
    const joinReadyTimer = setTimeout(() => {
      session.joinReadyTimer = null;
      const sessionCurrent = sessions.get(player.id) === session;
      const joinedRoom = getRoom();
      const playerAttached = joinedRoom?.getPlayer?.(player.id);
      if (!sessionCurrent || !playerAttached) return;
      // Strip inherited rights only for unlisted arrivals. Preserve configured
      // admins and explicit grants made after arrival.
      if (!configuredAdmin && joinedWithAdmin && playerAttached.isAdmin === true) joinedRoom.setPlayerAdmin?.(player.id, false);
      session.joinReady = true;
      if (session.countdownAnnouncement) {
        announce(player.id, session.countdownAnnouncement, MESSAGE_COLOR.WARNING, 'normal');
        session.countdownAnnouncement = null;
      }
      flushIdentityNotices(player.id, session);
      if (session.joinAnnouncement) {
        const announcement = session.joinAnnouncement;
        session.joinAnnouncement = null;
        sendJoinAnnouncement(player.id, session, announcement);
      }
    }, 100);
    session.joinReadyTimer = joinReadyTimer;
    joinReadyTimer.unref?.();
    void tryAutoLoginSession(player, session);
    return true;
  }

  function handlePlayerLeave(player) {
    clearPasswordLogin(player.id);
    clearHelpReminder(player.id);
    loginGates.get(player.id)?.gate.close();
    loginGates.delete(player.id);
    sessions.delete(player.id);
  }

  function handlePlayerTeamChange(playerId, teamId) {
    const session = sessions.get(playerId);
    if (!session?.login && teamId !== 0) {
      getRoom()?.setPlayerTeam?.(playerId, 0);
    }
  }

  async function checkBan(player, session, uid = null) {
    const ban = await getActiveBan({ auth: session.auth, uid,
      conn: getRoom()?.getPlayer?.(player.id)?.conn ?? session.conn });
    if (!isCurrent(player, session)) return false;
    if (!ban) return true;
    const ipOnly = ban.connHash && ban.auth !== session.auth && (!uid || ban.uid !== uid);
    kick(player.id, t(session.language, ipOnly ? 'access.ipBanned' : 'voteBan.entryDenied', {
      minutes: Math.max(1, Math.ceil((ban.banTime - Date.now()) / 60_000)),
    }));
    return false;
  }

  async function tryAutoLoginSession(player, session, { allowAutoRegister = true } = {}) {
    session.autoLoginPending = true;
    // The UI flag is cleared before ban/admission awaits. Keep the profile's
    // read window open until its authenticated callback has consumed it.
    session.accountReadDepth = (session.accountReadDepth || 0) + 1;

    try {
      if (!await checkBan(player, session)) return;
      const result = await getAccountRepository().tryAutoLogin({
        ...liveRequest(player, session), autoRegister: settings.autoRegister,
        nameKey: session.normalizedName,
        playerAuth: session.auth,
      });

      if (!isCurrent(player, session) || session.login) return;
      session.autoLoginPending = false;
      if (['password_required', 'pending'].includes(result.status)) {
        if (result.language) session.language = normalizeLanguage(result.language);
        requirePasswordLogin(player, session);
        return;
      }
      if (['unregistered', 'not_registered'].includes(result.status)) void checkPreviousNames(player, session);
      if (session.pending) return;
      if (result.language) {
        session.language = normalizeLanguage(result.language);
      }

      if (result.status === 'authenticated') {
        if (!await checkBan(player, session, result.account.uid)) return;
        if (!isCurrent(player, session) || session.login) return;
        const authenticatedSession = await authenticateAndReplace(player, session, result.account);
        if (!authenticatedSession) return;
        notifyAuthenticated(player, authenticatedSession);
        announceAfterJoinReady(
          player,
          session,
          t(session.language, 'access.autoSuccess', {
            name: authenticatedSession.name,
          }),
          MESSAGE_COLOR.WELCOME,
          true,
        );
        return;
      }

      if (settings.autoRegister && allowAutoRegister
        && ['unregistered', 'not_registered'].includes(result.status)) {
        const repository = getAccountRepository();
        if (repository.createAutomaticAccount) {
          const account = await repository.createAutomaticAccount({ displayName: session.joinedName,
            nameKey: session.normalizedName, playerAuth: session.auth, language: session.language });
          if (sessions.get(player.id) !== session || session.login || session.pending) return;
          if (!await checkBan(player, session, account.uid)) return;
          const authenticated = await authenticateAndReplace(player, session, account);
          if (!authenticated) return;
          notifyAuthenticated(player, authenticated);
          announceAfterJoinReady(player, authenticated, t(authenticated.language, 'access.autoSuccess',
            { name: authenticated.name }), MESSAGE_COLOR.WELCOME, true);
          return;
        }
        if (await repository.accountExists(session.normalizedName)) {
          await tryAutoLoginSession(player, session, { allowAutoRegister: false }); return;
        }
        if (!isCurrent(player, session)) return;
        const account = await repository.authenticateOrRegister({ ...liveRequest(player, session),
          password: randomBytes(24).toString('base64url'), mode: 'register' });
        if (!isCurrent(player, session) || !await checkBan(player, session, account.uid)) return;
        const authenticated = await authenticateAndReplace(player, session, account);
        if (authenticated) {
          notifyAuthenticated(player, authenticated);
          announceAfterJoinReady(player, authenticated, t(authenticated.language, 'access.registered',
            { name: authenticated.name }), MESSAGE_COLOR.WELCOME, true);
        }
        return;
      }

      announceAfterJoinReady(player, session, t(session.language, 'access.joinPrompt'));
      if (!getAccountRepository().sharedAccountService) beginRegistrationReminders(player.id, session);
    } catch (error) {
      if (!isCurrent(player, session) || session.login) return;
      session.autoLoginPending = false;
      if (error?.code === 'ACCOUNT_EXISTS' && allowAutoRegister && !session.pending) {
        await tryAutoLoginSession(player, session, { allowAutoRegister: false });
        return;
      }
      console.error(
        `[AUTO AUTH] ${session.name}:`,
        error?.code || 'request_failed',
      );
      if (!session.pending) {
        announceAfterJoinReady(
          player,
          session,
          t(session.language, 'access.autoFailed'),
        );
        if (!getAccountRepository().sharedAccountService) beginRegistrationReminders(player.id, session);
      }
    } finally { session.accountReadDepth--; }
  }

  async function executeManual(player, session, mode, password) {
    const gate = gateFor(player, session);
    if (session.pending || gate.isPending) {
      announce(player.id, t(session.language, 'access.authChecking')); return;
    }
    session.pending = true;
    session.accountReadDepth = (session.accountReadDepth || 0) + 1;
    try {
      const result = await gate.runManualAction(async () => {
        if (!await checkBan(player, session)) throw Object.assign(new Error('entry_denied'), { code: 'stale_session' });
        gate.assertCurrent();
        const repository = getAccountRepository(), request = liveRequest(player, session);
        if (mode === 'change') {
          await repository.changePassword(request, password);
          return { message: 'password.changed' };
        }
        if (mode === 'recover') {
          const saved = await repository.getSavedPassword(request);
          return { message: 'password.recovered', params: { password: saved } };
        }
        if (session.login && mode === 'register') {
          if (!repository.protectAccount) return { message: 'access.alreadyLoggedIn' };
          const account = await repository.protectAccount({ ...request, password });
          gate.assertCurrent();
          if (account.uid !== session.uid) throw Object.assign(new Error('identity_mismatch'), { code: 'identity_mismatch' });
          return { protectedAccount: account };
        }
        if (!repository.sharedAccountService && mode === 'register'
          && await repository.accountExists(session.normalizedName)) {
          throw Object.assign(new Error('ACCOUNT_EXISTS'), { code: 'ACCOUNT_EXISTS' });
        }
        gate.assertCurrent();
        const account = await repository.authenticateOrRegister({ ...request, password, mode });
        gate.assertCurrent();
        if (!await checkBan(player, session, account.uid)) throw Object.assign(new Error('entry_denied'), { code: 'stale_session' });
        gate.assertCurrent();
        return { account };
      });
      if (!isCurrent(player, session)) return;
      if (result.protectedAccount) {
        session.passwordProtected = true;
        announce(player.id, t(session.language, 'access.protected', { name: session.name }), MESSAGE_COLOR.SUCCESS);
      } else if (result.account) {
        const authenticated = await authenticateAndReplace(player, session, result.account);
        if (!authenticated) return;
        notifyAuthenticated(player, authenticated);
        session.joinAnnouncement = null;
        sendJoinAnnouncement(player.id, session, {
          message: t(session.language, result.account.created ? 'access.registered' : 'access.loggedIn', { name: session.name }),
          color: MESSAGE_COLOR.WELCOME, welcome: true });
      } else announce(player.id, t(session.language, result.message, result.params), MESSAGE_COLOR.SUCCESS, 'normal', 0);
    } catch (error) {
      if (isCurrent(player, session)) {
        announce(player.id, getAccountErrorMessage(error, session.language), MESSAGE_COLOR.ERROR);
      }
      // Code-only allowlisted service errors: never log a provider body or command.
      if (!['stale_session', 'login_deadline_expired'].includes(error?.code)) {
        console.error('[ACCOUNT ACTION]', error?.code || 'request_failed');
      }
    } finally {
      session.accountReadDepth--;
      if (sessions.get(player.id) === session) {
        session.pending = false;
        session.failedAttempts = gate.failedAttempts;
      }
    }
  }

  function handleOperationReceived(type, operation) {
    if (type !== OperationType.SendChat) return true;

    const room = getRoom();
    const player = room?.getPlayer?.(operation.byId);
    if (!player) return false;

    const message = String(operation.text ?? '');
    let session = sessions.get(player.id);
    const mode = passwordCommandMode(message);
    const isPasswordCommand = mode != null;

    // Recover if the room join callback was missed by the active room instance.
    // The nickname modifier adds [ID] to the visible name, so use the original
    // room-config player data when initializing the authentication session.
    if (!session) {
      const accessPlayer = getPlayerForAccess(player) ?? player;
      if (handlePlayerJoin(accessPlayer) === false) return false;
      session = sessions.get(player.id);
      if (!isPasswordCommand) return false;
    }

    if (isPasswordCommand) {
      const match = PASSWORD_COMMAND_PATTERN.exec(message);
      if (!session) return false;
      if (session.login && mode === 'login') {
        announce(
          player.id,
          t(session.language, 'access.alreadyLoggedIn'),
          MESSAGE_COLOR.SUCCESS,
        );
        return false;
      }
      const recover = mode === 'recover';
      if (recover ? !/^!\S+\s*$/u.test(message) : !match || !isValidPassword(match[1])) {
        announce(
          player.id,
          t(session.language, mode === 'change' ? 'password.changeUsage'
            : recover ? 'password.recoveryUsage' : 'access.passwordUsage'),
          MESSAGE_COLOR.ERROR,
        );
        return false;
      }

      if (!session.login && ['change', 'recover'].includes(mode)) {
        announce(player.id, t(session.language, 'access.loginRequired'));
      } else void executeManual(player, session, mode, match?.[1]);
      return false;
    }

    if (!session?.login) {
      announce(
        player.id,
        t(session?.language || getInitialLanguage(player), 'access.loginRequired'),
      );
      return false;
    }

    return true;
  }

  function finalize() {
    for (const id of helpReminders.keys()) clearHelpReminder(id);
    for (const { gate } of loginGates.values()) gate.close();
    loginGates.clear();
    sessions.clear();
  }

  return {
    finalize,
    handleOperationReceived,
    handlePlayerJoin,
    handlePlayerLeave,
    handlePlayerTeamChange,
    sessions,
  };
}

module.exports = {
  DEFAULT_REGISTRATION_TIMEOUT_MS,
  createPlayerAccessSystem,
};
