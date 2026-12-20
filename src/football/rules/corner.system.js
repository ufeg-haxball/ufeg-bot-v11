const defaultConfig = require("../../../config/rules/corner.config");
const { rebindPlayerMap, replaceSetValue, replacePlayerReferences } = require('../../room/players/player-transfer');
const { normalizeLanguage, t } = require("../../i18n");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

const TEAM = Object.freeze({ SPECTATORS: 0, RED: 1, BLUE: 2 });
const MAX_NATIVE_DISCS = 255;

function clone(value) {
  if (value == null || typeof value !== "object") return {};
  return Object.assign(Object.create(Object.getPrototypeOf(value)), value);
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  return room?.getPlayerList?.() ?? [];
}

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function copyPosition(value) {
  return Number.isFinite(value?.x) && Number.isFinite(value?.y)
    ? { x: value.x, y: value.y }
    : null;
}

function oppositeTeam(teamId) {
  if (teamId === TEAM.RED) return TEAM.BLUE;
  if (teamId === TEAM.BLUE) return TEAM.RED;
  return null;
}

function isCornerMarker(disc, config = defaultConfig) {
  const area = { ...defaultConfig.exclusionArea, ...config.exclusionArea };
  return Number(disc?.radius) === 0
    && Number(disc?.invMass) === 0
    && Number(disc?.cMask) === area.defenderFlag
    && Number(disc?.cGroup) === (area.redFlag | area.blueFlag)
    && Number(disc?.color) === area.markerColor;
}

function getCornerDiscId(stadium, config = defaultConfig) {
  if (!Array.isArray(stadium?.discs)) return null;
  const id = stadium.discs.findIndex((disc) => isCornerMarker(disc, config));
  return id < 0 ? null : id;
}

function configureCornerStadium(stadium, config = defaultConfig) {
  const settings = { ...defaultConfig, ...config };
  const area = { ...defaultConfig.exclusionArea, ...config.exclusionArea };
  if (!settings.enabled || !area.enabled || !Array.isArray(stadium?.discs)) return stadium;
  if (getCornerDiscId(stadium, settings) != null) return stadium;
  const reservedPlayers = 21;
  if (stadium.discs.length + 1 + reservedPlayers > MAX_NATIVE_DISCS) return stadium;

  const template = stadium.discs.find((disc) => (
    Number(disc?.radius) === 0 && Number(disc?.invMass) === 0
  )) ?? stadium.discs[0];
  if (!template) return stadium;

  const disc = clone(template);
  disc.pos = Object.assign(clone(template.pos), area.hiddenPosition);
  disc.speed = Object.assign(clone(template.speed), { x: 0, y: 0 });
  disc.gravity = Object.assign(clone(template.gravity), { x: 0, y: 0 });
  Object.assign(disc, {
    radius: 0,
    invMass: 0,
    bCoef: 0,
    cMask: area.defenderFlag,
    cGroup: area.redFlag | area.blueFlag,
    color: area.markerColor,
    damping: 1,
  });
  stadium.discs.push(disc);
  return stadium;
}

const { advanceRestartDeadline } = require('./restart-deadline');

