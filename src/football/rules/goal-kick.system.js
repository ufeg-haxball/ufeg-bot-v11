const defaultConfig = require("../../../config/rules/goal-kick.config");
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

function oppositeTeam(teamId) {
  if (teamId === TEAM.RED) return TEAM.BLUE;
  if (teamId === TEAM.BLUE) return TEAM.RED;
  return null;
}

function copyPosition(value) {
  return Number.isFinite(value?.x) && Number.isFinite(value?.y)
    ? { x: value.x, y: value.y }
    : null;
}

function numericColor(color) {
  if (Number.isFinite(color)) return color;
  if (typeof color !== "string") return null;
  const normalized = color.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/iu.test(normalized)) return null;
  return Number.parseInt(normalized, 16);
}

function configureGoalKickBarrierStadium(stadium, config = {}) {
  if (!stadium || !Array.isArray(stadium.segments)) return stadium;
  const barrier = { ...defaultConfig.defenderBarrier, ...config };
  if (!barrier.enabled) return stadium;

  const redColors = new Set(barrier.redSegmentColors);
  const blueColors = new Set(barrier.blueSegmentColors);
  const teamGroups = barrier.redFlag | barrier.blueFlag;
  for (const segment of stadium.segments) {
    const color = numericColor(segment?.color);
    if (redColors.has(color)) {
      segment.cMask = barrier.redGoalDefenderFlag;
      segment.cGroup = (Number(segment.cGroup) || 0) | teamGroups;
    } else if (blueColors.has(color)) {
      segment.cMask = barrier.blueGoalDefenderFlag;
      segment.cGroup = (Number(segment.cGroup) || 0) | teamGroups;
    }
  }
  // The penalty-area corners have duplicate decorative vertices. Only the
  // c2 collision vertices belong to the goal-kick barrier. Prepare them
  // before broadcasting the stadium; the existing temporary player flags
  // activate/deactivate both the segments and their endpoints together.
  const c2Flag = defaultConfig.defenderBarrier.redGoalDefenderFlag;
  for (const vertex of stadium.vertices ?? stadium.vertexes ?? []) {
    const position = vertex.pos ?? vertex;
    const area = (config.areas ?? defaultConfig.areas)[position.x < 0 ? 'left' : 'right'];
    const innerX = position.x < 0 ? area.maxX : area.minX;
    if (position.x !== innerX || ![area.minY, area.maxY].includes(position.y)
      || ((Number(vertex.cMask) || 0) & c2Flag) === 0) continue;
    vertex.cMask = position.x < 0
      ? barrier.redGoalDefenderFlag
      : barrier.blueGoalDefenderFlag;
    vertex.cGroup = (Number(vertex.cGroup) || 0) | teamGroups;
  }
  return stadium;
}

const { advanceRestartDeadline } = require('./restart-deadline');

