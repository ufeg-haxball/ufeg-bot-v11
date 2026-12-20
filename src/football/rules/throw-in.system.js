const defaultConfig = require("../../../config/rules/throw-in.config");
const { rebindPlayerMap, replaceSetValue, replacePlayerReferences } = require('../../room/players/player-transfer');
const { normalizeLanguage, t } = require("../../i18n");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

const TEAM = Object.freeze({ SPECTATORS: 0, RED: 1, BLUE: 2 });
function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  return room?.getPlayerList?.() ?? [];
}

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function copyVector(vector) {
  return Number.isFinite(vector?.x) && Number.isFinite(vector?.y)
    ? { x: vector.x, y: vector.y }
    : null;
}

function oppositeTeam(teamId) {
  if (teamId === TEAM.RED) return TEAM.BLUE;
  if (teamId === TEAM.BLUE) return TEAM.RED;
  return null;
}

function numericColor(color) {
  if (Number.isFinite(color)) return color;
  if (typeof color !== "string") return null;
  const normalized = color.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/iu.test(normalized)) return null;
  return Number.parseInt(normalized, 16);
}

function configureThrowInBarrierStadium(stadium, config = {}) {
  if (!stadium || !Array.isArray(stadium.segments)) return stadium;
  const barrier = {
    ...defaultConfig.defenderBarrier,
    ...config,
  };
  if (!barrier.enabled) return stadium;

  const targetColors = new Set([
    barrier.topSegmentColor,
    barrier.bottomSegmentColor,
  ]);
  const teamGroups = barrier.redFlag | barrier.blueFlag;
  for (const segment of stadium.segments) {
    if (!targetColors.has(numericColor(segment?.color))) continue;
    segment.cMask = (Number(segment.cMask) || 0) | barrier.c0Flag;
    segment.cGroup = (Number(segment.cGroup) || 0) | teamGroups;
  }
  return stadium;
}

const { advanceRestartDeadline } = require('./restart-deadline');

