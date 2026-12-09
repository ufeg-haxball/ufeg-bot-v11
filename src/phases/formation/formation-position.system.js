const defaultConfig = require("../../../config/rules/formation-position.config");
const { t } = require('../../i18n');
const { getPlayerDisplayName } = require('../../room/players/player-display-name');
const { replaceMapKey } = require('../../room/players/player-transfer');

const TEAM = Object.freeze({ SPECTATORS: 0, RED: 1, BLUE: 2 });

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  return room?.getPlayerList?.() ?? [];
}

function getPlayer(room, playerId) {
  return room?.getPlayer?.(playerId)
    ?? getPlayers(room).find((player) => player.id === playerId)
    ?? null;
}

function getPlayerDisc(room, player) {
  return player?.disc ?? room?.getPlayerDisc?.(player?.id) ?? null;
}

function getPosition(disc) {
  const position = disc?.pos ?? disc?.position;
  if (!position) return null;
  const x = Number(position.x);
  const y = Number(position.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function getRadius(disc) {
  const radius = Number(disc?.radius);
  return Number.isFinite(radius) ? Math.max(0, radius) : 0;
}

function samePosition(first, second, tolerance = 0.01) {
  return Boolean(first && second)
    && Math.abs(first.x - second.x) <= tolerance
    && Math.abs(first.y - second.y) <= tolerance;
}

function createFormationPositionSystem({
  getRoom,
  getCurrentMapType,
  isCaptain = () => false,
  onComplete = () => {},
  onPositionSelected = () => {},
  onPositionReleased = () => {},
  getLanguage = () => 'tr',
  getPlayerName = player => getPlayerDisplayName(player),
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  runAfterGameTick = queueMicrotask,
  config: overrides = {},
} = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");
  if (typeof getCurrentMapType !== "function") {
    throw new TypeError("getCurrentMapType gereklidir.");
  }

  const config = {
    ...defaultConfig,
    ...overrides,
    hiddenOrigin: { ...defaultConfig.hiddenOrigin, ...overrides.hiddenOrigin },
    formations: { ...defaultConfig.formations, ...overrides.formations },
  };
  const state = {
    active: false,
    selectionOpen: false,
    stadium: null,
    expectedTeams: new Map(),
    assignments: new Map(),
    teamFormations: new Map([
      [TEAM.RED, config.defaultFormation],
      [TEAM.BLUE, config.defaultFormation],
    ]),
    markerPools: new Map(),
    playerStates: new Map(),
    completionNotified: false,
    timed: true,
  };
  const deadlines = new Map();
  function clearDeadline(id) {
    const record = deadlines.get(id);
    if (!record) return;
    cancelTimeout(record.warning); cancelTimeout(record.expiry);
    deadlines.delete(id);
  }
  function syncDeadlines() {
    if (!state.timed) {
      for (const id of [...deadlines.keys()]) clearDeadline(id);
      return;
    }
    for (const [id, record] of [...deadlines]) {
      if (!state.expectedTeams.has(id) || state.assignments.has(id)
        || state.expectedTeams.get(id) !== record.teamId
        || getPlayer(getRoom(), id) !== record.player) clearDeadline(id);
    }
    for (const [id, teamId] of state.expectedTeams) {
      if (state.assignments.has(id) || deadlines.has(id)) continue;
      const record = { warning: null, expiry: null, teamId, player: getPlayer(getRoom(), id) };
      deadlines.set(id, record);
      const valid = () => state.active && deadlines.get(id) === record
        && state.expectedTeams.get(id) === teamId && !state.assignments.has(id)
        && getPlayer(getRoom(), id) === record.player;
      const seconds = Math.max(0, Math.min(config.selectionSeconds, config.selectionWarningSeconds));
      record.warning = scheduleTimeout(() => {
        if (!valid()) return;
        getRoom()?.sendAnnouncement?.(t(getLanguage(id), 'formation.positionWarning',
          { name: getPlayerName(record.player), seconds }), id, 0xffcc55, 'bold', 1);
      }, (config.selectionSeconds - seconds) * 1000);
      record.expiry = scheduleTimeout(() => {
        if (!valid()) return;
        clearDeadline(id);
        getRoom()?.kickPlayer?.(id, getLanguage(id) === 'en'
          ? 'You did not choose a position in time.' : 'Süresi içinde mevki seçmedin.', false);
      }, config.selectionSeconds * 1000);
      record.warning?.unref?.(); record.expiry?.unref?.();
    }
  }

  function currentFormation(teamId) {
    const formationId = state.teamFormations.get(teamId) ?? config.defaultFormation;
    return config.formations[formationId] ?? null;
  }

  function slotsFor(teamId) {
    return currentFormation(teamId)?.teams?.[teamId] ?? [];
  }

  function getMarkerDiscs() {
    return state.stadium?.discs ?? [];
  }

  function writeDisc(discId, properties) {
    const room = getRoom();
    if (!state.active || room?.stadium !== state.stadium) return false;
    room.setDiscProperties?.(discId, properties);
    return true;
  }

  function markerHiddenPosition(discId) {
    return {
      x: config.hiddenOrigin.x + discId * config.hiddenSpacing,
      y: config.hiddenOrigin.y,
    };
  }

  function placeMarker(marker, position) {
    if (!marker) return;
    writeDisc(marker.outerDiscId, { x: position.x, y: position.y, xspeed: 0, yspeed: 0 });
    writeDisc(marker.innerDiscId, { x: position.x, y: position.y, xspeed: 0, yspeed: 0 });
    marker.position = { ...position };
    marker.hidden = false;
  }

  function hideMarker(marker) {
    if (!marker || marker.hidden) return;
    for (const discId of [marker.outerDiscId, marker.innerDiscId]) {
      const hidden = markerHiddenPosition(discId);
      writeDisc(discId, { x: hidden.x, y: hidden.y, xspeed: 0, yspeed: 0 });
    }
    marker.hidden = true;
  }

  function findDiscAt(position, predicate, excluded = new Set()) {
    const discs = getMarkerDiscs();
    let largestDiscId = null;
    for (let discId = 0; discId < discs.length; discId += 1) {
      if (excluded.has(discId)) continue;
      const disc = discs[discId];
      if (
        samePosition(getPosition(disc), position, config.positionTolerance)
        && predicate(disc)
        && (largestDiscId == null || getRadius(disc) > getRadius(discs[largestDiscId]))
      ) largestDiscId = discId;
    }
    return largestDiscId;
  }

  function discoverMarkerPools() {
    const formation = config.formations[config.defaultFormation];
    if (!formation) throw new Error(`Dizilis bulunamadi: ${config.defaultFormation}`);
    const used = new Set();
    const pools = new Map();

    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const markers = [];
      for (const slot of formation.teams[teamId] ?? []) {
        // Identify the concentric pair by size, independently of map collision masks or disc order.
        const outerDiscId = findDiscAt(
          slot.position,
          (disc) => getRadius(disc) > 0,
          used,
        );
        if (outerDiscId == null) {
          throw new Error(`${formation.id} ${teamId}/${slot.key} dis dairesi bulunamadi.`);
        }
        used.add(outerDiscId);
        const outerRadius = getRadius(getMarkerDiscs()[outerDiscId]);
        const innerDiscId = findDiscAt(
          slot.position,
          (disc) => getRadius(disc) > 0 && getRadius(disc) < outerRadius,
          used,
        );
        if (innerDiscId == null) {
          throw new Error(`${formation.id} ${teamId}/${slot.key} ic dairesi bulunamadi.`);
        }
        used.add(innerDiscId);
        markers.push({
          outerDiscId,
          innerDiscId,
          outerRadius,
          position: { ...slot.position },
          hidden: false,
        });
      }
      pools.set(teamId, markers);
    }
    state.markerPools = pools;
  }

  function getPlayerState(player) {
    const room = getRoom();
    const disc = getPlayerDisc(room, player);
    if (!disc) return null;
    let playerState = state.playerStates.get(player.id);
    if (!playerState || playerState.player !== player || playerState.disc !== disc) {
      playerState = {
        player,
        disc,
        stadium: state.stadium,
        input: Number(player.input) & 31,
        originalCGroup: Number(disc.cGroup) || 0,
        originalInvMass: Number.isFinite(Number(disc.invMass)) ? Number(disc.invMass) : 0.5,
        originalDamping: Number.isFinite(Number(disc.damping)) ? Number(disc.damping) : 0.96,
        originalPosition: getPosition(disc),
        c1Removed: false,
        exitingSlot: null,
      };
      state.playerStates.set(player.id, playerState);
    }
    return playerState;
  }

  function playerStateIsCurrent(playerState) {
    const room = getRoom();
    return Boolean(
      playerState
      && room?.stadium === playerState.stadium
      && getPlayer(room, playerState.player.id) === playerState.player
      && getPlayerDisc(room, playerState.player) === playerState.disc
    );
  }

  function setPlayerProperties(playerId, properties) {
    getRoom()?.setPlayerDiscProperties?.(playerId, properties);
  }

  function removeC1(playerState) {
    if (!playerStateIsCurrent(playerState) || playerState.c1Removed) return;
    setPlayerProperties(playerState.player.id, {
      cGroup: playerState.originalCGroup & ~config.c1Flag,
    });
    playerState.c1Removed = true;
  }

  function restoreC1(playerState) {
    if (!playerStateIsCurrent(playerState) || !playerState.c1Removed) return;
    setPlayerProperties(playerState.player.id, { cGroup: playerState.originalCGroup });
    playerState.c1Removed = false;
  }

  function markerFor(teamId, slotKey) {
    const slots = slotsFor(teamId);
    const index = slots.findIndex((slot) => slot.key === slotKey);
    return index < 0 ? null : state.markerPools.get(teamId)?.[index] ?? null;
  }

  function assignmentAt(teamId, slotKey) {
    for (const assignment of state.assignments.values()) {
      if (assignment.teamId === teamId && assignment.slotKey === slotKey) return assignment;
    }
    return null;
  }

  function assignmentSnapshot(assignment) {
    if (!assignment) return null;
    return {
      playerId: assignment.playerId,
      teamId: assignment.teamId,
      formationId: assignment.formationId,
      slotKey: assignment.slotKey,
      role: assignment.role,
      position: { ...assignment.position },
    };
  }

  function getSnapshot() {
    return {
      active: state.active,
      selectionOpen: state.selectionOpen,
      teamFormations: Object.fromEntries(state.teamFormations),
      expectedTeams: Object.fromEntries(state.expectedTeams),
      assignments: [...state.assignments.values()].map(assignmentSnapshot),
    };
  }

  function checkComplete() {
    if (!state.selectionOpen || state.completionNotified || state.expectedTeams.size === 0) {
      return false;
    }
    for (const [playerId, teamId] of state.expectedTeams) {
      if (state.assignments.get(playerId)?.teamId !== teamId) return false;
    }
    state.completionNotified = true;
    onComplete(getSnapshot());
    return true;
  }

  function clearSelectedDirections(playerId, assignment) {
    const playerState = state.playerStates.get(playerId);
    if (playerState) playerState.input &= config.kickMask;
    const selectionRoom = getRoom(), selectionStadium = state.stadium;
    runAfterGameTick(() => {
      if (!state.active || getRoom() !== selectionRoom || state.stadium !== selectionStadium
        || state.assignments.get(playerId) !== assignment) return;
      const selected = getPlayer(selectionRoom, playerId);
      if (selected && (Number(selected.input) & 15)) {
        selectionRoom?.fakeSendPlayerInput?.(Number(selected.input) & config.kickMask, playerId);
      }
      // Selection can occur inside physics while a previous direction is
      // still held. Clear that one frame's residual motion once, after its
      // input release, rather than repeatedly anchoring subsequent frames.
      const disc = selected && getPlayerDisc(selectionRoom, selected);
      if (disc && (disc.speed?.x || disc.speed?.y
        || !samePosition(getPosition(disc), assignment.position, config.positionTolerance))) {
        setPlayerProperties(playerId, { ...assignment.position, xspeed: 0, yspeed: 0 });
      }
    });
  }

  function selectPosition(playerId, slotKey) {
    if (!state.active || !state.selectionOpen || state.assignments.has(playerId)) return false;
    const room = getRoom();
    const player = getPlayer(room, playerId);
    const teamId = state.expectedTeams.get(playerId);
    if (!player || (teamId !== TEAM.RED && teamId !== TEAM.BLUE)) return false;
    if (getTeamId(player) !== teamId || assignmentAt(teamId, slotKey)) return false;
    const slot = slotsFor(teamId).find((candidate) => candidate.key === slotKey);
    const marker = markerFor(teamId, slotKey);
    if (!slot || !marker) return false;
    const playerState = getPlayerState(player);
    if (!playerState) return false;

    restoreC1(playerState);
    hideMarker(marker);
    const assignment = {
      playerId,
      teamId,
      formationId: currentFormation(teamId).id,
      slotKey: slot.key,
      role: slot.role,
      position: { ...slot.position },
      originalInvMass: playerState.originalInvMass,
      originalDamping: playerState.originalDamping,
      originalCGroup: playerState.originalCGroup,
    };
    state.assignments.set(playerId, assignment);
    clearSelectedDirections(playerId, assignment);
    clearDeadline(playerId);
    setPlayerProperties(playerId, {
      x: slot.position.x,
      y: slot.position.y,
      xspeed: 0,
      yspeed: 0,
      invMass: config.lockedInvMass,
      damping: 0,
      cGroup: playerState.originalCGroup,
    });
    onPositionSelected(assignmentSnapshot(assignment));
    checkComplete();
    return true;
  }

  function intersectsMarker(playerDisc, marker) {
    const playerPosition = getPosition(playerDisc);
    if (!playerPosition || !marker || marker.hidden) return false;
    const maximumDistance = getRadius(playerDisc) + marker.outerRadius
      + config.intersectionTolerance;
    return Math.hypot(
      playerPosition.x - marker.position.x,
      playerPosition.y - marker.position.y,
    ) <= maximumDistance;
  }

  function findIntersectingSlot(player, teamId) {
    const disc = getPlayerDisc(getRoom(), player);
    if (!disc) return null;
    let best = null;
    for (const slot of slotsFor(teamId)) {
      if (assignmentAt(teamId, slot.key)) continue;
      const marker = markerFor(teamId, slot.key);
      if (!intersectsMarker(disc, marker)) continue;
      const position = getPosition(disc);
      const distance = Math.hypot(
        position.x - marker.position.x,
        position.y - marker.position.y,
      );
      if (!best || distance < best.distance) best = { slot, distance };
    }
    return best?.slot ?? null;
  }

  function layoutTeam(teamId) {
    const slots = slotsFor(teamId);
    const markers = state.markerPools.get(teamId) ?? [];
    for (let index = 0; index < markers.length; index += 1) {
      const slot = slots[index];
      if (!slot) {
        hideMarker(markers[index]);
      } else if (assignmentAt(teamId, slot.key)) {
        markers[index].position = { ...slot.position };
        hideMarker(markers[index]);
      } else {
        placeMarker(markers[index], slot.position);
      }
    }
  }

  function releasePlayer(playerId, { keepExpected = true } = {}) {
    const assignment = state.assignments.get(playerId);
    const playerState = state.playerStates.get(playerId);
    if (!assignment) {
      restoreC1(playerState);
      if (!keepExpected) state.expectedTeams.delete(playerId);
      return false;
    }
    state.assignments.delete(playerId);
    const marker = markerFor(assignment.teamId, assignment.slotKey);
    if (marker) placeMarker(marker, assignment.position);
    if (playerStateIsCurrent(playerState)) {
      setPlayerProperties(playerId, {
        xspeed: 0,
        yspeed: 0,
        invMass: assignment.originalInvMass,
        damping: assignment.originalDamping,
        cGroup: assignment.originalCGroup & ~config.c1Flag,
      });
      playerState.c1Removed = true;
      playerState.exitingSlot = {
        position: { ...assignment.position },
        radius: marker?.outerRadius ?? 15,
      };
    }
    if (!keepExpected) state.expectedTeams.delete(playerId);
    state.completionNotified = false;
    onPositionReleased(assignmentSnapshot(assignment));
    return true;
  }

  function changePosition(playerId) {
    if (!state.active || !state.selectionOpen || getCurrentMapType() !== "formation") return false;
    const playerState = state.playerStates.get(playerId);
    if (!state.assignments.has(playerId) || !playerStateIsCurrent(playerState)
      || !playerState.originalPosition) return false;
    if (!releasePlayer(playerId)) return false;
    setPlayerProperties(playerId, {
      x: playerState.originalPosition.x, y: playerState.originalPosition.y,
      xspeed: 0, yspeed: 0,
    });
    playerState.exitingSlot = null;
    if (!(playerState.input & config.kickMask)) restoreC1(playerState);
    syncDeadlines();
    return true;
  }

  function captureSelectionOrigins() {
    for (const [id, teamId] of state.expectedTeams) {
      const player = getPlayer(getRoom(), id);
      if (player && getTeamId(player) === teamId) getPlayerState(player);
    }
  }

  function resetSelections() {
    for (const playerId of [...state.assignments.keys()]) {
      releasePlayer(playerId, { keepExpected: true });
    }
    state.assignments.clear();
    state.completionNotified = false;
  }

  function setTeamFormation(teamId, formationId, requestedById = null) {
    if (!state.active || !state.selectionOpen) return false;
    if (teamId !== TEAM.RED && teamId !== TEAM.BLUE) return false;
    if (!config.formations[formationId]) return false;
    if (requestedById != null && !isCaptain(requestedById, teamId)) return false;
    for (const [playerId, assignment] of [...state.assignments]) {
      if (assignment.teamId === teamId) releasePlayer(playerId, { keepExpected: true });
    }
    state.teamFormations.set(teamId, formationId);
    layoutTeam(teamId);
    state.completionNotified = false;
    return true;
  }

  function startSelection(expectedTeams, { timed = true, initialAssignments = [] } = {}) {
    if (!config.enabled || getCurrentMapType() !== "formation") return false;
    const room = getRoom();
    if (!room?.stadium || typeof room.setDiscProperties !== "function") return false;
    resetAll();
    state.active = true;
    state.timed = timed;
    state.selectionOpen = true;
    state.stadium = room.stadium;
    state.expectedTeams = new Map(
      [...(expectedTeams ?? [])]
        .filter(([, teamId]) => teamId === TEAM.RED || teamId === TEAM.BLUE),
    );
    state.teamFormations.set(TEAM.RED, config.defaultFormation);
    state.teamFormations.set(TEAM.BLUE, config.defaultFormation);
    discoverMarkerPools();
    layoutTeam(TEAM.RED);
    layoutTeam(TEAM.BLUE);
    captureSelectionOrigins();
    for (const initial of initialAssignments ?? []) {
      const playerId = initial?.playerId;
      const teamId = state.expectedTeams.get(playerId);
      if (teamId !== initial?.teamId || assignmentAt(teamId, initial?.slotKey)) continue;
      const slot = slotsFor(teamId).find(candidate => candidate.key === initial.slotKey);
      const marker = markerFor(teamId, initial.slotKey);
      const player = getPlayer(room, playerId);
      const playerState = player && getTeamId(player) === teamId ? getPlayerState(player) : null;
      if (!slot || !marker || !playerState) continue;
      hideMarker(marker);
      const assignment = {
        playerId,
        teamId,
        formationId: currentFormation(teamId).id,
        slotKey: slot.key,
        role: slot.role,
        position: { ...slot.position },
        originalInvMass: playerState.originalInvMass,
        originalDamping: playerState.originalDamping,
        originalCGroup: playerState.originalCGroup,
      };
      state.assignments.set(playerId, assignment);
      clearSelectedDirections(playerId, assignment);
      setPlayerProperties(playerId, {
        x: slot.position.x,
        y: slot.position.y,
        xspeed: 0,
        yspeed: 0,
        invMass: config.lockedInvMass,
        damping: 0,
        cGroup: playerState.originalCGroup,
      });
    }
    syncDeadlines();
    checkComplete();
    return true;
  }

  function syncExpectedTeams(expectedTeams) {
    if (!state.active || !state.selectionOpen) return false;
    const next = new Map(
      [...(expectedTeams ?? [])]
        .filter(([, teamId]) => teamId === TEAM.RED || teamId === TEAM.BLUE),
    );
    for (const [playerId, assignment] of [...state.assignments]) {
      if (next.get(playerId) !== assignment.teamId) {
        releasePlayer(playerId, { keepExpected: false });
      }
    }
    state.expectedTeams = next;
    captureSelectionOrigins();
    syncDeadlines();
    state.completionNotified = false;
    checkComplete();
    return true;
  }

  function handleInput(playerId, input) {
    if (!state.active || !state.selectionOpen) return;
    const player = getPlayer(getRoom(), playerId);
    if (!player) return;
    const playerState = getPlayerState(player);
    if (!playerState) return;
    playerState.input = Number(input) & 31;
    if (state.assignments.has(playerId)) return;
    if ((playerState.input & config.kickMask) !== 0) removeC1(playerState);
    else if (!playerState.exitingSlot) restoreC1(playerState);
  }

  function handleOperationReceived(type, operation, OperationType = {}) {
    if (OperationType.SendInput === undefined || type !== OperationType.SendInput) return true;
    const playerId = operation?.byId;
    if (!Number.isInteger(playerId)) return true;
    if (state.active && state.assignments.has(playerId)) {
      operation.input = Number(operation.input) & config.kickMask;
    }
    handleInput(playerId, operation.input);
    return true;
  }

  function handlePlayerInputChange(playerId, input) {
    handleInput(playerId, input);
  }

  function handleGameTick() {
    if (!state.active) return;
    if (getCurrentMapType() !== "formation" || getRoom()?.stadium !== state.stadium) {
      resetAll();
      return;
    }
    for (const [playerId, teamId] of state.expectedTeams) {
      const player = getPlayer(getRoom(), playerId);
      if (!player || getTeamId(player) !== teamId) continue;
      const playerState = getPlayerState(player);
      if (!playerState) continue;
      if (state.assignments.has(playerId)) {
        const assignment = state.assignments.get(playerId);
        const position = getPosition(playerState.disc);
        // Like a free-kick wall: input removes directions, the tiny inverse
        // mass resists pushes, and stationary players emit no physics writes.
        // Compare float32 values to avoid resending 1e-8 every native frame.
        const dx = position ? position.x - assignment.position.x : 0;
        const dy = position ? position.y - assignment.position.y : 0;
        const moved = position && dx * dx + dy * dy > config.lockedPositionTolerance ** 2;
        const massChanged = Math.fround(playerState.disc.invMass) !== Math.fround(config.lockedInvMass);
        // Native player physics reapplies stadium damping every step.
        if (moved || massChanged) {
          const properties = moved ? {
            x: assignment.position.x,
            y: assignment.position.y,
            xspeed: 0,
            yspeed: 0,
          } : {};
          if (massChanged) properties.invMass = config.lockedInvMass;
          setPlayerProperties(playerId, properties);
        }
        continue;
      }
      if (playerState.exitingSlot) {
        if (!intersectsMarker(playerState.disc, {
          position: playerState.exitingSlot.position,
          outerRadius: playerState.exitingSlot.radius,
          hidden: false,
        })) {
          playerState.exitingSlot = null;
          if (!(playerState.input & config.kickMask)) restoreC1(playerState);
        }
        continue;
      }
      if (!(playerState.input & config.kickMask)) continue;
      const slot = findIntersectingSlot(player, teamId);
      if (slot) selectPosition(playerId, slot.key);
    }
  }

  function handlePlayerTeamChange(playerId, teamId) {
    if (!state.active) return;
    const expectedTeam = state.expectedTeams.get(playerId);
    const actualTeam = getTeamId(getPlayer(getRoom(), playerId)) ?? teamId;
    if (expectedTeam !== actualTeam) {
      releasePlayer(playerId, { keepExpected: true });
      state.playerStates.delete(playerId);
    }
  }

  function handlePlayerLeave(player) {
    clearDeadline(player?.id);
    if (!state.active) return;
    releasePlayer(player?.id, { keepExpected: false });
    state.playerStates.delete(player?.id);
  }

  function replacePlayer(oldId, newId) {
    if (!state.active) return;
    clearDeadline(oldId);
    replaceMapKey(state.expectedTeams, oldId, newId);
    const previous = state.playerStates.get(oldId);
    state.playerStates.delete(oldId);
    const player = getPlayer(getRoom(), newId);
    const current = player && getPlayerState(player);
    if (previous && current) {
      current.originalCGroup = previous.originalCGroup;
      current.originalInvMass = previous.originalInvMass;
      current.originalDamping = previous.originalDamping;
      current.originalPosition = previous.originalPosition;
      current.exitingSlot = previous.exitingSlot;
    }
    replaceMapKey(state.assignments, oldId, newId);
    const assignment = state.assignments.get(newId);
    if (assignment) {
      assignment.playerId = newId;
      // Re-enter formation as an unselected player. This also reopens the
      // marker and cancels the match-start countdown through onPositionReleased.
      changePosition(newId);
    } else if (current) {
      current.exitingSlot = null;
      current.c1Removed = false;
      setPlayerProperties(newId, { ...current.originalPosition,
        xspeed: 0, yspeed: 0, invMass: current.originalInvMass,
        damping: current.originalDamping, cGroup: current.originalCGroup });
    }
    syncDeadlines();
  }

  function resetAll() {
    for (const id of [...deadlines.keys()]) clearDeadline(id);
    if (state.active) {
      for (const assignment of state.assignments.values()) {
        const playerState = state.playerStates.get(assignment.playerId);
        if (playerStateIsCurrent(playerState)) {
          setPlayerProperties(assignment.playerId, {
            invMass: assignment.originalInvMass,
            damping: assignment.originalDamping,
            cGroup: assignment.originalCGroup,
          });
        }
      }
      for (const playerState of state.playerStates.values()) restoreC1(playerState);
    }
    state.active = false;
    state.selectionOpen = false;
    state.stadium = null;
    state.expectedTeams.clear();
    state.assignments.clear();
    state.markerPools.clear();
    state.playerStates.clear();
    state.completionNotified = false;
  }

  return {
    TEAM,
    config,
    state,
    checkComplete,
    changePosition,
    getSnapshot,
    handleGameTick,
    handleOperationReceived,
    handlePlayerInputChange,
    handlePlayerLeave,
    replacePlayer,
    handlePlayerTeamChange,
    releasePlayer,
    resetAll,
    selectPosition,
    getSelectionTarget(playerId, slotKey) {
      if (!state.active || !state.selectionOpen || state.assignments.has(playerId)) return null;
      const teamId = state.expectedTeams.get(playerId);
      if (![TEAM.RED, TEAM.BLUE].includes(teamId) || assignmentAt(teamId, slotKey)) return null;
      const marker = markerFor(teamId, slotKey);
      if (!marker || marker.hidden) return null;
      return { position: { ...marker.position }, radius: marker.outerRadius,
        tolerance: config.intersectionTolerance };
    },
    setTeamFormation,
    startSelection,
    syncExpectedTeams,
  };
}

module.exports = {
  TEAM,
  createFormationPositionSystem,
};
