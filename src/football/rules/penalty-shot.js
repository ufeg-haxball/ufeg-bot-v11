const defaults = require('../../../config/rules/penalty-shot.config');
const vector = value => Number.isFinite(value?.x) && Number.isFinite(value?.y)
  ? { x: value.x, y: value.y } : null;
const unit = value => {
  const size = Math.hypot(value?.x ?? 0, value?.y ?? 0);
  return size > 0.000001 ? { x: value.x / size, y: value.y / size } : null;
};

// One short, shared dribble for in-match penalties and both shootout maps.
// Writes go through synchronized operations; masses and ordinary play stay intact.
function createPenaltyShot({ getRoom, config = {}, runAfterGameTick = callback => callback(),
  onReleased = () => {}, onApplied = () => {} } = {}) {
  const settings = { ...defaults, ...config };
  let control = null, pending = null, generation = 0;
  const player = id => getRoom()?.getPlayer?.(id);
  const disc = id => player(id)?.disc ?? getRoom()?.getPlayerDisc?.(id);
  const ball = shot => getRoom()?.getDisc?.(shot.ballDiscId)
    ?? (shot.ballDiscId === 0 ? getRoom()?.getBall?.() : null);
  function cancel() { generation++; control = pending = null; }
  function current(shot) {
    return shot && getRoom() === shot.room && getRoom()?.stadium === shot.stadium
      && player(shot.playerId) === shot.player && ball(shot) === shot.ball;
  }
  function start({ playerId, ballDiscId, origin, forward = { x: 1, y: 0 } }) {
    cancel();
    const shot = { playerId, ballDiscId, room: getRoom(), stadium: getRoom()?.stadium,
      player: player(playerId), forward, distance: 0, stationary: 0, direction: null };
    shot.ball = ball(shot);
    shot.previous = vector(origin) ?? vector(shot.ball?.pos);
    if (!shot.player || !shot.ball || !shot.previous) return false;
    control = shot;
    return true;
  }
  function sample(shot) {
    const position = vector(shot.ball.pos);
    if (!position) return;
    const delta = { x: position.x - shot.previous.x, y: position.y - shot.previous.y };
    const step = Math.hypot(delta.x, delta.y);
    if (step > 0.000001) {
      shot.direction = unit(delta);
      const remaining = Math.max(0, settings.maxDribbleDistance - shot.distance);
      shot.limitPosition = step > remaining ? {
        x: shot.previous.x + delta.x * remaining / step,
        y: shot.previous.y + delta.y * remaining / step,
      } : null;
      shot.distance = Math.min(settings.maxDribbleDistance, shot.distance + step);
    }
    shot.previous = position;
  }
  function release(kind) {
    const shot = control;
    if (!current(shot)) { cancel(); return false; }
    sample(shot);
    const b = shot.ball, d = disc(shot.playerId);
    const ratio = Math.min(1, shot.distance / settings.maxDribbleDistance);
    const ordinarySpeed = (Number(shot.stadium?.playerPhysics?.kickStrength) || settings.fallbackKickStrength)
      * (Number(b.invMass) || settings.fallbackBallInvMass);
    const nativeSpeed = Math.hypot(b.speed?.x ?? 0, b.speed?.y ?? 0);
    const automatic = kind === 'automatic';
    const direction = (!automatic && unit(b.speed)) || shot.direction || unit(b.speed)
      || (d?.pos && unit({ x: b.pos.x - d.pos.x, y: b.pos.y - d.pos.y })) || unit(shot.forward);
    const speed = automatic ? ordinarySpeed * settings.automaticSpeedMultiplier
      : (nativeSpeed || ordinarySpeed) * (1 + (settings.maxManualSpeedMultiplier - 1) * ratio);
    const properties = { ...(shot.limitPosition ?? {}), xspeed: direction.x * speed, yspeed: direction.y * speed };
    const event = { playerId: shot.playerId, ballDiscId: shot.ballDiscId, kind, automatic,
      dribbledDistance: shot.distance, speed, position: vector(shot.limitPosition ?? b.pos) };
    control = null; pending = shot;
    const expected = generation;
    runAfterGameTick(() => {
      if (expected !== generation || pending !== shot) return;
      if (!current(shot)) { cancel(); return; }
      getRoom()?.setDiscProperties?.(shot.ballDiscId, properties);
      pending = null;
      onApplied(event);
    });
    onReleased(event);
    return true;
  }
  function tick() {
    if (!control) return;
    if (!current(control)) { cancel(); return; }
    const shot = control;
    sample(shot);
    const b = shot.ball, d = disc(shot.playerId);
    if (shot.distance >= settings.maxDribbleDistance) { release('automatic'); return; }
    if (shot.distance < settings.minimumTravel) return;
    const touching = d?.pos && Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y)
      <= (d.radius ?? 15) + (b.radius ?? 7.8) + settings.contactTolerance;
    shot.stationary = Math.hypot(b.speed?.x ?? 0, b.speed?.y ?? 0) < 0.05 ? shot.stationary + 1 : 0;
    if (!touching || shot.stationary >= settings.stationaryTicks) release('automatic');
  }
  return { start, tick, cancel,
    replacePlayer(oldId, newId) {
      for (const shot of [control, pending]) if (shot?.playerId === oldId) {
        shot.playerId = newId;
        shot.player = player(newId);
      }
    },
    kick(id) {
      if (control?.playerId !== id) return false;
      const d = disc(id), b = control.ball;
      if (!d?.pos || !b?.pos || Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y)
        > (d.radius ?? 15) + (b.radius ?? 7.8) + 4) return false;
      return release('kick');
    },
    contact(id) { if ((control ?? pending) && id !== (control ?? pending).playerId) cancel(); },
    isActive: () => Boolean(control || pending),
    isActiveFor: id => (control ?? pending)?.playerId === id,
  };
}

module.exports = { createPenaltyShot };
