// Empirical approximation of the supplied replays, independent of room state.
function launchVelocity(velocity, config, input) {
  const speed = Math.hypot(velocity.x, velocity.y);
  if (!Number.isFinite(speed) || speed <= 0) return null;
  const fit = config.replayMotion;
  if (speed < fit.lowSpeedLimit) {
    const x = Number(Boolean(input & 8)) - Number(Boolean(input & 4));
    const y = Number(Boolean(input & 2)) - Number(Boolean(input & 1));
    const boost = x && y ? fit.lowDiagonalBoost : fit.lowCardinalBoost;
    const result = {};
    if (x) result.xspeed = velocity.x + x * boost;
    if (y) result.yspeed = velocity.y + y * boost;
    return Object.keys(result).length ? result : null;
  }
  let target = fit.speedScale * speed + fit.speedOffset;
  // Do not add energy to an externally accelerated player above the cap.
  target = Math.min(config.launchSpeed, target);
  return { xspeed: velocity.x / speed * target, yspeed: velocity.y / speed * target };
}

function recoveryVelocity(disc, input, config, first = false) {
  const { replayMotion: fit } = config;
  const multiplier = first ? 1 / fit.firstBrakeDivisor : fit.recoveryMultiplier;
  const x = Number(Boolean(input & 8)) - Number(Boolean(input & 4));
  const y = Number(Boolean(input & 2)) - Number(Boolean(input & 1));
  const length = Math.hypot(x, y) || 1;
  // Native integration already damped this frame. Compensate it so the fitted
  // multiplier describes the complete tick, rather than damping twice.
  const damping = Number(disc.damping);
  const correction = damping > 0 ? multiplier / damping : 0;
  return {
    xspeed: disc.speed.x * correction + (first ? 0 : x / length * fit.recoveryInputImpulse),
    yspeed: disc.speed.y * correction + (first ? 0 : y / length * fit.recoveryInputImpulse),
  };
}

module.exports = { launchVelocity, recoveryVelocity };
