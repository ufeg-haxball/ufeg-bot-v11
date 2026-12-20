// Small tolerance covers floating-point noise, not a ball that actually moved.
function isAtPenaltySpot(position, spot, tolerance = 0.01) {
  return !position || !spot || Math.hypot(position.x - spot.x, position.y - spot.y) <= tolerance;
}

// The take deadline is deliberately more forgiving than the motion detector.
// Only progress along x matters; sideways dribbling cannot keep a turn alive.
function isInPenaltyStartZone(position, spot, tolerance = 30) {
  return !Number.isFinite(position?.x) || !Number.isFinite(spot?.x)
    || Math.abs(position.x - spot.x) <= tolerance;
}

module.exports = { isAtPenaltySpot, isInPenaltyStartZone };
