const defaults = require('../../../config/rules/referee.config');
const { announceGameplay } = require('../../i18n/gameplay');
const { normalizeLanguage, t } = require('../../i18n');
const { captureRefereeSnapshot } = require('./referee-snapshot');
const { assessAttack, assessPosition, predictShot, penaltyDistance, distance } = require('./referee-geometry');
const { createAdvantageObservation, assessAdvantage, isUsableShot, isAdvantageAttacking } = require('./advantage-assessment');

function createRefereeSystem({ getRoom, getCurrentMapType, getAssignments = () => [],
  getFormationSlots = () => [],
  isRestartActive = () => false,
  isCardExempt = () => false,
  isPositionExempt = () => false,
  isPlayerExcluded = () => false,
  getIdentity = id => id, getLanguage = () => 'tr', avatars = null, config = {}, onRestart = () => {},
  getPlayerName = (_id, fallback) => fallback,
  onDecision = () => {}, onSendOff = () => false, onPositionSample = () => {}, scheduleTimeout = setTimeout,
  runAfterGameTick = callback => callback(),
  cancelTimeout = clearTimeout } = {}) {
  const settings = { ...defaults, ...config, field: { ...defaults.field, ...config.field },
    positions: { ...defaults.positions, ...config.positions } };
  const discipline = new Map();
  const positioning = new Map();
  const identities = new Map();
  const arrows = new Map();
  const displays = new Map();
  const cardQueue = [];
  let pending = null;
  let afterGoal = false;
  let paused = false;
  let tick = 0;
  let positionTicks = 0;
  let generation = 0;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const enabled = () => settings.enabled && ['match', 'little_match'].includes(getCurrentMapType());
  const snapshot = () => captureRefereeSnapshot(getRoom(), { isPlayerExcluded });
  function identity(id) {
    if (!identities.has(id)) identities.set(id, getIdentity(id));
    return identities.get(id);
  }
  function currentPlayer(key) { return players().find(p => identity(p.id) === key); }
  function announce(key, params = {}, id = null) { announceGameplay(getRoom(), getLanguage, key, params, id); }
  function setAvatar(id, layer, value) {
    if (avatars) avatars.set(id, layer, value);
    else getRoom()?.setPlayerAvatar?.(id, value, true);
  }
  function clearAvatar(id, layer, previous) {
    if (avatars) avatars.clear(id, layer);
    else getRoom()?.setPlayerAvatar?.(id, previous ?? null, true);
  }
  function ledger(key) {
    if (!discipline.has(key)) discipline.set(key, { warnings: 0, yellows: 0, sentOff: false });
    return discipline.get(key);
  }
  function decideFoul(candidate) {
    const state = candidate.snapshot ?? snapshot();
    const attack = assessAttack(state, candidate.victimId, candidate.offenderId, settings);
    if (!attack || attack.ballDistance > settings.foulBallRadius) {
      return { isFoul: false, sanction: 'none', reason: 'away_from_ball' };
    }
    const cardExempt = isCardExempt(candidate.offenderId) === true;
    const record = cardExempt ? { warnings: 0 } : ledger(identity(candidate.offenderId));
    const red = attack.control && attack.progressing && attack.areaDistance <= settings.dangerousDistance
      && Math.abs(attack.y) <= 480 && attack.coveringDefenders <= settings.cardRedMaxDefenders;
    const promising = attack.control && attack.progressing && attack.attackingX >= settings.cardAttackStartX
      && Math.abs(attack.y) <= settings.cardAttackHalfWidth
      && (attack.coveringDefenders <= settings.cardYellowMaxDefenders
        || attack.nearbyAttackers > attack.nearbyDefenders);
    return { isFoul: true, sanction: cardExempt ? 'none'
      : red ? 'red' : promising || record.warnings >= 2 ? 'yellow' : 'warning',
      reason: red ? 'denying_goal_opportunity' : promising ? 'stopping_promising_attack'
        : record.warnings >= 2 ? 'repeated_fouls' : 'ordinary_foul', assessment: attack };
  }
  function queueCard(foul) {
    if (isCardExempt(foul.offenderId) === true) return false;
    const key = identity(foul.offenderId);
    const record = ledger(key);
    if (record.sentOff) return true;
    let sanction = foul.decision?.sanction;
    let secondYellow = false;
    if (sanction === 'warning' && ++record.warnings >= 3) sanction = 'yellow';
    if (sanction === 'yellow') {
      record.warnings = 0;
      secondYellow = ++record.yellows >= 2;
      if (secondYellow) sanction = 'red';
    }
    if (sanction === 'red') record.sentOff = true;
    if (['warning', 'yellow', 'red'].includes(sanction)) cardQueue.push({ key, foul, sanction, secondYellow });
    return sanction === 'red';
  }
  function showCards({ display: showAvatar = true } = {}) {
    for (const entry of cardQueue.splice(0)) {
      const { key, foul, sanction, secondYellow } = entry;
      const player = currentPlayer(key);
      const id = player?.id ?? foul.offenderId;
      for (const recipient of sanction === 'warning' ? [] : players()) {
        getRoom()?.sendAnnouncement?.(
          t(normalizeLanguage(getLanguage(recipient.id)), `referee.card.${sanction}`,
            { name: getPlayerName(id, foul.offenderName) }),
          recipient.id, sanction === 'red' ? 0xe74c3c : 0xf1c40f, 'normal', 1);
      }
      const exitHandled = sanction === 'red' && onSendOff(id, foul, settings.cardSeconds);
      onDecision({ type: 'card_awarded', sanction, secondYellow, playerId: id, identity: key, foul });
      if (!showAvatar || !player || sanction === 'warning') continue;
      const old = displays.get(id);
      if (old) { cancelTimeout(old.timer); cancelTimeout(old.switchTimer); }
      const display = { key, red: old?.red || sanction === 'red',
        avatar: old?.avatar ?? player.headlessAvatar ?? player.avatar ?? null, timer: null, switchTimer: null };
      displays.set(id, display);
      const expectedGeneration = generation;
      const stagedRed = secondYellow && !old?.red;
      setAvatar(id, 'card', display.red && !stagedRed ? '🟥' : '🟨');
      if (stagedRed) {
        display.switchTimer = scheduleTimeout(() => {
          if (generation !== expectedGeneration || displays.get(id) !== display
            || currentPlayer(key) !== player) return;
          display.switchTimer = null;
          setAvatar(id, 'card', '🟥');
        }, settings.cardSeconds * 500);
        display.switchTimer?.unref?.();
      }
      display.timer = scheduleTimeout(() => {
        if (generation !== expectedGeneration || displays.get(id) !== display) return;
        cancelTimeout(display.switchTimer);
        displays.delete(id);
        if (display.red && !exitHandled) getRoom()?.kickPlayer?.(id, getLanguage(id) === 'en' ? 'Red card.' : 'Kırmızı kart.', false);
        else clearAvatar(id, 'card', display.avatar);
      }, settings.cardSeconds * 1000);
      display.timer?.unref?.();
    }
  }
  function finish(reason, restart) {
    const foul = pending?.foul;
    if (!foul) return false;
    pending = null;
    onDecision({ type: restart ? 'advantage_recalled' : 'advantage_completed', reason, foul });
    if (restart) onRestart(foul);
    if (reason === 'goal') afterGoal = true;
    else if (restart) showCards();
    return true;
  }
  function hasAdvantage(foul, state = snapshot()) {
    const ball = state.ball;
    if (!ball?.pos) return false;
    if (predictShot(state, foul.victimTeamId, settings)) return true;
    const attack = assessAttack(state, foul.victimId, foul.offenderId, settings);
    const openChance = attack?.control && attack.progressing
      && attack.areaDistance <= settings.dangerousDistance
      && attack.openLanes >= settings.minimumOpenGoalLanes;
    if (attack?.areaDistance === 0) return Boolean(openChance);
    if (openChance) return true;
    let friendly = Infinity;
    let opponent = Infinity;
    for (const p of state.players) {
      if (!p.pos || ![1, 2].includes(p.teamId)) continue;
      // Anticipate where the ball will be: a nearby but escaping ball is not possession.
      const target = { x: ball.pos.x + (ball.speed?.x ?? 0) * settings.possessionLookaheadTicks,
        y: ball.pos.y + (ball.speed?.y ?? 0) * settings.possessionLookaheadTicks };
      const future = { x: p.pos.x + (p.speed?.x ?? 0) * settings.possessionLookaheadTicks,
        y: p.pos.y + (p.speed?.y ?? 0) * settings.possessionLookaheadTicks };
      const separation = distance(future, target);
      if (p.teamId === foul.victimTeamId) friendly = Math.min(friendly, separation);
      else opponent = Math.min(opponent, separation);
    }
    return friendly <= settings.possessionDistance && friendly + settings.possessionMargin < opponent;
  }
  function ownGoalDanger(foul, state = snapshot()) {
    return predictShot(state, foul.victimTeamId, settings, { ownGoal: true });
  }
  function preferredRestart(originalFoul, foul) {
    // A foul by the advantage beneficiary recalls their original restart.
    if (foul.offenderTeamId === originalFoul.victimTeamId) return originalFoul;
    const restartValue = event => {
      const pos = event.position;
      if (!pos) return -Infinity;
      return penaltyDistance(pos, foul.victimTeamId, settings) === 0 ? Infinity
        : -penaltyDistance(pos, foul.victimTeamId, settings);
    };
    return restartValue(foul) > restartValue(originalFoul) ? foul : originalFoul;
  }
  function handleFoul(foul) {
    if (!enabled()) return onRestart(foul);
    const red = queueCard(foul);
    // Direct reds and second yellows always stop play before any advantage
    // assessment, even with an open goal or a shot already travelling.
    if (red) {
      if (pending) {
        pending.foul = preferredRestart(pending.foul, foul);
        finish('red_card_foul', true);
      } else {
        onRestart(foul);
        showCards();
      }
      return;
    }
    if (pending) {
      if (foul.offenderTeamId === pending.foul.victimTeamId) {
        finish('beneficiary_foul', true);
        return;
      }
      const originalFoul = pending.foul;
      // Keep the better restart, but assess the actual new foul afresh. In
      // particular, a new penalty must not be replaced by an old midfield FK.
      const attackingTeam = foul.victimTeamId;
      const restart = preferredRestart(originalFoul, foul);
      const state = foul.snapshot ?? snapshot();
      const victim = state.players.find(p => p.id === foul.victimId);
      const ownAreaFoul = victim?.pos
        && penaltyDistance(victim.pos, attackingTeam === 1 ? 2 : 1, settings) === 0;
      onDecision({ type: 'additional_advantage_foul', foul, originalFoul });
      pending.foul = restart;
      if (ownAreaFoul || ownGoalDanger(foul, state) || !hasAdvantage(foul, state)) {
        finish('new_foul_no_advantage', true);
      } else startAdvantage(foul, state, restart);
      return;
    }
    const state = foul.snapshot ?? snapshot();
    const victim = state.players.find(p => p.id === foul.victimId);
    const ownAreaFoul = victim?.pos
      && penaltyDistance(victim.pos, foul.victimTeamId === 1 ? 2 : 1, settings) === 0;
    if (ownAreaFoul || ownGoalDanger(foul, state) || !hasAdvantage(foul, state)) {
      onRestart(foul);
      showCards();
      return;
    }
    startAdvantage(foul, state);
  }
  function startAdvantage(foul, state, restart = foul) {
    pending = { foul: restart, assessmentFoul: foul,
      attacking: isAdvantageAttacking(state, foul, settings),
      observation: createAdvantageObservation(state, foul, tick, settings),
      expires: tick + Math.round(settings.advantageSeconds * settings.ticksPerSecond), lostTicks: 0 };
    announce('gameplay.advantage.played');
    onDecision({ type: 'advantage_started', foul, attacking: pending.attacking });
  }
  function shouldRecallOnTouch(playerId, expectedFoul = pending?.assessmentFoul) {
    if (!pending || paused) return false;
    if (pending.assessmentFoul !== expectedFoul) return false;
    const player = players().find(p => p.id === playerId);
    const teamId = typeof player?.team === 'object' ? player.team.id : player?.team;
    return teamId === pending.foul.offenderTeamId;
  }
  function handleTouch(playerId, expectedFoul = pending?.assessmentFoul) {
    return shouldRecallOnTouch(playerId, expectedFoul) ? finish('opponent_touch', true) : false;
  }
  function handleKick(playerId, expectedFoul = pending?.assessmentFoul) {
    if (!pending || paused || pending.assessmentFoul !== expectedFoul) return false;
    if (handleTouch(playerId, expectedFoul)) return true;
    if (isUsableShot(snapshot(), pending.assessmentFoul, playerId, settings)) finish('usable_shot', false);
    return false;
  }
  function handleAction(reason) {
    if (finish(reason, true)) return true;
    // Fulfilled advantages still owe every offender their sanction.
    showCards();
    return false;
  }
  function handleGoal(teamId) {
    if (!pending) { if (cardQueue.length) afterGoal = true; return true; }
    const valid = teamId === pending.foul.victimTeamId;
    finish(valid ? 'goal' : 'opponent_goal', !valid);
    return valid;
  }
  function beforePhysics() {
    if (!enabled() || paused || getRoom()?.gameState?.state !== 1 || !pending) return;
    const state = snapshot();
    if (ownGoalDanger(pending.foul, state)) { finish('dangerous_opponent_shot', true); return; }
    const ball = state.ball;
    if (!ball?.pos) return;
    const x = ball.pos.x;
    const y = ball.pos.y;
    const radius = Math.max(0, Number(ball.radius) || 0);
    const field = settings.field;
    if (x < field.left - radius || x > field.right + radius
      || y < field.top - radius || y > field.bottom + radius) {
      const scoringTeam = x > field.right ? 1 : x < field.left ? 2 : null;
      if (scoringTeam === pending.foul.victimTeamId && Math.abs(y) < field.goalHalfWidth) return;
      finish('ball_out', true);
    }
  }
  function clearArrow(id) {
    const arrow = arrows.get(id);
    if (!arrow) return;
    arrows.delete(id);
    clearAvatar(id, 'position', arrow.avatar);
  }
  function expelForPosition(id, key, record) {
    if (record.expelled || isPositionExempt(id) === true) return;
    record.expelled = true;
    record.returnTicks = null;
    clearArrow(id);
    const room = getRoom(), game = room?.gameState, expectedGeneration = generation;
    const player = players().find(player => player.id === id);
    // Removing a player can end the match and pause physics. Finish the native
    // frame first so clients do not stop one physics step before the host.
    runAfterGameTick(() => {
      if (getRoom() !== room || room?.gameState !== game || generation !== expectedGeneration
        || !player || !players().includes(player) || identity(id) !== key) return;
      onDecision({ type: 'position_expelled', playerId: id, identity: key });
      room.kickPlayer?.(id, getLanguage(id) === 'en' ? 'Removed for repeated positional violations.' : 'Pozisyon kurallarına uymadığın için çıkarıldın.', false);
    });
  }
  function positionTick(state) {
    // Positional time advances only during active open play.
    positionTicks++;
    const halfInterval = Math.max(1, Math.round(settings.positions.arrowSeconds * settings.ticksPerSecond));
    if (!settings.positions.enabled) return;
    const active = new Set();
    state.assignments = getAssignments();
    state.formations = Object.fromEntries([1, 2].map(teamId => [teamId,
      getFormationSlots(teamId, state.assignments.find(a => a.teamId === teamId)?.formationId)]));
    for (const original of state.assignments) {
      const key = identity(original.playerId);
      const connected = currentPlayer(key);
      if (!connected) continue;
      const assignment = { ...original, playerId: connected.id };
      const assessment = assessPosition(assignment, state, settings);
      if (!assessment) continue;
      const id = assignment.playerId;
      active.add(id);
      const record = positioning.get(key) ?? { count: 0, scoreTotal: 0, samples: 0,
        expelled: false, returnTicks: null, outsideTicks: 0, episodeWarned: false, privateWarningsSent: 0 };
      positioning.set(key, record);
      record.samples++;
      record.scoreTotal += assessment.score;
      const outside = assessment.score < settings.positions.warningScore;
      if (!outside) {
        record.returnTicks = null;
        record.outsideTicks = 0;
        record.episodeWarned = false;
        record.privateWarningsSent = 0;
        clearArrow(id);
      } else {
        record.outsideTicks++;
        if (record.episodeWarned && record.returnTicks == null) record.returnTicks = 0;
        if (!isPositionExempt(id) && !record.expelled && record.returnTicks != null
          && ++record.returnTicks >= Math.round(settings.positions.returnSeconds * settings.ticksPerSecond)) {
          expelForPosition(id, key, record);
        }
      }
      if (outside && !record.expelled && !record.episodeWarned
        && record.outsideTicks >= Math.max(1, Math.round(settings.positions.outsideSeconds * settings.ticksPerSecond))) {
        record.episodeWarned = true;
        record.count++;
        clearArrow(id);
        record.returnTicks = 0;
        record.privateWarningsSent = 0;
      }
      if (!record.expelled && record.returnTicks != null) {
        const warningCount = record.privateWarningsSent ?? 0;
        const interval = Math.max(1, Math.round(settings.positions.returnSeconds * settings.ticksPerSecond / 3));
        if (!isPositionExempt(id) && warningCount < 3 && record.returnTicks >= warningCount * interval) {
          announce('gameplay.position.privateWarning', { name: getPlayerName(id, connected.name) }, id);
          record.privateWarningsSent = warningCount + 1;
        }
        let arrow = arrows.get(id);
        if (!arrow) {
          const player = players().find(p => p.id === id);
          arrow = { started: positionTicks, phase: -1, avatar: player?.headlessAvatar ?? player?.avatar ?? null };
          arrows.set(id, arrow);
        }
        const phase = Math.floor((positionTicks - arrow.started) / halfInterval);
        if (phase !== arrow.phase) {
          arrow.phase = phase;
          const pos = state.players.find(p => p.id === id).pos;
          const angle = Math.atan2(assessment.target.y - pos.y, assessment.target.x - pos.x);
          const symbols = ['➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️', '⬆️', '↗️'];
          setAvatar(id, 'position', phase % 2 === 0 ? '⚠️'
            : symbols[(Math.round(angle / (Math.PI / 4)) + 8) % 8]);
        }
      }
      onPositionSample({ playerId: id, identity: key, currentScore: assessment.score,
        averageScore: record.scoreTotal / record.samples, sampledTicks: record.samples,
        warnings: Math.min(record.count, 4), target: assessment.target, role: assignment.role,
        slotKey: assignment.slotKey });
    }
    for (const id of [...arrows.keys()]) if (!active.has(id)) clearArrow(id);
  }
  function handleGameTick() {
    const game = getRoom()?.gameState;
    if (!enabled() || !game || paused || game.pauseGameTickCounter > 0) return;
    // Countdown/goal celebrations cannot be used for positional discipline.
    if (![0, 1].includes(game.state)) return;
    tick++;
    if (pending && game.state === 1) {
      const state = snapshot();
      if (!pending.attacking && isAdvantageAttacking(state, pending.assessmentFoul, settings)) {
        pending.attacking = true;
        onDecision({ type: 'advantage_attack_started', foul: pending.assessmentFoul, attacking: true });
      }
      const achieved = assessAdvantage(pending.observation, state, pending.assessmentFoul, tick, settings);
      if (hasAdvantage(pending.assessmentFoul, state)) pending.lostTicks = 0;
      else pending.lostTicks++;
      if (achieved) finish(achieved, false);
      else if (pending.lostTicks >= settings.advantageLossGraceSeconds * settings.ticksPerSecond) {
        finish('lost_advantage', true);
      } else if (tick >= pending.expires) finish('no_realized_advantage', true);
    }
    // A set piece can force a player out of their role (e.g. a keeper taking
    // a penalty). Neither discipline nor compliance samples count this time.
    if (game.state === 1 && !isRestartActive()) positionTick(snapshot());
  }
  function resetAll() {
    generation++;
    pending = null;
    afterGoal = false;
    paused = false;
    tick = 0;
    positionTicks = 0;
    cardQueue.length = 0;
    discipline.clear();
    positioning.clear();
    for (const [id, display] of displays) {
      cancelTimeout(display.timer);
      cancelTimeout(display.switchTimer);
      clearAvatar(id, 'card', display.avatar);
    }
    displays.clear();
    for (const id of [...arrows.keys()]) clearArrow(id);
    identities.clear();
  }
  function handlePositionsReset() {
    if (afterGoal) { afterGoal = false; showCards(); }
  }
  function handleMatchEnd() {
    // Commit sanctions before match statistics finish or a shootout changes
    // stadiums. No avatar timer may be required to record a card.
    if (pending) {
      const foul = pending.foul;
      pending = null;
      onDecision({ type: 'advantage_completed', reason: 'match_end', foul });
    }
    afterGoal = false;
    showCards({ display: false });
  }
  function handlePlayerLeave(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    clearArrow(id);
    const display = displays.get(id);
    if (display) { cancelTimeout(display.timer); cancelTimeout(display.switchTimer); displays.delete(id); }
    // Auth-keyed discipline and positioning deliberately survive reconnects.
  }
  function handlePlayerJoin(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    // Numeric IDs may be recycled (notably by fake players). Keep historical
    // bindings for reconnecting lineup references, but a new join must bind
    // its ID to the current identity, never to the previous occupant's auth.
    const key = getIdentity(id);
    identities.set(id, key);
    if (enabled() && ledger(key).sentOff) getRoom()?.kickPlayer?.(id, getLanguage(id) === 'en' ? 'You were sent off in this match.' : 'Bu maçta kırmızı kart gördün.', false);
  }
  return { settings, decideFoul, handleFoul, shouldRecallOnTouch, handleTouch, handleKick, handleAction, handleGoal,
    cancelPendingRestart() {
      // An admin ball placement cancels the recalled restart, not earned
      // sanctions, positional warnings or the match's disciplinary ledger.
      if (!pending) return false;
      const foul = pending.foul; pending = null;
      onDecision({ type: 'advantage_completed', reason: 'admin_ball_center', foul });
      return true;
    },
    handlePositionChanged(id) {
      clearArrow(id);
      const record = positioning.get(identity(id));
      if (record) Object.assign(record, { outsideTicks: 0, returnTicks: null, episodeWarned: false });
      // Keep accumulated positional scores, warnings, cards and discipline.
    },
    clearPlayerDiscipline(id) { discipline.delete(identity(id)); },
    isTeamAttacking: foul => isAdvantageAttacking(foul.snapshot ?? snapshot(), foul, settings),
    getPendingFoul: () => pending?.assessmentFoul ?? null,
    replacePlayer(oldId, newId) {
      const { replacePlayerReferences } = require('../../room/players/player-transfer');
      const key = identity(oldId);
      handlePlayerLeave(oldId);
      identities.set(newId, key);
      replacePlayerReferences(pending, oldId, newId);
      for (const entry of cardQueue) replacePlayerReferences(entry.foul, oldId, newId);
    },
    beforePhysics, handleGameTick, handlePositionsReset, handleMatchEnd, handlePlayerLeave, handlePlayerJoin,
    handleGamePauseChange: value => { paused = Boolean(value); }, resetAll,
    getState: () => ({ pending, tick, warnings: new Map(positioning), discipline: new Map(discipline),
      queuedCards: cardQueue.map(c => ({ ...c })) }) };
}

module.exports = { createRefereeSystem };