function createGoalKickSystem({
  getRoom,
  getCurrentMapType,
  getSession = () => null,
  OperationType = {},
  config = {},
  restartPlayerInvMass,
  runAfterGameTick = callback => callback(),
  onGoalKickAwarded,
  onGoalKickTaken,
  onGoalKickExpired,
} = {}) {
  if (typeof getRoom !== "function" || typeof getCurrentMapType !== "function") {
    throw new TypeError("getRoom ve getCurrentMapType gereklidir.");
  }

  const settings = {
    ...defaultConfig,
    ...config,
    field: { ...defaultConfig.field, ...config.field },
    chargedKick: { ...defaultConfig.chargedKick, ...config.chargedKick },
    spots: { ...defaultConfig.spots, ...config.spots },
    areas: {
      left: { ...defaultConfig.areas.left, ...config.areas?.left },
      right: { ...defaultConfig.areas.right, ...config.areas?.right },
    },
    defenderBarrier: {
      ...defaultConfig.defenderBarrier,
      ...config.defenderBarrier,
    },
  };
  const state = {
    paused: false,
    tick: 0,
    previousBall: null,
    lastTouch: null,
    restart: null,
    lastEvent: null,
    history: [],
  };
  const barrierPlayers = new Map();
  let sequence = 0;

  function enabled() {
    return settings.enabled && settings.trackedPhases.includes(getCurrentMapType());
  }

  function activePhysics() {
    if (!enabled() || state.paused) return false;
    const gameState = getRoom()?.gameState;
    return gameState == null || gameState.state === 1;
  }

  function getPlayer(playerId) {
    return getRoom()?.getPlayer?.(playerId)
      ?? getPlayers(getRoom()).find((player) => player.id === playerId)
      ?? null;
  }

  function getPlayerDisc(player) {
    return player?.disc ?? getRoom()?.getPlayerDisc?.(player?.id) ?? null;
  }

  function getBall() {
    return getRoom()?.getBall?.() ?? getRoom()?.getDisc?.(settings.ballDiscId) ?? null;
  }

  function sampleBall() {
    const ball = getBall();
    const pos = copyPosition(ball?.pos);
    if (!pos) return null;
    return { ...pos, radius: Math.max(0, Number(ball.radius) || 0) };
  }

  function setBall(properties) {
    getRoom()?.setDiscProperties?.(settings.ballDiscId, properties);
  }

  function rememberEvent(event) {
    state.lastEvent = event;
    state.history.push(event);
    if (state.history.length > settings.historyLimit) {
      state.history.splice(0, state.history.length - settings.historyLimit);
    }
  }

  function teamKey(teamId) {
    return teamId === TEAM.RED ? "flow.team.red" : "flow.team.blue";
  }

  function teamAvatar(teamId) {
    return teamId === TEAM.RED ? "🔴" : "🔵";
  }

  function announce(key, event) {
    const room = getRoom();
    for (const recipient of getPlayers(room)) {
      const language = normalizeLanguage(getSession(recipient.id)?.language);
      require('../../i18n/message-theme').sendTranslated(room, language, key, {
          avatar: teamAvatar(event.teamId),
          team: t(language, teamKey(event.teamId)),
        },
        recipient.id,
        { color: settings.announcementColor, style: 'normal', sound: 1 },
      );
    }
  }

  function barrierFlag(restart) {
    return restart.teamId === TEAM.RED
      ? settings.defenderBarrier.redGoalDefenderFlag
      : settings.defenderBarrier.blueGoalDefenderFlag;
  }

  function restoreBarrierPlayer(playerId, original) {
    const disc = getPlayerDisc(getPlayer(playerId));
    if (!disc || !original) return;
    if (Number(disc.cGroup) !== original.cGroup) {
      getRoom()?.setPlayerDiscProperties?.(playerId, { cGroup: original.cGroup });
    }
  }

  function clearDefenderBarrier() {
    for (const [playerId, original] of barrierPlayers) {
      restoreBarrierPlayer(playerId, original);
    }
    barrierPlayers.clear();
  }

  function projectDefenderOutside(player, restart) {
    const disc = getPlayerDisc(player);
    const area = settings.areas[restart.side];
    if (!disc?.pos || !area) return false;
    const { x, y } = disc.pos;
    if (x < area.minX || x > area.maxX || y < area.minY || y > area.maxY) {
      return false;
    }

    const radius = Math.max(0, Number(disc.radius) || 0);
    const candidates = [
      restart.side === "left"
        ? { axis: "x", value: area.maxX + radius, distance: area.maxX + radius - x }
        : { axis: "x", value: area.minX - radius, distance: x - (area.minX - radius) },
      { axis: "y", value: area.minY - radius, distance: y - (area.minY - radius) },
      { axis: "y", value: area.maxY + radius, distance: area.maxY + radius - y },
    ];
    candidates.sort((a, b) => a.distance - b.distance);
    const nearest = candidates[0];
    const properties = nearest.axis === "x"
      ? { x: nearest.value, xspeed: 0 }
      : { y: nearest.value, yspeed: 0 };
    getRoom()?.setPlayerDiscProperties?.(player.id, properties);
    return true;
  }

  function syncDefenders(restart) {
    if (!settings.defenderBarrier.enabled || !restart) return;
    const defendingTeam = oppositeTeam(restart.teamId);
    const flag = barrierFlag(restart);
    const present = new Set();
    for (const player of getPlayers(getRoom())) {
      if (getTeamId(player) !== defendingTeam) continue;
      const disc = getPlayerDisc(player);
      if (!disc) continue;
      present.add(player.id);
      const newlyTracked = barrierPlayers.get(player.id)?.disc !== disc;
      if (newlyTracked) {
        barrierPlayers.set(player.id, { cGroup: Number(disc.cGroup) || 0, disc });
      }
      const nextGroup = (Number(disc.cGroup) || 0) | flag;
      if (Number(disc.cGroup) !== nextGroup) {
        getRoom()?.setPlayerDiscProperties?.(player.id, { cGroup: nextGroup });
      }
      // Place each participating disc outside once. Native segments handle
      // entry afterwards; do not inspect/project its position every tick.
      if (newlyTracked) projectDefenderOutside(player, restart);
    }
    for (const [playerId, original] of barrierPlayers) {
      if (present.has(playerId)) continue;
      restoreBarrierPlayer(playerId, original);
      barrierPlayers.delete(playerId);
    }
  }

  function getSpot(side, vertical) {
    const key = `${side}${vertical === "top" ? "Top" : "Bottom"}`;
    return settings.spots[key] ? { ...settings.spots[key] } : null;
  }

  function crossingAt(previous, current, boundary) {
    const change = current.x - previous.x;
    if (Math.abs(change) <= Number.EPSILON) return null;
    const ratio = (boundary - previous.x) / change;
    if (ratio < 0 || ratio > 1) return null;
    return {
      ratio,
      y: previous.y + (current.y - previous.y) * ratio,
    };
  }

  function detectGoalLineExit(previous, current) {
    if (!previous || !current) return null;
    const radius = Math.max(previous.radius || 0, current.radius || 0);
    const left = settings.field.left - radius;
    const right = settings.field.right + radius;
    if (previous.x < left || previous.x > right) return null;
    let side = null;
    let crossing = null;
    if (current.x < left) {
      side = "left";
      crossing = crossingAt(previous, current, left);
    } else if (current.x > right) {
      side = "right";
      crossing = crossingAt(previous, current, right);
    }
    if (!side || !crossing || previous.y < settings.field.top-radius || previous.y > settings.field.bottom+radius) return null;
    const vertical = crossing.y >= settings.field.top-radius
      && crossing.y <= settings.field.goalTop
      ? "top"
      : crossing.y >= settings.field.goalBottom
        && crossing.y <= settings.field.bottom+radius
        ? "bottom"
        : null;
    return vertical ? { side, vertical, y: crossing.y } : null;
  }

  function attackingTeam(side) {
    return side === "left" ? TEAM.BLUE : TEAM.RED;
  }

  function defendingTeam(side) {
    return side === "left" ? TEAM.RED : TEAM.BLUE;
  }

  function awardGoalKick({ side, vertical, reason = "ball_out", lastTouch = null } = {}) {
    const teamId = defendingTeam(side);
    const spot = getSpot(side, vertical);
    if (!teamId || !spot) return null;
    clearDefenderBarrier();
    const restart = {
      id: ++sequence,
      teamId,
      side,
      vertical,
      spot,
      reason,
      lastTouch: lastTouch ?? (state.lastTouch ? { ...state.lastTouch } : null),
      awardedAtTick: state.tick,
      elapsedTicks: 0,
      warningSent: false,
      kickArmedAtTick: null,
      takerId: null,
    };
    state.restart = restart;
    restartPlayerInvMass?.begin("goalKick", getPlayers(getRoom())
      .filter((player) => [TEAM.RED, TEAM.BLUE].includes(getTeamId(player)))
      .map((player) => player.id));
    setBall({
      x: spot.x,
      y: spot.y,
      xspeed: 0,
      yspeed: 0,
      xgravity: 0,
      ygravity: 0,
    });
    state.previousBall = { ...spot, radius: sampleBall()?.radius ?? 0 };
    syncDefenders(restart);
    const event = {
      type: "goal_kick_awarded",
      tick: state.tick,
      restartId: restart.id,
      teamId,
      side,
      vertical,
      spot: { ...spot },
      reason,
      lastTouch: restart.lastTouch,
    };
    rememberEvent(event);
    onGoalKickAwarded?.(event);
    announce("goalKick.awarded", event);
    return event;
  }

  function playerInKickRange(player) {
    const disc = getPlayerDisc(player);
    const ball = getBall();
    if (!disc?.pos || !ball?.pos) return false;
    const range = (Number(disc.radius) || 0) + (Number(ball.radius) || 0)
      + settings.kickDistance;
    return Math.hypot(disc.pos.x - ball.pos.x, disc.pos.y - ball.pos.y) <= range;
  }

  function armGoalKick(playerId) {
    const restart = state.restart;
    const player = getPlayer(playerId);
    if (!restart || !player || getTeamId(player) !== restart.teamId
      || !playerInKickRange(player)) return false;
    // A goal kick belongs to the team, not the first player to press kick.
    restart.kickArmedAtTick ??= state.tick;
    restart.takerId = playerId;
    return true;
  }

  function finishGoalKick(player) {
    const restart = state.restart;
    if (!restart || getTeamId(player) !== restart.teamId
      || !playerInKickRange(player)) return null;
    const room = getRoom(), stadium = room?.stadium;
    runAfterGameTick(() => {
      if (getRoom() !== room || room?.stadium !== stadium
        || (state.restart && state.restart !== restart)) return;
      clearDefenderBarrier();
      restartPlayerInvMass?.end("goalKick");
    });
    const event = {
      type: "goal_kick_taken",
      tick: state.tick,
      restartId: restart.id,
      teamId: restart.teamId,
      side: restart.side,
      vertical: restart.vertical,
      spot: { ...restart.spot },
      takerId: player.id,
      takerName: getPlayerDisplayName(player, getSession(player.id)),
    };
    state.restart = null;
    state.lastTouch = {
      playerId: player.id,
      playerName: getPlayerDisplayName(player, getSession(player.id)),
      teamId: getTeamId(player),
      kind: "goal_kick",
      tick: state.tick,
    };
    rememberEvent(event);
    onGoalKickTaken?.(event);
    return event;
  }

  function handleOperationReceived(type, operation) {
    if (!state.restart || OperationType.SendInput === undefined
      || type !== OperationType.SendInput) return true;
    const input = Number(operation?.input) || 0;
    if (input & settings.kickMask) armGoalKick(operation?.byId);
    return true;
  }

  function recordTouch(player, kind) {
    if (!activePhysics() || state.restart || !player
      || ![TEAM.RED, TEAM.BLUE].includes(getTeamId(player))) return null;
    state.lastTouch = {
      playerId: player.id,
      playerName: getPlayerDisplayName(player, getSession(player.id)),
      teamId: getTeamId(player),
      kind,
      tick: state.tick,
      position: copyPosition(getBall()?.pos),
    };
    return state.lastTouch;
  }

  function handlePlayerBallKick(playerId) {
    const player = getPlayer(playerId);
    if (!player) return null;
    if (state.restart) return finishGoalKick(player);
    return recordTouch(player, "kick");
  }

  function handleExternalRestartTaken({ playerId, kind = "restart", spot, lastTouch } = {}) {
    if (!activePhysics() || state.restart) return null;
    const touch = [TEAM.RED, TEAM.BLUE].includes(lastTouch?.teamId)
      ? (state.lastTouch = { ...lastTouch, kind, tick: state.tick })
      : recordTouch(getPlayer(playerId), kind);
    if (!touch) return null;

    // Diger bir duran top sistemi aktifken bu sistem tick almaz. Duran top
    // kullanildigi anda hem son dokunusu aktarir hem de cikis cizgisinin saha
    // tarafindaki referansini kurariz. Boylece ilk hareket doğrudan autla
    // sonuclansa bile cizgi gecisi kaybolmaz.
    const current = sampleBall();
    const anchor = copyPosition(spot) ?? current;
    if (anchor) {
      state.previousBall = {
        x: anchor.x,
        y: anchor.y,
        radius: current?.radius ?? 0,
      };
    }
    return touch;
  }

  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    if (!activePhysics() || state.restart) return null;
    const playerId = discId1 === settings.ballDiscId && playerId1 == null
      ? playerId2
      : discId2 === settings.ballDiscId && playerId2 == null ? playerId1 : null;
    return playerId == null ? null : recordTouch(getPlayer(playerId), "contact");
  }

  function handleGameTick() {
    state.tick += 1;
    if (!activePhysics()) {
      state.previousBall = null;
      return null;
    }
    const current = sampleBall();
    if (!current) return null;
    if (state.restart) {
      const restart = state.restart;
      if (advanceRestartDeadline(restart, { settings, getRoom, getSession, warningKey: 'goalKick.timeWarning' })) {
        const event = { type: 'goal_kick_expired', tick: state.tick, restartId: restart.id,
          teamId: restart.teamId, side: restart.side, vertical: restart.vertical,
          spot: { ...restart.spot }, reason: 'take_timeout' };
        // No kick occurred: keep ball position/velocity and release all barriers.
        resetAll();
        state.previousBall = current;
        rememberEvent(event);
        onGoalKickExpired?.(event);
        return event;
      }
      syncDefenders(state.restart);
      state.previousBall = current;
      return null;
    }
    const exit = detectGoalLineExit(state.previousBall, current);
    state.previousBall = current;
    if (!exit || state.lastTouch?.teamId !== attackingTeam(exit.side)) return null;
    return awardGoalKick({
      ...exit,
      lastTouch: { ...state.lastTouch },
    });
  }

  function resetAll({ returnBallToField = false } = {}) {
    const restart = state.restart;
    if (restart) {
      if (returnBallToField) {
        setBall({
          x: restart.spot.x,
          y: restart.spot.y,
          xspeed: 0,
          yspeed: 0,
          xgravity: 0,
          ygravity: 0,
        });
      }
    }
    clearDefenderBarrier();
    state.previousBall = null;
    state.lastTouch = null;
    state.restart = null;
    restartPlayerInvMass?.end("goalKick");
  }

  function releaseArmedRestart(playerId) {
    if (state.restart?.takerId !== playerId) return;
    state.restart.takerId = null;
    state.restart.kickArmedAtTick = null;
  }

  function handlePlayerLeave(playerOrId) {
    const playerId = typeof playerOrId === "object" ? playerOrId?.id : playerOrId;
    barrierPlayers.delete(playerId);
    releaseArmedRestart(playerId);
    // Preserve the last touch/team even after its player has left.
  }

  function handlePlayerTeamChange(playerId) {
    const disc = getPlayerDisc(getPlayer(playerId));
    barrierPlayers.delete(playerId);
    if (disc) {
      const flags = settings.defenderBarrier.redGoalDefenderFlag
        | settings.defenderBarrier.blueGoalDefenderFlag;
      const currentGroup = Number(disc.cGroup) || 0;
      const nextGroup = currentGroup & ~flags;
      if (nextGroup !== currentGroup) {
        getRoom()?.setPlayerDiscProperties?.(playerId, { cGroup: nextGroup });
      }
    }
    releaseArmedRestart(playerId);
  }

  return {
    TEAM,
    settings,
    state,
    awardGoalKick,
    replacePlayer(oldId, newId) {
      const player = getRoom()?.getPlayer?.(newId);
      const disc = player?.disc ?? getRoom()?.getPlayerDisc?.(newId);
      rebindPlayerMap(barrierPlayers, oldId, newId, player, disc);
      replacePlayerReferences(state.restart, oldId, newId);
      replacePlayerReferences(state.lastTouch, oldId, newId);
    },
    handleCollisionDiscVsDisc,
    handleGamePauseChange: (value) => {
      state.paused = Boolean(value);
      state.previousBall = null;
    },
    handleGameTick,
    handleExternalRestartTaken,
    handleOperationReceived,
    handlePlayerBallKick,
    handlePlayerLeave,
    handlePlayerTeamChange,
    isRestartActive: () => Boolean(state.restart),
    resetAll,
  };
}

module.exports = {
  TEAM,
  configureGoalKickBarrierStadium,
  createGoalKickSystem,
};
