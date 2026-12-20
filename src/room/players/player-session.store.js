const { getInitialLanguage, normalizeLanguage } = require("../../i18n");
const { normalizeXp } = require("./player-progression");
const { normalizeFont } = require("./player-font");

class PlayerSessionStore {
  constructor() {
    this.sessions = new Map();
  }

  create(player, nameData, registrationTimeoutMs) {
    const joinedAt = Date.now();
    const session = {
      id: player.id,
      name: nameData.displayName,
      // Keep the entered nickname's casing even when login loads a profile name.
      joinedName: nameData.displayName,
      normalizedName: nameData.nameKey,
      auth: player.auth ?? null,
      conn: player.conn ?? null,
      flag: player.flag ?? null,
      language: getInitialLanguage(player),
      font: "normal",
      uid: null,
      xp: 0,
      primaryPosition: "",
      originalJerseyNumber: null,
      premiumChatColor: null,
      premiumUntil: 0,
      vip: 0,
      positionHistory: { matches: 0, byRole: {} },
      stats: null,
      matchData: null,
      login: false,
      pending: false,
      autoLoginPending: false,
      accountReadDepth: 0,
      joinReady: false,
      joinReadyTimer: null,
      joinAnnouncement: null,
      failedAttempts: 0,
      joinedAt,
      authenticatedAt: null,
      registrationDeadlineAt: joinedAt + registrationTimeoutMs,
      registrationTimer: null,
      lastCommandAt: 0,
      lastChatAt: null,
      mutedUntil: 0,
      afk: false,
      helpMenuActive: false,
      helpMenuCategoryId: null,
    };

    this.sessions.set(player.id, session);
    return session;
  }

  get(playerId) {
    return this.sessions.get(playerId) ?? null;
  }

  authenticate(playerId, account) {
    const session = this.get(playerId);
    if (!session) return null;

    session.uid = account.uid;
    session.premiumUntil = account.premiumUntil ?? 0;
    session.vip = account.vip === 1 ? 1 : 0;
    session.passwordProtected = account.passwordProtected;
    session.xp = normalizeXp(account.xp);
    session.name = account.sharedIdentity || account.passwordProtected != null
      ? (session.joinedName ?? account.displayName) : account.displayName;
    session.normalizedName = account.normalizedName;
    session.primaryPosition = account.primaryPosition || "";
    session.positionHistory = account.positionHistory || { matches: 0, byRole: {} };
    session.stats = account.stats || null;
    session.statsRevision = Number(account.statsRevision) || 0;
    session.career = account.career ?? null;
    session.language = normalizeLanguage(account.language || session.language);
    session.font = normalizeFont(account.font);
    session.login = true;
    session.pending = false;
    session.autoLoginPending = false;
    session.authenticatedAt = Date.now();
    session.registrationDeadlineAt = null;
    this.clearTimer(session);
    return session;
  }

  clearTimer(session) {
    if (!session?.registrationTimer) return;
    clearTimeout(session.registrationTimer);
    session.registrationTimer = null;
  }

  delete(playerId) {
    const session = this.get(playerId);
    if (session?.joinReadyTimer != null) { clearTimeout(session.joinReadyTimer); session.joinReadyTimer = null; }
    this.clearTimer(session);
    this.sessions.delete(playerId);
    return session;
  }

  clear() {
    for (const session of this.sessions.values()) {
      if (session.joinReadyTimer != null) { clearTimeout(session.joinReadyTimer); session.joinReadyTimer = null; }
      this.clearTimer(session);
    }
    this.sessions.clear();
  }
}

module.exports = {
  PlayerSessionStore,
};
