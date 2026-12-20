const defaultConfig = require("../../../config/rules/match-flow.config");
const { normalizeLanguage, t } = require("../../i18n");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');
const { replaceMapKey, replaceSetValue, replacePlayerReferences } = require('../../room/players/player-transfer');
const { getKickoffPosition } = require('../../football/players/formation-layout');
const { getJerseyNumber } = require('../../football/players/jersey-numbers');
const { getLittleMatchSlots } = require('../../../config/formations/little-match');
const { getPositionLabel } = require('../../football/players/position-label');
const { isPremiumAuth: configuredPremiumAuth } = require('../../../config/room/premium.config');

const PHASE = Object.freeze({
  WARMUP: "warmup",
  LITTLE_MATCH: "little_match",
  FORMATION: "formation",
  MATCH: "match",
  SHOOTOUT: "shootout",
});

const TEAM = Object.freeze({
  SPECTATORS: 0,
  RED: 1,
  BLUE: 2,
});

const SUBSTITUTION_ROLE_PRIORITY = Object.freeze({
  goalkeeper: 0, defender: 1, midfielder: 3, forward: 4,
});

const COLOR = Object.freeze({
  INFO: 0x55aaff,
  SUCCESS: 0x2ecc71,
  WARNING: 0xf1c40f,
  RED: 0xe74c3c,
  BLUE: 0x3498db,
});

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  if (typeof room?.getPlayerList === "function") return room.getPlayerList();
  return [];
}

function getExperience(session) {
  const wins = Math.max(0, Number(session?.stats?.wins) || 0);
  const losses = Math.max(0, Number(session?.stats?.losses) || 0);
  const rankPoints = Math.max(0, Number(session?.stats?.rankPoints) || 0);
  return { matches: wins + losses, rankPoints };
}

