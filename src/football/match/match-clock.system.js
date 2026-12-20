const { t } = require('../../i18n');

function createMatchClockSystem({ getRoom, getCurrentMapType, isRestartActive,
  hasAdvantage = () => false, getRestartTeam = () => null, getRestartType = () => 'free_kick', getLanguage = () => 'tr',
  onFinished = () => {}, onAddedTime = () => {}, config = {} } = {}) {
  const settings = { ticksPerSecond: 60, durationSeconds: 900, attackLine: 0,
    controlDistance: 40, controlSeconds: 1, touchTolerance: 4,
    controlRelativeSpeed: 2.5, retreatFraction: 0.5, retreatSeconds: 0.75,
    recentAttackSeconds: 5, shotLookaheadSeconds: 2,
    goalLineX: 1600, goalHalfWidth: 160, ...config };
  const state = { running: false, paused: false, started: false, realTicks: 0,
    gameSeconds: 0, addedMinutes: 0, addedAnnounced: false, nextAnnouncement: settings.durationSeconds,
    lastAttackTeam: null, lastTouchTeam: null, finished: false,
    controlTicks: 0, retreatTicks: 0,
    possessionTeam: null, possessionTicks: 0,
    teamTouchTicks: { 1: null, 2: null }, awaitingAdvantage: false, pendingEnd: null };
  const stoppedTicks = {};
  const team = p => typeof p?.team === 'object' ? p.team.id : p?.team;
  let generation = 0;
  function settlePendingEnd() {
    if (!state.pendingEnd || state.paused || getCurrentMapType() !== 'match'
      || !getRoom()?.gameState) return false;
    return finish(state.pendingEnd);
  }
  function queuePendingEnd() {
    const scheduledGeneration = generation;
    // Wait for the complete restart/goal callback chain. Paused rooms do not
    // emit game ticks; resume must also be able to complete a pending whistle.
    Promise.resolve().then(() => {
      if (scheduledGeneration === generation) settlePendingEnd();
    });
  }
  function announce(key, params = {}, { color = 0x55aaff, style = 'bold' } = {}) {
    for (const p of getRoom()?.players ?? []) getRoom()?.sendAnnouncement?.(
      t(getLanguage(p.id), key, params), p.id, color, style, 1);
  }
  function finish(reason) {
    if (state.finished || !state.running) return false;
    state.finished = true;
    state.running = false;
    onFinished({ reason, realSeconds: state.realTicks / settings.ticksPerSecond,
      gameSeconds: state.gameSeconds });
    return true;
  }
  function attackingTeam() {
    const ball = getRoom()?.getBall?.();
    if (!ball?.pos || ![1, 2].includes(state.lastTouchTeam)) return null;
    const id = state.lastTouchTeam;
    const direction = id === 1 ? 1 : -1;
    if (ball.pos.x * direction >= settings.attackLine || shotThreat(ball, id)) return id;
    // A keeper/defender's glancing contact at the deadline must not erase the
    // attack which produced it. An old touch alone cannot grant another attack.
    const attacker = 3 - id, touchedAt = state.teamTouchTicks[attacker];
    if (touchedAt != null
      && !(state.possessionTeam === id
        && state.possessionTicks >= Math.ceil(settings.controlSeconds * settings.ticksPerSecond))
      && state.realTicks - touchedAt <= settings.recentAttackSeconds * settings.ticksPerSecond
      && ball.pos.x * -direction >= settings.attackLine) return attacker;
    return null;
  }
  function shotThreat(ball, attackingTeamId) {
    if (!ball?.pos || !ball.speed) return false;
    const direction = attackingTeamId === 1 ? 1 : -1;
    const speed = ball.speed.x * direction;
    const distance = settings.goalLineX - ball.pos.x * direction;
    if (!(speed > 0.1) || distance < 0) return false;
    const ticksToGoal = distance / speed;
    return ticksToGoal <= settings.shotLookaheadSeconds * settings.ticksPerSecond
      && Math.abs(ball.pos.y + ball.speed.y * ticksToGoal)
        <= settings.goalHalfWidth + (ball.radius ?? 7.8) + 40;
  }
  function controlledBy(id, ball) {
    if (!ball?.pos || ![1, 2].includes(id) || shotThreat(ball, 3 - id)) return false;
    return (getRoom()?.players ?? []).some(p => {
      if (team(p) !== id) return false;
      const disc = p.disc ?? getRoom()?.getPlayerDisc?.(p.id);
      return disc?.pos && Math.hypot(disc.pos.x - ball.pos.x,
        disc.pos.y - ball.pos.y) <= settings.controlDistance
        && Math.hypot((ball.speed?.x ?? 0) - (disc.speed?.x ?? 0),
          (ball.speed?.y ?? 0) - (disc.speed?.y ?? 0)) <= settings.controlRelativeSpeed;
    });
  }
  function handleGameTick() {
    const game = getRoom()?.gameState;
    if (!state.running || state.finished || getCurrentMapType() !== 'match'
      || !game) return;
    if (state.pendingEnd) { settlePendingEnd(); return; }
    if (state.paused || game.pauseGameTickCounter > 0) return;
    const nativeTime = Number(game.timeElapsed);
    if (!state.started) {
      if (!(nativeTime > 0)) return;
      state.started = true;
    }
    state.gameSeconds = Math.max(state.gameSeconds, Number.isFinite(nativeTime) ? nativeTime : 0);
    // Count only live regulation play, never restarts, celebrations or pauses.
    if (game.state === 1 && !isRestartActive()) {
      state.realTicks++;
      const possession = controlledBy(state.lastTouchTeam, getRoom()?.getBall?.())
        ? state.lastTouchTeam : null;
      state.possessionTicks = possession == null ? 0
        : possession === state.possessionTeam ? state.possessionTicks + 1 : 1;
      state.possessionTeam = possession;
    } else {
      const reason = isRestartActive() ? (getRestartType() ?? 'restart')
        : game.state === 2 ? 'celebration' : 'kickoff';
      stoppedTicks[reason] = (stoppedTicks[reason] ?? 0) + 1;
      state.possessionTicks = 0;
      state.possessionTeam = null;
      state.controlTicks = state.retreatTicks = 0;
    }
    const remaining = settings.durationSeconds - state.realTicks / settings.ticksPerSecond;
    if (remaining > 0) {
      if (state.gameSeconds >= state.nextAnnouncement) {
        // Check each native minute, independently of the displayed estimate.
        // Elapsed overtime + rounded live time left gives the new total label;
        // it never changes the actual live-play deadline.
        const elapsedMinutes = Math.floor((state.gameSeconds - settings.durationSeconds) / 60);
        state.nextAnnouncement = settings.durationSeconds + (elapsedMinutes + 1) * 60;
        if (!state.addedAnnounced || remaining > 30) {
          state.addedMinutes = elapsedMinutes + Math.round(remaining / 60);
          state.addedAnnounced = true;
          onAddedTime({ gameSeconds: state.gameSeconds,
            activeSeconds: state.realTicks / settings.ticksPerSecond,
            remainingSeconds: remaining, addedMinutes: state.addedMinutes,
            stoppedSeconds: Object.fromEntries(Object.entries(stoppedTicks)
              .map(([kind, ticks]) => [kind, ticks / settings.ticksPerSecond])) });
          announce('matchClock.added', { minutes: settings.durationSeconds / 60, added: state.addedMinutes });
        }
      }
      return;
    }
    if (game.state !== 1) return;
    if (hasAdvantage()) { state.awaitingAdvantage = true; return; }
    if (isRestartActive() && (getRestartType() === 'penalty'
      || (state.awaitingAdvantage && getRestartType() === 'free_kick'))) return;
    state.awaitingAdvantage = false;
    if (state.lastAttackTeam == null) {
      let attack = attackingTeam();
      if (isRestartActive()) {
        const id = getRestartTeam(), position = getRoom()?.getBall?.()?.pos;
        attack = ['corner', 'free_kick', 'penalty'].includes(getRestartType()) && [1, 2].includes(id) && position
          && position.x * (id === 1 ? 1 : -1) >= settings.attackLine ? id : null;
      }
      if (!attack) { finish('time'); return; }
      state.lastAttackTeam = attack;
      announce('matchClock.lastAttack', {}, { color: 0xffffff, style: 'normal' });
    }
    if (isRestartActive()) return;
    const ball = getRoom()?.getBall?.();
    const threat = shotThreat(ball, state.lastAttackTeam);
    const retreated = ball?.pos && ball.pos.x * (state.lastAttackTeam === 1 ? 1 : -1)
      <= settings.goalLineX * settings.retreatFraction;
    state.retreatTicks = retreated && !threat ? state.retreatTicks + 1 : 0;
    if (state.retreatTicks >= Math.ceil(settings.retreatSeconds * settings.ticksPerSecond)) {
      finish('attack_ended');
      return;
    }
  }
  return { state, settings, handleGameTick, finish,
    handleGameStart() {
      generation++;
      for (const key of Object.keys(stoppedTicks)) delete stoppedTicks[key];
      Object.assign(state, { running: getCurrentMapType() === 'match',
        paused: false, started: false, realTicks: 0, gameSeconds: 0, addedMinutes: 0, addedAnnounced: false,
        nextAnnouncement: settings.durationSeconds, lastAttackTeam: null,
        lastTouchTeam: null, finished: false, controlTicks: 0, retreatTicks: 0,
        possessionTeam: null, possessionTicks: 0,
        teamTouchTicks: { 1: null, 2: null }, awaitingAdvantage: false, pendingEnd: null });
    },
    handleGameStop() { generation++; state.running = false; },
    handleGamePauseChange(value) {
      state.paused = Boolean(value);
      if (!state.paused && state.pendingEnd) queuePendingEnd();
    },
    handleTouch(playerId) {
      const p = getRoom()?.getPlayer?.(playerId);
      const id = team(p);
      if (!state.running || ![1, 2].includes(id)) return false;
      const ball = getRoom()?.getBall?.();
      const disc = p.disc ?? getRoom()?.getPlayerDisc?.(playerId);
      if (!ball?.pos || !disc?.pos || Math.hypot(disc.pos.x - ball.pos.x,
        disc.pos.y - ball.pos.y) > (disc.radius ?? 15) + (ball.radius ?? 7.8)
          + settings.touchTolerance) return false;
      state.lastTouchTeam = id;
      state.teamTouchTicks[id] = state.realTicks;
      if (id === state.lastAttackTeam) state.controlTicks = 0;
      return false;
    },
    handleStoppage(teamId, kind = 'free_kick') {
      if (!state.running || !state.lastAttackTeam) return false;
      state.controlTicks = 0;
      if (teamId !== state.lastAttackTeam || !['corner', 'free_kick', 'penalty'].includes(kind)) {
        state.pendingEnd = teamId !== state.lastAttackTeam ? 'defending_restart' : 'attack_stopped';
        queuePendingEnd();
      }
      return false;
    },
    handleGoal() {
      if (state.running && state.lastAttackTeam) {
        state.pendingEnd = 'last_attack_goal';
        queuePendingEnd();
      }
      return false;
    },
  };
}

module.exports = { createMatchClockSystem };
