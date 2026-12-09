module.exports = Object.freeze({
  maxDribbleDistance: 10,
  curve: Object.freeze({
    enabled: true,
    // Same turn gesture, but only 35% of the ordinary bend.
    angleMultiplier: 0.35,
  }),
  // Automatic release matches an ordinary native kick, not a charged shot.
  automaticSpeedMultiplier: 1,
  // Dribbling adds at most 10% power (previously 30%).
  maxManualSpeedMultiplier: 1.1,
  fallbackKickStrength: 4.7,
  fallbackBallInvMass: 1.5,
  contactTolerance: 5,
  minimumTravel: 0.05,
  stationaryTicks: 6,
});
