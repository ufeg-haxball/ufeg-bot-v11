const { createHash, randomUUID } = require("node:crypto");
const { isPositionSlot } = require('../players/position-label');

const PLAYER_MATCH_STAT_NAMES = Object.freeze([
  "touches", "kicks", "slides", "slidePlayerContacts", "goals", "ownGoals",
  "assists", "shots", "shotsOnTarget", "expectedGoals", "expectedAssists",
  "passes", "completedPasses",
  "interceptions", "tackles", "ballLosses", "foulsCommitted", "foulsSuffered",
  "offsides", "saves", "goalsConceded", "penaltiesTaken", "penaltiesScored",
  "penaltiesSaved", "freeKicksTaken", "cornersTaken", "throwInsTaken",
  "goalKicksTaken", "cleanSheets", "playerOfTheMatch",
]);
const STAT_NAMES = new Set(PLAYER_MATCH_STAT_NAMES);

function isCounter(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function getTeamId(value) {
  const id = typeof value === "object" ? value?.id : value;
  return id === 1 || id === 2 ? id : 0;
}

function vector(value) {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y)
    ? { x: value.x, y: value.y }
    : null;
}

function copy(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function emptyBall() {
  return { lastTouch: null, previousTouch: null, lastKick: null, touchHistory: [],
    goalTouch: null, goalPreviousTouch: null };
}

function createPlayerMatchStore({ now = Date.now, touchHistoryLimit = 32 } = {}) {
  if (typeof now !== "function") throw new TypeError("now must be a function.");
  const historyLimit = isCounter(touchHistoryLimit)
    ? Math.min(touchHistoryLimit, 256)
    : 32;
  const state = {
    matchId: null,
    phase: null,
    status: "idle",
    tick: 0,
    startedAt: null,
    endedAt: null,
    reason: null,
    winningTeamId: null,
    score: { red: 0, blue: 0 },
    forfeit: null,
    lastGoal: null,
    shootout: null,
    telemetry: null,
    ball: emptyBall(),
    players: new Map(),
  };
  const bindings = new Map();
  const historicalBindings = new Map();
  const identities = new Map();
  let recordIdentities = new WeakMap();
  let touchPlayers = new WeakMap();
  let participation = new WeakMap();
  let matchSequence = 0;
  let playerSequence = 0;
  let lastMatchJson = null;
  let playStarted = false;

  function get(playerId) {
    return bindings.get(playerId) ?? null;
  }

  function list() {
    return [...state.players.values()];
  }

  function getSnapshot() {
    return copy({ ...state, players: list() });
  }

  function getLastMatch() {
    return lastMatchJson == null ? null : JSON.parse(lastMatchJson);
  }

  function getState() {
    // Live read view for tick handlers. Use getSnapshot() for a detached JSON value.
    return state;
  }

  function timestamp() {
    return { tick: state.tick, at: now() };
  }

  function activePlayer(playerId) {
    return state.status === "running" ? get(playerId) : null;
  }

  function upsertPlayer(player, account = {}) {
    if (
      state.status !== "running" || !player || !isCounter(player.id)
    ) return null;
    account = account || {};
    // A joining connection is not an authenticated account yet. In particular,
    // its auth must not rebind a live player's record before access succeeds.
    // Missing login is still supported by rooms running without access control.
    if (account.login === false) return null;
    const displayName = typeof account.name === "string" && account.name
      ? account.name
      : String(player.name ?? "").replace(new RegExp(`^\\[${player.id}\\]\\s+`, "u"), "");
    const uid = typeof account.uid === "string" && account.uid ? account.uid : null;
    const playerAuth = account.auth ?? player.auth;
    const auth = typeof playerAuth === "string" && playerAuth
      ? createHash("sha256").update(playerAuth).digest("hex")
      : null;
    const keys = [uid && `uid:${uid}`, auth && `auth:${auth}`].filter(Boolean);
    const existing = get(player.id);
    let record = uid ? identities.get(`uid:${uid}`) : null;
    const authRecord = auth ? identities.get(`auth:${auth}`) : null;
    if (!record && authRecord && (!uid || !authRecord.uid || authRecord.uid === uid)) {
      record = authRecord;
    }
    if (!record && existing?.connected) {
      const previous = recordIdentities.get(existing);
      if ((!uid || !existing.uid || existing.uid === uid) && (
        keys.length === 0 ||
        (!previous.uid && !previous.auth) ||
        (uid && previous.uid === uid) ||
        (auth && previous.auth === auth)
      )) record = existing;
    }
    if (!record) {
      record = {
        playerId: player.id,
        uid,
        name: displayName,
        teamId: getTeamId(player.team),
        connected: true,
        primaryPosition: "",
        positionSlot: "",
        isGoalkeeper: false,
        isCaptain: false,
        stats: Object.fromEntries(PLAYER_MATCH_STAT_NAMES.map((name) => [name, 0])),
        cards: { yellow: 0, red: 0, sentOff: false },
        time: {
          onFieldTicks: 0,
          inPlayTicks: 0,
          goalkeeperTicks: 0,
          goalkeeperInPlayTicks: 0,
          ballContactTicks: 0,
        },
        movement: { position: null, velocity: null, speed: 0, distance: 0 },
        last: {
          touch: null, kick: null, slide: null, slidePlayerContact: null,
          foulCommitted: null, foulSuffered: null, card: null,
        },
        rating: null,
        extra: {},
      };
      state.players.set(++playerSequence, record);
      recordIdentities.set(record, { uid: null, auth: null });
    }
    if (existing && existing !== record) existing.connected = false;
    // Historical telemetry can resolve the old ID, but stale live callbacks
    // must not mutate a reconnected player's record through that old ID.
    for (const [id, bound] of bindings) if (bound === record && id !== player.id) bindings.delete(id);
    record.playerId = player.id;
    record.uid = uid || record.uid;
    record.name = displayName || record.name;
    record.teamId = getTeamId(player.team);
    record.connected = true;
    const identity = recordIdentities.get(record);
    identity.uid = uid || identity.uid;
    identity.auth = auth || identity.auth;
    for (const key of keys) identities.set(key, record);
    bindings.set(player.id, record);
    historicalBindings.set(player.id, record);
    setRole(player.id, account);
    return record;
  }

  function begin({ phase = null, players = [] } = {}) {
    if (state.status === "running") finish("restarted");
    bindings.clear();
    historicalBindings.clear();
    identities.clear();
    recordIdentities = new WeakMap();
    touchPlayers = new WeakMap();
    participation = new WeakMap();
    playerSequence = 0;
    playStarted = false;
    state.players.clear();
    Object.assign(state, {
      matchId: `match-${++matchSequence}-${randomUUID()}`,
      phase,
      status: "running",
      tick: 0,
      startedAt: now(),
      endedAt: null,
      shootout: null,
      reason: null,
      winningTeamId: null,
      score: { red: 0, blue: 0 },
      forfeit: null,
      lastGoal: null,
      telemetry: null,
      ball: emptyBall(),
    });
    // Both plain native players and { player, account: session } envelopes work.
    if (Array.isArray(players)) {
      for (const entry of players) {
        upsertPlayer(entry?.player ?? entry, entry?.account);
      }
    }
    return state;
  }

  function finish(reason = "ended", winningTeamId = null) {
    if (state.status !== "running") return getLastMatch();
    completeParticipation();
    state.status = "finished";
    state.endedAt = now();
    state.reason = typeof reason === "string" ? reason : "ended";
    state.winningTeamId = winningTeamId === 1 || winningTeamId === 2
      ? winningTeamId
      : null;
    // Retain an immutable serialized archive. Parse one detached report for
    // callers, without serializing and parsing the full telemetry twice.
    lastMatchJson = JSON.stringify({ ...state, players: list() });
    return getLastMatch();
  }

  function recordForfeit(winningTeamId) {
    if (state.status !== 'running' || state.phase !== 'match' || ![1, 2].includes(winningTeamId)) return false;
    if (!state.forfeit) state.forfeit = { winningTeamId, playedScore: { ...state.score }, tick: state.tick };
    state.score = winningTeamId === 1 ? { red: 3, blue: 0 } : { red: 0, blue: 3 };
    return true;
  }

  function disconnect(playerId) {
    const player = activePlayer(playerId);
    if (!player) return false;
    player.connected = false;
    player.movement.position = null;
    player.movement.velocity = null;
    player.movement.speed = 0;
    return true;
  }

  function setTeam(playerId, teamId) {
    const player = activePlayer(playerId);
    if (!player || ![0, 1, 2].includes(teamId)) return false;
    player.teamId = teamId;
    player.movement.position = null;
    player.movement.velocity = null;
    player.movement.speed = 0;
    return true;
  }

  function increment(playerId, statName, amount = 1) {
    const player = activePlayer(playerId);
    if (
      !player || !STAT_NAMES.has(statName) || !isCounter(amount) ||
      !isCounter(player.stats[statName] + amount)
    ) return false;
    player.stats[statName] += amount;
    return true;
  }

  function recordTouch(playerId, {
    kind = "contact", position = null, ballVelocity = null, countTouch = true,
    goalAttribution = 'claim',
  } = {}) {
    const player = activePlayer(playerId);
    if (!player || !["contact", "kick"].includes(kind)) return null;
    const previous = state.ball.lastTouch;
    const touch = {
      ...timestamp(), playerId, uid: player.uid, name: player.name,
      teamId: player.teamId, kind, position: vector(position),
      ballVelocity: vector(ballVelocity),
    };
    touchPlayers.set(touch, player);
    if (previous && touchPlayers.get(previous) !== player) {
      state.ball.previousTouch = previous;
    }
    state.ball.lastTouch = touch;
    if (goalAttribution === 'claim' || !state.ball.goalTouch) {
      const goalPrevious = state.ball.goalTouch;
      if (goalPrevious && touchPlayers.get(goalPrevious) !== player) state.ball.goalPreviousTouch = goalPrevious;
      state.ball.goalTouch = touch;
    }
    player.last.touch = touch;
    if (countTouch) increment(playerId, "touches");
    if (kind === "kick") {
      increment(playerId, "kicks");
      state.ball.lastKick = touch;
      player.last.kick = touch;
    }
    // Sustained contacts refresh last-touch data without growing history each tick.
    if (countTouch || kind === "kick" || touchPlayers.get(previous) !== player) {
      if (historyLimit > 0) {
        state.ball.touchHistory.push(touch);
        if (state.ball.touchHistory.length > historyLimit) {
          state.ball.touchHistory.splice(0, state.ball.touchHistory.length - historyLimit);
        }
      }
    }
    return touch;
  }

  function clearBallTouches() {
    state.ball = emptyBall();
  }

  function recordSlide(playerId) {
    if (!increment(playerId, "slides")) return false;
    get(playerId).last.slide = timestamp();
    return true;
  }

  function recordSlidePlayerContact(slidingId, otherId) {
    const player = activePlayer(slidingId);
    const other = activePlayer(otherId);
    if (!player || !other || player === other) return false;
    if (!increment(slidingId, "slidePlayerContacts")) return false;
    player.last.slidePlayerContact = { ...timestamp(), otherPlayerId: otherId };
    return true;
  }

  function recordGoal(teamId) {
    if (state.status !== "running" || (teamId !== 1 && teamId !== 2)) return false;
    const scoreKey = teamId === 1 ? "red" : "blue";
    if (!isCounter(state.score[scoreKey] + 1)) return false;
    state.score[scoreKey] += 1;
    const touch = state.ball.goalTouch;
    const scorer = touch && touchPlayers.get(touch);
    const previous = state.ball.goalPreviousTouch;
    const assistPlayer = previous && touchPlayers.get(previous);
    const ownGoal = Boolean(touch && touch.teamId !== teamId);
    const assisted = scorer && !ownGoal && assistPlayer && assistPlayer !== scorer
      && previous.teamId === teamId;
    if (assisted && isCounter(assistPlayer.stats.assists + 1)) assistPlayer.stats.assists += 1;
    state.lastGoal = {
      teamId, tick: state.tick, score: { ...state.score },
      scorerName: scorer ? touch.name : null,
      scorerId: scorer ? touch.playerId : null,
      ownGoal,
      assistName: assisted ? previous.name : null,
      assistId: assisted ? previous.playerId : null,
    };
    if (scorer) {
      const stat = touch.teamId === teamId ? "goals" : "ownGoals";
      if ((touch.teamId === 1 || touch.teamId === 2) && isCounter(scorer.stats[stat] + 1)) {
        scorer.stats[stat] += 1;
      }
    }
    for (const player of state.players.values()) {
      if (
        player.connected && player.isGoalkeeper &&
        (player.teamId === 1 || player.teamId === 2) && player.teamId !== teamId &&
        isCounter(player.stats.goalsConceded + 1)
      ) player.stats.goalsConceded += 1;
    }
    return true;
  }

  function recordFoul(offenderId, victimId) {
    const offender = activePlayer(offenderId);
    const victim = activePlayer(victimId);
    if (
      !offender || !victim || offender === victim ||
      !isCounter(offender.stats.foulsCommitted + 1) ||
      !isCounter(victim.stats.foulsSuffered + 1)
    ) return false;
    offender.stats.foulsCommitted += 1;
    victim.stats.foulsSuffered += 1;
    const stamp = timestamp();
    offender.last.foulCommitted = { ...stamp, otherPlayerId: victimId };
    victim.last.foulSuffered = { ...stamp, otherPlayerId: offenderId };
    return true;
  }

  function recordCard(playerId, kind = "yellow") {
    const player = activePlayer(playerId);
    if (!player || !["yellow", "red"].includes(kind)) return false;
    if (!isCounter(player.cards[kind] + 1)) return false;
    player.cards[kind] += 1;
    if (kind === "red") player.cards.sentOff = true;
    player.last.card = { ...timestamp(), kind };
    return true;
  }

  function setRole(playerId, { primaryPosition, positionSlot, isGoalkeeper, isCaptain } = {}) {
    const player = activePlayer(playerId);
    if (!player) return false;
    if (typeof primaryPosition === "string") player.primaryPosition = primaryPosition;
    if (typeof positionSlot === 'string') player.positionSlot = isPositionSlot(positionSlot) ? positionSlot : '';
    if (typeof isGoalkeeper === "boolean") player.isGoalkeeper = isGoalkeeper;
    if (typeof isCaptain === "boolean") player.isCaptain = isCaptain;
    return true;
  }

  function setMovement(playerId, { position, velocity, distance = 0 } = {}) {
    const player = activePlayer(playerId);
    if (
      !player || !Number.isFinite(distance) || distance < 0 ||
      !Number.isFinite(player.movement.distance + distance) ||
      (position !== undefined && position !== null && !vector(position)) ||
      (velocity !== undefined && velocity !== null &&
        (!vector(velocity) || !Number.isFinite(Math.hypot(velocity.x, velocity.y))))
    ) return false;
    if (position !== undefined) player.movement.position = vector(position);
    if (velocity !== undefined) {
      player.movement.velocity = vector(velocity);
      player.movement.speed = velocity ? Math.hypot(velocity.x, velocity.y) : 0;
    }
    player.movement.distance += distance;
    return true;
  }

  function setPositioning(playerId, { currentScore, averageScore, sampledTicks, warnings, target, role, slotKey } = {}) {
    const player = activePlayer(playerId);
    if (!player || !Number.isFinite(currentScore) || !Number.isFinite(averageScore)
      || !isCounter(sampledTicks)) return false;
    player.extra.positioning = { currentScore, averageScore, sampledTicks, warnings,
      target: vector(target), role, slotKey };
    return true;
  }

  function advanceTick({ inPlay = false, trackPlayers = true, excludedPlayerIds = new Set() } = {}) {
    if (state.status !== "running" || !isCounter(state.tick + 1)) return false;
    state.tick += 1;
    if (!trackPlayers) return true;
    // Snapshot the opening on-field participants at the first live tick.
    // Spectators and players still on the bench are late entrants even if
    // they were connected when the match map opened. The flag belongs to
    // the identity record, so reconnects preserve the original eligibility.
    const openingPlay = inPlay && !playStarted;
    if (inPlay) playStarted = true;
    for (const player of state.players.values()) {
      if (!player.connected || excludedPlayerIds.has(player.playerId)
        || (player.teamId !== 1 && player.teamId !== 2)) continue;
      if (openingPlay) player.extra.startedMatch = true;
      participation.set(player, { teamId: player.teamId, primaryPosition: player.primaryPosition,
        positionSlot: player.positionSlot, isGoalkeeper: player.isGoalkeeper });
      const role = String(player.primaryPosition).toLowerCase();
      if (['goalkeeper', 'defender', 'midfielder', 'forward'].includes(role)) {
        const ticks = player.extra.positionTicks ??= {};
        if (isCounter((ticks[role] ?? 0) + 1)) ticks[role] = (ticks[role] ?? 0) + 1;
      }
      if (isPositionSlot(player.positionSlot)) {
        const ticks = player.extra.slotTicks ??= {};
        if (isCounter((ticks[player.positionSlot] ?? 0) + 1)) {
          ticks[player.positionSlot] = (ticks[player.positionSlot] ?? 0) + 1;
        }
      }
      for (const name of [
        "onFieldTicks",
        ...(inPlay ? ["inPlayTicks"] : []),
        ...(player.isGoalkeeper ? ["goalkeeperTicks"] : []),
        ...(player.isGoalkeeper && inPlay ? ["goalkeeperInPlayTicks"] : []),
      ]) {
        if (isCounter(player.time[name] + 1)) player.time[name] += 1;
      }
    }
    return true;
  }

  function completeParticipation() {
    for (const player of state.players.values()) {
      const played = participation.get(player);
      if (player.teamId === 0 && played) Object.assign(player, played);
    }
  }

  function addContactTick(playerId) {
    const player = activePlayer(playerId);
    if (!player || !isCounter(player.time.ballContactTicks + 1)) return false;
    player.time.ballContactTicks += 1;
    return true;
  }

  function finalize() {
    if (state.status === "running") finish("finalized");
    bindings.clear();
    historicalBindings.clear();
    identities.clear();
    state.players.clear();
    state.ball = emptyBall();
    recordIdentities = new WeakMap();
    touchPlayers = new WeakMap();
    participation = new WeakMap();
    state.status = "idle";
  }

  return {
    begin, upsertPlayer, get, getHistorical: id => historicalBindings.get(id) ?? null,
    list, getState, getSnapshot, getLastMatch, finish, completeParticipation,
    disconnect, setTeam, recordTouch, recordSlide, recordSlidePlayerContact,
    recordGoal, recordForfeit, clearBallTouches, recordFoul, recordCard,
    recordTackle: (playerId) => increment(playerId, "tackles"),
    recordSave: (playerId) => increment(playerId, "saves"),
    increment, setRole, setMovement, setPositioning, advanceTick, addContactTick, finalize,
  };
}

module.exports = { createPlayerMatchStore, PLAYER_MATCH_STAT_NAMES };
