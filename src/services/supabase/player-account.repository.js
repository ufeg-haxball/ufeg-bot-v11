const { createSharedAccountService } = require('./shared-account.service');
const { createFootballAccountAdapter } = require('./football-account.adapter');
const { createHash, randomUUID } = require("node:crypto");
const {
  createEmptyPlayerStats,
  normalizePlayerStats,
} = require("../../room/players/player-stats");
const { normalizeXp, calculateMatchRewards } = require("../../room/players/player-progression");
const { normalizeFont } = require("../../room/players/player-font");
const { getPostgresDocumentStore } = require('./postgres-document.store');
const { buildStatLeaderboard } = require('./stat-leaderboard');
const { getMostPlayedPosition, getMostPlayedSlot } = require('../../football/match/played-position');
const { isPositionSlot } = require('../../football/players/position-label');
const { initializeCareer, applyCareerMatch } = require('../../football/match/player-career');


class PlayerAccountError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "PlayerAccountError";
    this.code = code;
  }
}

function createPlayerAuthHash(playerAuth) {
  return createHash("sha256").update(String(playerAuth)).digest("hex");
}

function normalizePositionHistory(value) {
  const byRole = value?.byRole && typeof value.byRole === "object"
    ? Object.fromEntries(Object.entries(value.byRole)
        .filter(([role, count]) => /^[a-z_]+$/u.test(role) && Number.isFinite(Number(count)) && Number(count) >= 0)
        .map(([role, count]) => [role, Math.floor(Number(count))]))
    : {};
  const matches = Number.isFinite(Number(value?.matches)) && Number(value.matches) >= 0
    ? Math.floor(Number(value.matches))
    : Object.values(byRole).reduce((sum, count) => sum + count, 0);
  const bySlot = Object.fromEntries(Object.entries(value?.bySlot ?? {})
    .filter(([slot, count]) => isPositionSlot(slot) && Number.isSafeInteger(count) && count > 0));
  return { matches, byRole, ...(Object.keys(bySlot).length ? { bySlot } : {}) };
}

