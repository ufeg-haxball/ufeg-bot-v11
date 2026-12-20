const { distance, assessAttack, forecast, penaltyDistance } = require('./referee-geometry');

function observe(state, team, settings, isOffside = () => false) {
  const arc = forecast(state, settings);
  const result = { flight: arc.flight === team, eta: arc.eta, ownDanger: arc.aimed === 3-team };
  if (!arc.target) return result;
  let receiver, friendly = Infinity, opponent = Infinity;
  const h = settings.possessionLookaheadTicks;
  for (const p of state.players) {
    if (!p.pos || ![1,2].includes(p.teamId)) continue;
    const d = Math.hypot(p.pos.x + (p.speed?.x ?? 0)*h - arc.target.x,
      p.pos.y + (p.speed?.y ?? 0)*h - arc.target.y);
    if (p.teamId !== team) opponent = Math.min(opponent, d);
    else if ((d < friendly || (d === friendly && p.id < receiver?.id)) && !isOffside(p.id)) {
      receiver = p; friendly = d;
    }
  }
  if (!receiver || friendly > settings.possessionDistance || friendly + settings.possessionMargin >= opponent) return result;
  result.control = { id: receiver.id, margin: opponent-friendly, safe: opponent >= settings.advantageSafeOpponentDistance };
  const attack = assessAttack(state, receiver.id, null, settings);
  result.attacking = attack.control && attack.progressing;
  result.chance = result.attacking && penaltyDistance(state.ball.pos, team, settings) <= settings.dangerousDistance
    && attack.openLanes >= settings.minimumOpenGoalLanes;
  return result;
}

function assessAdvantage(a, state, foul, tick, settings, view) {
  const { control, flight, chance } = view;
  const same = control && control.id === a.controllerId;
  a.controlTicks = control ? (same ? a.controlTicks : 0)+1 : 0;
  a.safeControlTicks = control?.safe ? (same ? a.safeControlTicks : 0)+1 : 0;
  a.controllerId = control?.id ?? null;
  if (a.received !== a.controllerId) a.received = null;
  if (!state.ball?.pos || !a.origin) return null;
  const team = foul.victimTeamId, pos = state.ball.pos;
  const dx = (pos.x-a.origin.x)*(team === 1 ? 1 : -1);
  a.retreat = dx <= -settings.advantageProgressDistance && !flight && !chance ? a.retreat+1 : 0;
  if (!control || tick-a.started < settings.advantageMinimumSeconds*settings.ticksPerSecond
    || a.controlTicks < settings.advantageControlSeconds*settings.ticksPerSecond) return null;
  const d = penaltyDistance(foul.position ?? a.origin, team, settings);
  const danger = d <= settings.dangerousDistance;
  const now = penaltyDistance(pos, team, settings);
  if (danger && now > 0 && !(chance && now < d)) return null;
  if (dx >= settings.advantageProgressDistance) return 'controlled_progress';
  if (control.id !== a.receiverId && a.received === control.id && dx >= 20
    && distance(pos,a.origin) >= settings.advantagePassDistance) return 'completed_forward_pass';
  if (!danger && dx >= 0 && a.safeControlTicks >= settings.advantageSafeControlSeconds*settings.ticksPerSecond)
    return 'settled_possession';
  return null;
}

function isUsableShot(state, foul, id, settings) {
  const team = foul.victimTeamId, s = team === 1 ? 1 : -1, b = state.ball;
  const p = state.players.find(p => p.id === id && p.teamId === team);
  if (!b?.pos || !p?.pos || distance(p.pos,b.pos) > settings.cardControlDistance) return false;
  const dx = s*((team === 1 ? settings.field.right : settings.field.left)-b.pos.x);
  return dx > 0 && dx <= settings.advantageShotDistance && s*b.speed?.x >= settings.predictedShotSpeed
    && forecast(state, settings).near === team
    && assessAttack(state,id,null,settings).openLanes >= settings.minimumOpenGoalLanes;
}
module.exports = { observe, assessAdvantage, isUsableShot };
