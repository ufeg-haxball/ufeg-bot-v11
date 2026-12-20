const defaults = require('../../../config/rules/shootout.config');
const penaltyConfig = require('../../../config/rules/penalty.config');
const { createPenaltyRunupMonitor } = require('./penalty-runup');
const { isAtPenaltySpot, isInPenaltyStartZone } = require('./penalty-position');
const { createPenaltyShot } = require('./penalty-shot');
const { normalizeLanguage, t } = require('../../i18n');
const { getPlayerDisplayName } = require('../../room/players/player-display-name');
const { replacePlayerReferences } = require('../../room/players/player-transfer');
const { announceGoal } = require('../match/goal-announcement');

const team = p => typeof p?.team === 'object' ? p.team.id : p?.team;
const clone = value => JSON.parse(JSON.stringify(value));

function buildShootoutOrder(players) {
  // Freeze regulation ratings before penalty maps reorder native team lists.
  // Stable sorting keeps the original order for ties and unrated players.
  const rating = p => Number.isFinite(p.rating) ? p.rating : -Infinity;
  return [...players].sort((a, b) => {
    const keeper = Number(a.role === 'goalkeeper') - Number(b.role === 'goalkeeper');
    if (keeper) return keeper;
    const first = rating(a), second = rating(b);
    return first === second ? 0 : first > second ? -1 : 1;
  }).map(p => ({ ...p }));
}

function getShootoutWinner(score, attempts, initialAttempts = 5) {
  const remainingRed = Math.max(0, initialAttempts - attempts.red);
  const remainingBlue = Math.max(0, initialAttempts - attempts.blue);
  if (attempts.red < initialAttempts || attempts.blue < initialAttempts) {
    if (score.red > score.blue + remainingBlue) return 1;
    if (score.blue > score.red + remainingRed) return 2;
    return null;
  }
  if (attempts.red !== attempts.blue || score.red === score.blue) return null;
  return score.red > score.blue ? 1 : 2;
}

