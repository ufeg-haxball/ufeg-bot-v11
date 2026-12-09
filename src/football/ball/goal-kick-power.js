const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const lerp = (low, high, ratio) => low + (high - low) * ratio;

function getGoalKickTargetSpeed(ball, chargeRatio, ordinarySpeed, goalKick) {
  const profile = goalKick?.power;
  const { field, spot, teamId } = goalKick ?? {};
  if (!profile?.enabled || ![1, 2].includes(teamId) || !Number.isFinite(spot?.x)
    || !Number.isFinite(field?.left) || !Number.isFinite(field?.right) || field.right <= field.left) return ordinarySpeed;
  // Negatif oran: bar açılmadan (temas < minSeconds) yapılan set-piece vuruşu.
  // İlk segment doğrusu aşağı uzatılır; replay'de bu vuruşlar da güçlü çıkıyor.
  const charge = clamp(Number(chargeRatio) || 0, -1, 1);
  const progress = charge <= 0.5
    ? lerp(profile.minTargetProgress, profile.halfTargetProgress, charge * 2)
    : lerp(profile.halfTargetProgress, profile.fullTargetProgress, (charge - 0.5) * 2);
  const direction = teamId === 1 ? 1 : -1;
  const ownGoal = teamId === 1 ? field.left : field.right;
  const targetX = ownGoal + direction * (field.right - field.left) * clamp(progress, 0, 1);
  const travelDistance = Math.max(0, (targetX - spot.x) * direction);
  const nativeSpeed = Math.hypot(ball.speed?.x ?? 0, ball.speed?.y ?? 0);
  // HaxBall advances position with v, then damps speed. Total free-flight
  // distance is v / (1 - damping). Set v once, never propel/brake in flight.
  const damping = Number(ball.damping);
  const rangeSpeed = Number.isFinite(damping) && damping >= 0 && damping < 1
    ? travelDistance * (1 - damping) : ordinarySpeed;
  const targetSpeed = Math.min(profile.maxBallSpeed,
    Math.max(rangeSpeed, ordinarySpeed, nativeSpeed * profile.minSpeedMultiplier));
  return Number.isFinite(targetSpeed) && targetSpeed > 0 ? targetSpeed : ordinarySpeed;
}

// Serbest vuruş: aynı şarjdaki kale vuruşu aralık hızının freeKickScale katı.
// freeKickScale yoksa eski davranış (sıradan hız ile kale vuruşu hızının ortalaması).
function getFreeKickTargetSpeed(ball, chargeRatio, ordinarySpeed, freeKick) {
  const goalKickSpeed = getGoalKickTargetSpeed(ball, chargeRatio, ordinarySpeed, freeKick);
  const scale = Number(freeKick?.power?.freeKickScale);
  if (!Number.isFinite(scale) || scale <= 0) return (ordinarySpeed + goalKickSpeed) / 2;
  return Math.max(ordinarySpeed, goalKickSpeed * scale);
}

module.exports = { getGoalKickTargetSpeed, getFreeKickTargetSpeed };