function createMatchFlowSystem({
  getRoom,
  sessions,
  loadStadium,
  onPhaseChange,
  OperationType,
  config = defaultConfig,
  random = Math.random,
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  runAfterGameTick = queueMicrotask,
  now = Date.now,
  onDraftComplete = null,
  onDraftRosterChanged = () => {},
  onPostMatchFormation = null,
  onPositioningCancelled = () => {},
  onMatchPlayerSelected = () => {},
  onMatchRosterChanged = () => {},
  onMatchPositionChanged = () => {},
  isPremiumAuth = configuredPremiumAuth,
  isPositionChangeAllowed = () => true,
  onMatchForfeit = () => {},
  getFormationSlots = () => [],
  streakRecordStore = null,
  isPlayerExcluded = () => false,
  isTeamChangeLocked = () => false,
} = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");
  if (!sessions || typeof sessions.get !== "function") {
    throw new TypeError("Oyuncu session deposu gereklidir.");
  }
  if (typeof loadStadium !== "function") {
    throw new TypeError("loadStadium gereklidir.");
  }
  if (!OperationType) throw new TypeError("OperationType gereklidir.");

  const resolvedConfig = { ...defaultConfig, ...config };
  let kickoffPlacementRevision = 0;
  let littleBalanceRevision = 0;
  const state = {
    enabled: true,
    phase: PHASE.WARMUP,
    gameRunning: false,
    captainStage: "idle",
    captainCandidates: new Set(),
    captainTimer: null,
    draftAccessTimer: null,
    draftExclusiveUntil: null,
    draftTeamAccess: false,
    captains: { [TEAM.RED]: null, [TEAM.BLUE]: null },
    matchCaptainElections: new Map(),
    pausedRecruitment: null,
    assignments: new Map(),
    lockedMatchTeams: new Map(),
    pickTeam: TEAM.RED,
    targetTeamSize: 0,
    lineup: null,
    matchTeamSize: 0,
    matchTeamSizes: new Map(),
    vacantSlots: [],
    formationLineup: null,
    matchStartTimer: null,
    formationClosing: null,
    winStreak: { teamId: null, count: 0 },
    streakRecord: null,
    transitioning: false,
    transitionTimer: null,
    preservedWinningTeamId: null,
  };
  let resultRecorded = false;
  let draftAccessGeneration = 0;
  let balancingLittleMatch = false;
  let matchPaused = false;
  let draftPickWindow = null;
  let pausedRecruitmentRevision = 0;
  let announcedFormation = null;
  let littleFormationPopulation = null;
  const premiumPositionChanges = new Set();
  const internalTeamChanges = new Set();

  function cancelTransition() {
    if (state.transitionTimer != null) cancelTimeout(state.transitionTimer);
    state.transitionTimer = null;
    state.transitioning = false;
  }
  function transition(action, immediate, delay = resolvedConfig.mapTransitionMs) {
    if (!state.enabled) return true;
    if (immediate || !delay) return false;
    if (state.transitioning) return true;
    state.transitioning = true;
    const timer = scheduleTimeout(() => {
      if (state.transitionTimer !== timer) return;
      state.transitionTimer = null;
      state.transitioning = false;
      action();
    }, delay);
    state.transitionTimer = timer;
    timer?.unref?.();
    return true;
  }

  function cancelMatchStart() {
    if (state.matchStartTimer != null) cancelTimeout(state.matchStartTimer);
    state.matchStartTimer = null;
    const closing = state.formationClosing;
    if (closing && getRoom() === closing.room && closing.room.stadium === closing.stadium) {
      moveFormationClosing(0);
    }
    state.formationClosing = null;
  }

  function moveFormationClosing(progress) {
    const closing = state.formationClosing;
    if (!closing || getRoom() !== closing.room || closing.room.stadium !== closing.stadium) return;
    for (const disc of closing.discs) {
      closing.room.setDiscProperties(disc.id, {
        y: disc.y - Math.sign(disc.y) * 300 * progress,
        xspeed: 0, yspeed: 0,
      });
    }
  }

  function beginFormationClosing(durationMs) {
    const room = getRoom();
    if (typeof room?.setDiscProperties !== 'function') return;
    const discs = (room.stadium?.discs ?? []).flatMap((disc, id) => {
      const y = disc?.pos?.y ?? disc?.position?.y;
      return disc?.radius === 1000000 && Math.abs(Math.abs(y) - 1000300) < 0.01
        ? [{ id, y }] : [];
    });
    if (discs.length !== 2 || !discs.some(disc => disc.y < 0) || !discs.some(disc => disc.y > 0)) return;
    state.formationClosing = { room, stadium: room.stadium, discs, startedAt: now(), durationMs };
  }

  function syncDraftRoster() {
    announcedFormation = null;
    state.formationLineup = null;
    cancelMatchStart();
    onDraftRosterChanged({ assignments: new Map(state.assignments) });
  }

  function clearDraftAccess() {
    clearDraftPickTimer();
    draftAccessGeneration++;
    if (state.draftAccessTimer != null) cancelTimeout(state.draftAccessTimer);
    state.draftAccessTimer = null;
    state.draftExclusiveUntil = null;
    state.draftTeamAccess = false;
  }

  function refreshDraftAccess() {
    if (state.phase !== PHASE.FORMATION || state.captainStage !== "draft"
      || state.draftExclusiveUntil == null
      || state.draftTeamAccess || now() < state.draftExclusiveUntil) return;
    state.draftTeamAccess = true;
    announceLocalized('flow.draft.teamAccess', {}, COLOR.WARNING, 1);
  }

  function startDraftAccessTimer() {
    clearDraftAccess();
    const delay = Math.max(0, Number(resolvedConfig.captainExclusiveSeconds) || 0) * 1000;
    state.draftExclusiveUntil = now() + delay;
    const generation = draftAccessGeneration;
    state.draftAccessTimer = scheduleTimeout(() => {
      if (generation !== draftAccessGeneration) return;
      state.draftAccessTimer = null;
      refreshDraftAccess();
      if (state.phase === PHASE.FORMATION && state.captainStage === 'draft') promptCaptain();
    }, delay);
    state.draftAccessTimer?.unref?.();
  }

  function getEligiblePlayers() {
    return getPlayers(getRoom())
      .filter((player) => {
        const session = sessions.get(player.id);
        return Boolean(session?.login && !session.afk);
      })
      .sort((first, second) => first.id - second.id);
  }

  function targetTeamSize() {
    const preserved = state.preservedWinningTeamId;
    const count = getEligiblePlayers().length;
    return Math.min(resolvedConfig.maxPlayersPerTeam, preserved
      ? Math.max(getTeamCount(TEAM.RED), getTeamCount(TEAM.BLUE))
      : (count === minimumFormationPlayerCount() && count % 2 ? Math.ceil(count / 2) : Math.floor(count / 2)));
  }

  function getPlayer(playerId) {
    const room = getRoom();
    return room?.getPlayer?.(playerId)
      ?? getPlayers(room).find((player) => player.id === playerId)
      ?? null;
  }

  function announce(message, playerId = null, color = COLOR.INFO, sound = 1, style = 'bold') {
    // Callers already localize their recipient's key or panel. Never translate
    // visible prose again or use that formatted prose as a dictionary key.
    getRoom()?.sendAnnouncement?.(message, playerId, color, style, sound);
  }

  function announceLocalized(key, params = {}, color = COLOR.INFO, sound = 1) {
    for (const player of getPlayers(getRoom())) {
      const language = normalizeLanguage(sessions.get(player.id)?.language);
      announce(t(language, key, params), player.id, color, sound);
    }
  }

  function announceToPlayer(playerId, key, params = {}, color = COLOR.INFO, sound = 1, style = 'bold') {
    const language = normalizeLanguage(sessions.get(playerId)?.language);
    announce(t(language, key, params), playerId, color, sound, style);
  }

  function setPlayerTeam(playerId, teamId) {
    const player = getPlayer(playerId);
    if (player && getTeamId(player) !== teamId) {
      internalTeamChanges.add(playerId);
      try { getRoom()?.setPlayerTeam?.(playerId, teamId); }
      finally { internalTeamChanges.delete(playerId); }
    }
  }

  function stopCurrentGame() {
    // A finished match can keep its native simulation alive until map change.
    if (!state.gameRunning && !getRoom()?.gameState) return;
    getRoom()?.stopGame?.();
    state.gameRunning = false;
  }

  function startGame() {
    resultRecorded = false;
    getRoom()?.startGame?.();
    state.gameRunning = true;
  }

  function cancelCaptainTimer() {
    if (state.captainTimer == null) return;
    cancelTimeout(state.captainTimer);
    state.captainTimer = null;
  }

  function resetDraft({ keepMatchTeams = false } = {}) {
    littleFormationPopulation = null;
    clearPausedRecruitment();
    clearMatchCaptainElections();
    state.preservedWinningTeamId = null;
    cancelMatchStart();
    state.formationLineup = null;
    onPositioningCancelled();
    cancelCaptainTimer();
    clearDraftAccess();
    state.captainStage = "idle";
    state.captainCandidates.clear();
    if (!keepMatchTeams) {
      premiumPositionChanges.clear();
      state.captains[TEAM.RED] = null;
      state.captains[TEAM.BLUE] = null;
    }
    state.assignments.clear();
    state.pickTeam = TEAM.RED;
    state.targetTeamSize = 0;
    if (!keepMatchTeams) {
      state.lineup = null;
      state.lockedMatchTeams.clear();
      state.matchTeamSize = 0;
      state.matchTeamSizes.clear();
      state.vacantSlots = [];
    }
  }

  function shuffle(players) {
    const result = [...players];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const target = Math.floor(random() * (index + 1));
      [result[index], result[target]] = [result[target], result[index]];
    }
    return result;
  }

  function distributeLittleMatchTeams({ randomized = false } = {}) {
    const players = getEligiblePlayers().filter(p => state.phase !== PHASE.LITTLE_MATCH || !isPlayerExcluded(p.id));
    const ordered = randomized ? shuffle(players) : players;

    ordered.forEach((player, index) => {
      setPlayerTeam(player.id, index >= 14 ? TEAM.SPECTATORS : index % 2 === 0 ? TEAM.RED : TEAM.BLUE);
    });
  }

  function balanceLittleMatchTeams() {
    if (balancingLittleMatch) return;
    balancingLittleMatch = true;
    try {
    const eligible = getEligiblePlayers();
    for (const player of eligible) {
      if (isPlayerExcluded(player.id)) setPlayerTeam(player.id, TEAM.SPECTATORS);
    }
    const available = eligible.filter(p => !isPlayerExcluded(p.id)).sort((a, b) =>
      (arrivalOrder.get(a.id) ?? 0) - (arrivalOrder.get(b.id) ?? 0));
    const players = available.slice(0, 14);
    for (const player of available.slice(14)) setPlayerTeam(player.id, TEAM.SPECTATORS);
    const red = players.filter((player) => getTeamId(player) === TEAM.RED);
    const blue = players.filter((player) => getTeamId(player) === TEAM.BLUE);
    const spectators = players.filter((player) => getTeamId(player) === TEAM.SPECTATORS);

    for (const player of spectators) {
      const teamId = red.length <= blue.length ? TEAM.RED : TEAM.BLUE;
      onMatchPlayerSelected({ playerId: player.id, teamId, immediate: true });
      if (red.length <= blue.length) {
        setPlayerTeam(player.id, TEAM.RED);
        red.push(player);
      } else {
        setPlayerTeam(player.id, TEAM.BLUE);
        blue.push(player);
      }
    }

    while (red.length > blue.length + 1) {
      const player = red.pop();
      setPlayerTeam(player.id, TEAM.BLUE);
      blue.push(player);
    }
    while (blue.length > red.length + 1) {
      const player = blue.pop();
      setPlayerTeam(player.id, TEAM.RED);
      red.push(player);
    }
    } finally { balancingLittleMatch = false; }
  }

  function setPhase(phase) {
    if (phase !== PHASE.FORMATION) clearDraftPickTimer();
    if ([PHASE.WARMUP, PHASE.LITTLE_MATCH].includes(phase)) state.winStreak = { teamId: null, count: 0 };
    if (phase !== PHASE.MATCH) clearPausedRecruitment();
    if (phase !== PHASE.MATCH) clearMatchCaptainElections();
    state.phase = phase;
    onPhaseChange?.(phase);
  }

  function minimumMatchTeamSize() {
    return Math.max(1, resolvedConfig.forfeitPlayerCount);
  }

  function minimumFormationPlayerCount() {
    // Allow minimum versus minimum + 1; two minimum-size sides stay in little match.
    return Math.max(resolvedConfig.formationMinPlayerCount, minimumMatchTeamSize() * 2 + 1);
  }

  function formationEntryPlayerCount() {
    // An entry threshold below the playable minimum would bounce recursively
    // between formation and little match during the same map transition.
    return Math.max(resolvedConfig.formationPlayerCount, minimumFormationPlayerCount());
  }

  function canPreserveWinningTeam(winnerCount, eligibleCount) {
    const minimum = minimumMatchTeamSize();
    return winnerCount >= minimum && eligibleCount - winnerCount >= minimum;
  }

  function openWarmup(immediate = false) {
    if (transition(() => openWarmup(true), immediate)) return;
    if (immediate && getEligiblePlayers().length >= formationEntryPlayerCount()) return openFormation(true);
    if (immediate && getEligiblePlayers().length >= resolvedConfig.littleMatchPlayerCount) return openLittleMatch({ immediate: true });
    resetDraft();
    stopCurrentGame();
    const room = getRoom();
    room.setCurrentStadium(loadStadium(PHASE.WARMUP));
    room.setScoreLimit?.(0);
    room.setTimeLimit?.(0);
    setPhase(PHASE.WARMUP);
    distributeLittleMatchTeams();
    startGame();
  }

  function openLittleMatch({ randomized = false, immediate = false, depletedRoster = false } = {}) {
    if (transition(() => openLittleMatch({ randomized, immediate: true, depletedRoster }), immediate)) return;
    if (!depletedRoster && getEligiblePlayers().length >= formationEntryPlayerCount()) return openFormation(true);
    if (getEligiblePlayers().length <= 1) return openWarmup(true);
    resetDraft();
    if (depletedRoster) littleFormationPopulation = new Set(getEligiblePlayers().map(player => player.id));
    stopCurrentGame();
    const room = getRoom();
    room.setCurrentStadium(loadStadium(PHASE.LITTLE_MATCH));
    room.setScoreLimit?.(resolvedConfig.littleMatchScoreLimit);
    room.setTimeLimit?.(0);
    setPhase(PHASE.LITTLE_MATCH);
    distributeLittleMatchTeams({ randomized });
    startGame();
    announceLocalized(
      "flow.littleMatch.started",
      { goals: resolvedConfig.littleMatchScoreLimit },
      COLOR.SUCCESS,
      2,
    );
  }

  function scheduleCaptainSelection() {
    cancelCaptainTimer();
    const delay = Math.max(1, Number(resolvedConfig.captainSignupSeconds) || 10) * 1000;
    const timer = scheduleTimeout(() => {
      if (state.captainTimer !== timer) return;
      state.captainTimer = null;
      selectCaptains();
    }, delay);
    state.captainTimer = timer;
    state.captainTimer?.unref?.();
  }

  function startCaptainSignup({ preserveTeams = false } = {}) {
    cancelMatchStart();
    clearDraftAccess();
    state.captainStage = "signup";
    state.pickTeam = TEAM.RED;
    state.targetTeamSize = 0;
    state.captainCandidates.clear();
    if (!preserveTeams) state.assignments.clear();
    state.lockedMatchTeams.clear();
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      if (!preserveTeams || !state.assignments.has(state.captains[teamId])) state.captains[teamId] = null;
    }
    if (!preserveTeams) for (const player of getEligiblePlayers()) setPlayerTeam(player.id, TEAM.SPECTATORS);
    state.targetTeamSize = targetTeamSize();
    announceLocalized(
      "flow.captain.signup",
      { seconds: resolvedConfig.captainSignupSeconds },
      COLOR.WARNING,
      2,
    );
    scheduleCaptainSelection();
  }

  function openFormation(immediate = false) {
    if (transition(() => openFormation(true), immediate)) return;
    if (getEligiblePlayers().length < minimumFormationPlayerCount()) {
      return getEligiblePlayers().length < resolvedConfig.littleMatchPlayerCount
        ? openWarmup(true) : openLittleMatch({ immediate: true });
    }
    resetDraft();
    stopCurrentGame();
    const room = getRoom();
    for (const player of getEligiblePlayers()) setPlayerTeam(player.id, TEAM.SPECTATORS);
    room.setCurrentStadium(loadStadium(PHASE.FORMATION));
    room.setScoreLimit?.(0);
    room.setTimeLimit?.(0);
    setPhase(PHASE.FORMATION);
    startGame();
    startCaptainSignup();
  }

  function openPostMatchFormation(winningTeamId, immediate = false) {
    if (winningTeamId !== TEAM.RED && winningTeamId !== TEAM.BLUE) return false;
    // The result gets its own full display window, even if a map change was queued.
    if (!immediate) cancelTransition();
    if (transition(() => openPostMatchFormation(winningTeamId, true), immediate,
      Math.max(resolvedConfig.mapTransitionMs, resolvedConfig.postMatchDelayMs))) return true;
    const losingTeamId = winningTeamId === TEAM.RED ? TEAM.BLUE : TEAM.RED;
    const eligible = getEligiblePlayers();
    if (eligible.length < minimumFormationPlayerCount()) {
      if (eligible.length < resolvedConfig.littleMatchPlayerCount) openWarmup(true);
      else openLittleMatch({ immediate: true });
      return true;
    }
    const eligibleIds = new Set(eligible.map(player => player.id));
    const previousTeams = new Map(state.lockedMatchTeams);
    const previousLineup = state.lineup?.assignments ?? [];
    const previousCaptains = { ...state.captains };
    const winners = [...previousTeams]
      .filter(([playerId, teamId]) => teamId === winningTeamId && eligibleIds.has(playerId))
      .map(([playerId]) => playerId);
    // Never split the winning roster to manufacture an opponent.
    if (!canPreserveWinningTeam(winners.length, eligible.length)) {
      openLittleMatch({ immediate: true, depletedRoster: true });
      return true;
    }
    const spectators = eligible.filter(player => !previousTeams.has(player.id));
    const losers = eligible.filter(player => previousTeams.get(player.id) === losingTeamId);
    const waiting = [...new Map((spectators.length ? spectators : losers)
      .map(player => [player.id, player])).values()]
      .slice(0, resolvedConfig.maxPlayersPerTeam);
    const nextAssignments = new Map([
      ...winners.map(playerId => [playerId, winningTeamId]),
      ...waiting.map(player => [player.id, losingTeamId]),
    ]);
    const preservedAssignments = previousLineup
      .filter(assignment => nextAssignments.get(assignment.playerId) === winningTeamId)
      .map(assignment => ({ ...assignment, position: { ...assignment.position } }));

    resetDraft();
    stopCurrentGame();
    state.preservedWinningTeamId = winningTeamId;
    state.assignments = nextAssignments;
    state.targetTeamSize = Math.max(winners.length, waiting.length);
    state.captainStage = 'positions';
    state.captains[winningTeamId] = winners.includes(previousCaptains[winningTeamId])
      ? previousCaptains[winningTeamId] : winners[0] ?? null;
    state.captains[losingTeamId] = spectators.length ? null : waiting[0]?.id ?? null;

    const room = getRoom();
    room.setCurrentStadium(loadStadium(PHASE.FORMATION));
    room.setScoreLimit?.(0);
    room.setTimeLimit?.(0);
    setPhase(PHASE.FORMATION);
    for (const player of eligible) {
      setPlayerTeam(player.id, nextAssignments.get(player.id) ?? TEAM.SPECTATORS);
    }
    startGame();
    if (typeof onPostMatchFormation === 'function') {
      onPostMatchFormation({
        assignments: new Map(nextAssignments),
        preservedAssignments,
        winningTeamId,
        losingTeamId,
      });
    }
    if (spectators.length || waiting.length === 0) startCaptainSignup({ preserveTeams: true });
    return true;
  }

  function captainSort(firstId, secondId) {
    const first = getExperience(sessions.get(firstId));
    const second = getExperience(sessions.get(secondId));
    return second.matches - first.matches
      || second.rankPoints - first.rankPoints
      || firstId - secondId;
  }

  function getTeamCount(teamId) {
    let count = 0;
    for (const assignedTeam of state.assignments.values()) {
      if (assignedTeam === teamId) count += 1;
    }
    return count;
  }

  function updatePickTeam() {
    const redCount = getTeamCount(TEAM.RED);
    const blueCount = getTeamCount(TEAM.BLUE);
    if (redCount !== blueCount) {
      state.pickTeam = redCount < blueCount ? TEAM.RED : TEAM.BLUE;
    }
    return state.pickTeam;
  }

  function trimDraftTeams() {
    // Ayrılmalar hedef kadroyu küçültebilir. Son seçilen oyuncu havuza döner;
    // böylece eksik takımın kalan adaylarla eşitlenemediği bir draft oluşmaz.
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      let surplus = getTeamCount(teamId) - state.targetTeamSize;
      if (surplus <= 0) continue;

      for (const [playerId, assignedTeam] of [...state.assignments].reverse()) {
        if (assignedTeam !== teamId || playerId === state.captains[teamId]) continue;
        state.assignments.delete(playerId);
        setPlayerTeam(playerId, TEAM.SPECTATORS);
        announceToPlayer(playerId, "flow.draft.returnedToPool", {}, COLOR.WARNING);
        surplus -= 1;
        if (surplus === 0) break;
      }
    }
  }

  function getAvailablePlayers() {
    return getEligiblePlayers().filter((player) => !state.assignments.has(player.id));
  }

  function firstRealSpectator(candidates) {
    const ids = new Set(candidates.map(player => player.id));
    return getPlayers(getRoom()).find(player => ids.has(player.id)
      && getTeamId(player) === TEAM.SPECTATORS
      && !isPlayerExcluded(player.id) && !isTeamChangeLocked(player.id));
  }

  function pickTimeoutMs() {
    return Math.max(1, Number(resolvedConfig.playerPickTimeoutSeconds) || 20) * 1000;
  }

  function clearDraftPickTimer() {
    if (draftPickWindow) cancelTimeout(draftPickWindow.timer);
    draftPickWindow = null;
  }

  function armDraftPickTimer() {
    const room = getRoom();
    if (state.phase !== PHASE.FORMATION || state.captainStage !== 'draft'
      || state.transitioning || !firstRealSpectator(getAvailablePlayers())) {
      clearDraftPickTimer();
      return;
    }
    const teamId = state.pickTeam, captainId = state.captains[teamId];
    if (draftPickWindow?.teamId === teamId && draftPickWindow.captainId === captainId
      && draftPickWindow.room === room && draftPickWindow.stadium === room.stadium
      && draftPickWindow.game === room.gameState) return;
    clearDraftPickTimer();
    const window = { teamId, captainId, room, stadium: room.stadium, game: room.gameState };
    draftPickWindow = window;
    window.timer = scheduleTimeout(() => {
      if (draftPickWindow !== window) return;
      clearDraftPickTimer();
      if (getRoom() !== room || room.stadium !== window.stadium || room.gameState !== window.game
        || state.phase !== PHASE.FORMATION || state.captainStage !== 'draft' || state.transitioning) return;
      updatePickTeam();
      const target = firstRealSpectator(getAvailablePlayers());
      if (state.pickTeam === teamId && state.captains[teamId] === captainId && target) {
        handleDraftPick(captainId, target.id);
      } else promptCaptain();
    }, pickTimeoutMs());
    window.timer?.unref?.();
  }

  function getTeamName(teamId, language) {
    return t(language, teamId === TEAM.RED ? "flow.team.red" : "flow.team.blue");
  }

  function promptCaptain() {
    if (state.captainStage !== "draft") { clearDraftPickTimer(); return; }
    refreshDraftAccess();

    const redCount = getTeamCount(TEAM.RED);
    const blueCount = getTeamCount(TEAM.BLUE);
    const available = getAvailablePlayers();
    if (
      (redCount >= state.targetTeamSize && blueCount >= state.targetTeamSize)
      || available.length === 0
    ) {
      finishDraft();
      return;
    }

    updatePickTeam();
    if (getTeamCount(state.pickTeam) >= state.targetTeamSize) {
      state.pickTeam = state.pickTeam === TEAM.RED ? TEAM.BLUE : TEAM.RED;
    }

    const captainId = state.captains[state.pickTeam];
    if (!getPlayer(captainId)) {
      startCaptainSignup({ preserveTeams: true });
      return;
    }

    armDraftPickTimer();

    const entries = available.map((player) => `[${player.id}] ${getPlayerDisplayName(player, sessions.get(player.id))}`);
    const recipients = state.draftTeamAccess
      ? getEligiblePlayers().filter(p => state.assignments.get(p.id) === state.pickTeam).map(p => p.id)
      : [captainId];
    for (const recipient of recipients) {
      const language = normalizeLanguage(sessions.get(recipient)?.language);
      announceToPlayer(recipient, 'flow.draft.turn',
        { team: getTeamName(state.pickTeam, language) },
        state.pickTeam === TEAM.RED ? COLOR.RED : COLOR.BLUE, 2,
      );
      for (let index = 0; index < entries.length; index += 6) {
        announce(entries.slice(index, index + 6).join('  ·  '), recipient, COLOR.INFO, 0);
      }
    }
  }

  function selectCaptains() {
    if (state.phase !== PHASE.FORMATION || state.captainStage !== "signup") return false;
    cancelCaptainTimer();

    const eligible = getEligiblePlayers();
    const missing = [TEAM.RED, TEAM.BLUE].filter(t => state.captains[t] == null);
    if (missing.length === 2 && random() >= 0.5) missing.reverse();
    const used = new Set(Object.values(state.captains).filter(id => id != null));
    const capacity = targetTeamSize();
    for (const teamId of missing) {
      const hasVacancy = getTeamCount(teamId) < capacity;
      const pool = eligible.filter(p => !used.has(p.id)
        && (state.assignments.get(p.id) === teamId
          || (hasVacancy && !state.assignments.has(p.id) && getTeamId(p) === TEAM.SPECTATORS)));
      const volunteers = pool.filter(p => state.captainCandidates.has(p.id));
      const chosen = (volunteers.length ? volunteers : pool).map(p => p.id).sort(captainSort)[0];
      if (chosen == null) { scheduleCaptainSelection(); return false; }
      state.captains[teamId] = chosen;
      state.assignments.set(chosen, teamId);
      used.add(chosen);
    }
    const redCaptainId = state.captains[TEAM.RED];
    const blueCaptainId = state.captains[TEAM.BLUE];
    state.captainStage = "draft";
    state.captains[TEAM.RED] = redCaptainId;
    state.captains[TEAM.BLUE] = blueCaptainId;
    state.assignments.set(redCaptainId, TEAM.RED);
    state.assignments.set(blueCaptainId, TEAM.BLUE);
    state.targetTeamSize = targetTeamSize();
    setPlayerTeam(redCaptainId, TEAM.RED);
    setPlayerTeam(blueCaptainId, TEAM.BLUE);
    syncDraftRoster();
    startDraftAccessTimer();
    announceLocalized('flow.draft.exclusive', { seconds: resolvedConfig.captainExclusiveSeconds }, COLOR.INFO, 0);

    announceLocalized(
      "flow.captain.selected",
      {
        red: getPlayerDisplayName(getPlayer(redCaptainId) ?? { id: redCaptainId }, sessions.get(redCaptainId)),
        blue: getPlayerDisplayName(getPlayer(blueCaptainId) ?? { id: blueCaptainId }, sessions.get(blueCaptainId)),
      },
      COLOR.SUCCESS,
      2,
    );
    promptCaptain();
    return true;
  }

  function announceTeamFormations(lineup) {
    if (!lineup || announcedFormation === lineup) return;
    announcedFormation = lineup;
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const formation = lineup.teamFormations?.[teamId]
        ?? lineup.assignments?.find(a => a.teamId === teamId)?.formationId;
      if (!formation) continue;
      for (const recipient of getPlayers(getRoom())) {
        const language = normalizeLanguage(sessions.get(recipient.id)?.language);
        announce(t(language, 'flow.formation.team', {
          avatar: teamId === TEAM.RED ? '🔴' : '🔵',
          team: getTeamName(teamId, language), formation,
        }), recipient.id, teamId === TEAM.RED ? COLOR.RED : COLOR.BLUE, 0);
      }
    }
  }

  function announcePlayerFormations(lineup) {
    for (const assignment of lineup?.assignments ?? []) {
      const id = assignment.playerId;
      if (!getPlayer(id) || !state.lockedMatchTeams.has(id)) continue;
      const language = normalizeLanguage(sessions.get(id)?.language);
      const avatar = assignment.teamId === TEAM.RED ? '🔴' : '🔵';
      const color = assignment.teamId === TEAM.RED ? COLOR.RED : COLOR.BLUE;
      const formation = lineup.teamFormations?.[assignment.teamId] ?? assignment.formationId;
      const role = getPositionLabel(assignment);
      if (formation) announce(t(language, 'flow.formation.yours', { avatar, formation }), id, color, 0);
      if (role) {
        announce(t(language, 'flow.formation.role', { avatar, position: t(language, `formation.role.${role}`) }), id, color, 0);
      }
    }
  }

  function updateWinStreak(teamId) {
    state.winStreak = { teamId, count: state.winStreak.teamId === teamId ? state.winStreak.count + 1 : 1 };
    if (state.winStreak.count < (state.streakRecord?.count ?? 0)) return;
    state.streakRecord = { ...state.winStreak, at: now(),
      players: getPlayers(getRoom()).filter(p => state.lockedMatchTeams.get(p.id) === teamId)
        .map(p => getPlayerDisplayName(p, sessions.get(p.id))),
    };
    if (streakRecordStore) void streakRecordStore.save(state.streakRecord).catch(error =>
      console.error('[STREAK RECORD]', error?.code || error?.message));
  }

  async function getStreakRecord() {
    const saved = await streakRecordStore?.get();
    const current = state.streakRecord;
    return structuredClone((saved?.count ?? 0) > (current?.count ?? 0) ? saved : current);
  }

  function startMatch(lineup = null, immediate = false) {
    const eligibleIds = new Set(getEligiblePlayers().map(player => player.id));
    if ([...state.assignments.keys()].some(id => !eligibleIds.has(id))) {
      evaluateRoster();
      return false;
    }
    const redCount = getTeamCount(TEAM.RED);
    const blueCount = getTeamCount(TEAM.BLUE);
    if (!canStartTeams(redCount, blueCount)) return false;
    if (transition(() => startMatch(lineup, true), immediate)) return true;

    announceTeamFormations(lineup);

    state.lockedMatchTeams = new Map(state.assignments);
    premiumPositionChanges.clear();
    // Starting rosters may be smaller, but both teams can recruit up to capacity.
    state.matchTeamSize = resolvedConfig.maxPlayersPerTeam;
    state.matchTeamSizes = new Map([[TEAM.RED, redCount], [TEAM.BLUE, blueCount]]);
    state.lineup = lineup;
    state.vacantSlots = [];
    // Track every unoccupied formation role, including balanced smaller starts.
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const formationId = lineup?.teamFormations?.[teamId];
      const selected = (lineup?.assignments ?? []).filter(a => a.teamId === teamId);
      const missing = getFormationSlots(teamId, formationId)
        .filter(slot => !selected.some(a => a.slotKey === slot.key))
        .slice(0, state.matchTeamSize - getTeamCount(teamId));
      state.vacantSlots.push(...missing.map(slot => ({
        teamId, formationId, slotKey: slot.key, role: slot.role,
        position: { ...slot.position },
      })));
    }
    cancelCaptainTimer();
    state.captainStage = "complete";
    stopCurrentGame();
    const room = getRoom();
    room.setCurrentStadium(loadStadium(PHASE.MATCH));
    room.setScoreLimit?.(0);
    room.setTimeLimit?.(0);
    setPhase(PHASE.MATCH);
    startGame();
    announcePlayerFormations(lineup);
    resetDraft({ keepMatchTeams: true });
    return true;
  }

  function finishDraft() {
    if (state.captainStage !== "draft") return false;
    clearDraftPickTimer();
    const redCount = getTeamCount(TEAM.RED);
    const blueCount = getTeamCount(TEAM.BLUE);
    if (!canStartTeams(redCount, blueCount)) return false;
    if (typeof onDraftComplete !== "function") return startMatch();
    cancelCaptainTimer();
    state.captainStage = "positions";
    const result = onDraftComplete({
      assignments: new Map(state.assignments),
      captains: { ...state.captains },
      targetTeamSize: state.targetTeamSize,
      preserveSelections: true,
    }) !== false;
    if (state.formationLineup) handleFormationComplete(state.formationLineup);
    return result;
  }

  function canStartTeams(redCount, blueCount) {
    const minimum = minimumMatchTeamSize();
    return redCount >= minimum && blueCount >= minimum
      && redCount + blueCount >= minimumFormationPlayerCount()
      && redCount <= resolvedConfig.maxPlayersPerTeam && blueCount <= resolvedConfig.maxPlayersPerTeam
      && (redCount === blueCount || state.preservedWinningTeamId != null
        || (redCount + blueCount === minimumFormationPlayerCount() && Math.abs(redCount - blueCount) === 1));
  }

  function handleFormationComplete(lineup) {
    if (state.phase !== PHASE.FORMATION) {
      return false;
    }
    const selectedIds = new Set(
      (lineup?.assignments ?? []).map((assignment) => assignment.playerId),
    );
    if (
      selectedIds.size !== state.assignments.size
      || [...state.assignments.keys()].some((playerId) => !selectedIds.has(playerId))
    ) return false;
    state.formationLineup = lineup;
    if (state.captainStage !== "positions") return true;
    if (!canStartTeams(getTeamCount(TEAM.RED), getTeamCount(TEAM.BLUE))) return false;
    announceTeamFormations(lineup);
    if (state.matchStartTimer != null) return true;
    const delay = resolvedConfig.matchStartDelaySeconds * 1000;
    if (!delay) return startMatch(lineup);
    beginFormationClosing(delay);
    const timer = scheduleTimeout(() => {
      if (state.matchStartTimer !== timer) return;
      state.matchStartTimer = null;
      const closing = state.formationClosing;
      if (closing && (getRoom() !== closing.room || closing.room.stadium !== closing.stadium)) {
        state.formationClosing = null;
        return;
      }
      if (state.phase === PHASE.FORMATION && state.captainStage === 'positions'
        && state.formationLineup === lineup) {
        moveFormationClosing(1);
        // The closing animation is the transition; do not add another map-change delay.
        if (!startMatch(lineup, true)) cancelMatchStart();
      } else cancelMatchStart();
    }, delay);
    state.matchStartTimer = timer;
    state.matchStartTimer?.unref?.();
    return true;
  }

  function handleFormationSelectionChanged() {
    announcedFormation = null;
    if (state.phase !== PHASE.FORMATION) return;
    cancelTransition();
    state.formationLineup = null;
    cancelMatchStart();
  }

  function handleCandidateMessage(playerId) {
    const assignedTeam = state.assignments.get(playerId);
    const eligibleTeams = [TEAM.RED, TEAM.BLUE].filter(teamId => state.captains[teamId] == null
      && (assignedTeam === teamId || (assignedTeam == null
        && getTeamId(getPlayer(playerId)) === TEAM.SPECTATORS
        && getTeamCount(teamId) < targetTeamSize())));
    if (!eligibleTeams.length || state.captainCandidates.has(playerId)) return;
    state.captainCandidates.add(playerId);
    announceCaptainCandidate(playerId, eligibleTeams.length === 1 ? eligibleTeams[0] : null);
  }

  function announceCaptainCandidate(playerId, teamId) {
    announceToPlayer(playerId, 'flow.captain.candidateAdded', {
      name: getPlayerDisplayName(getPlayer(playerId), sessions.get(playerId)),
    }, teamId === TEAM.RED ? COLOR.RED : teamId === TEAM.BLUE ? COLOR.BLUE : 0xffffff);
  }

  function handleDraftPick(playerId, rawTargetId) {
    refreshDraftAccess();
    updatePickTeam();
    const expectedCaptainId = state.captains[state.pickTeam];
    const memberCanPick = state.draftTeamAccess && state.assignments.get(playerId) === state.pickTeam
      && getTeamId(getPlayer(playerId)) === state.pickTeam;
    if (playerId !== expectedCaptainId && !memberCanPick) {
      announceToPlayer(playerId, "flow.draft.notYourTurn", {}, COLOR.WARNING, 0);
      return;
    }

    const targetId = Number(rawTargetId);
    const target = getAvailablePlayers().find((player) => player.id === targetId);
    if (!target) {
      announceToPlayer(playerId, "flow.draft.invalidPlayer", {}, COLOR.WARNING, 0);
      promptCaptain();
      return;
    }

    const selectedTeam = state.pickTeam;
    clearDraftPickTimer();
    state.assignments.set(target.id, selectedTeam);
    setPlayerTeam(target.id, selectedTeam);
    syncDraftRoster();
    state.pickTeam = selectedTeam === TEAM.RED ? TEAM.BLUE : TEAM.RED;
    promptCaptain();
  }

  function handleOperationReceived(type, operation) {
    if (!state.enabled) return true;
    if (OperationType.SetPlayerTeam != null && type === OperationType.SetPlayerTeam
      && operation?.byId !== 0) {
      const teamId = operation?.team && typeof operation.team === 'object' ? operation.team.id
        : operation?.team ?? operation?.teamId;
      return validateAdminTeamChange(operation?.playerId, teamId, operation?.byId);
    }
    // Bulk auto-teaming cannot keep formation slots and live substitutions consistent in one operation.
    if (OperationType.AutoTeams != null && type === OperationType.AutoTeams && operation?.byId !== 0
      && [PHASE.FORMATION, PHASE.MATCH, PHASE.SHOOTOUT].includes(state.phase)) return false;
    if (type !== OperationType.SendChat || ![PHASE.FORMATION, PHASE.MATCH].includes(state.phase)) return true;
    const playerId = operation?.byId;
    const session = sessions.get(playerId);
    if (!session?.login || session.afk) return true;
    const message = String(operation?.text ?? "").trim();
    if (state.phase === PHASE.MATCH) {
      if (resultRecorded) return true;
      ensureMatchCaptains();
      if (/^\++$/u.test(message) && canVolunteerForCaptain(playerId)) {
        const election = state.matchCaptainElections.get(state.lockedMatchTeams.get(playerId));
        election.candidates.add(playerId);
        announceCaptainCandidate(playerId, state.lockedMatchTeams.get(playerId));
        return false;
      }
      if (/^\d+$/u.test(message) && [TEAM.RED, TEAM.BLUE].includes(state.lockedMatchTeams.get(playerId))
        && getTeamId(getPlayer(playerId)) === state.lockedMatchTeams.get(playerId)) {
        handleMatchPick(playerId, Number(message));
        return false;
      }
      return true;
    }

    if (state.captainStage === "signup" && /^\++$/u.test(message)) {
      if (state.captainCandidates.has(playerId)) return true;
      handleCandidateMessage(playerId);
      return false;
    }
    if (state.captainStage === "draft" && /^\d+$/u.test(message)) {
      handleDraftPick(playerId, message);
      return false;
    }
    return true;
  }

  function canSelectPlayer(playerId) {
    const session = sessions.get(playerId);
    if (!session?.login || session.afk) return false;
    if (state.phase === PHASE.MATCH) {
      const team = state.lockedMatchTeams.get(playerId);
      if (getTeamId(getPlayer(playerId)) !== team || !getMatchVacancies().includes(team)) return false;
      if (syncPausedRecruitment()) promptMatchCaptains();
      const record = state.pausedRecruitment?.teams.get(team);
      return !record || record.mode !== 'captain' || record.captainId === playerId;
    }
    if (state.phase === PHASE.FORMATION && state.captainStage === 'draft') {
      refreshDraftAccess();
      updatePickTeam();
      return state.captains[state.pickTeam] === playerId || Boolean(state.draftTeamAccess
        && state.assignments.get(playerId) === state.pickTeam
        && getTeamId(getPlayer(playerId)) === state.pickTeam);
    }
    return false;
  }

  function evaluateRoster({ deferLittleBalance = false } = {}) {
    if (!state.enabled) return state.phase;
    if (state.transitioning) return state.phase;
    if (state.phase === PHASE.MATCH && resultRecorded) return state.phase;
    const playerCount = getEligiblePlayers().length;

    // Native shootout teams contain only the taker and keeper. Count the
    // original logical rosters, not the two players currently on the pitch.
    if (state.phase === PHASE.SHOOTOUT) {
      const eligible = new Set(getEligiblePlayers().map(p => p.id));
      for (const id of state.lockedMatchTeams.keys()) {
        if (!eligible.has(id)) state.lockedMatchTeams.delete(id);
      }
      checkForfeit();
      return state.phase;
    }

    if (state.phase === PHASE.MATCH) {
      const eligible = new Set(getEligiblePlayers().map(p => p.id));
      const depletedTeams = new Set();
      const newVacancies = [];
      for (const [id, teamId] of [...state.lockedMatchTeams]) {
        if (eligible.has(id)) continue;
        const assignment = state.lineup?.assignments?.find(a => a.playerId === id);
        removeMatchPlayer(id);
        if (assignment) newVacancies.push({ ...assignment, teamId });
        depletedTeams.add(teamId);
      }
      if (state.gameRunning && checkForfeit()) return state.phase;
      if (playerCount <= 1) { openWarmup(); return state.phase; }
      announceMatchVacancies(depletedTeams);
      for (const slot of newVacancies) announcePremiumVacancy(slot);
      ensureMatchCaptains();
      promptMatchCaptains();
      onMatchRosterChanged();
      return state.phase;
    }

    if (
      (state.phase === PHASE.FORMATION || state.phase === PHASE.MATCH)
      && playerCount < minimumFormationPlayerCount()
    ) {
      if (playerCount < resolvedConfig.littleMatchPlayerCount) openWarmup();
      else openLittleMatch();
      return state.phase;
    }

    if (state.phase === PHASE.FORMATION && state.preservedWinningTeamId != null) {
      const eligibleIds = new Set(getEligiblePlayers().map(player => player.id));
      const winners = [...state.assignments].filter(([id, teamId]) =>
        teamId === state.preservedWinningTeamId && eligibleIds.has(id)).length;
      // Below the minimum, keep the winners intact until the switch to little match.
      if (!canPreserveWinningTeam(winners, playerCount)) {
        openLittleMatch({ depletedRoster: true });
        return state.phase;
      }
    }

    if (littleFormationPopulation) {
      const eligibleIds = new Set(getEligiblePlayers().map(player => player.id));
      if (eligibleIds.size !== littleFormationPopulation.size
        || [...eligibleIds].some(id => !littleFormationPopulation.has(id))) littleFormationPopulation = null;
    }

    if (
      playerCount >= formationEntryPlayerCount()
      && !littleFormationPopulation
      && state.phase !== PHASE.FORMATION
      && state.phase !== PHASE.MATCH
    ) {
      openFormation();
      return state.phase;
    }

    if (
      state.phase === PHASE.WARMUP
      && playerCount >= resolvedConfig.littleMatchPlayerCount
    ) {
      openLittleMatch();
      return state.phase;
    }

    if (state.phase === PHASE.LITTLE_MATCH && playerCount <= 1) {
      openWarmup();
      return state.phase;
    }

    if (state.phase === PHASE.LITTLE_MATCH) {
      if (deferLittleBalance) scheduleLittleMatchBalance();
      else balanceLittleMatchTeams();
    }
    if (state.phase === PHASE.WARMUP) distributeLittleMatchTeams();

    if (state.phase === PHASE.FORMATION && ['draft', 'positions', 'signup'].includes(state.captainStage)) {
      const eligibleIds = new Set(getEligiblePlayers().map((player) => player.id));
      for (const id of [...state.assignments.keys()]) {
        if (!eligibleIds.has(id)) state.assignments.delete(id);
      }
      state.targetTeamSize = targetTeamSize();
      trimDraftTeams();
      const captainMissing = [TEAM.RED, TEAM.BLUE]
        .some((teamId) => !eligibleIds.has(state.captains[teamId]));
      if (captainMissing && state.captainStage !== 'signup') {
        syncDraftRoster();
        startCaptainSignup({ preserveTeams: true });
      } else {
        if (state.captainStage === 'positions'
          && (getTeamCount(TEAM.RED) !== state.targetTeamSize || getTeamCount(TEAM.BLUE) !== state.targetTeamSize)) {
          state.captainStage = 'draft';
        }
        syncDraftRoster();
        promptCaptain();
      }
    }
    return state.phase;
  }

  function checkForfeit({ resuming = false } = {}) {
    if (resultRecorded || state.transitioning) return false;
    if (![PHASE.MATCH, PHASE.SHOOTOUT].includes(state.phase)) return false;
    const shootout = state.phase === PHASE.SHOOTOUT;
    if (!shootout && (matchPaused || (!resuming && getRoom()?.gameState?.pauseGameTickCounter > 0))) return false;
    const threshold = shootout ? resolvedConfig.shootoutForfeitPlayerCount : resolvedConfig.forfeitPlayerCount;
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const count = [...state.lockedMatchTeams.values()].filter(id => id === teamId).length;
      // A side starting at the minimum may keep that roster. Recruitment raises
      // this match's recorded maximum permanently, restoring the usual rule.
      const teamThreshold = !shootout && state.matchTeamSizes.get(teamId) === threshold
        ? threshold - 1 : threshold;
      if (count <= teamThreshold) {
        onMatchForfeit(3 - teamId);
        return true;
      }
    }
    return false;
  }

  const arrivalOrder = new Map();
  let arrivalSequence = 0;
  function handleAuthenticated(player) {
    if (player && !arrivalOrder.has(player.id)) arrivalOrder.set(player.id, ++arrivalSequence);
    return evaluateRoster();
  }

  function handlePlayerLeave(player) {
    arrivalOrder.delete(player?.id ?? player);
    // The native leave event has not yet finished its automatic avatar
    // renumbering. Team changes nested inside it produce a different number
    // order on clients, even when positions happen to match.
    return evaluateRoster({ deferLittleBalance: true });
  }

  function replacePlayer(oldId, newId) {
    replaceMapKey(arrivalOrder, oldId, newId);
    replaceMapKey(state.assignments, oldId, newId);
    replaceMapKey(state.lockedMatchTeams, oldId, newId);
    const formationReconnect = state.phase === PHASE.FORMATION;
    if (formationReconnect) state.captainCandidates.delete(oldId);
    else replaceSetValue(state.captainCandidates, oldId, newId);
    let needsCaptainSignup = false;
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      if (state.captains[teamId] !== oldId) continue;
      if (!formationReconnect) {
        state.captains[teamId] = newId;
        continue;
      }
      state.captains[teamId] = null;
      needsCaptainSignup = true;
    }
    replacePlayerReferences(state.lineup, oldId, newId);
    replacePlayerReferences(state.formationLineup, oldId, newId);
    for (const election of state.matchCaptainElections.values()) {
      replaceSetValue(election.candidates, oldId, newId);
      replacePlayerReferences(election, oldId, newId);
    }
    if (state.pausedRecruitment) {
      replaceMapKey(state.pausedRecruitment.prompts, oldId, newId);
      for (const record of state.pausedRecruitment.teams.values()) {
        if (record.captainId === oldId) record.captainId = newId;
      }
    }
    if (needsCaptainSignup) startCaptainSignup({ preserveTeams: true });
  }

  function getMatchVacancies() {
    if (state.phase !== PHASE.MATCH || resultRecorded) return [];
    const result = [];
    const limit = Math.min(state.matchTeamSize, resolvedConfig.maxPlayersPerTeam);
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const count = [...state.lockedMatchTeams.values()].filter(t => t === teamId).length;
      for (let i = count; i < limit; i++) result.push(teamId);
    }
    return result;
  }

  function ensureMatchCaptains() {
    for (const teamId of [TEAM.RED, TEAM.BLUE]) {
      const members = getMatchTeamMembers(teamId);
      if (members.some(player => player.id === state.captains[teamId])) continue;
      if (state.matchCaptainElections.has(teamId)) continue;
      if (state.captains[teamId] != null && members.length && state.phase === PHASE.MATCH
        && !resultRecorded && !state.transitioning) {
        startMatchCaptainElection(teamId);
        continue;
      }
      const ids = members.map(player => player.id).sort(captainSort);
      state.captains[teamId] = ids[0] ?? null;
      if (ids.length) announceMatchCaptain(teamId, ids[0]);
    }
  }

  function getMatchTeamMembers(teamId) {
    return getEligiblePlayers().filter(player => state.lockedMatchTeams.get(player.id) === teamId
      && getTeamId(player) === teamId);
  }

  function announceToMatchTeam(teamId, key, params = {}) {
    for (const player of getMatchTeamMembers(teamId)) {
      announceToPlayer(player.id, key, params, COLOR.INFO, 0);
    }
  }

  function announceMatchCaptain(teamId, playerId) {
    announceToMatchTeam(teamId, 'flow.matchCaptain.selected',
      { name: getPlayerDisplayName(getPlayer(playerId), sessions.get(playerId)) });
  }

  function clearMatchCaptainElections() {
    for (const election of state.matchCaptainElections.values()) {
      for (const timer of election.timers) cancelTimeout(timer);
    }
    state.matchCaptainElections.clear();
  }

  function canVolunteerForCaptain(playerId) {
    const teamId = state.lockedMatchTeams.get(playerId);
    return state.phase === PHASE.MATCH && !resultRecorded && !state.transitioning
      && state.matchCaptainElections.has(teamId)
      && !state.matchCaptainElections.get(teamId).candidates.has(playerId)
      && getMatchTeamMembers(teamId).some(player => player.id === playerId);
  }

  function startMatchCaptainElection(teamId) {
    const election = { candidates: new Set(), timers: [] };
    state.captains[teamId] = null;
    state.matchCaptainElections.set(teamId, election);
    const durationMs = Math.max(4, Number(resolvedConfig.captainSignupSeconds) || 10) * 1000;
    const isActive = () => state.matchCaptainElections.get(teamId) === election
      && state.phase === PHASE.MATCH && !resultRecorded && !state.transitioning;
    const schedule = (callback, delay) => {
      const timer = scheduleTimeout(() => { if (isActive()) callback(); }, delay);
      election.timers.push(timer);
      timer?.unref?.();
    };
    announceToMatchTeam(teamId, 'flow.matchCaptain.left');
    schedule(() => {
      for (const player of getMatchTeamMembers(teamId)) {
        announceToPlayer(player.id, 'flow.matchCaptain.signup',
          { name: getPlayerDisplayName(player, sessions.get(player.id)) }, COLOR.INFO, 0);
      }
    }, 1000);
    schedule(() => announceToMatchTeam(teamId, 'flow.matchCaptain.selecting'), durationMs / 2);
    schedule(() => {
      const members = getMatchTeamMembers(teamId).map(player => player.id);
      const volunteers = members.filter(id => election.candidates.has(id));
      const chosen = (volunteers.length ? volunteers : members).sort(captainSort)[0] ?? null;
      state.matchCaptainElections.delete(teamId);
      state.captains[teamId] = chosen;
      if (chosen != null) announceMatchCaptain(teamId, chosen);
    }, durationMs);
  }

  function getMatchCandidates() {
    return getEligiblePlayers().filter(p => getTeamId(p) === TEAM.SPECTATORS
      && !state.lockedMatchTeams.has(p.id));
  }

  function announceMatchVacancies(depletedTeams) {
    const vacancies = new Set(getMatchVacancies());
    const teams = [...depletedTeams].filter(teamId => vacancies.has(teamId));
    if (!teams.length) return;
    for (const player of getMatchCandidates()) {
      announceToPlayer(player.id, 'flow.match.vacancy',
        { name: getPlayerDisplayName(player, sessions.get(player.id)) }, 0xeeeeee, 0, 'normal');
    }
    for (const teamId of teams) {
      for (const player of getPlayers(getRoom())) {
        const language = normalizeLanguage(sessions.get(player.id)?.language);
        announceToPlayer(player.id, 'flow.match.shortHanded',
          { icon: teamId === TEAM.RED ? '🔴' : '🔵', team: getTeamName(teamId, language) },
          0xeeeeee, 0, 'normal');
      }
    }
  }

  function cancelRecruitmentTimers(record) {
    for (const timer of record.timers) cancelTimeout(timer);
    record.timers = [];
  }

  function clearPausedRecruitment() {
    pausedRecruitmentRevision++;
    for (const record of state.pausedRecruitment?.teams.values() ?? []) {
      cancelRecruitmentTimers(record);
      clearPausedPickTimer(record);
    }
    state.pausedRecruitment = null;
  }

  function clearPausedPickTimer(record) {
    if (record.pickWindow) cancelTimeout(record.pickWindow.timer);
    record.pickWindow = null;
  }

  function armPausedPickTimer(pause, teamId, record) {
    const room = getRoom();
    const count = [...state.lockedMatchTeams.values()].filter(team => team === teamId).length;
    if (!firstRealSpectator(getMatchCandidates())) { clearPausedPickTimer(record); return; }
    if (record.pickWindow?.count === count && record.pickWindow.room === room
      && record.pickWindow.stadium === room.stadium && record.pickWindow.game === room.gameState) return;
    clearPausedPickTimer(record);
    const window = { count, room, stadium: room.stadium, game: room.gameState };
    record.pickWindow = window;
    window.timer = scheduleTimeout(() => {
      if (state.pausedRecruitment !== pause || pause.teams.get(teamId) !== record
        || record.pickWindow !== window) return;
      clearPausedPickTimer(record);
      if (!isRecruitmentPauseActive() || getRoom() !== room || room.stadium !== window.stadium
        || room.gameState !== window.game || !getMatchVacancies().includes(teamId)) return;
      const currentCount = [...state.lockedMatchTeams.values()].filter(team => team === teamId).length;
      const target = firstRealSpectator(getMatchCandidates());
      if (currentCount === count && target) {
        addMatchPlayer(target, teamId);
        setPlayerTeam(target.id, teamId);
        onMatchRosterChanged();
      }
      promptMatchCaptains();
    }, pickTimeoutMs());
    window.timer?.unref?.();
  }

  function isRecruitmentPauseActive() {
    return state.phase === PHASE.MATCH && !resultRecorded && !state.transitioning
      && (matchPaused || getRoom()?.gameState?.pauseGameTickCounter > 0);
  }

  function syncPausedRecruitment() {
    const pause = state.pausedRecruitment;
    if (!pause) return false;
    if (!isRecruitmentPauseActive() || !getMatchCandidates().length) {
      clearPausedRecruitment();
      return true;
    }
    const vacancies = new Set(getMatchVacancies());
    let changed = false;
    for (const [teamId, record] of pause.teams) {
      if (!vacancies.has(teamId)) {
        clearPausedPickTimer(record);
        continue;
      }
      if (record.mode !== 'captain') continue;
      if (now() >= record.expiresAt
        || state.captains[teamId] !== record.captainId
        || !getMatchTeamMembers(teamId).some(p => p.id === record.captainId)) {
        cancelRecruitmentTimers(record);
        record.mode = 'team';
        changed = true;
      }
    }
    for (const teamId of vacancies) {
      if (pause.teams.has(teamId)) continue;
      const captainId = state.captains[teamId];
      const hasCaptain = getMatchTeamMembers(teamId).some(p => p.id === captainId);
      const record = { captainId, mode: hasCaptain ? 'captain' : 'team',
        expiresAt: now() + 10_000, timers: [] };
      pause.teams.set(teamId, record);
      if (hasCaptain) {
        for (const delay of [5000, 10000]) {
          const timer = scheduleTimeout(() => {
            if (state.pausedRecruitment !== pause || pause.teams.get(teamId) !== record) return;
            promptMatchCaptains();
          }, delay);
          record.timers.push(timer);
          timer?.unref?.();
        }
      }
      changed = true;
    }
    for (const [teamId, record] of pause.teams) {
      if (vacancies.has(teamId)) armPausedPickTimer(pause, teamId, record);
    }
    return changed;
  }

  function beginPausedRecruitment() {
    if (!isRecruitmentPauseActive() || !getMatchVacancies().length || !getMatchCandidates().length) return false;
    state.pausedRecruitment ??= { teams: new Map(), prompts: new Map() };
    promptMatchCaptains();
    return true;
  }

  function promptMatchCaptains() {
    if (state.phase !== PHASE.MATCH || resultRecorded || state.transitioning) return;
    if (isRecruitmentPauseActive() && getMatchCandidates().length && getMatchVacancies().length) {
      state.pausedRecruitment ??= { teams: new Map(), prompts: new Map() };
    }
    syncPausedRecruitment();
    const available = getMatchCandidates();
    if (!available.length) return;
    const rows = [];
    for (let i = 0; i < available.length; i += 3) {
      rows.push(available.slice(i, i + 3)
        .map(p => `[${p.id}] ${getPlayerDisplayName(p, sessions.get(p.id))}`).join('           '));
    }
    const players = rows.join('\n');
    const pause = state.pausedRecruitment;
    for (const teamId of new Set(getMatchVacancies())) {
      const record = pause?.teams.get(teamId);
      const exclusive = record?.mode === 'captain';
      const seconds = exclusive ? Math.max(0, Math.ceil((record.expiresAt - now()) / 1000)) : null;
      const members = getMatchTeamMembers(teamId)
        .filter(p => !exclusive || p.id === record.captainId);
      const icon = teamId === TEAM.RED ? '🔴' : '🔵';
      for (const member of members) {
        const signature = JSON.stringify([teamId, players, seconds]);
        if (pause?.prompts.get(member.id) === signature) continue;
        pause?.prompts.set(member.id, signature);
        announceToPlayer(member.id, 'flow.matchPick.players', { icon, players }, 0xeeeeee, 0);
        if (exclusive) announceToPlayer(member.id, 'flow.matchPick.time',
          { icon, seconds }, 0xeeeeee, 0, 'normal');
      }
    }
  }

  function handleMatchPick(selectorId, targetId) {
    const teamId = state.lockedMatchTeams.get(selectorId);
    if (!teamId) {
      return false;
    }
    if (!getMatchVacancies().includes(teamId)) {
      return false;
    }
    if (!canSelectPlayer(selectorId)) {
      announceToPlayer(selectorId, 'flow.matchPick.captainOnly', {}, COLOR.INFO, 0, 'normal');
      return false;
    }
    const target = getEligiblePlayers().find(p => p.id === targetId && getTeamId(p) === TEAM.SPECTATORS
      && !state.lockedMatchTeams.has(p.id));
    if (!target) { announceToPlayer(selectorId, 'flow.draft.invalidPlayer', {}, COLOR.WARNING, 0); return false; }
    const record = state.pausedRecruitment?.teams.get(teamId);
    if (record) clearPausedPickTimer(record);
    addMatchPlayer(target, teamId);
    setPlayerTeam(target.id, teamId);
    onMatchRosterChanged();
    promptMatchCaptains();
    return true;
  }

  function removeMatchPlayer(playerId) {
    const teamId = state.lockedMatchTeams.get(playerId);
    state.lockedMatchTeams.delete(playerId);
    const assignment = state.lineup?.assignments?.find(a => a.playerId === playerId);
    if (assignment) {
      state.vacantSlots.push({ ...assignment, teamId });
      state.lineup.assignments = state.lineup.assignments.filter(a => a.playerId !== playerId);
    }
    return teamId;
  }

  function announcePremiumVacancy(slot) {
    if (state.phase !== PHASE.MATCH || resultRecorded || state.transitioning) return;
    const number = getJerseyNumber(slot.slotKey);
    if (!number || !state.vacantSlots.some(v => v.teamId === slot.teamId && v.slotKey === slot.slotKey)
      || state.lineup?.assignments?.some(a => a.teamId === slot.teamId && a.slotKey === slot.slotKey)) return;
    for (const player of getPlayers(getRoom())) {
      const session = sessions.get(player.id);
      if (state.lockedMatchTeams.get(player.id) !== slot.teamId || !session?.login
        || !isPremiumAuth(player.auth)) continue;
      announceToPlayer(player.id, 'premium.positionVacant', { number }, COLOR.INFO, 0, 'normal');
    }
  }

  function changePremiumPosition(playerId, number) {
    // Synchronous validation + assignment swap: commands and substitute picks
    // cannot both claim the same slot. Only a successful swap consumes a UID's right.
    if (state.phase !== PHASE.MATCH || !state.gameRunning || state.transitioning
      || resultRecorded || !/^(?:[1-9]|10|11)$/u.test(String(number))) return false;
    const player = getPlayer(playerId), session = sessions.get(playerId);
    const teamId = state.lockedMatchTeams.get(playerId);
    if (!session?.login || !session.uid || session.afk || ![TEAM.RED, TEAM.BLUE].includes(teamId)
      || getTeamId(player) !== teamId || !isPremiumAuth(player?.auth)
      || premiumPositionChanges.has(session.uid) || isPlayerExcluded(playerId)
      || isTeamChangeLocked(playerId) || !isPositionChangeAllowed(playerId)) return false;
    const assignments = state.lineup?.assignments;
    const currentIndex = assignments?.findIndex(a => a.playerId === playerId) ?? -1;
    const vacancyIndex = state.vacantSlots.findIndex(slot => slot.teamId === teamId
      && getJerseyNumber(slot.slotKey) === String(number));
    if (currentIndex < 0 || vacancyIndex < 0) return false;
    const vacant = state.vacantSlots[vacancyIndex], previous = assignments[currentIndex];
    if (previous.teamId !== teamId || previous.slotKey === vacant.slotKey
      || assignments.some(a => a.teamId === teamId && a.slotKey === vacant.slotKey)) return false;
    const assignment = { ...vacant, playerId, originalJerseyNumber: getJerseyNumber(vacant.slotKey) };
    const released = { ...previous, teamId };
    state.vacantSlots.splice(vacancyIndex, 1, released);
    assignments[currentIndex] = assignment;
    premiumPositionChanges.add(session.uid);
    session.primaryPosition = assignment.role;
    session.originalJerseyNumber = assignment.originalJerseyNumber;
    onMatchPositionChanged({ playerId, teamId, assignment, previous });
    onMatchRosterChanged();
    announceLocalized('premium.positionChanged',
      { name: getPlayerDisplayName(player, session) }, COLOR.SUCCESS, 0);
    announcePremiumVacancy(released);
    return true;
  }

  function addMatchPlayer(target, teamId, { immediate = false, slotKey = null } = {}) {
    state.lockedMatchTeams.set(target.id, teamId);
    const count = [...state.lockedMatchTeams.values()].filter(t => t === teamId).length;
    state.matchTeamSizes.set(teamId, Math.max(count,
      state.matchTeamSizes.get(teamId) ?? state.matchTeamSize));
    // Fill the most important vacant role, not the first player who left.
    // Equal-priority slots keep departure order; the opposing team's slots
    // are never considered for this replacement.
    const priority = slot => ['dml', 'dmr'].includes(slot.slotKey)
      ? 2 : SUBSTITUTION_ROLE_PRIORITY[slot.role] ?? 5;
    const index = state.vacantSlots.reduce((best, slot, i) => {
      if (slot.teamId !== teamId) return best;
      if (slotKey != null && slot.slotKey !== slotKey) return best;
      return best < 0 || priority(slot) < priority(state.vacantSlots[best]) ? i : best;
    }, -1);
    const assignment = index >= 0 ? { ...state.vacantSlots.splice(index, 1)[0], playerId: target.id } : null;
    if (assignment && state.lineup) state.lineup.assignments.push(assignment);
    onMatchPlayerSelected({ playerId: target.id, teamId, assignment, immediate });
  }

  function fillManagedVacancy(playerId, teamId, { slotKey = null } = {}) {
    if (!getMatchVacancies().includes(teamId) || state.transitioning) return false;
    const target = getEligiblePlayers().find(p => p.id === playerId && getTeamId(p) === TEAM.SPECTATORS
      && !state.lockedMatchTeams.has(p.id) && !isPlayerExcluded(p.id));
    if (!target || !state.vacantSlots.some(slot => slot.teamId === teamId
      && (slotKey == null || slot.slotKey === slotKey))) return false;
    addMatchPlayer(target, teamId, { slotKey });
    setPlayerTeam(playerId, teamId);
    onMatchRosterChanged();
    return true;
  }

  function validateAdminTeamChange(playerId, teamId, byId, { notify = true } = {}) {
    const actor = getPlayer(byId);
    if (!actor?.isAdmin) {
      // Native clients may move themselves in warmup; never permit them to
      // manipulate another player or bypass a managed draft/match roster.
      if (byId !== playerId || [PHASE.FORMATION, PHASE.MATCH, PHASE.SHOOTOUT].includes(state.phase)) return false;
    }
    const target = getPlayer(playerId);
    if (!target || ![TEAM.SPECTATORS, TEAM.RED, TEAM.BLUE].includes(teamId)) return false;
    let reason = null;
    let params = {};
    if (state.phase === PHASE.SHOOTOUT || state.transitioning || (state.phase === PHASE.MATCH && resultRecorded)) {
      reason = 'flow.adminMove.unavailable';
    } else if (isTeamChangeLocked(playerId)
      && (state.lockedMatchTeams.get(playerId) ?? getTeamId(target)) !== teamId) {
      reason = 'flow.adminMove.restartOwner';
    } else if (teamId !== TEAM.SPECTATORS) {
      const session = sessions.get(playerId);
      if (!session?.login || session.afk || isPlayerExcluded(playerId)) reason = 'flow.adminMove.ineligible';
      let limit = resolvedConfig.maxPlayersPerTeam;
      if (state.phase === PHASE.FORMATION) limit = Math.min(limit, targetTeamSize());
      const roster = state.phase === PHASE.MATCH ? state.lockedMatchTeams
        : state.phase === PHASE.FORMATION ? state.assignments : new Map();
      const members = new Set([...roster].filter(([id, team]) => id !== playerId && team === teamId).map(([id]) => id));
      for (const p of getPlayers(getRoom())) if (p.id !== playerId && getTeamId(p) === teamId) members.add(p.id);
      if (!reason && members.size >= limit) {
        reason = 'flow.adminMove.full';
        params = { count: limit };
      }
    }
    if (reason && notify && actor?.isAdmin) announceToPlayer(byId, reason, params, 0xd7d7d7, 0, 'normal');
    return !reason;
  }

  function applyAdminTeamChange(playerId, teamId) {
    if (state.phase === PHASE.FORMATION) {
      clearDraftPickTimer();
      cancelTransition();
      cancelMatchStart();
      state.assignments.delete(playerId);
      if (teamId !== TEAM.SPECTATORS) state.assignments.set(playerId, teamId);
      state.captainCandidates.delete(playerId);
      for (const team of [TEAM.RED, TEAM.BLUE]) {
        if (state.assignments.get(state.captains[team]) !== team) state.captains[team] = null;
      }
      if ([TEAM.RED, TEAM.BLUE].some(team => state.captains[team] == null)
        && state.captainStage !== 'signup') startCaptainSignup({ preserveTeams: true });
      evaluateRoster();
    } else if (state.phase === PHASE.MATCH) {
      const released = state.lineup?.assignments?.find(a => a.playerId === playerId);
      const oldTeam = removeMatchPlayer(playerId);
      if (teamId !== TEAM.SPECTATORS) addMatchPlayer(getPlayer(playerId), teamId);
      onMatchRosterChanged();
      if (oldTeam && oldTeam !== teamId) announceMatchVacancies(new Set([oldTeam]));
      ensureMatchCaptains();
      promptMatchCaptains();
      // A manual move is a real roster change, including the live 3-player rule.
      if (state.gameRunning) checkForfeit();
      if (released && oldTeam !== teamId) announcePremiumVacancy(released);
    }
  }

  function scheduleLittleMatchBalance() {
    const revision = ++littleBalanceRevision;
    const room = getRoom(), game = room?.gameState, stadium = room?.stadium;
    queueMicrotask(() => {
      if (revision === littleBalanceRevision && getRoom() === room
        && room?.gameState === game && room?.stadium === stadium
        && state.phase === PHASE.LITTLE_MATCH && state.gameRunning) balanceLittleMatchTeams();
    });
  }

  function handlePlayerTeamChange(playerId, teamId, byId) {
    if (!state.enabled) return;
    if (internalTeamChanges.has(playerId)) return;
    if (byId !== 0 && getPlayer(byId)?.isAdmin) {
      const roster = state.phase === PHASE.FORMATION ? state.assignments : state.lockedMatchTeams;
      const previousTeam = roster.get(playerId) ?? TEAM.SPECTATORS;
      if (!validateAdminTeamChange(playerId, teamId, byId, { notify: false })) {
        if ([PHASE.FORMATION, PHASE.MATCH].includes(state.phase)) setPlayerTeam(playerId, previousTeam);
        return;
      }
      if ([PHASE.FORMATION, PHASE.MATCH].includes(state.phase)) {
        if (previousTeam !== teamId) applyAdminTeamChange(playerId, teamId);
        return;
      }
    }
    if (state.phase === PHASE.SHOOTOUT) return;
    if (state.phase === PHASE.LITTLE_MATCH) {
      // Rebalance after the triggering native team event has completed. Nested
      // changes can reorder player discs differently on host and clients.
      scheduleLittleMatchBalance();
    } else if (state.phase === PHASE.FORMATION) {
      const expectedTeam = state.assignments.get(playerId) ?? TEAM.SPECTATORS;
      if (teamId !== expectedTeam) setPlayerTeam(playerId, expectedTeam);
    } else if (state.phase === PHASE.MATCH) {
      const expectedTeam = state.lockedMatchTeams.get(playerId) ?? TEAM.SPECTATORS;
      if (teamId !== expectedTeam) setPlayerTeam(playerId, expectedTeam);
    }
  }

  function handleGameEnd(winner) {
    if (!state.enabled) return false;
    state.gameRunning = false;
    if (state.phase === PHASE.SHOOTOUT) return false;
    if (state.phase === PHASE.MATCH && !resultRecorded) {
      resultRecorded = true;
      clearPausedRecruitment();
      clearMatchCaptainElections();
      const teamId = typeof winner === "number" ? winner : winner?.id;
      if (teamId === TEAM.RED || teamId === TEAM.BLUE) {
        updateWinStreak(teamId);
      } else {
        state.winStreak = { teamId: null, count: 0 };
      }
      if (teamId === TEAM.RED || teamId === TEAM.BLUE) openPostMatchFormation(teamId);
    }
    if (state.phase !== PHASE.LITTLE_MATCH) return false;
    const room = getRoom(), game = room?.gameState, stadium = room?.stadium;
    const revision = littleBalanceRevision;
    // The final whistle is still inside the old game's physics step. Peers
    // must finish that same frame before creating/resetting the next game;
    // otherwise its first reset can overwrite the new team's spawn/mask.
    runAfterGameTick(() => {
      if (revision !== littleBalanceRevision || getRoom() !== room
        || room?.gameState !== game || room?.stadium !== stadium
        || state.phase !== PHASE.LITTLE_MATCH || state.gameRunning) return;
      room?.stopGame?.();
      distributeLittleMatchTeams({ randomized: true });
      room?.setScoreLimit?.(resolvedConfig.littleMatchScoreLimit);
      startGame();
      announceLocalized("flow.littleMatch.remixed", {}, COLOR.SUCCESS, 2);
    });
    return true;
  }

  function handleGameStart() {
    if (!state.enabled) return;
    matchPaused = false;
    state.gameRunning = true;
    if (state.phase === PHASE.SHOOTOUT) return;
    resultRecorded = false;
    placeKickoffLineup();
  }

  function handleGameStop() {
    kickoffPlacementRevision++;
    clearDraftPickTimer();
    clearPausedRecruitment();
    clearMatchCaptainElections();
    matchPaused = false;
    state.gameRunning = false;
    cancelMatchStart();
  }

  function handlePositionsReset() {
    if (!state.enabled) return;
    placeKickoffLineup();
    const game = getRoom()?.gameState;
    if (state.phase !== PHASE.LITTLE_MATCH || !game
      || !((game.redScore ?? 0) + (game.blueScore ?? 0) > 0)) return;
    announceLocalized('flow.littleMatch.minimumPlayers',
      { count: formationEntryPlayerCount() }, COLOR.INFO, 0);
  }

  function placeKickoffLineup() {
    if (![PHASE.MATCH, PHASE.LITTLE_MATCH].includes(state.phase)) return;
    const room = getRoom();
    if (!room?.gameState || room.gameState.state !== 0) return;
    const phase = state.phase;
    const game = room.gameState, stadium = room.stadium;
    const lineup = phase === PHASE.LITTLE_MATCH ? {
      assignments: [TEAM.RED, TEAM.BLUE].flatMap(teamId => {
        const players = getEligiblePlayers().filter(p => getTeamId(p) === teamId && !isPlayerExcluded(p.id)).slice(0, 7);
        const slots = getLittleMatchSlots(teamId, players.length);
        return players.map((player, index) => ({ playerId: player.id, teamId,
          slotKey: slots[index].key, role: slots[index].role, position: slots[index].position }));
      }),
    } : state.lineup;
    if (!lineup?.assignments?.length) return;
    const revision = ++kickoffPlacementRevision;
    // A hosted event emitted inside PositionsReset is stamped with that
    // frame. Clients replay it before their native reset, which overwrites
    // the formation while the host keeps it. Emit only AFTER the reset frame.
    runAfterGameTick(() => {
      if (revision !== kickoffPlacementRevision || getRoom() !== room
        || room.gameState !== game || room.stadium !== stadium || game.state !== 0
        || state.phase !== phase || !state.gameRunning
        || (phase === PHASE.MATCH && state.lineup !== lineup)) return;
      for (const assignment of lineup.assignments) {
        const player = getPlayer(assignment.playerId);
        if (getTeamId(player) !== assignment.teamId || isPlayerExcluded(assignment.playerId)) continue;
        const position = phase === PHASE.LITTLE_MATCH ? assignment.position : getKickoffPosition(assignment,
          getFormationSlots(assignment.teamId, assignment.formationId));
        room.setPlayerDiscProperties?.(assignment.playerId, { ...position,
          xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
      }
    });
  }

  function handleGamePauseChange(value) {
    if (!state.enabled) return false;
    matchPaused = Boolean(value);
    if (!matchPaused) clearPausedRecruitment();
    else {
      const revision = ++pausedRecruitmentRevision;
      const room = getRoom(), game = room?.gameState, stadium = room?.stadium;
      // A substitution-owned pause announces itself before prompting captains.
      // Also support manual pauses without moving that announcement out of order.
      queueMicrotask(() => {
        if (revision === pausedRecruitmentRevision && getRoom() === room
          && room?.gameState === game && room?.stadium === stadium
          && !state.pausedRecruitment) beginPausedRecruitment();
      });
    }
    // Resume is also a decision boundary: paused rooms do not emit live ticks.
    // Run before a queued final-whistle decision can start a shootout instead.
    if (!matchPaused && state.phase === PHASE.MATCH && state.gameRunning) {
      return checkForfeit({ resuming: true });
    }
    return false;
  }

  function handleGameTick() {
    if (!state.enabled) return false;
    const closing = state.formationClosing;
    if (closing) {
      if (state.phase !== PHASE.FORMATION || state.captainStage !== 'positions'
        || getRoom() !== closing.room || closing.room.stadium !== closing.stadium) cancelMatchStart();
      else moveFormationClosing(Math.max(0, Math.min(1, (now() - closing.startedAt) / closing.durationMs)));
    }
    return state.phase === PHASE.MATCH && state.gameRunning ? checkForfeit() : false;
  }

  function getShootoutRoster(ratings = new Map()) {
    const assignments = new Map((state.lineup?.assignments ?? [])
      .map(assignment => [assignment.playerId, assignment]));
    // Snapshot native list order before shootout map swaps move everyone
    // between teams/spectators. Map insertion order is the draft order instead.
    return getPlayers(getRoom()).filter(player => state.lockedMatchTeams.has(player.id)).map(player => {
      const playerId = player.id;
      const teamId = state.lockedMatchTeams.get(playerId);
      const assignment = assignments.get(playerId);
      const session = sessions.get(playerId);
      return {
        playerId,
        teamId,
        role: assignment?.role ?? session?.primaryPosition ?? 'midfielder',
        slotKey: assignment?.slotKey ?? null,
        name: getPlayerDisplayName(player, session),
        rating: ratings.get(playerId) ?? null,
      };
    }).filter(entry => entry.teamId === TEAM.RED || entry.teamId === TEAM.BLUE);
  }

  function beginShootout() {
    if (state.phase !== PHASE.MATCH) return false;
    state.gameRunning = false;
    resultRecorded = false;
    setPhase(PHASE.SHOOTOUT);
    return true;
  }

  function completeShootout(winningTeamId) {
    if (state.phase !== PHASE.SHOOTOUT) return false;
    // The decisive stadium remains visible until openPostMatchFormation;
    // that transition must still stop its native game before changing maps.
    state.gameRunning = Boolean(getRoom()?.gameState);
    resultRecorded = true;
    if (winningTeamId === TEAM.RED || winningTeamId === TEAM.BLUE) {
      updateWinStreak(winningTeamId);
      openPostMatchFormation(winningTeamId);
    }
    return true;
  }

  function cancelShootout() {
    if (state.phase !== PHASE.SHOOTOUT) return false;
    state.gameRunning = false;
    setPhase(PHASE.MATCH);
    return true;
  }

  function initialize() {
    if (!state.enabled) return;
    openWarmup(true);
  }

  function restart({ beforeStart = () => {} } = {}) {
    state.enabled = true;
    littleBalanceRevision++;
    kickoffPlacementRevision++;
    cancelTransition();
    resetDraft();
    resultRecorded = false;
    matchPaused = false;
    state.gameRunning = false;
    state.winStreak = { teamId: null, count: 0 };
    announcedFormation = null;
    arrivalOrder.clear();
    arrivalSequence = 0;
    // Suppress roster decisions while old actors, cards and series are being
    // cleared. Phase callbacks must also see an ordinary fresh warmup.
    state.transitioning = true;
    try {
      setPhase(PHASE.WARMUP);
      beforeStart();
      stopCurrentGame();
      for (const player of [...getPlayers(getRoom())]) {
        setPlayerTeam(player.id, TEAM.SPECTATORS);
      }
      for (const player of getEligiblePlayers()) arrivalOrder.set(player.id, ++arrivalSequence);
    } finally {
      state.transitioning = false;
    }
    // Use the same population thresholds as initial startup, without a stale
    // result delay, preserved winning lineup or test-map override.
    initialize();
    return true;
  }

  function finalize() {
    littleBalanceRevision++;
    arrivalOrder.clear();
    kickoffPlacementRevision++;
    cancelTransition();
    resetDraft();
    state.gameRunning = false;
  }

  function suspend() {
    state.enabled = false;
    finalize();
    state.phase = 'manual';
    state.winStreak = { teamId: null, count: 0 };
  }

  return {
    PHASE,
    TEAM,
    state,
    getStreakRecord,
    evaluateRoster,
    finalize,
    handleAuthenticated,
    handleGameEnd,
    handleGameStart,
    handlePositionsReset,
    handleGameStop,
    handleGamePauseChange,
    handleGameTick,
    handleFormationComplete,
    handleFormationSelectionChanged,
    handleOperationReceived,
    handlePlayerLeave,
    replacePlayer,
    fillManagedVacancy,
    changePremiumPosition,
    handlePlayerTeamChange,
    getShootoutRoster,
    beginShootout,
    completeShootout,
    cancelShootout,
    getMatchVacancies,
    getMatchCandidates,
    canSelectPlayer,
    canVolunteerForCaptain,
    beginPausedRecruitment,
    promptMatchCaptains,
    initialize,
    restart,
    suspend,
    selectCaptains,
  };
}

module.exports = {
  PHASE,
  TEAM,
  createMatchFlowSystem,
  getExperience,
};