function createCornerSystem({
  getRoom,
  getCurrentMapType,
  getSession = () => null,
  OperationType = {},
  config = {},
  restartPlayerInvMass,
  runAfterGameTick = callback => callback(),
  onCornerAwarded,
  onCornerTaken,
  onCornerExpired,
} = {}) {
  if (typeof getRoom !== "function" || typeof getCurrentMapType !== "function") {
    throw new TypeError("getRoom ve getCurrentMapType gereklidir.");
  }

  const settings = {
    ...defaultConfig,
    ...config,
    field: { ...defaultConfig.field, ...config.field },
    spots: { ...defaultConfig.spots, ...config.spots },
    exclusionArea: {
      ...defaultConfig.exclusionArea,
      ...config.exclusionArea,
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
  const defenderPlayers = new Map();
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
    return {
      ...pos,
      radius: Math.max(0, Number(ball.radius) || 0),
    };
  }

  function setBall(properties) {
    getRoom()?.setDiscProperties?.(settings.ballDiscId, properties);
  }

  function getAreaDiscId() {
    return getCornerDiscId(getRoom()?.stadium, settings);
  }

  function setAreaDisc(properties) {
    if (state.restart?.stadium && state.restart.stadium !== getRoom()?.stadium) {
      return false;
    }
    const discId = state.restart?.areaDiscId ?? getAreaDiscId();
    if (discId == null) return false;
    getRoom()?.setDiscProperties?.(discId, properties);
    return true;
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

  function restoreDefender(playerId, original) {
    const disc = getPlayerDisc(getPlayer(playerId));
    if (!disc || !original) return;
    const currentGroup = Number(disc.cGroup) || 0;
    if (currentGroup !== original.cGroup) {
      getRoom()?.setPlayerDiscProperties?.(playerId, { cGroup: original.cGroup });
    }
  }

  function clearDefenders() {
    for (const [playerId, original] of defenderPlayers) {
      restoreDefender(playerId, original);
    }
    defenderPlayers.clear();
  }

  function projectOutsideArea(player, restart) {
    const disc = getPlayerDisc(player);
    if (!disc?.pos) return;
    const playerRadius = Math.max(0, Number(disc.radius) || 0);
    const minimum = settings.exclusionArea.radius + playerRadius + 0.5;
    let dx = disc.pos.x - restart.spot.x;
    let dy = disc.pos.y - restart.spot.y;
    let distance = Math.hypot(dx, dy);
    if (distance >= minimum) return;
    if (distance <= 0.000001) {
      dx = restart.side === "left" ? 1 : -1;
      dy = restart.vertical === "top" ? 1 : -1;
      distance = Math.SQRT2;
    }
    getRoom()?.setPlayerDiscProperties?.(player.id, {
      x: restart.spot.x + (dx / distance) * minimum,
      y: restart.spot.y + (dy / distance) * minimum,
      xspeed: 0,
      yspeed: 0,
    });
  }

  function syncDefenders(restart) {
    if (!settings.exclusionArea.enabled || !restart) return;
    const defendingTeam = oppositeTeam(restart.teamId);
    const present = new Set();
    for (const player of getPlayers(getRoom())) {
      if (getTeamId(player) !== defendingTeam) continue;
      const disc = getPlayerDisc(player);
      if (!disc) continue;
      present.add(player.id);
      const newlyTracked = !defenderPlayers.has(player.id);
      if (newlyTracked) {
        defenderPlayers.set(player.id, { cGroup: Number(disc.cGroup) || 0 });
      }
      const nextGroup = (Number(disc.cGroup) || 0) | settings.exclusionArea.defenderFlag;
      if (Number(disc.cGroup) !== nextGroup) {
        getRoom()?.setPlayerDiscProperties?.(player.id, { cGroup: nextGroup });
      }
      // Ilk aktivasyonda iceride kalmis savunmaciyi disariya aliriz. Sonraki
      // ticklerde konum yazmayiz; ayrilmis fizik diski siniri native olarak tutar.
      if (newlyTracked) projectOutsideArea(player, restart);
    }
    for (const [playerId, original] of defenderPlayers) {
      if (present.has(playerId)) continue;
      restoreDefender(playerId, original);
      defenderPlayers.delete(playerId);
    }
  }

  function activateArea(restart) {
    if (!settings.exclusionArea.enabled || restart.areaDiscId == null) return;
    setAreaDisc({
      x: restart.spot.x,
      y: restart.spot.y,
      xspeed: 0,
      yspeed: 0,
      xgravity: 0,
      ygravity: 0,
      radius: settings.exclusionArea.radius,
      invMass: 0,
      cMask: settings.exclusionArea.defenderFlag,
      cGroup: settings.exclusionArea.redFlag | settings.exclusionArea.blueFlag,
      color: -1,
      damping: 1,
    });
    syncDefenders(restart);
  }

  function hideArea() {
    setAreaDisc({
      ...settings.exclusionArea.hiddenPosition,
      xspeed: 0,
      yspeed: 0,
      xgravity: 0,
      ygravity: 0,
      radius: 0,
      invMass: 0,
      cMask: settings.exclusionArea.defenderFlag,
      cGroup: settings.exclusionArea.redFlag | settings.exclusionArea.blueFlag,
      color: settings.exclusionArea.markerColor,
      damping: 1,
    });
  }

  function getCornerSpot(side, vertical) {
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

  function detectCorner(previous, current) {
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
    const y = crossing.y;
    const vertical = y >= settings.field.top && y <= settings.field.goalTop
      ? "top"
      : y >= settings.field.goalBottom && y <= settings.field.bottom+radius
        ? "bottom"
        : null;
    if (!vertical) return null;
    return { side, vertical, y };
  }

  function attackingTeam(side) {
    return side === "left" ? TEAM.BLUE : TEAM.RED;
  }

  function awardCorner({ side, vertical, reason = "ball_out" } = {}) {
    const teamId = side === "left" ? TEAM.BLUE : side === "right" ? TEAM.RED : null;
    const spot = getCornerSpot(side, vertical);
    if (!teamId || !spot) return null;
    clearDefenders();
    const ballRadius = sampleBall()?.radius ?? 0;
    const restart = {
      id: ++sequence,
      teamId,
      side,
      vertical,
      spot,
      reason,
      awardedAtTick: state.tick,
      elapsedTicks: 0,
      warningSent: false,
      stadium: getRoom()?.stadium ?? null,
      areaDiscId: getAreaDiscId(),
      kickArmedAtTick: null,
      takerId: null,
    };
    state.restart = restart;
    restartPlayerInvMass?.begin("corner", getPlayers(getRoom())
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
    state.previousBall = { ...spot, radius: ballRadius };
    activateArea(restart);
    const event = {
      type: "corner_awarded",
      tick: state.tick,
      restartId: restart.id,
      teamId,
      side,
      vertical,
      spot: { ...spot },
      reason,
      lastTouch: state.lastTouch ? { ...state.lastTouch } : null,
    };
    rememberEvent(event);
    onCornerAwarded?.(event);
    announce("corner.awarded", event);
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

  function armCornerKick(playerId) {
    const restart = state.restart;
    // This is only a prospective kicker, not an exclusive owner. Any teammate
    // in range may take the corner without restarting its preparation.
    const player = getPlayer(playerId);
    if (!restart || !player || getTeamId(player) !== restart.teamId
      || !playerInKickRange(player)) return false;
    restart.kickArmedAtTick ??= state.tick;
    restart.takerId = playerId;
    return true;
  }

  function finishCorner(player) {
    const restart = state.restart;
    if (!restart || getTeamId(player) !== restart.teamId) return null;
    const room = getRoom(), stadium = room?.stadium;
    runAfterGameTick(() => {
      if (getRoom() !== room || room?.stadium !== stadium
        || (state.restart && state.restart !== restart)) return;
      clearDefenders();
      hideArea();
      restartPlayerInvMass?.end("corner");
    });
    const event = {
      type: "corner_taken",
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
      kind: "corner",
      tick: state.tick,
    };
    rememberEvent(event);
    onCornerTaken?.(event);
    return event;
  }

  function handleOperationReceived(type, operation) {
    if (!state.restart || OperationType.SendInput === undefined
      || type !== OperationType.SendInput) return true;
    const input = Number(operation?.input) || 0;
    if (!(input & settings.kickMask)) return true;
    armCornerKick(operation?.byId);
    return true;
  }

  function handlePlayerBallKick(playerId) {
    const player = getPlayer(playerId);
    if (!player) return null;
    if (state.restart) {
      // A held kick can fire without a fresh SendInput near the ball.
      // Validate the actual callback against the main ball, never stale input.
      if (!playerInKickRange(player)) return null;
      return finishCorner(player);
    }
    if (!activePhysics()) return null;
    state.lastTouch = {
      playerId: player.id,
      playerName: getPlayerDisplayName(player, getSession(player.id)),
      teamId: getTeamId(player),
      kind: "kick",
      tick: state.tick,
    };
    return state.lastTouch;
  }

  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    if (!activePhysics() || state.restart) return null;
    const playerId = discId1 === settings.ballDiscId && playerId1 == null
      ? playerId2
      : discId2 === settings.ballDiscId && playerId2 == null ? playerId1 : null;
    const player = getPlayer(playerId);
    if (!player || ![TEAM.RED, TEAM.BLUE].includes(getTeamId(player))) return null;
    state.lastTouch = {
      playerId: player.id,
      playerName: getPlayerDisplayName(player, getSession(player.id)),
      teamId: getTeamId(player),
      kind: "contact",
      tick: state.tick,
    };
    return state.lastTouch;
  }

  function handleExternalRestartTaken({ playerId, kind = 'restart', spot, lastTouch } = {}) {
    if (!activePhysics() || state.restart) return null;
    const player = getPlayer(playerId);
    const teamId = lastTouch?.teamId ?? getTeamId(player);
    if (![TEAM.RED, TEAM.BLUE].includes(teamId)) return null;
    state.lastTouch = {
      playerId: lastTouch?.playerId ?? playerId,
      playerName: lastTouch?.playerName ?? getPlayerDisplayName(player, getSession(playerId)),
      teamId, kind, tick: state.tick,
    };
    const current = sampleBall(), anchor = copyPosition(spot) ?? current;
    if (anchor) state.previousBall = { ...anchor, radius: current?.radius ?? 0 };
    return state.lastTouch;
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
      if (advanceRestartDeadline(restart, { settings, getRoom, getSession, warningKey: 'corner.timeWarning' })) {
        const event = { type: 'corner_expired', tick: state.tick, restartId: restart.id,
          teamId: restart.teamId, side: restart.side, vertical: restart.vertical,
          spot: { ...restart.spot }, reason: 'corner_timeout' };
        resetAll();
        rememberEvent(event);
        onCornerExpired?.(event);
        return event;
      }
      syncDefenders(state.restart);
      state.previousBall = current;
      return null;
    }
    const corner = detectCorner(state.previousBall, current);
    state.previousBall = current;
    if (!corner) return null;
    // Hucum takimi topu rakip kalenin son cizgisinden disari attiysa korner
    // verilmez. Ayni cikisi kale vurusu sistemi kendi son-dokunus kaydiyla alir.
    if (state.lastTouch?.teamId !== oppositeTeam(attackingTeam(corner.side))) return null;
    return awardCorner(corner);
  }

  function resetAll({ returnBallToField = false } = {}) {
    const restart = state.restart;
    if (restart && restart.stadium === getRoom()?.stadium) {
      if (returnBallToField) {
        const radius = sampleBall()?.radius ?? 0;
        setBall({
          x: restart.side === "left"
            ? settings.field.left + radius + 1
            : settings.field.right - radius - 1,
          y: restart.spot.y,
          xspeed: 0,
          yspeed: 0,
          xgravity: 0,
          ygravity: 0,
        });
      }
    }
    clearDefenders();
    hideArea();
    state.previousBall = null;
    state.lastTouch = null;
    state.restart = null;
    restartPlayerInvMass?.end("corner");
  }

  function handlePlayerLeave(playerOrId) {
    const playerId = typeof playerOrId === "object" ? playerOrId?.id : playerOrId;
    defenderPlayers.delete(playerId);
    if (state.restart?.takerId === playerId) {
      // Losing the prospective taker does not consume the awarded corner.
      state.restart.takerId = null;
      state.restart.kickArmedAtTick = null;
    }
    // Last touch is historical evidence, not a live player reference.
  }

  function handlePlayerTeamChange(playerId) {
    const original = defenderPlayers.get(playerId);
    defenderPlayers.delete(playerId);
    if (original) {
      const disc = getPlayerDisc(getPlayer(playerId));
      if (disc) {
        const group = (Number(disc.cGroup) || 0) & ~settings.exclusionArea.defenderFlag;
        getRoom()?.setPlayerDiscProperties?.(playerId, { cGroup: group });
      }
    }
    if (state.restart?.takerId === playerId) {
      state.restart.takerId = null;
      state.restart.kickArmedAtTick = null;
    }
  }

  return {
    TEAM,
    settings,
    state,
    awardCorner,
    replacePlayer(oldId, newId) {
      const player = getRoom()?.getPlayer?.(newId);
      const disc = player?.disc ?? getRoom()?.getPlayerDisc?.(newId);
      rebindPlayerMap(defenderPlayers, oldId, newId, player, disc);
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
  configureCornerStadium,
  createCornerSystem,
  getCornerDiscId,
};