function createThrowInSystem({
  getRoom,
  getCurrentMapType,
  getSession = () => null,
  config = {},
  restartPlayerInvMass,
  runAfterGameTick = callback => callback(),
  onThrowInAwarded,
  onGoalLineExit,
  onThrowInTaken,
} = {}) {
  if (typeof getRoom !== "function" || typeof getCurrentMapType !== "function") {
    throw new TypeError("getRoom ve getCurrentMapType gereklidir.");
  }

  const settings = {
    ...defaultConfig,
    ...config,
    field: { ...defaultConfig.field, ...config.field },
    restartY: { ...defaultConfig.restartY, ...config.restartY },
    ballColors: { ...defaultConfig.ballColors, ...config.ballColors },
    defenderBarrier: {
      ...defaultConfig.defenderBarrier,
      ...config.defenderBarrier,
    },
  };
  const state = {
    paused: false,
    tick: 0,
    lastTouch: null,
    previousBall: null,
    restart: null,
    doubleTouch: null,
    pendingTransfer: null,
    lastEvent: null,
    history: [],
    originalBallColor: null,
  };
  const contactPlayers = new Set();
  const lastKickTicks = new Map();
  const barrierPlayers = new Map();
  let sequence = 0;

  function enabled() {
    return settings.enabled
      && settings.trackedPhases.includes(getCurrentMapType());
  }

  function getPlayer(playerId) {
    return getRoom()?.getPlayer?.(playerId)
      ?? getPlayers(getRoom()).find((player) => player.id === playerId)
      ?? null;
  }

  function getPlayerDisc(player) {
    return player?.disc ?? getRoom()?.getPlayerDisc?.(player?.id) ?? null;
  }

  function getBallSample() {
    const ball = getRoom()?.getBall?.();
    const position = copyVector(ball?.pos);
    if (!position) return null;
    return {
      ...position,
      radius: Number.isFinite(ball.radius) ? Math.max(0, ball.radius) : 0,
    };
  }

  function isPlaying(player) {
    return [TEAM.RED, TEAM.BLUE].includes(getTeamId(player));
  }

  function inBallRange(player, extraDistance) {
    const disc = getPlayerDisc(player);
    const ball = getRoom()?.getBall?.();
    if (!disc?.pos || !ball?.pos) return false;
    const range = (Number(disc.radius) || 0) + (Number(ball.radius) || 0)
      + extraDistance;
    return Math.hypot(disc.pos.x - ball.pos.x, disc.pos.y - ball.pos.y) <= range;
  }

  function activePhysics() {
    if (!enabled() || state.paused) return false;
    const gameState = getRoom()?.gameState;
    return gameState == null || gameState.state === 1;
  }

  function teamKey(teamId) {
    return teamId === TEAM.RED ? "flow.team.red" : "flow.team.blue";
  }

  function teamAvatar(teamId) {
    return teamId === TEAM.RED ? "🔴" : "🔵";
  }

  function teamBallColor(teamId) {
    return teamId === TEAM.RED
      ? settings.ballColors.red
      : settings.ballColors.blue;
  }

  function restoreBarrierPlayer(playerId, original) {
    const disc = getPlayerDisc(getPlayer(playerId));
    if (!disc || !original) return;
    const properties = {};
    if (Number(disc.cGroup) !== original.cGroup) {
      properties.cGroup = original.cGroup;
    }
    if (Number(disc.cMask) !== original.cMask) {
      properties.cMask = original.cMask;
    }
    if (Object.keys(properties).length > 0) {
      getRoom()?.setPlayerDiscProperties?.(playerId, properties);
    }
  }

  function clearDefenderBarrier() {
    for (const [playerId, original] of barrierPlayers) {
      restoreBarrierPlayer(playerId, original);
    }
    barrierPlayers.clear();
  }

  function syncDefenderCollisionGroups(restart) {
    if (!settings.defenderBarrier.enabled || !restart) return;
    const room = getRoom();
    if (!room) return;
    const defendingTeamId = oppositeTeam(restart.teamId);
    const defenders = new Set();

    for (const player of getPlayers(room)) {
      if (getTeamId(player) !== defendingTeamId) continue;
      const disc = getPlayerDisc(player);
      if (!disc) continue;
      defenders.add(player.id);

      if (!barrierPlayers.has(player.id)) {
        barrierPlayers.set(player.id, {
          cGroup: Number(disc.cGroup) || 0,
          cMask: Number(disc.cMask) || 0,
        });
      }
      const nextGroup = (Number(disc.cGroup) || 0)
        | settings.defenderBarrier.c0Flag;
      if (Number(disc.cGroup) !== nextGroup) {
        room.setPlayerDiscProperties?.(player.id, { cGroup: nextGroup });
      }
    }

    for (const [playerId, original] of barrierPlayers) {
      if (defenders.has(playerId)) continue;
      restoreBarrierPlayer(playerId, original);
      barrierPlayers.delete(playerId);
    }
  }

  function syncDefendingPlayers(restart) {
    if (!settings.defenderBarrier.enabled || !restart) return;
    const room = getRoom();
    if (!room) return;
    syncDefenderCollisionGroups(restart);
    const defendingTeamId = oppositeTeam(restart.teamId);

    for (const player of getPlayers(room)) {
      if (getTeamId(player) !== defendingTeamId) continue;
      const disc = getPlayerDisc(player);
      if (!disc) continue;
      const properties = {};
      const radius = Math.max(0, Number(disc.radius) || 0);
      const topLimit = settings.defenderBarrier.topY + radius;
      const bottomLimit = settings.defenderBarrier.bottomY - radius;
      if (restart.side === "top" && disc.pos?.y < topLimit) {
        properties.y = topLimit;
        if ((Number(disc.speed?.y) || 0) < 0) properties.yspeed = 0;
      } else if (restart.side === "bottom" && disc.pos?.y > bottomLimit) {
        properties.y = bottomLimit;
        if ((Number(disc.speed?.y) || 0) > 0) properties.yspeed = 0;
      }
      if (Object.keys(properties).length > 0) {
        room.setPlayerDiscProperties?.(player.id, properties);
      }
    }
  }

  function applyDefenderBarrier(restart) {
    clearDefenderBarrier();
    if (!settings.defenderBarrier.enabled || !restart) return;
    syncDefendingPlayers(restart);
  }

  function announce(key, event) {
    const room = getRoom();
    const offendingTeam = key.startsWith('throwIn.violation.') ? oppositeTeam(event.teamId) : null;
    for (const recipient of getPlayers(room)) {
      const language = normalizeLanguage(getSession(recipient.id)?.language);
      require('../../i18n/message-theme').sendTranslated(room, language, key, {
          team: t(language, teamKey(event.teamId)),
          x: Math.round(event.spot.x),
          name: event.throwerName ?? "",
          avatar: teamAvatar(event.teamId),
        },
        recipient.id,
        { color: offendingTeam === TEAM.RED ? 0xe74c3c : offendingTeam === TEAM.BLUE ? 0x3498db : settings.announcementColor,
          style: 'normal', sound: 1 },
      );
    }
  }

  function setBall(properties) {
    getRoom()?.setDiscProperties?.(settings.ballDiscId, properties);
  }

  function placeBall(restart) {
    setBall({
      x: restart.spot.x,
      y: restart.spot.y,
      xspeed: 0,
      yspeed: 0,
      xgravity: 0,
      ygravity: 0,
      color: teamBallColor(restart.teamId),
    });
    state.previousBall = {
      x: restart.spot.x,
      y: restart.spot.y,
      radius: getBallSample()?.radius ?? 0,
    };
  }

  function captureOriginalBallColor() {
    const color = getRoom()?.getBall?.()?.color;
    state.originalBallColor = Number.isFinite(color)
      ? color
      : settings.ballColors.default;
  }

  function restoreOriginalBallColor() {
    if (!Number.isFinite(state.originalBallColor)) return;
    setBall({ color: state.originalBallColor });
    state.originalBallColor = null;
  }

  function rememberEvent(event) {
    state.lastEvent = event;
    state.history.push(event);
    if (state.history.length > settings.historyLimit) {
      state.history.splice(0, state.history.length - settings.historyLimit);
    }
  }

  function createRestart({ teamId, side, x, reason, lastTouch = null }) {
    const spotX = Math.max(settings.field.left, Math.min(settings.field.right, x));
    return {
      id: ++sequence,
      teamId,
      side,
      spot: { x: spotX, y: settings.restartY[side] },
      reason,
      awardedAtTick: state.tick,
      elapsedTicks: 0,
      warningSent: false,
      stage: "waiting_for_taker",
      throwerId: null,
      throwerName: null,
      takenAtTick: null,
      entryX: null,
      lastTouch,
    };
  }

  function awardThrowIn({ teamId, side, x, reason, lastTouch = null }) {
    if (![TEAM.RED, TEAM.BLUE].includes(teamId)) return null;
    if (!state.restart) captureOriginalBallColor();
    clearDefenderBarrier();
    state.doubleTouch = null;
    state.pendingTransfer = null;
    contactPlayers.clear();
    lastKickTicks.clear();
    const restart = createRestart({ teamId, side, x, reason, lastTouch });
    state.restart = restart;
    // A throw-in is dribbled into play with ordinary player/ball mass.
    const event = {
      type: "throw_in_awarded",
      tick: state.tick,
      reason,
      teamId,
      side,
      spot: { ...restart.spot },
      lastTouch,
      restartId: restart.id,
    };
    rememberEvent(event);
    placeBall(restart);
    applyDefenderBarrier(restart);
    onThrowInAwarded?.(event);
    // The referee can recall an advantage and replace this restart immediately.
    if (state.restart !== restart) return event;
    announce(
      reason === "entry_too_far"
        ? "throwIn.violation.entry"
        : reason === "double_touch"
          ? "throwIn.violation.doubleTouch"
          : "throwIn.awarded",
      event,
    );
    return event;
  }

  function transferThrowIn(reason, thrower = null) {
    const restart = state.restart;
    const watch = state.doubleTouch;
    const source = restart ?? watch;
    if (!source) return null;
    return awardThrowIn({
      teamId: oppositeTeam(source.teamId),
      side: source.side,
      x: source.spot.x,
      reason,
      lastTouch: thrower
        ? { playerId: thrower.id, teamId: getTeamId(thrower), tick: state.tick }
        : state.lastTouch,
    });
  }

  function crossingAt(previous, current, axis, boundary) {
    const start = previous[axis];
    const change = current[axis] - start;
    if (Math.abs(change) <= Number.EPSILON) return null;
    const ratio = (boundary - start) / change;
    if (ratio < 0 || ratio > 1) return null;
    return {
      ratio,
      x: previous.x + (current.x - previous.x) * ratio,
      y: previous.y + (current.y - previous.y) * ratio,
    };
  }

  function detectExit(previous, current) {
    if (!previous || !current) return null;
    const radius = Math.max(previous.radius || 0, current.radius || 0);
    const boundaries = {
      left: settings.field.left - radius,
      right: settings.field.right + radius,
      top: settings.field.top - radius,
      bottom: settings.field.bottom + radius,
    };
    const wasInside = previous.x >= boundaries.left
      && previous.x <= boundaries.right
      && previous.y >= boundaries.top
      && previous.y <= boundaries.bottom;
    if (!wasInside) return null;

    const candidates = [];
    if (current.y < boundaries.top) {
      const crossing = crossingAt(previous, current, "y", boundaries.top);
      if (crossing) candidates.push({ boundary: "top", ...crossing });
    }
    if (current.y > boundaries.bottom) {
      const crossing = crossingAt(previous, current, "y", boundaries.bottom);
      if (crossing) candidates.push({ boundary: "bottom", ...crossing });
    }
    if (current.x < boundaries.left) {
      const crossing = crossingAt(previous, current, "x", boundaries.left);
      if (crossing) candidates.push({ boundary: "left", ...crossing });
    }
    if (current.x > boundaries.right) {
      const crossing = crossingAt(previous, current, "x", boundaries.right);
      if (crossing) candidates.push({ boundary: "right", ...crossing });
    }
    candidates.sort((a, b) => a.ratio - b.ratio || Number(["top","bottom"].includes(a.boundary))-Number(["top","bottom"].includes(b.boundary)));
    return candidates[0] ?? null;
  }

  function detectEntry(restart, previous, current) {
    if (!previous || !current) return null;
    const boundary = restart.side === "top"
      ? settings.field.top
      : settings.field.bottom;
    const entered = restart.side === "top"
      ? previous.y < boundary && current.y >= boundary
      : previous.y > boundary && current.y <= boundary;
    return entered ? crossingAt(previous, current, "y", boundary) : null;
  }

  function finishValidEntry(restart, entry) {
    const event = {
      type: "throw_in_taken",
      tick: state.tick,
      teamId: restart.teamId,
      side: restart.side,
      spot: { ...restart.spot },
      entryX: entry.x,
      throwerId: restart.throwerId,
      throwerName: restart.throwerName,
      restartId: restart.id,
      lastTouch: state.lastTouch ? { ...state.lastTouch } : null,
    };
    clearDefenderBarrier();
    state.restart = null;
    restartPlayerInvMass?.end("throwIn");
    state.doubleTouch = {
      teamId: restart.teamId,
      side: restart.side,
      spot: { ...restart.spot },
      throwerId: restart.throwerId,
      throwerName: restart.throwerName,
      takenAtTick: restart.takenAtTick,
      enteredAtTick: state.tick,
      restartId: restart.id,
      awaitingThrowerRelease: true,
    };
    restoreOriginalBallColor();
    rememberEvent(event);
    onThrowInTaken?.(event);
    return event;
  }

  function detectRestartGoalLineExit(restart, current) {
    if (restart?.stage !== "entering" || !current) return null;
    const enteredFromTouchline = restart.side === "top"
      ? current.y > settings.field.top
      : current.y < settings.field.bottom;
    if (!enteredFromTouchline) return null;
    if (current.x < settings.field.left) return { side: "left" };
    if (current.x > settings.field.right) return { side: "right" };
    return null;
  }

  function finishRestartAtGoalLine(restart, exit) {
    const event = {
      type: "throw_in_goal_line_exit",
      tick: state.tick,
      teamId: restart.teamId,
      side: exit.side,
      vertical: restart.side,
      spot: { ...restart.spot },
      throwerId: restart.throwerId,
      throwerName: restart.throwerName,
      restartId: restart.id,
      lastTouch: state.lastTouch ? { ...state.lastTouch } : restart.lastTouch,
    };
    clearDefenderBarrier();
    state.restart = null;
    restartPlayerInvMass?.end("throwIn");
    state.doubleTouch = null;
    state.pendingTransfer = null;
    restoreOriginalBallColor();
    rememberEvent(event);
    onGoalLineExit?.(event);
    return event;
  }

  function processRestartMovement(current = getBallSample()) {
    const restart = state.restart;
    if (!restart || !current) return null;
    syncDefendingPlayers(restart);
    const goalLineExit = detectRestartGoalLineExit(restart, current);
    if (goalLineExit) return finishRestartAtGoalLine(restart, goalLineExit);
    if (Math.abs(current.x - restart.spot.x)
      > settings.maxEntryOffsetX + settings.positionTolerance) {
      return transferThrowIn("entry_too_far", getPlayer(restart.throwerId));
    }
    if (restart.stage !== "entering") return null;
    const entry = detectEntry(restart, state.previousBall, current);
    if (!entry) return null;
    restart.entryX = entry.x;
    if (Math.abs(entry.x - restart.spot.x)
      > settings.maxEntryOffsetX + settings.positionTolerance) {
      return transferThrowIn("entry_too_far", getPlayer(restart.throwerId));
    }
    return finishValidEntry(restart, entry);
  }

  function recordOpenPlayTouch(player, kind) {
    if (state.pendingTransfer) return state.pendingTransfer;
    const watch = state.doubleTouch;
    if (watch) {
      if (player.id === watch.throwerId && watch.awaitingThrowerRelease) {
        return null;
      }
      if (player.id === watch.throwerId && state.tick > watch.takenAtTick) {
        state.pendingTransfer = {
          reason: "double_touch",
          playerId: player.id,
        };
        return state.pendingTransfer;
      }
      state.doubleTouch = null;
    }
    state.lastTouch = {
      playerId: player.id,
      playerName: getPlayerDisplayName(player, getSession(player.id)),
      teamId: getTeamId(player),
      kind,
      tick: state.tick,
      position: copyVector(getRoom()?.getBall?.()?.pos),
    };
    return state.lastTouch;
  }

  function recordTouch(player, kind) {
    if (!activePhysics() || !player || !isPlaying(player)) return null;
    const current = getBallSample();
    const restart = state.restart;

    if (!restart) return recordOpenPlayTouch(player, kind);
    if (restart.stage === "waiting_for_taker" || restart.throwerDisconnected) {
      if (getTeamId(player) !== restart.teamId) {
        if (kind === "kick") announce("throwIn.wrongTeam", restart);
        return null;
      }
      restart.stage = "entering";
      restart.throwerDisconnected = false;
      restart.throwerId = player.id;
      restart.throwerName = getPlayerDisplayName(player, getSession(player.id));
      restart.takenAtTick = state.tick;
      const room = getRoom(), stadium = room?.stadium;
      // First contact can occur inside the native collision solver. Changing
      // every player's mass there changes the remaining collisions on the
      // host, while clients apply the message only after their physics step.
      runAfterGameTick(() => {
        if (getRoom() !== room || room?.stadium !== stadium) return;
        if (state.restart && state.restart !== restart) return;
        restartPlayerInvMass?.end("throwIn");
      });
      state.lastTouch = {
        playerId: player.id,
        playerName: getPlayerDisplayName(player, getSession(player.id)),
        teamId: getTeamId(player),
        kind: "throw_in",
        tick: state.tick,
        position: copyVector(getRoom()?.getBall?.()?.pos),
      };
      state.previousBall = current;
      return restart;
    }

    // Top saha disindayken ilk vurusun devam eden fizik temasi ikinci dokunus
    // sayilmaz. Ikinci dokunus kurali top sahaya girdikten sonra baslar.
    return null;
  }

  function handlePlayerBallKick(playerId) {
    if (!activePhysics()) return null;
    const player = getPlayer(playerId);
    if (!player || !inBallRange(player, settings.kickDistance)) return null;
    const previousKickTick = lastKickTicks.get(playerId);
    if (previousKickTick === state.tick) return null;
    lastKickTicks.set(playerId, state.tick);
    contactPlayers.add(playerId);
    return recordTouch(player, "kick");
  }

  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    if (!activePhysics()) return null;
    const playerId = discId1 === settings.ballDiscId && playerId1 == null
      ? playerId2
      : discId2 === settings.ballDiscId && playerId2 == null ? playerId1 : null;
    if (playerId == null || contactPlayers.has(playerId)) return null;
    const player = getPlayer(playerId);
    if (!player) return null;
    contactPlayers.add(playerId);
    return recordTouch(player, "contact");
  }

  function handleGameTick() {
    state.tick += 1;
    if (!activePhysics()) {
      state.previousBall = null;
      contactPlayers.clear();
      lastKickTicks.clear();
      return null;
    }
    const current = getBallSample();
    if (!current) return null;

    if (state.restart && advanceRestartDeadline(state.restart, {
      settings, getRoom, getSession, warningKey: 'throwIn.timeWarning',
    })) return transferThrowIn('take_timeout');

    let event = null;
    if (state.pendingTransfer) {
      const pending = state.pendingTransfer;
      state.pendingTransfer = null;
      event = transferThrowIn(pending.reason, getPlayer(pending.playerId));
    } else if (state.restart) {
      event = processRestartMovement(current);
    } else {
      const exit = detectExit(state.previousBall, current);
      if (exit && (exit.boundary === "top" || exit.boundary === "bottom")) {
        const teamId = oppositeTeam(state.lastTouch?.teamId);
        if (teamId) {
          event = awardThrowIn({
            teamId,
            side: exit.boundary,
            x: exit.x,
            reason: "ball_out",
            lastTouch: state.lastTouch ? { ...state.lastTouch } : null,
          });
        }
      }
    }

    if (state.doubleTouch?.awaitingThrowerRelease) {
      const thrower = getPlayer(state.doubleTouch.throwerId);
      if (!thrower || !inBallRange(thrower, 0)) {
        state.doubleTouch.awaitingThrowerRelease = false;
      }
    }

    // Native disc collisionlari gercek temasi kesin olarak bildirir. Yalnizca
    // mesafeye bakmak, topa yakin iki oyuncudan callbackte daha sonra dolasani
    // hatali bicimde "son dokunan" yapabildigi icin burada tahmin yapilmaz.
    contactPlayers.clear();
    lastKickTicks.clear();
    if (!state.restart) state.previousBall = current;
    return event;
  }

  function resetAll({ returnBallToField = false } = {}) {
    if (returnBallToField && state.restart) {
      const ball = getBallSample();
      const radius = ball?.radius ?? 0;
      const y = state.restart.side === "top"
        ? settings.field.top + radius + 1
        : settings.field.bottom - radius - 1;
      setBall({
        x: state.restart.spot.x,
        y,
        xspeed: 0,
        yspeed: 0,
        xgravity: 0,
        ygravity: 0,
      });
    }
    clearDefenderBarrier();
    restoreOriginalBallColor();
    state.lastTouch = null;
    state.previousBall = null;
    state.restart = null;
    state.doubleTouch = null;
    state.pendingTransfer = null;
    restartPlayerInvMass?.end("throwIn");
    contactPlayers.clear();
    lastKickTicks.clear();
  }

  function handlePlayerLeave(playerOrId) {
    const playerId = typeof playerOrId === "object" ? playerOrId?.id : playerOrId;
    contactPlayers.delete(playerId);
    lastKickTicks.delete(playerId);
    // Ayrilan oyuncuya fizik yazma; yalnizca geri yukleme kaydini unut.
    barrierPlayers.delete(playerId);
    if (state.restart?.throwerId === playerId) {
      // Let an already released ball enter naturally. If it stays outside,
      // another teammate may take over without moving it or changing the award.
      state.restart.throwerDisconnected = true;
    }
    // Preserve last-touch evidence and any already detected double-touch
    // violation. Leaving must not cancel or reverse a referee decision.
  }

  function handlePlayerTeamChange(playerId) {
    const original = barrierPlayers.get(playerId);
    barrierPlayers.delete(playerId);
    handlePlayerLeave(playerId);
    const disc = getPlayerDisc(getPlayer(playerId));
    if (!disc || !original) return;
    // Takim degisimi oyuncunun red/blue grubunu zaten yeniler. Eski takim
    // grubunu geri yazmak yerine yalnizca gecici c0 bitini temizle.
    const currentGroup = Number(disc.cGroup) || 0;
    const nextGroup = currentGroup & ~settings.defenderBarrier.c0Flag;
    if (nextGroup !== currentGroup) {
      getRoom()?.setPlayerDiscProperties?.(playerId, { cGroup: nextGroup });
    }
  }

  return {
    TEAM,
    settings,
    state,
    awardThrowIn,
    replacePlayer(oldId, newId) {
      const player = getRoom()?.getPlayer?.(newId);
      const disc = player?.disc ?? getRoom()?.getPlayerDisc?.(newId);
      rebindPlayerMap(barrierPlayers, oldId, newId, player, disc);
      rebindPlayerMap(lastKickTicks, oldId, newId, player, disc);
      replaceSetValue(contactPlayers, oldId, newId);
      replacePlayerReferences(state.restart, oldId, newId);
      replacePlayerReferences(state.lastTouch, oldId, newId);
      replacePlayerReferences(state.doubleTouch, oldId, newId);
      replacePlayerReferences(state.pendingTransfer, oldId, newId);
    },
    handleCollisionDiscVsDisc,
    handleGamePauseChange: (value) => {
      state.paused = Boolean(value);
      state.previousBall = null;
      contactPlayers.clear();
    },
    handleGameTick,
    handlePlayerBallKick,
    handlePlayerLeave,
    handlePlayerTeamChange,
    isRestartActive: () => Boolean(state.restart),
    resetAll,
  };
}

module.exports = {
  TEAM,
  configureThrowInBarrierStadium,
  createThrowInSystem,
};
