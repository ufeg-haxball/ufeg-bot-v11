const defaults = require('../../../config/rules/referee.config');
const { announceGameplay } = require('../../i18n/gameplay');
const { normalizeLanguage, t } = require('../../i18n');
const { captureRefereeSnapshot } = require('./referee-snapshot');
const { assessAttack, assessPosition, penaltyDistance, distance } = require('./referee-geometry');
const { observe, assessAdvantage, isUsableShot } = require('./advantage-assessment');

function createRefereeSystem({ getRoom, getCurrentMapType, getAssignments = () => [],
  getMatchId = () => null, getSpinTicks = () => undefined, isOffside = () => false,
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
  const history = [];
  let seen = new WeakSet();
  const seenSlides = new Set();
  const snapshot = () => {
    const state = captureRefereeSnapshot(getRoom(), { isPlayerExcluded });
    if (state.ball) state.ball.spinTicks = getSpinTicks();
    return state;
  };
  function trace(reason, foul, state, view) {
    if (!settings.diagnostics) return;
    const b = state?.ball?.pos ?? getRoom()?.getBall?.()?.pos;
    const origin = pending?.observation.origin ?? foul.snapshot?.ball?.pos ?? b;
    const team = foul.victimTeamId;
    const d = foul.position && penaltyDistance(foul.position,team,settings);
    history.push({ matchId: getMatchId() ?? generation, generation, tick, event: foul.id, reason, F: {...foul.position}, B0: {...origin},
      ball: {...b}, dx: b && origin && (b.x-origin.x)*(team===1?1:-1), d,
      receiver: view?.control?.id, margin: view?.control?.margin, lanes: foul.decision?.assessment?.openLanes,
      reckless: Boolean(foul.decision?.reckless), order: foul.order, card: foul.decision?.sanction, restart: d===0?'penalty':'free_kick' });
    if (history.length > 128) history.shift();
  }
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
    const v = candidate.victimVelocity;
    const speed = v && Math.hypot(v.x,v.y);
    const dx = candidate.victimPosition?.x-candidate.offenderPosition?.x;
    const dy = candidate.victimPosition?.y-candidate.offenderPosition?.y;
    const reckless = Boolean(candidate.impactSpeed >= 4.5 && speed >= 0.35
      && (dx*v.x+dy*v.y) / (speed*Math.hypot(dx,dy)) >= 0.8);
    const red = attack.openLanes >= settings.minimumOpenGoalLanes && attack.control && attack.progressing && attack.areaDistance <= settings.dangerousDistance
      && Math.abs(attack.y) <= 480 && attack.coveringDefenders <= settings.cardRedMaxDefenders;
    const promising = attack.control && attack.progressing && attack.attackingX >= settings.cardAttackStartX
      && Math.abs(attack.y) <= settings.cardAttackHalfWidth
      && (attack.coveringDefenders <= settings.cardYellowMaxDefenders
        || attack.nearbyAttackers > attack.nearbyDefenders);
    return { isFoul: true, reckless, sanction: cardExempt ? 'none'
      : red ? 'red' : promising || (reckless && settings.recklessYellow) || record.warnings >= 2 ? 'yellow' : 'warning',
      reason: red ? 'denying_goal_opportunity' : promising ? 'stopping_promising_attack'
        : reckless && settings.recklessYellow ? 'reckless' : record.warnings >= 2 ? 'repeated_fouls' : 'ordinary_foul', assessment: attack };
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
      const reused = !player && players().some(p => p.id === foul.offenderId);
      const id = reused ? null : player?.id ?? foul.offenderId;
      for (const recipient of sanction === 'warning' ? [] : players()) {
        require('../../i18n/message-theme').sendTranslated(getRoom(),
          normalizeLanguage(getLanguage(recipient.id)), `referee.card.${sanction}`,
          { name: reused ? foul.offenderName : getPlayerName(id, foul.offenderName) }, recipient.id,
          { color: sanction === 'red' ? 0xff4242 : 0xedca2d, style: 'normal', sound: 1 });
      }
      const exitHandled = sanction === 'red' && player && onSendOff(id, foul, settings.cardSeconds);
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
        if (currentPlayer(key) !== player) return;
        if (display.red && !exitHandled) getRoom()?.kickPlayer?.(id, getLanguage(id) === 'en' ? 'Red card.' : 'Kırmızı kart.', false);
        else clearAvatar(id, 'card', display.avatar);
      }, settings.cardSeconds * 1000);
      display.timer?.unref?.();
    }
  }
  function finish(reason, restart) {
    const foul = pending?.foul;
    if (!foul) return false;
    trace(reason, foul, null, pending.view);
    pending = null;
    onDecision({ type: restart ? 'advantage_recalled' : 'advantage_completed', reason, foul });
    if (reason === 'goal') afterGoal = true;
    else if (restart) { showCards(); onRestart(foul); }
    return true;
  }
  function preferredRestart(first, next) {
    const team = first.victimTeamId;
    if (team !== next.victimTeamId || !next.position) return first;
    if (!first.position) return next;
    const a = penaltyDistance(first.position, team, settings);
    const b = penaltyDistance(next.position, team, settings);
    return b < a || (b === a && b > 0 && Math.abs(next.position.y) < Math.abs(first.position.y)) ? next : first;
  }

  function handleFoul(foul, whistle) {
    if (!enabled()) { whistle?.(); return onRestart(foul); }
    if (seen.has(foul)) return;
    seen.add(foul);
    if (foul.slideId != null && foul.source === 'slide') {
      if (seenSlides.has(foul.slideId)) return;
      seenSlides.add(foul.slideId);
    }
    const red = queueCard(foul);
    if (foul.goalAdvantage) {
      trace('goal', foul);
      afterGoal = true;
      return;
    }
    const team = foul.victimTeamId;
    const first = pending?.foul;
    const restart = first ? preferredRestart(first, foul) : foul;
    const state = snapshot();
    const victim = (foul.snapshot ?? state).players.find(p => p.id === foul.victimId);
    const own = p => p && penaltyDistance(p,3-team,settings) === 0;
    const view = observe(state, team, settings, isOffside);
    const penalty = restart.position && penaltyDistance(restart.position,team,settings) === 0;
    const expires = pending?.expires ?? tick + Math.round(settings.advantageSeconds*settings.ticksPerSecond);
    const pkEnd = penalty ? pending?.pkEnd ?? tick+90 : null;
    const noGain = penalty ? !view.flight || tick+view.eta > pkEnd : !view.flight && !view.control;
    const reason = red ? 'red_card_foul' : first && first.victimTeamId !== team ? 'beneficiary_foul'
      : own(victim?.pos) || own(foul.position) || view.ownDanger ? 'unsafe'
      : noGain || tick >= expires ? 'no_gain' : null;
    if (pending) {
      pending.foul = restart;
      onDecision({ type: 'additional_advantage_foul', foul, originalFoul: first });
    }
    if (reason) {
      whistle?.();
      if (pending) finish(reason, true);
      else {
        trace(reason, foul, state, view);
        showCards();
        onRestart(restart);
      }
      return;
    }
    pending = { foul: restart, assessmentFoul: foul, expires, pkEnd, lostTicks: 0, view,
      attacking: Boolean(view.flight || view.attacking),
      observation: { started: tick, origin: { ...state.ball.pos }, receiverId: view.control?.id ?? foul.victimId,
        controllerId: null, controlTicks: 0, safeControlTicks: 0, retreat: 0 } };
    trace('watch',foul,state,view);
    if (!first) announce('gameplay.advantage.played');
    onDecision({ type: 'advantage_started', foul, attacking: pending.attacking });
  }

  function shouldRecallOnTouch(id, expected = pending?.assessmentFoul) {
    if (!pending || paused || pending.assessmentFoul !== expected || isPlayerExcluded(id)) return false;
    const player = players().find(p => p.id === id);
    return (player?.team?.id ?? player?.team) === pending.foul.offenderTeamId;
  }
  function handleTouch(id, expected = pending?.assessmentFoul) {
    if (!pending || paused || pending.assessmentFoul !== expected || isPlayerExcluded(id)) return false;
    const a = pending.observation;
    if (shouldRecallOnTouch(id,expected)) {
      if (a.rival !== id) { a.rival = id; a.rivalTicks = 0; }
      a.passer = a.received = null;
    } else {
      a.rival = null;
      if (a.passer != null && a.passer !== id) {
        a.received = id;
        a.passer = null;
      }
    }
    return false;
  }
  function rivalTaken(a,state) {
    if (a.rival == null) return false;
    const p = state.players.find(p => p.id === a.rival);
    const b = state.ball;
    if (!p?.pos || !p.speed || !b?.pos || !b.speed || distance(p.pos,b.pos) > p.radius+b.radius+4) {
      a.rival = null;
      return false;
    }
    if (Math.hypot(b.speed.x,b.speed.y) > 3 || distance(b.speed,p.speed) > 1.5) a.rivalTicks = 0;
    else a.rivalTicks++;
    return a.rivalTicks >= 9;
  }
  function handleKick(id, expected = pending?.assessmentFoul) {
    if (!pending || paused || pending.assessmentFoul !== expected || isPlayerExcluded(id)) return false;
    if (shouldRecallOnTouch(id,expected)) return finish('opponent_touch',true);
    handleTouch(id,expected);
    pending.observation.passer = id;
    if (!pending.pkEnd && isUsableShot(snapshot(), pending.assessmentFoul, id, settings)) finish('usable_shot', false);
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
    const view = observe(state, pending.foul.victimTeamId, settings, isOffside);
    if (view.ownDanger) { finish('dangerous_opponent_shot', true); return; }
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
    } else return { state, view, pending };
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
  function handleGameTick(sample) {
    const game = getRoom()?.gameState;
    if (!enabled() || !game || paused || game.pauseGameTickCounter > 0) return;
    // Countdown/goal celebrations cannot be used for positional discipline.
    if (![0, 1].includes(game.state)) return;
    tick++;
    let state;
    if (pending && game.state === 1) {
      const reuse = sample?.pending === pending;
      state = reuse ? sample.state : snapshot();
      const view = pending.view = reuse ? sample.view : observe(state,pending.foul.victimTeamId,settings,isOffside);
      const a = pending.observation;
      if (!pending.attacking && (view.flight || view.attacking)) {
        pending.attacking = true;
        onDecision({ type: 'advantage_attack_started', foul: pending.assessmentFoul, attacking: true });
      }
      if (view.ownDanger || rivalTaken(a,state)) finish('lost_advantage',true);
      else if (pending.pkEnd) {
        if (!view.flight || tick >= pending.pkEnd || tick >= pending.expires) finish('penalty_protected',true);
      } else {
        const achieved = assessAdvantage(a,state,pending.foul,tick,settings,view);
        pending.lostTicks = view.control || view.flight || view.chance ? 0 : pending.lostTicks+1;
        if (achieved) finish(achieved,false);
        else if (a.retreat >= 18) finish('retreat',true);
        else if (pending.lostTicks >= settings.advantageLossGraceSeconds*settings.ticksPerSecond)
          finish('lost_advantage',true);
        else if (tick >= pending.expires) finish('no_realized_advantage',true);
      }
    }
    // A set piece can force a player out of their role (e.g. a keeper taking
    // a penalty). Neither discipline nor compliance samples count this time.
    if (game.state === 1 && !isRestartActive()) positionTick(state ?? snapshot());
  }
  function resetAll() {
    generation++;
    seenSlides.clear();
    seen = new WeakSet();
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
      trace('match_end', foul, null, pending.view);
      pending = null;
      onDecision({ type: 'advantage_completed', reason: 'match_end', foul });
    }
    afterGoal = false;
    showCards({ display: false });
  }
  function handlePlayerLeave(playerOrId, transferring = false) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    if (pending) {
      if (!transferring && pending.foul.victimId === id) pending.foul = { ...pending.foul, victimId: null };
      const a = pending.observation;
      for (const k of ['rival','controllerId','received','passer']) if (a[k] === id) a[k] = null;
    }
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
      const foul = pending.foul;
      trace('admin_ball_center', foul, null, pending.view);
      pending = null;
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
    getDecisions: () => history.slice(),
    isTeamAttacking: foul => {
      const view = observe(foul.snapshot ?? snapshot(),foul.victimTeamId,settings,isOffside);
      return Boolean(view.flight || view.attacking);
    },
    getPendingFoul: () => pending?.assessmentFoul ?? null,
    replacePlayer(oldId, newId) {
      const { replacePlayerReferences } = require('../../room/players/player-transfer');
      const key = identity(oldId);
      handlePlayerLeave(oldId, true);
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