function createShootoutSystem({ getRoom, loadStadium, getSession = () => null,
  onStart = () => {}, onAttempt = () => {}, onKick = () => {}, onResult = () => {},
  onFinished = () => {}, onCancelled = () => {}, onProgress = () => {},
  onContact = () => {}, onShotApplied = () => {}, afterShotStep,
  config = {}, runupConfig = {}, shotConfig = {},
  runAfterGameTick = callback => callback(),
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  const settings = { ...defaults, ...config };
  const runupSettings = { ...penaltyConfig.runup,
    retryPauseSeconds: settings.retryPauseSeconds, ...runupConfig };
  const runup = createPenaltyRunupMonitor(runupSettings, settings.ticksPerSecond);
  const state = { active: false, transitioning: false, paused: false, status: 'idle',
    orders: { red: [], blue: [] }, score: { red: 0, blue: 0 }, attempts: { red: 0, blue: 0 },
    history: [], current: null, tick: 0, markerStart: 0 };
  let timer = null, generation = 0, syncOwned = false, pauseOwned = false;
  let markerDiscs = [], missDiscId = -1, reboundSegment = null, pendingTransition = null;
  let markerStadium = null;
  const nextTaker = { red: 0, blue: 0 };
  const color = value => typeof value === 'string' ? parseInt(value, 16) : value;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const player = id => getRoom()?.getPlayer?.(id) ?? players().find(p => p.id === id);
  const disc = id => player(id)?.disc ?? getRoom()?.getPlayerDisc?.(id);
  const ball = () => getRoom()?.getDisc?.(settings.ballDiscId)
    ?? getRoom()?.gameState?.physicsState?.discs?.[settings.ballDiscId];
  const shot = createPenaltyShot({ getRoom, config: shotConfig, runAfterGameTick: afterShotStep ?? runAfterGameTick, onApplied: onShotApplied,
    onReleased(event) {
      const attempt = state.current;
      if (!state.active || state.status !== 'playing' || attempt.kicked) return;
      attempt.kicked = true;
      attempt.launchPosition = event.position;
      attempt.kickTick = attempt.elapsedTicks;
      onKick({ teamId: attempt.teamId, number: attempt.number, ...event });
    } });
  const key = id => id === 1 ? 'red' : 'blue';
  const setPaused = value => {
    const room = getRoom();
    if (typeof room?.setGamePaused === 'function') room.setGamePaused(value);
    else room?.pauseGame?.(value);
  };

  function announce(messageKey, params = {}) {
    for (const p of players()) getRoom()?.sendAnnouncement?.(
      t(normalizeLanguage(getSession(p.id)?.language), messageKey, params), p.id, 0x55aaff, 'bold', 1);
  }
  function cancelTimer() {
    generation++;
    if (timer != null) cancelTimeout(timer);
    timer = null;
  }
  function later(callback, delay) {
    cancelTimer();
    const expected = generation;
    timer = scheduleTimeout(() => {
      if (!state.active || expected !== generation) return;
      timer = null;
      callback();
    }, delay);
    timer?.unref?.();
  }
  function chooseKeeper(teamId, excludedPlayerId = null) {
    const roster = state.orders[key(teamId)]
      .filter(p => p.playerId !== excludedPlayerId && player(p.playerId));
    return roster.find(p => p.role === 'goalkeeper')
      ?? roster.find(p => p.role === 'defender') ?? roster[0] ?? null;
  }
  function removeFromOrder(playerId) {
    for (const side of ['red', 'blue']) {
      const list = state.orders[side];
      const index = list.findIndex(entry => entry.playerId === playerId);
      if (index < 0) continue;
      list.splice(index, 1);
      // Keep the next surviving player's turn. Using attempts % list.length
      // after a departure would skip or repeat someone when the list shrinks.
      if (index < nextTaker[side]) nextTaker[side]--;
    }
  }
  function syncTeams() {
    if (!state.active || !state.current || syncOwned) return;
    syncOwned = true;
    try {
      // Native team changes can reorder the live player array mid-loop.
      for (const p of [...players()]) {
        const expected = p.id === state.current.taker.playerId ? state.current.teamId
          : p.id === state.current.keeper?.playerId ? 3 - state.current.teamId : 0;
        if (team(p) !== expected) getRoom()?.setPlayerTeam?.(p.id, expected);
      }
    } finally { syncOwned = false; }
  }
  function cacheMapObjects() {
    const stadium = getRoom()?.stadium;
    markerStadium = stadium;
    const discs = stadium?.discs ?? [];
    markerDiscs = Array.from({ length: 10 }, (_, index) => discs.findIndex(d =>
      color(d.color) === index + 1 && (settings.mapManaged
        || (d.radius === 8 && d.cMask === 0 && d.cGroup === 0))));
    missDiscId = discs.findIndex(d => color(d.color) === settings.missDiscColor);
    reboundSegment = stadium?.segments?.find(s => color(s.color) === settings.reboundSegmentColor) ?? null;
  }
  function afterPhysics(callback) {
    const room = getRoom(), stadium = room?.stadium, currentBall = ball();
    runAfterGameTick(() => {
      if (getRoom() === room && room?.stadium === stadium && ball() === currentBall
        && (state.active || state.status === 'finished')) callback();
    });
  }
  function drawResults() {
    const colors = [];
    for (const teamId of [1, 2]) {
      const results = state.history.filter(a => a.teamId === teamId)
        .slice(state.markerStart, state.markerStart + 5);
      for (let i = 0; i < 5; i++) {
        const originalColor = (teamId === 1 ? 1 : 6) + i;
        const marker = markerDiscs[originalColor - 1];
        if (marker >= 0) colors.push([marker, results[i] ? results[i].scored ? 0x00ff00 : 0xff0000 : originalColor]);
      }
    }
    afterPhysics(() => { for (const [id, color] of colors) getRoom()?.setDiscProperties?.(id, { color }); });
  }
  function handlePositionsReset() {
    if (getRoom()?.stadium === markerStadium && (state.active || state.status === 'finished')) drawResults();
  }
  function winnerAfterAttempt(teamId, scored) {
    const side = key(teamId);
    return getShootoutWinner({ ...state.score, [side]: state.score[side] + Number(scored) },
      { ...state.attempts, [side]: state.attempts[side] + 1 }, settings.initialAttempts);
  }
  function openAttempt(teamId, retry = false, immediate = false) {
    if (!state.active) return;
    shot.cancel();
    if (!immediate && settings.mapTransitionMs > 0) {
      state.status = 'transition';
      state.transitioning = true;
      getRoom()?.stopGame?.();
      later(() => openAttempt(teamId, retry, true), settings.mapTransitionMs);
      return;
    }
    const side = key(teamId);
    for (const entry of [...state.orders[side]]) {
      if (!player(entry.playerId)) removeFromOrder(entry.playerId);
    }
    const list = state.orders[side];
    if (!list.length) {
      const decided = getShootoutWinner(state.score, state.attempts, settings.initialAttempts);
      finishSeries(decided ?? 3 - teamId, decided ? null : 'forfeit');
      return;
    }
    // Keep all results in history; only the five display slots are recycled.
    // First clear occurs when both teams enter sudden death after five kicks.
    if (!retry && teamId === 1 && state.attempts.red === state.attempts.blue
      && state.attempts.red >= settings.initialAttempts) {
      state.markerStart = settings.initialAttempts
        + Math.floor((state.attempts.red - settings.initialAttempts) / 5) * 5;
    }
    let taker = state.current?.taker;
    if (!retry) {
      const index = nextTaker[side] % list.length;
      taker = list[index];
      nextTaker[side] = index + 1;
    }
    const warnings = retry ? state.current.runupWarnings : 0;
    state.current = { teamId, taker: { ...taker }, keeper: chooseKeeper(3 - teamId),
      number: state.attempts[key(teamId)] + 1, runupWarnings: warnings,
      elapsedTicks: 0, kicked: false, status: 'playing', reachedReboundLine: false };
    state.status = 'playing';
    state.transitioning = true;
    runup.reset();
    try {
      const room = getRoom();
      room.stopGame?.();
      room.setCurrentStadium(loadStadium(teamId === 1 ? 'penalty_red' : 'penalty_blue'));
      cacheMapObjects();
      pendingTransition = null;
      // A deciding goal (including the map's defender score for a miss) must
      // end the native game so clients display its built-in Victory message.
      state.current.matchPoint = settings.mapManaged && Boolean(
        winnerAfterAttempt(teamId, true) || winnerAfterAttempt(teamId, false));
      room.setScoreLimit?.(state.current.matchPoint ? 1 : 0);
      room.setTimeLimit?.(0);
      syncTeams();
      room.startGame?.();
      handleGameStart();
    } catch (error) {
      cancel('setup_failed');
      throw error;
    } finally { state.transitioning = false; }
    onAttempt({ ...clone(state.current), retry });
  }
  function handleGameStart() {
    if (!state.active) return;
    state.paused = false;
    if (state.current?.status !== 'playing') return;
    syncTeams();
    const room = getRoom();
    state.current.initialBallPosition = ball()?.pos && { ...ball().pos };
    state.current.keeperSpawn = settings.mapManaged && disc(state.current.keeper?.playerId)?.pos
      ? { ...disc(state.current.keeper.playerId).pos } : null;
    // Native map spawn points and ordinary physics; no wait disc, invMass or
    // player-input writes are introduced for shootouts.
    for (const [id, position] of (settings.mapManaged ? [] : [[state.current.taker.playerId, settings.takerPosition],
      [state.current.keeper?.playerId, settings.keeperPosition]])) {
      if (id != null && player(id)) room.setPlayerDiscProperties?.(id, { ...position, xspeed: 0, yspeed: 0 });
    }
    drawResults();
    if (!settings.mapManaged) onProgress(0);
  }
  function start(roster) {
    if (!settings.enabled || state.active) return false;
    const orders = Object.fromEntries([1, 2].map(teamId => [key(teamId),
      buildShootoutOrder(roster.filter(p => p.teamId === teamId))]));
    if (!orders.red.length || !orders.blue.length) return false;
    cancelTimer();
    nextTaker.red = nextTaker.blue = 0;
    Object.assign(state, { active: true, status: 'playing', paused: false, orders,
      score: { red: 0, blue: 0 }, attempts: { red: 0, blue: 0 }, history: [], current: null, tick: 0, markerStart: 0 });
    onStart({ orders: clone(orders) });
    if (settings.startDelayMs > 0) {
      state.status = 'intro';
      state.transitioning = true;
      getRoom()?.stopGame?.();
      // This replaces (rather than adds to) the usual first-map transition.
      later(() => openAttempt(1, false, true), Math.max(settings.startDelayMs, settings.mapTransitionMs));
    } else openAttempt(1);
    return true;
  }
  function scheduleNextAttempt() {
    if (!pendingTransition || pendingTransition.scheduled) return;
    pendingTransition.scheduled = true;
    state.status = 'between';
    const { winner, previousTeam } = pendingTransition;
    later(() => continueSeries(winner, previousTeam), settings.betweenAttemptsMs);
  }
  function resolve(scored, reason, { nativeMiss = reason !== 'own_goal' } = {}) {
    const attempt = state.current;
    if (!state.active || attempt?.status !== 'playing') return false;
    shot.cancel();
    attempt.status = 'resolved';
    state.status = 'between';
    const result = { ...clone(attempt), scored, reason, tick: state.tick };
    state.attempts[key(attempt.teamId)]++;
    if (scored) state.score[key(attempt.teamId)]++;
    state.history.push(result);
    drawResults();
    onResult({ ...result, score: { ...state.score } });
    if (scored) {
      const scorerName = getPlayerDisplayName(attempt.taker, getSession(attempt.taker.playerId));
      announceGoal({ room: getRoom(), getSession, showTime: false,
        event: { teamId: attempt.teamId, scorerId: attempt.taker.playerId,
          scorerName, score: { ...state.score } } });
    }
    pendingTransition = { winner: getShootoutWinner(state.score, state.attempts, settings.initialAttempts),
      previousTeam: attempt.teamId, scheduled: false };
    // Only the deliberate miss helper may resolve its native defender score.
    // Keep the map open until it crosses the left-hand goal, not just until
    // the between-attempt timer expires. Do not count it as a scored penalty.
    if (!settings.mapManaged && !scored && nativeMiss && missDiscId >= 0) {
      state.status = 'scoring_miss';
      pendingTransition.waitTicks = 0;
      afterPhysics(() => {
        if (state.current !== attempt || state.status !== 'scoring_miss') return;
        const b = ball();
        if (b) getRoom()?.setDiscProperties?.(settings.ballDiscId, { cGroup: b.cGroup & ~128 });
        getRoom()?.setDiscProperties?.(missDiscId, { xspeed: settings.missDiscSpeed, yspeed: 0 });
      });
    } else scheduleNextAttempt();
    return true;
  }
  function continueSeries(winner, previousTeam) {
    if (state.paused || getRoom()?.gameState?.pauseGameTickCounter > 0) {
      later(() => continueSeries(winner, previousTeam), 100); return;
    }
    if (!winner) { openAttempt(3 - previousTeam); return; }
    finishSeries(winner);
  }
  function finishSeries(winner, reason = null) {
    if (!state.active || ![1, 2].includes(winner)) return false;
    shot.cancel();
    cancelTimer();
    pendingTransition = null;
    state.status = 'finished';
    const result = { winningTeamId: winner, score: { ...state.score },
      attempts: { ...state.attempts }, history: clone(state.history), orders: clone(state.orders),
      ...(reason ? { reason } : {}) };
    // Keep the final attempt visible. The normal post-match formation
    // transition owns stopping this stadium after its result-display delay.
    state.transitioning = false;
    state.active = false;
    state.paused = false;
    pauseOwned = false;
    onFinished(result);
    return true;
  }
  function retryAttempt(attempt) {
    if (!state.active || state.status !== 'retry' || state.current !== attempt) return;
    if (pauseOwned) {
      // Only our original pause may be released automatically. An admin
      // resume revokes ownership, including if they pause again afterwards.
      pauseOwned = false;
      state.paused = false;
      setPaused(false);
    } else if (state.paused || getRoom()?.gameState?.pauseGameTickCounter > 0) {
      // Reopening the map also resets native pause state. Defer that reset
      // until the admin's pause (and native resume countdown) has ended.
      later(() => retryAttempt(attempt), 100);
      return;
    }
    // The warning pause already supplied the readable delay. Avoid another
    // blank-map transition before reloading the same taker.
    openAttempt(attempt.teamId, true, true);
  }
  function handleGameTick() {
    if (!state.active || state.transitioning || state.paused
      || !getRoom()?.gameState || getRoom().gameState.pauseGameTickCounter > 0) return;
    if (state.status === 'scoring_miss') {
      // A malformed/edited map must never strand the series forever.
      if (++pendingTransition.waitTicks >= settings.missScoreTimeoutSeconds * settings.ticksPerSecond) scheduleNextAttempt();
      return;
    }
    if (state.status !== 'playing') return;
    state.tick++;
    const attempt = state.current;
    attempt.elapsedTicks++;
    if (!settings.mapManaged) {
      shot.tick();
      onProgress(Math.min(1, attempt.elapsedTicks / (settings.attemptSeconds * settings.ticksPerSecond)));
      const ballMoved = !isAtPenaltySpot(ball()?.pos, attempt.initialBallPosition);
      if ((attempt.kicked || ballMoved) && detectMiss()) return;
    }
    if (!attempt.kicked && !attempt.touched && runup.sample({ position: disc(attempt.taker.playerId)?.pos,
      velocity: disc(attempt.taker.playerId)?.speed, ballPosition: ball()?.pos, tick: state.tick })) {
      attempt.runupWarnings++;
      announce('shootout.runup', { name: getPlayerDisplayName(attempt.taker, getSession(attempt.taker.playerId)) });
      if (attempt.runupWarnings >= 2) { resolve(false, 'runup_repeat'); return; }
      state.status = 'retry';
      pauseOwned = true;
      state.paused = true;
      setPaused(true);
      later(() => retryAttempt(attempt), runupSettings.retryPauseSeconds * 1000);
      return;
    }
    if (!settings.mapManaged && attempt.elapsedTicks >= Math.ceil(settings.attemptSeconds * settings.ticksPerSecond)
      && !attempt.kicked && isInPenaltyStartZone(ball()?.pos, attempt.initialBallPosition)) resolve(false, 'timeout');
  }
  function handlePlayerBallKick(id) {
    const attempt = state.current, d = disc(id), b = ball();
    if (settings.mapManaged) {
      if (!state.active || state.status !== 'playing' || id !== attempt?.taker.playerId) return false;
      if (!attempt.kicked) {
        attempt.touched = true;
        attempt.kicked = true;
        attempt.kickTick = attempt.elapsedTicks;
        onKick({ playerId: id, teamId: attempt.teamId, number: attempt.number, kind: 'native' });
      }
      return true;
    }
    if (state.active && state.status === 'playing' && d?.pos && b?.pos
      && Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y) <= (d.radius ?? 15) + (b.radius ?? 7.8) + 4) shot.contact(id);
    if (!state.active || state.status !== 'playing' || id !== attempt?.taker.playerId
      || !d?.pos || !b?.pos || Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y)
        > (d.radius ?? 15) + (b.radius ?? 7.8) + 4) return false;
    if (!attempt.kicked) {
      if (!shot.isActiveFor(id)) shot.start({ playerId: id, ballDiscId: settings.ballDiscId,
        origin: attempt.initialBallPosition });
      attempt.touched = true;
      return shot.kick(id);
    }
    return true;
  }
  function handleTeamGoal(scoringTeam, _goalId, _goal, ballDiscId) {
    if (!state.active || state.transitioning) return false;
    if (settings.mapManaged) {
      if (state.status !== 'playing' || ![1, 2].includes(scoringTeam)) return false;
      // Every score comes from the stadium: the shot or its physical clock.
      // Do not depend on reported disc IDs (native callbacks can report the next disc).
      const scored = scoringTeam === state.current.teamId;
      return resolve(scored, scored ? 'goal' : 'map_miss');
    }
    if (state.status === 'scoring_miss' && ballDiscId === missDiscId
      && scoringTeam === 3 - state.current.teamId) {
      scheduleNextAttempt();
      return true;
    }
    if (state.status !== 'playing') return false;
    // The penalty stadiums contain helper discs that may also cross a native
    // goal. Only the actual shootout ball is allowed to resolve an attempt.
    if (ballDiscId !== settings.ballDiscId) return false;
    const scored = scoringTeam === state.current.teamId;
    return resolve(scored, scored ? 'goal' : 'own_goal');
  }
  function detectMiss() {
    const b = ball(), attempt = state.current;
    if (!b?.pos || !b.speed || !attempt || shot.isActive()) return false;
    const a = reboundSegment?.v0?.pos, z = reboundSegment?.v1?.pos;
    if (a && z && Math.abs(a.x - z.x) < 0.01 && b.pos.x + (b.radius ?? 7.8) >= a.x
      && b.pos.y >= Math.min(a.y, z.y) && b.pos.y <= Math.max(a.y, z.y)) attempt.reachedReboundLine = true;
    let reason = null;
    if (b.pos.x >= settings.goalMouthX && Math.abs(b.pos.y) > settings.goalHalfWidth) reason = 'wide';
    else if (Math.abs(b.pos.y) > settings.pitchHalfHeight) reason = 'out';
    else if (attempt.reachedReboundLine && b.speed.x < -0.1) reason = 'saved';
    else if (attempt.launchPosition && b.pos.x < attempt.launchPosition.x - (b.radius ?? 7.8)
      && b.speed.x < -0.1) reason = 'backwards';
    else if (Math.hypot(b.speed.x, b.speed.y) < 0.05 && attempt.elapsedTicks > (attempt.kickTick ?? 0) + 6) reason = 'stopped';
    return reason ? resolve(false, reason, { nativeMiss: true }) : false;
  }
  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    const ballContact = (discId1 === settings.ballDiscId && playerId1 == null)
      || (discId2 === settings.ballDiscId && playerId2 == null);
    if (!state.active || state.status !== 'playing' || !ballContact) return;
    const id = discId1 === settings.ballDiscId && playerId1 == null ? playerId2 : playerId1;
    if (settings.mapManaged) {
      if (id === state.current?.taker.playerId) state.current.touched = true;
      return;
    }
    if (id != null) {
      shot.contact(id);
      if (id === state.current.taker.playerId && !state.current.kicked && !state.current.touched) {
        state.current.touched = true;
        shot.start({ playerId: id, ballDiscId: settings.ballDiscId, origin: state.current.initialBallPosition });
        onContact({ playerId: id, ballDiscId: settings.ballDiscId });
      }
    }
    // Collision callbacks run after velocity response; at the keeper's line
    // detect the rebound before the next tick can move it back past x=400.
    detectMiss();
  }
  function handlePlayerLeave(leaver) {
    const leaverId = leaver?.id ?? leaver;
    if (shot.isActiveFor(leaverId)) shot.cancel();
    if (!state.active) return;
    removeFromOrder(leaverId);
    if (state.current?.keeper?.playerId !== leaverId) return;
    // Some room implementations emit PlayerLeave before removing the player
    // from getPlayerList(). Never select that departing goalkeeper again.
    state.current.keeper = chooseKeeper(3 - state.current.teamId, leaverId);
    const room = getRoom(), game = room?.gameState, stadium = room?.stadium, attempt = state.current;
    // The leave event must finish before a replacement's native team event.
    // Nested team changes allocate different avatar/disc slots on clients.
    // A microtask also runs while paused, without waiting for a physics tick.
    queueMicrotask(() => {
      if (!state.active || state.current !== attempt || getRoom() !== room
        || room?.gameState !== game || room?.stadium !== stadium) return;
      syncTeams();
      const id = attempt.keeper?.playerId;
      const position = settings.mapManaged ? attempt.keeperSpawn ?? settings.keeperPosition : settings.keeperPosition;
      if (id != null && player(id)) room?.setPlayerDiscProperties?.(id, { ...position, xspeed: 0, yspeed: 0 });
    });
    // A departed taker is intentionally not replaced: their clock continues.
  }
  function handleGamePauseChange(value) {
    state.paused = Boolean(value);
    if (state.status === 'retry' && !value) pauseOwned = false;
  }
  function cancel(reason = 'cancelled') {
    if (!state.active) return;
    shot.cancel();
    cancelTimer();
    state.active = false;
    state.status = 'cancelled';
    pendingTransition = null;
    if (pauseOwned) { pauseOwned = false; setPaused(false); }
    onCancelled({ reason, score: { ...state.score }, history: clone(state.history) });
  }
  return { state, settings, start, cancel, forfeit(winner) {
    // An already clinched shootout result outranks a subsequent empty roster.
    const decided = getShootoutWinner(state.score, state.attempts, settings.initialAttempts);
    return finishSeries(decided ?? winner, decided ? null : 'forfeit');
  },
    replacePlayer(oldId, newId) {
      for (const order of Object.values(state.orders)) replacePlayerReferences(order, oldId, newId);
      replacePlayerReferences(state.current, oldId, newId);
      shot.replacePlayer(oldId, newId);
    },
    finalize: () => cancel('finalized'),
    handleGameTick, handleGameStart, handlePositionsReset, handleTeamGoal, handlePlayerBallKick, handleCollisionDiscVsDisc,
    handlePlayerLeave, handlePlayerTeamChange: syncTeams, handlePlayerJoin: syncTeams,
    handleGamePauseChange, isActive: () => state.active, getBall: ball,
    getBallDiscId: () => settings.ballDiscId };
}

module.exports = { createShootoutSystem, buildShootoutOrder, getShootoutWinner };