function createPlayerAccountRepository({
  config,
  sharedAccountService,
  documentStore,
  fetchImpl = globalThis.fetch,
  requestTimeoutMs = 10000,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("Oyuncu hesabı işlemleri için fetch gereklidir.");
  }

  const resolvedConfig = config ?? {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  if (!sharedAccountService && (!resolvedConfig.url || !resolvedConfig.key)) {
    throw new PlayerAccountError('supabase_config_missing');
  }
  const shared = sharedAccountService ?? createSharedAccountService({ ...resolvedConfig, fetchImpl, timeoutMs: requestTimeoutMs });
  const documents = documentStore ?? getPostgresDocumentStore();
  let leaderboardCache = null;
  let leaderboardRequest = null;
  let leaderboardRevision = 0;
  function invalidateLeaderboards() {
    leaderboardCache = null;
    leaderboardRequest = null;
    leaderboardRevision++;
  }
  async function rpc(functionName, params) {
    return documents.rpc(functionName, params);
  }

  async function databaseRead(path) {
    return rpc('room_document_get', { p_path: path });
  }

  const accountView = (uid, profile) => ({ uid, displayName: profile.displayName,
    normalizedName: profile.normalizedName, font: normalizeFont(profile.font),
    stats: normalizePlayerStats(profile.stats), statsRevision: Number(profile.statsRevision) || 0,
    xp: normalizeXp(profile.xp), primaryPosition: profile.primaryPosition || '',
    positionHistory: normalizePositionHistory(profile.positionHistory), career: (() => {
      const { history, ...career } = initializeCareer(profile); return career;
    })() });
  const identity = createFootballAccountAdapter({ shared, read: databaseRead,
    compareApply: (expected, changes) => rpc('room_document_compare_apply', {
      p_expected: expected, p_changes: changes }), view: accountView,
    emptyStats: createEmptyPlayerStats, ErrorType: PlayerAccountError,
    prepareProfile: profile => profile.career?.version === 1 ? profile : { ...profile, career: initializeCareer(profile) } });
  const careerRepository = require('../career/repository').createCareerRepository({ read: databaseRead, rpc,
    view: accountView, assertOwner: identity.assertOwner, invalidate: invalidateLeaderboards,
    query: documents.queryCareer?.bind(documents), queryMarket: documents.queryMarket?.bind(documents) });

  async function adminDatabaseRequest(path, method, body) {
    if (method === 'GET') return databaseRead(path);
    if (method === 'PUT') return rpc('room_document_apply', { p_changes: { [path]: body } });
    if (method === 'PATCH') {
      const changes = Object.fromEntries(Object.entries(body).map(([key, value]) =>
        [[path, key].filter(Boolean).join('/'), value]));
      return rpc('room_document_apply', { p_changes: changes });
    }
    throw new PlayerAccountError('unsupported_database_method');
  }

  async function findPreviousNames({ playerAuth, playerConn }) {
    const authHash = playerAuth && createPlayerAuthHash(playerAuth);
    const ipHash = playerConn && createPlayerAuthHash(playerConn);
    const [auth, ip] = await Promise.all([
      authHash ? adminDatabaseRequest(`playerIdentities/auth/${authHash}`, 'GET') : null,
      ipHash ? adminDatabaseRequest(`playerIdentities/ip/${ipHash}`, 'GET') : null,
    ]);
    return { auth: auth?.displayName ?? null, ip: ip?.displayName ?? null };
  }

  async function rememberIdentity({ playerAuth, playerConn, displayName, nameKey, uid }) {
    if (!uid || !displayName) return;
    const value = { uid, displayName, normalizedName: nameKey, updatedAt: Date.now() };
    const updates = {};
    if (playerAuth) updates[`auth/${createPlayerAuthHash(playerAuth)}`] = value;
    if (playerConn) updates[`ip/${createPlayerAuthHash(playerConn)}`] = value;
    if (Object.keys(updates).length) await adminDatabaseRequest('playerIdentities', 'PATCH', updates);
  }

  async function recordPositionAppearances(players = [], { matchId = randomUUID() } = {}) {
    if (!/^[a-zA-Z0-9-]+$/u.test(matchId)) throw new PlayerAccountError('invalid_match_id');
    const eligible = new Map();
    const recorded = [];
    for (const player of players) {
      const role = getMostPlayedPosition(player);
      if (!player?.uid || !/^[a-z_]+$/u.test(role)
        || !Number.isFinite(player?.time?.onFieldTicks) || player.time.onFieldTicks <= 0) continue;
      eligible.set(player.uid, { uid: player.uid, name: player.name, role, slot: getMostPlayedSlot(player) });
    }

    for (const player of eligible.values()) {
      const profilePath = `users/${player.uid}/profile`;
      let history;
      await conditionalAdminUpdate(profilePath, profile => {
        if (!profile || typeof profile !== 'object') return undefined;
        history = normalizePositionHistory(profile.positionHistory);
        if (profile.positionMatchLedger?.[matchId]) return undefined;
        history.matches += 1;
        history.byRole[player.role] = (history.byRole[player.role] || 0) + 1;
        if (player.slot) {
          history.bySlot ??= {};
          history.bySlot[player.slot] = (history.bySlot[player.slot] || 0) + 1;
        }
        return { ...profile, positionHistory: history,
          positionMatchLedger: { ...profile.positionMatchLedger, [matchId]: true } };
      });
      if (!history) continue;
      await conditionalAdminUpdate(`accountIndex/${player.uid}`, account => {
        if (!account || normalizePositionHistory(account.positionHistory).matches > history.matches) return undefined;
        return { ...account, positionHistory: history };
      });

      recorded.push({ uid: player.uid, positionHistory: history });
    }
    return recorded;
  }

  async function recordMatchResults(players = [], {
    matchId = randomUUID(),
    winningTeamId = null,
    phase = null, reason = 'ended', endedAt = Date.now(),
  } = {}) {
    if (!/^[a-zA-Z0-9-]+$/u.test(matchId)) throw new PlayerAccountError('invalid_match_id');
    const eligible = new Map();
    const recorded = [];
    for (const player of players) {
      if (!player?.uid || ![1, 2].includes(Number(player.teamId))
        || !Number.isFinite(Number(player.time?.onFieldTicks))
        || Number(player.time.onFieldTicks) <= 0) continue;
      eligible.set(player.uid, player);
    }

    for (const player of eligible.values()) {
      const profilePath = `users/${player.uid}/profile`;
      let updatedStats = null;
      let updatedXp = 0;
      let rewards = { xpGained: 0, rankDelta: 0 };
      let statsRevision = 0;
      let careerResult = null;
      let replayed = false;
      const receiptPath = `careerResults/${createHash('sha256').update(`${player.uid}:${matchId}`).digest('hex')}`;
      await conditionalCareerUpdate(profilePath, receiptPath, player.uid, (profile, receipt) => {
        if (!profile || typeof profile !== 'object') return undefined;
        const ledger = profile.matchResultLedger && typeof profile.matchResultLedger === 'object'
          ? profile.matchResultLedger : {};
        const current = normalizePlayerStats(profile.stats);
        if (ledger[matchId] || receipt) {
          updatedStats = current;
          updatedXp = normalizeXp(profile.xp);
          rewards = { xpGained: 0, rankDelta: 0 };
          statsRevision = Number(profile.statsRevision) || 0;
          careerResult = { career: initializeCareer(profile), row: receipt?.performance ?? null };
          replayed = true;
          return undefined;
        }
        const previousMatches = Number.isSafeInteger(profile.ratedMatchCount)
          && profile.ratedMatchCount >= 0
          ? profile.ratedMatchCount
          : Object.values(ledger).filter(Boolean).length;
        const playerStats = player.stats ?? {};
        const hasRating = player.rating != null && Number.isFinite(Number(player.rating));
        const oldTotal = Number.isFinite(profile.ratingTotal)
          ? profile.ratingTotal : current.averageRating * previousMatches;
        const ratingTotal = oldTotal + (hasRating ? Number(player.rating) : 0);
        statsRevision = (Number(profile.statsRevision) || 0) + 1;
        const won = Number(winningTeamId) === Number(player.teamId);
        const lost = [1, 2].includes(Number(winningTeamId)) && !won;
        const winStreak = won ? current.winStreak + 1 : 0;
        rewards = calculateMatchRewards(player, Number(winningTeamId));
        updatedXp = normalizeXp(normalizeXp(profile.xp) + rewards.xpGained);
        const rankPoints = Math.max(0, current.rankPoints + rewards.rankDelta);
        rewards.rankDelta = rankPoints - current.rankPoints;
        updatedStats = normalizePlayerStats({
          ...current,
          rankPoints,
          averageRating: hasRating
            ? ratingTotal / (previousMatches + 1)
            : current.averageRating,
          wins: current.wins + (won ? 1 : 0),
          losses: current.losses + (lost ? 1 : 0),
          goals: current.goals + (Number(playerStats.goals) || 0),
          assists: current.assists + (Number(playerStats.assists) || 0),
          expectedGoals: current.expectedGoals + (Number(playerStats.expectedGoals) || 0),
          expectedAssists: current.expectedAssists + (Number(playerStats.expectedAssists) || 0),
          tackles: current.tackles + (Number(playerStats.tackles) || 0)
            + (Number(playerStats.interceptions) || 0),
          saves: current.saves + (Number(playerStats.saves) || 0),
          cleanSheets: current.cleanSheets + (Number(playerStats.cleanSheets) || 0),
          playerOfTheMatch: current.playerOfTheMatch
            + (Number(playerStats.playerOfTheMatch) || 0),
          winStreak,
          bestWinStreak: Math.max(current.bestWinStreak, winStreak),
        });
        careerResult = applyCareerMatch(profile, player, { matchId, winningTeamId, phase, reason, endedAt }, updatedStats);
        return {
          ...profile,
          career: careerResult.career,
          stats: updatedStats,
          xp: updatedXp,
          ratedMatchCount: previousMatches + (hasRating ? 1 : 0),
          ratingTotal,
          statsRevision,
          // This is only a bounded idempotency window, not a match archive.
          matchResultLedger: Object.fromEntries(
            [...Object.keys(ledger).filter(id => ledger[id]), matchId]
              .slice(-64)
              .map(id => [id, true]),
          ),
        };
      }, () => ({ uid: player.uid, matchId, createdAt: endedAt, performance: careerResult?.row }));
      if (!updatedStats) continue;

      invalidateLeaderboards();
      careerRepository.invalidateCareer();
      recorded.push({ uid: player.uid, stats: updatedStats, statsRevision, xp: updatedXp, rewards,
        career: careerResult?.career, careerUpdate: replayed ? null : careerResult });
    }
    return recorded;
  }

  async function getStatLeaderboard(metric, options = {}) {
    // Validate before issuing a request; never turn a command into a DB path.
    buildStatLeaderboard({}, metric);
    if (!leaderboardCache || leaderboardCache.expires <= Date.now()) {
      if (!leaderboardRequest) {
        const revision = leaderboardRevision;
        const pending = databaseRead('accountIndex').then(accounts => {
          if (revision === leaderboardRevision) leaderboardCache = { accounts, expires: Date.now() + 10_000 };
          return accounts;
        }).finally(() => { if (leaderboardRequest === pending) leaderboardRequest = null; });
        leaderboardRequest = pending;
      }
      const accounts = await leaderboardRequest;
      return buildStatLeaderboard(accounts, metric, options);
    }
    return buildStatLeaderboard(leaderboardCache.accounts, metric, options);
  }

  async function getStatLeaderboards(requestedMetrics, options = {}) {
    for (const metric of requestedMetrics) buildStatLeaderboard({}, metric);
    // One fresh snapshot after a committed match. Never join a command's
    // older in-flight cached request when publishing the Discord standings.
    const accounts = await databaseRead('accountIndex');
    return Object.fromEntries(requestedMetrics.map(metric => [metric, buildStatLeaderboard(accounts, metric, options)]));
  }

  async function listTimedBans() {
    const records = await adminDatabaseRequest("activeBans", "GET");
    return Object.values(records || {}).filter((record) => record
      && (record.uid == null || (typeof record.uid === "string" && record.uid)) && typeof record.auth === "string"
      && record.auth.length > 0 && Number.isFinite(record.banTime));
  }

  async function saveMatchArchive(match) {
    if (!/^match-[a-zA-Z0-9-]+$/.test(match?.matchId || '') || match.status !== 'finished') {
      throw new PlayerAccountError('invalid_match_archive');
    }
    const { telemetry, ...summary } = match;
    const { events = [], frames = [], ...metadata } = telemetry || {};
    const base = `matchArchives/${match.matchId}`;
    const chunkSize = 100;
    // A reader must ignore archives until complete=true. Retrying uses the same ID and chunk paths.
    await adminDatabaseRequest(`${base}/manifest`, 'PUT', {
      complete: false, schemaVersion: 1, eventCount: events.length, frameCount: frames.length,
      eventChunks: Math.ceil(events.length / chunkSize), frameChunks: Math.ceil(frames.length / chunkSize),
    });
    await adminDatabaseRequest(`${base}/summary`, 'PUT', summary);
    await adminDatabaseRequest(`${base}/telemetry`, 'PUT', metadata);
    for (const [kind, records] of [['events', events], ['frames', frames]]) {
      for (let i = 0; i < records.length; i += chunkSize) {
        await adminDatabaseRequest(`${base}/${kind}/${String(i / chunkSize).padStart(6, '0')}`, 'PUT', records.slice(i, i + chunkSize));
      }
    }
    const publication = {
      [`${base}/manifest/complete`]: true,
      [`matchArchiveIndex/${match.matchId}`]: {
        phase: match.phase, startedAt: match.startedAt, endedAt: match.endedAt,
        reason: match.reason, score: match.score, winningTeamId: match.winningTeamId,
        playerCount: match.players.length, complete: true,
      },
    };
    for (const player of match.players) {
      if (typeof player.uid === 'string' && player.uid
        && !/[.#$\[\]/\u0000-\u001F\u007F]/u.test(player.uid)) {
        publication[`playerMatchArchives/${player.uid}/${match.matchId}`] = {
          startedAt: match.startedAt, endedAt: match.endedAt, phase: match.phase, reason: match.reason,
        };
      }
    }
    await adminDatabaseRequest('', 'PATCH', publication);
    // The durable match outbox also retries missed appearance updates. The
    // match ledger makes this safe alongside the immediate room callback.
    if (match.reason === 'ended') await recordPositionAppearances(match.players, { matchId: match.matchId });
    return { success: true, matchId: match.matchId };
  }

  async function saveTimedBan(record) {
    if (!record || typeof record.auth !== 'string' || !record.auth
      || (record.uid != null && (typeof record.uid !== 'string' || !record.uid))
      || !Number.isFinite(record.banTime)) {
      throw new PlayerAccountError("invalid_ban");
    }
    await adminDatabaseRequest("", "PATCH", {
      ...(record.uid ? {
        [`users/${record.uid}/profile/banTime`]: record.banTime,
        [`users/${record.uid}/profile/explainBan`]: record.explainBan,
        [`users/${record.uid}/profile/explainBanKey`]: record.explainBanKey,
      } : {}),
      [`activeBans/${createPlayerAuthHash(record.auth)}`]: record,
    });
  }

  async function conditionalAdminUpdate(path, transform) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await databaseRead(path);
      const next = transform(current);
      if (next === undefined) return false;
      if (await rpc('room_document_cas', {
        p_path: path, p_expected: current, p_value: next,
      })) return true;
    }
    throw new PlayerAccountError("database_conflict");
  }

  // Profile, public index and permanent UID+match receipt commit in one CAS.
  // Receipts are retained independently of the legacy bounded ledger.
  async function conditionalCareerUpdate(path, receiptPath, uid, transform, receiptValue) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const [profile, receipt] = await Promise.all([databaseRead(path), databaseRead(receiptPath)]);
      const next = transform(profile, receipt);
      if (next === undefined) return false;
      const changes = { [path]: next, [`accountIndex/${uid}`]: accountView(uid, next), [receiptPath]: receiptValue() };
      if (await rpc('room_document_compare_apply', { p_expected: { [path]: profile, [receiptPath]: receipt }, p_changes: changes })) return true;
    }
    throw new PlayerAccountError('database_conflict');
  }

  async function clearTimedBan({ auth, uid, banTime }) {
    // A timer for an old ban must never remove a newer ban or overwrite a
    // concurrent football profile change (font, stats, XP, etc.).
    const removed = await conditionalAdminUpdate(`activeBans/${createPlayerAuthHash(auth)}`, (record) => {
      if (record && Number(record.banTime) > banTime) return undefined;
      return null;
    });
    if (!removed) return false;
    if (!uid) return true;
    await conditionalAdminUpdate(`users/${uid}/profile`, (profile) => {
      if (!profile || Number(profile.banTime) > banTime) return undefined;
      return { ...profile, banTime: 0, explainBan: "", explainBanKey: "" };
    });
    return true;
  }

  return {
    ...identity,
    ...careerRepository,
    findPreviousNames,
    rememberIdentity,
    getStatLeaderboard,
    getStatLeaderboards,
    recordMatchResults,
    recordPositionAppearances,
    listTimedBans,
    saveMatchArchive,
    saveTimedBan,
    clearTimedBan,
  };
}

module.exports = {
  PlayerAccountError,
  createPlayerAuthHash,
  createPlayerAccountRepository,
};
