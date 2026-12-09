// Reusable for match penalties and future shootouts. No room/score mutations here.
function createPenaltyRunupMonitor(config, ticksPerSecond = 60) {
  let samples = [], slowTicks = 0;
  function reset() { samples = []; slowTicks = 0; }
  function sample({ position, velocity, ballPosition, tick }) {
    if (!position || !velocity || !ballPosition) { reset(); return false; }
    const dx = ballPosition.x - position.x, dy = ballPosition.y - position.y;
    const distance = Math.hypot(dx, dy);
    if (distance > config.radius || distance === 0) { reset(); return false; }
    const speed = Math.hypot(velocity.x, velocity.y);
    const closing = (velocity.x * dx + velocity.y * dy) / distance;
    const cutoff = tick - Math.ceil(config.memorySeconds * ticksPerSecond);
    samples = samples.filter(s => s.tick >= cutoff);
    if (closing >= config.minApproachSpeed) samples.push({ tick, speed });
    const peak = samples.reduce((max, s) => Math.max(max, s.speed), 0);
    const slowed = peak >= config.minApproachSpeed
      && peak - speed >= config.minSpeedDrop && speed <= peak * config.speedRatio;
    slowTicks = slowed ? slowTicks + 1 : 0;
    return slowTicks >= Math.max(1, Math.ceil(config.confirmationSeconds * ticksPerSecond));
  }
  return { sample, reset };
}
module.exports = { createPenaltyRunupMonitor };
