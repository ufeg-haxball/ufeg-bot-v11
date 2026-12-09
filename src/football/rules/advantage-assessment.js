const { distance, assessAttack, predictShot } = require('./referee-geometry');

// Touch != possession: a controlled receiver must also be able to reach the
// moving ball. All opponents (including the offender) count as pressure here.
function controlledPossession(state, teamId, settings) {
  const ball = state.ball;
  if (!ball?.pos) return null;
  const horizon = settings.possessionLookaheadTicks;
  const projected = value => ({ x: value.pos.x + (value.speed?.x ?? 0) * horizon,
    y: value.pos.y + (value.speed?.y ?? 0) * horizon });
  let receiver = null;
  let friendly = Infinity;
  let opponent = Infinity;
  const target = projected(ball);
  // Proximity is not usable possession if this trajectory is leaving play.
  // In particular, running beside a ball kicked into touch must not consume
  // the original foul as controlled progress or a completed forward pass.
  const { field } = settings;
  const insideField = position => position.x >= field.left && position.x <= field.right
    && position.y >= field.top && position.y <= field.bottom;
  if (!insideField(ball.pos) || !insideField(target)) return null;
  for (const player of state.players) {
    if (!player.pos || ![1, 2].includes(player.teamId)) continue;
    const separation = distance(projected(player), target);
    if (player.teamId === teamId && separation < friendly) {
      friendly = separation;
      receiver = player;
    } else if (player.teamId !== teamId) opponent = Math.min(opponent, separation);
  }
  if (!receiver || friendly > settings.possessionDistance
    || friendly + settings.possessionMargin >= opponent) return null;
  return { playerId: receiver.id, opponentDistance: opponent, separation: friendly };
}

function createAdvantageObservation(state, foul, tick, settings) {
  return { started: tick, origin: state.ball?.pos && { ...state.ball.pos },
    receiverId: controlledPossession(state, foul.victimTeamId, settings)?.playerId ?? foul.victimId,
    controlTicks: 0, safeControlTicks: 0, controllerId: null };
}

function isAdvantageAttacking(state, foul, settings) {
  if (predictShot(state, foul.victimTeamId, settings)) return true;
  const control = controlledPossession(state, foul.victimTeamId, settings);
  if (!control) return false;
  const attack = assessAttack(state, control.playerId, foul.offenderId, settings);
  return Boolean(attack?.control && attack.progressing);
}

function assessAdvantage(observation, state, foul, tick, settings) {
  const control = controlledPossession(state, foul.victimTeamId, settings);
  if (control?.playerId === observation.controllerId) observation.controlTicks++;
  else { observation.controllerId = control?.playerId ?? null; observation.controlTicks = control ? 1 : 0; }
  if (control && control.opponentDistance >= settings.advantageSafeOpponentDistance) observation.safeControlTicks++;
  else observation.safeControlTicks = 0;
  const elapsed = (tick - observation.started) / settings.ticksPerSecond;
  if (!control || !observation.origin || elapsed < settings.advantageMinimumSeconds
    || observation.controlTicks < settings.advantageControlSeconds * settings.ticksPerSecond) return null;
  const direction = foul.victimTeamId === 1 ? 1 : -1;
  const progress = (state.ball.pos.x - observation.origin.x) * direction;
  if (progress >= settings.advantageProgressDistance) return 'controlled_progress';
  if (control.playerId !== observation.receiverId && progress >= 20
    && distance(state.ball.pos, observation.origin) >= settings.advantagePassDistance) return 'completed_forward_pass';
  // Deliberately settling the ball in space is a usable outcome too. Merely
  // waiting beside a contested/escaping ball must never consume advantage.
  if (observation.safeControlTicks >= settings.advantageSafeControlSeconds * settings.ticksPerSecond) return 'settled_possession';
  return null;
}

function isUsableShot(state, foul, kickerId, settings) {
  const player = state.players.find(p => p.id === kickerId);
  const ball = state.ball;
  if (player?.teamId !== foul.victimTeamId || !player.pos || !ball?.pos) return false;
  const direction = foul.victimTeamId === 1 ? 1 : -1;
  const goalX = direction > 0 ? settings.field.right : settings.field.left;
  const forwardSpeed = (ball.speed?.x ?? 0) * direction;
  const remaining = (goalX - ball.pos.x) * direction;
  if (forwardSpeed < settings.predictedShotSpeed || remaining <= 0
    || remaining > settings.advantageShotDistance || distance(player.pos, ball.pos) > settings.cardControlDistance) return false;
  const speedY = ball.speed?.y ?? 0;
  const goalDistance = Math.hypot(remaining, ball.pos.y);
  const alignment = (forwardSpeed * remaining - speedY * ball.pos.y)
    / (Math.hypot(forwardSpeed, speedY) * goalDistance);
  const goalAngle = Math.atan2(settings.field.goalHalfWidth, goalDistance);
  const attack = assessAttack(state, kickerId, foul.offenderId, settings);
  // Do not award a second attempt just because a genuine clear shot was wide.
  return alignment >= Math.cos(goalAngle + settings.advantageShotAngleTolerance)
    && attack?.openLanes >= settings.minimumOpenGoalLanes;
}

module.exports = { createAdvantageObservation, assessAdvantage, isUsableShot, isAdvantageAttacking };
