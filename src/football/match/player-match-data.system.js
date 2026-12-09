const defaultConfig = require("../../../config/rules/match-data.config");
const { createPlayerMatchStore } = require("./player-match.store");
const { announceGoal } = require('./goal-announcement');
const { createMatchTelemetry } = require('./match-telemetry');
const { applyMatchRatings } = require('./match-rating');
const { createGoalAttribution } = require('./goal-attribution');

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  return room?.getPlayerList?.() ?? [];
}

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function isPlaying(player) {
  return [1, 2].includes(getTeamId(player));
}

function copyVector(vector) {
  return Number.isFinite(vector?.x) && Number.isFinite(vector?.y)
    ? { x: vector.x, y: vector.y }
    : null;
}

function inBallRange(disc, ball, tolerance) {
  if (!disc?.pos || !ball?.pos) return false;
  const range = (Number(disc.radius) || 0) + (Number(ball.radius) || 0) + tolerance;
  return Math.hypot(disc.pos.x - ball.pos.x, disc.pos.y - ball.pos.y) <= range;
}

function createPlayerMatchDataSystem({
  getRoom,
  getCurrentMapType,
  getSession = () => null,
  getPlayerRoles = () => ({}),
  isBallInPlay,
  config = {},
  now = Date.now,
  onFinished = () => {},
  onGoal = () => {},
  telemetryConfig = {},
  ratingConfig = {},
  getBall = () => getRoom()?.getBall?.(),
} = {}) {
  if (typeof getRoom !== "function" || typeof getCurrentMapType !== "function") {
    throw new TypeError("getRoom ve getCurrentMapType gereklidir.");
  }
  const settings = { ...defaultConfig, ...config };
  const store = createPlayerMatchStore({ now, touchHistoryLimit: settings.touchHistoryLimit });
  const goalAttribution = createGoalAttribution({ getRoom, getBall,
    getTick: () => store.getState().tick, getOwner: () => store.getState().ball.goalTouch,
    ticksPerSecond: settings.ticksPerSecond, config: settings.goalAttribution });
  const telemetry = createMatchTelemetry({ getRoom, getSession, getRoles: getPlayerRoles,
    getTick: () => store.getState().tick, config: telemetryConfig, getBall });
  const contactPlayers = new Set();
  const playerBindings = new Map();
  const lastKickTicks = new Map();
  const lastPositions = new Map();
  let paused = false;
  let shootoutActive = false;
  let penaltyAttempt = null;

  function running() {
    return store.getState().status === "running";
  }

  function getPlayer(playerId) {
    return getRoom()?.getPlayer?.(playerId)
      ?? getPlayers(getRoom()).find((player) => player.id === playerId)
      ?? null;
  }

  function getDisc(player) {
    return player?.disc ?? getRoom()?.getPlayerDisc?.(player?.id) ?? null;
  }

  function attachPlayer(player) {
    if (!player || !running()) return null;
    if (shootoutActive) return store.get(player.id);
    const session = getSession(player.id);
    if (session?.login === false) return null;
    const binding = playerBindings.get(player.id);
    if (binding?.player === player && binding.session === session
      && binding.uid === session?.uid) return binding.record;
    const record = store.upsertPlayer(player, session ?? {});
    store.setRole(player.id, { positionSlot: getPlayerRoles(player)?.positionSlot });
    playerBindings.set(player.id, { player, session, uid: session?.uid, record });
    if (session) session.matchData = record;
    return record;
  }

  function clearSamples() {
    penaltyAttempt = null;
    goalAttribution.reset();
    contactPlayers.clear();
    lastKickTicks.clear();
    lastPositions.clear();
  }

  function handleGameStart() {
    if (shootoutActive) { clearSamples(); paused = false; return; }
    if (running()) finish("restarted");
    clearSamples();
    playerBindings.clear();
    paused = false;
    const players = getPlayers(getRoom());
    const phase = getCurrentMapType();
    if (!settings.trackedPhases.includes(phase)) {
      for (const player of players) {
        const session = getSession(player.id);
        if (session) session.matchData = null;
      }
      return;
    }

    store.begin({
      phase,
      players: players.map((player) => ({ player, account: getSession(player.id) ?? {} })),
    });
    telemetry.begin();
    for (const player of players) {
      attachPlayer(player);
      store.setRole(player.id, getPlayerRoles(player));
    }
    goalAttribution.captureMotion();
  }

  function mergeTelemetryStats(players, telemetryData, getHistorical = store.getHistorical) {
    if (telemetryData) {
      for (const player of players) {
        const counters = {};
        for (const [id, metrics] of Object.entries(telemetryData.playerMetrics ?? {})) {
          if (getHistorical(Number(id)) !== player && !(player.uid && metrics.uid === player.uid)) continue;
          for (const [name, value] of Object.entries(metrics.counters ?? {})) {
            counters[name] = (counters[name] || 0) + (Number(value) || 0);
          }
        }
        player.stats.passes = Math.max(player.stats.passes, Number(counters.passes) || 0);
        player.stats.completedPasses = Math.max(
          player.stats.completedPasses,
          Number(counters.completedPasses) || 0,
        );
        player.stats.tackles = Math.max(player.stats.tackles, Number(counters.tackle) || 0);
        player.stats.interceptions = Math.max(
          player.stats.interceptions,
          Number(counters.interception) || 0,
        );
        player.stats.shots = Math.max(player.stats.shots, Number(counters.estimatedShots) || 0);
      }
      for (const event of telemetryData.events ?? []) {
        const player = getHistorical(event.playerId);
        if (event.type === 'ball_release' && event.classification === 'shot_candidate'
          && event.prediction?.onTarget && player) {
          player.stats.shotsOnTarget += 1;
        }
        if (event.type === 'ball_release' && event.classification === 'shot_candidate') {
          const expectedGoals = Number(event.expectedGoals);
          if (player && Number.isFinite(expectedGoals) && expectedGoals >= 0) {
            player.stats.expectedGoals += expectedGoals;
          }
          const assister = getHistorical(event.assistedById)
            ?? players.find(record => event.assistedByUid && record.uid === event.assistedByUid);
          if (assister && Number.isFinite(expectedGoals) && expectedGoals >= 0) {
            assister.stats.expectedAssists += expectedGoals;
          }
        }
        if (event.type === 'pass_result' && event.counted && !event.completed && player) {
          player.stats.ballLosses += 1;
        }
        if (event.type === 'shot_result' && event.shotOutcome === 'save_candidate') {
          const goalkeeper = getHistorical(event.receiverId);
          if (goalkeeper) goalkeeper.stats.saves += 1;
        }
      }
      for (const player of players) {
        player.stats.expectedGoals = Math.round(player.stats.expectedGoals * 100) / 100;
        player.stats.expectedAssists = Math.round(player.stats.expectedAssists * 100) / 100;
      }
    }
  }

  function getRegulationRatings() {
    if (!running()) return new Map();
    // Rate detached copies: no duplicated counters, POTM, clean sheets or
    // account writes while the real match remains open for the shootout.
    const copies = new Map(store.list().map(record => [record, JSON.parse(JSON.stringify(record))]));
    const players = [...copies.values()];
    mergeTelemetryStats(players, telemetry.getRatingSnapshot(), id => copies.get(store.getHistorical(id)));
    applyMatchRatings({ players, score: store.getState().forfeit?.playedScore ?? store.getState().score,
      winningTeamId: null }, ratingConfig);
    return new Map(players.map(player => [player.playerId, player.rating]));
  }

  function finish(reason, winningTeamId = null) {
    if (!running()) return store.getLastMatch();
    store.completeParticipation();
    clearSamples();
    playerBindings.clear();
    paused = false;
    shootoutActive = false;
    store.getState().telemetry = telemetry.finish(reason);
    mergeTelemetryStats(store.list(), store.getState().telemetry);
    if (reason === 'ended') {
      applyMatchRatings({
        players: store.list(),
        score: store.getState().forfeit?.playedScore ?? store.getState().score,
        winningTeamId,
      }, ratingConfig);
    }
    const match = store.finish(reason, winningTeamId);
    onFinished(match);
    return match;
  }

  function activePhysics() {
    if (!running() || paused) return false;
    const gameState = getRoom()?.gameState;
    return gameState != null && gameState.state !== 2 && gameState.state !== 3;
  }

  function touch(player, kind, countTouch, source = 'proximity') {
    attachPlayer(player);
    const ball = getBall();
    const attribution = goalAttribution.assessTouch(player, kind, source);
    if (penaltyAttempt && player.id !== penaltyAttempt.takerId
      && (kind === 'kick' || attribution.action === 'claim')) penaltyAttempt = null;
    telemetry.touch(player.id, kind, countTouch);
    return store.recordTouch(player.id, {
      kind,
      countTouch,
      position: copyVector(ball?.pos),
      ballVelocity: copyVector(ball?.speed),
      goalAttribution: attribution.action,
    });
  }

  function handleGameTick() {
    if (!running() || paused || !getRoom()?.gameState
      || getRoom().gameState.pauseGameTickCounter > 0) return;
    const room = getRoom();
    if (shootoutActive) {
      store.advanceTick({ trackPlayers: false });
      telemetry.tick(false);
      return;
    }
    const inPlay = typeof isBallInPlay === "function"
      ? Boolean(isBallInPlay(room))
      : room.gameState.state === 1;
    const excludedPlayerIds = new Set(getPlayers(room)
      .filter(player => getPlayerRoles(player)?.isWaiting).map(player => player.id));
    store.advanceTick({ inPlay, excludedPlayerIds });
    const ball = room.getBall?.();
    const contactsNow = new Set();

    for (const player of getPlayers(room)) {
      const record = attachPlayer(player);
      const teamId = getTeamId(player);
      if (record && record.teamId !== teamId) {
        store.setTeam(player.id, teamId);
        lastPositions.delete(player.id);
      }
      if (!isPlaying(player) || excludedPlayerIds.has(player.id)) {
        lastPositions.delete(player.id);
        continue;
      }
      const disc = getDisc(player);
      const position = copyVector(disc?.pos);
      const velocity = copyVector(disc?.speed);
      const previous = lastPositions.get(player.id);
      const distance = position && previous
        ? Math.hypot(position.x - previous.x, position.y - previous.y)
        : 0;
      store.setMovement(player.id, {
        position,
        velocity,
        distance: distance <= settings.maxMovementPerTick ? distance : 0,
      });
      if (position) lastPositions.set(player.id, position);
      else lastPositions.delete(player.id);

      if (!activePhysics() || !inBallRange(disc, ball, settings.touchTolerance)) continue;
      contactsNow.add(player.id);
      store.addContactTick(player.id);
      if (!contactPlayers.has(player.id)) touch(player, "contact", true);
    }

    contactPlayers.clear();
    for (const playerId of contactsNow) contactPlayers.add(playerId);
    const controllers = goalAttribution.controlledPlayers(getPlayers(room).filter(player => contactsNow.has(player.id)));
    for (const player of controllers) {
      if (penaltyAttempt && (penaltyAttempt.released || player.id !== penaltyAttempt.takerId)) penaltyAttempt = null;
      // No synthetic kick/touch counter: only goal/assist ownership changes.
      store.recordTouch(player.id, { kind: 'contact', countTouch: false,
        position: copyVector(ball?.pos), ballVelocity: copyVector(ball?.speed) });
    }
    telemetry.tick(inPlay);
    goalAttribution.captureMotion();
  }

  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    if (shootoutActive) return;
    if (!activePhysics()) return;
    const playerId = discId1 === settings.ballDiscId && playerId1 == null
      ? playerId2
      : discId2 === settings.ballDiscId && playerId2 == null ? playerId1 : null;
    if (playerId == null) return;
    const player = getPlayer(playerId);
    if (!player || !isPlaying(player)) return;
    if (lastKickTicks.get(playerId) === store.getState().tick) return;
    touch(player, "contact", !contactPlayers.has(playerId), 'collision');
    contactPlayers.add(playerId);
  }

  function recordKick(playerId, verifiedPenaltyRelease = false) {
    if (shootoutActive) return;
    if (!activePhysics()) return;
    const player = getPlayer(playerId);
    const ball = getBall();
    // Native BallKick ayrıca diğer kicklenebilir disc'lerde de gelir.
    // Asıl top vuruş menzilinde değilse top istatistiğine eklenmez.
    if (!player || !isPlaying(player)
      || (!verifiedPenaltyRelease && !inBallRange(getDisc(player), ball, settings.kickDistance))) return;
    const tick = store.getState().tick;
    if (lastKickTicks.get(playerId) === tick) return;
    if (penaltyAttempt) {
      if (penaltyAttempt.takerId !== playerId || penaltyAttempt.released) penaltyAttempt = null;
      else penaltyAttempt.released = true;
    }
    touch(player, "kick", !contactPlayers.has(playerId));
    contactPlayers.add(playerId);
    lastKickTicks.set(playerId, tick);
  }

  function handlePlayerBallKick(playerId) { return recordKick(playerId); }

  function handlePenaltyShotReleased(event) {
    // An automatic release is already validated by the penalty controller.
    // Losing contact is a valid release, not a phantom native kick to reject.
    if (event?.automatic && event.ballDiscId === settings.ballDiscId) recordKick(event.playerId, true);
  }

  function handleSlideStart(playerId) {
    if (!running()) return;
    const player = getPlayer(playerId);
    if (!player) return;
    attachPlayer(player);
    store.recordSlide(playerId);
    telemetry.slide(playerId);
  }

  function handleSlidePlayerCollision({ slidingPlayerId, otherPlayerId }) {
    if (!running()) return;
    attachPlayer(getPlayer(slidingPlayerId));
    attachPlayer(getPlayer(otherPlayerId));
    store.recordSlidePlayerContact(slidingPlayerId, otherPlayerId);
    telemetry.event('slide_player_contact', { slidingPlayerId, otherPlayerId });
  }

  function handleFoul({ offenderId, victimId, decision, impactSpeed, impactSource,
    position, offenderPosition, victimPosition, offenderVelocity, victimVelocity, relativeSpeed } = {}) {
    if (!running() || !store.recordFoul(offenderId, victimId)) return false;
    telemetry.event('foul', { offenderId, victimId, sanction: decision?.sanction ?? null,
      impactSpeed: Number.isFinite(impactSpeed) ? impactSpeed : null, impactSource: impactSource ?? null,
      contactPosition: copyVector(position), offenderPosition: copyVector(offenderPosition),
      victimPosition: copyVector(victimPosition), offenderVelocity: copyVector(offenderVelocity),
      victimVelocity: copyVector(victimVelocity), relativeSpeed: Number.isFinite(relativeSpeed) ? relativeSpeed : null });
    if (decision?.sanction === "yellow" || decision?.sanction === "red") {
      store.recordCard(offenderId, decision.sanction);
    }
    return true;
  }

  function handleRestartTaken(playerId, kind) {
    if (!running()) return false;
    const player = getPlayer(playerId);
    if (!player) return false;
    attachPlayer(player);
    // No pre-restart contact may become an assist. Also covers drag-in throw-ins
    // which have no native kick callback of their own.
    store.clearBallTouches();
    penaltyAttempt = kind === 'penalty' ? { takerId: playerId, teamId: getTeamId(player), released: false } : null;
    goalAttribution.reset();
    const ball = getBall();
    store.recordTouch(playerId, { kind: 'contact', countTouch: false,
      position: copyVector(ball?.pos), ballVelocity: copyVector(ball?.speed) });
    goalAttribution.captureMotion();
    telemetry.event('restart_taken', { kind, playerId });
    return true;
  }

  function handleThrowInTaken({ throwerId } = {}) {
    if (!running()) return false;
    const player = getPlayer(throwerId);
    if (!player) return false;
    attachPlayer(player);
    handleRestartTaken(throwerId, 'throw_in');
    return store.increment(throwerId, "throwInsTaken");
  }

  function handleCornerTaken({ takerId } = {}) {
    if (!running()) return false;
    const player = getPlayer(takerId);
    if (!player) return false;
    attachPlayer(player);
    handleRestartTaken(takerId, 'corner');
    return store.increment(takerId, "cornersTaken");
  }

  function handleGoalKickTaken({ takerId } = {}) {
    if (!running()) return false;
    const player = getPlayer(takerId);
    if (!player) return false;
    attachPlayer(player);
    handleRestartTaken(takerId, 'goal_kick');
    return store.increment(takerId, "goalKicksTaken");
  }

  function handleFreeKickTaken({ takerId } = {}) {
    if (!running()) return false;
    const player = getPlayer(takerId);
    if (!player) return false;
    attachPlayer(player);
    handleRestartTaken(takerId, 'free_kick');
    return store.increment(takerId, "freeKicksTaken");
  }

  function handleTeamGoal(teamId, goalId, goal, ballDiscId = settings.ballDiscId) {
    if (shootoutActive) return;
    if (!running() || ballDiscId !== settings.ballDiscId) return;
    if (!store.recordGoal(teamId)) return;
    const event = store.getState().lastGoal;
    event.penalty = !event.ownGoal && penaltyAttempt?.takerId === event.scorerId && penaltyAttempt?.teamId === teamId;
    penaltyAttempt = null;
    telemetry.stoppage('goal', { teamId, goal: { ...store.getState().lastGoal } });
    const state = store.getState();
    const room = getRoom();
    onGoal({ ...event, score: { ...event.score },
      seconds: room?.gameState?.timeElapsed ?? state.tick / settings.ticksPerSecond });
    announceGoal({
      room, event: state.lastGoal, getSession,
      seconds: room?.gameState?.timeElapsed ?? state.tick / settings.ticksPerSecond,
    });
  }

  function handlePositionsReset() {
    if (shootoutActive) return;
    if (running()) telemetry.stoppage('positions_reset');
    clearSamples();
    store.clearBallTouches();
  }

  function handlePlayerJoin(player) {
    const record = attachPlayer(player);
    if (record) telemetry.event('player_join', { playerId: player.id, uid: record.uid });
    return record;
  }

  function handleAuthenticated(player) {
    playerBindings.delete(player.id);
    return attachPlayer(player);
  }

  function handlePlayerLeave(player) {
    if (running()) telemetry.event('player_leave', { playerId: player.id });
    contactPlayers.delete(player.id);
    goalAttribution.forget(player.id);
    lastKickTicks.delete(player.id);
    lastPositions.delete(player.id);
    playerBindings.delete(player.id);
    store.disconnect(player.id);
  }

  function handlePlayerTeamChange(playerId, teamId) {
    if (shootoutActive) return;
    if (running()) telemetry.event('team_change', { playerId, teamId });
    contactPlayers.delete(playerId);
    goalAttribution.forget(playerId);
    lastKickTicks.delete(playerId);
    lastPositions.delete(playerId);
    const player = getPlayer(playerId);
    if (player) attachPlayer(player);
    store.setTeam(playerId, teamId);
  }

  function handleGamePauseChange(value) {
    if (running()) telemetry.event('pause_change', { paused: Boolean(value) });
    paused = Boolean(value);
    lastPositions.clear();
  }

  function finalize() {
    if (running()) finish('finalized');
    clearSamples();
    playerBindings.clear();
    store.finalize();
  }

  function beginShootout(details) {
    if (!running() || shootoutActive || store.getState().phase !== 'match') return false;
    shootoutActive = true;
    clearSamples();
    store.clearBallTouches();
    store.getState().shootout = { status: 'running', regulationScore: { ...store.getState().score },
      orders: details.orders, score: { red: 0, blue: 0 }, attempts: [] };
    telemetry.stoppage('shootout_start', details);
    return true;
  }
  function recordShootoutAttempt(result) {
    if (!shootoutActive) return;
    store.getState().shootout.attempts.push(result);
    store.getState().shootout.score = { ...result.score };
    telemetry.event('shootout_result', result);
  }
  function finishShootout(result) {
    if (!shootoutActive) return null;
    Object.assign(store.getState().shootout, { status: 'finished', score: result.score,
      winningTeamId: result.winningTeamId });
    telemetry.event('shootout_finished', { winningTeamId: result.winningTeamId, score: result.score });
    return finish('ended', result.winningTeamId);
  }

  return {
    store,
    replacePlayer(oldId, newId) {
      const { replaceMapKey, replaceSetValue, replacePlayerReferences } = require('../../room/players/player-transfer');
      store.disconnect(oldId);
      const player = getPlayer(newId);
      const session = getSession(newId);
      const record = player && store.upsertPlayer(player, session);
      playerBindings.delete(oldId);
      if (record) {
        playerBindings.set(newId, { player, session, uid: session?.uid, record });
        if (session) session.matchData = record;
      }
      replaceSetValue(contactPlayers, oldId, newId);
      replaceMapKey(lastKickTicks, oldId, newId);
      replaceMapKey(lastPositions, oldId, newId);
      replacePlayerReferences(store.getState().ball, oldId, newId);
      replacePlayerReferences(penaltyAttempt, oldId, newId);
      telemetry.replacePlayer(oldId, newId);
      goalAttribution.replacePlayer(oldId, newId);
    },
    telemetry,
    getRegulationRatings,
    beginShootout,
    recordShootoutAttempt,
    handlePenaltyShotReleased,
    finishShootout,
    cancelShootout: reason => finish(reason || 'shootout_cancelled'),
    isShootoutActive: () => shootoutActive,
    settings,
    captureBallMotion: () => { if (activePhysics() && !shootoutActive) goalAttribution.captureMotion(); },
    handleBallPlacement() {
      // A manual teleport must not turn the preceding shot/pass into an
      // assist or a new velocity sample. Keep all accumulated match data.
      clearSamples(); store.clearBallTouches();
      telemetry.handleBallPlacement();
    },
    finalize,
    handleAuthenticated,
    handleCollisionDiscVsDisc,
    handleGameEnd: (winningTeamId) => shootoutActive ? null : finish("ended", winningTeamId),
    handleGamePauseChange,
    handleGameStart,
    handleGameStop: () => shootoutActive ? null : finish("stopped"),
    handleGameTick,
    handlePlayerBallKick,
    handlePlayerJoin,
    handlePlayerLeave,
    handlePlayerTeamChange,
    handlePositionsReset,
    handleFoul,
    handleRestartTaken,
    handleCornerTaken,
    handleFreeKickTaken,
    handleGoalKickTaken,
    handleThrowInTaken,
    handleSlidePlayerCollision,
    handleSlideStart,
    handleStadiumChange: () => shootoutActive ? null : finish("stadium_changed"),
    handleTeamGoal,
    getSeconds: (ticks) => Number(ticks) / settings.ticksPerSecond,
  };
}

module.exports = { createPlayerMatchDataSystem };
