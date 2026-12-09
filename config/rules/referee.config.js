module.exports = Object.freeze({
  enabled: true,
  ticksPerSecond: 60,
  // Upper observation limit, not a guaranteed free-kick recall window.
  advantageSeconds: 7,
  advantageMinimumSeconds: 0.4,
  advantageControlSeconds: 0.3,
  advantageProgressDistance: 65,
  advantagePassDistance: 70,
  advantageSafeControlSeconds: 4,
  advantageSafeOpponentDistance: 120,
  advantageShotDistance: 750,
  advantageShotAngleTolerance: 0.35, // radians; a missed clear chance is still a used chance.
  foulBallRadius: 180,
  cardSeconds: 2,
  dangerousDistance: 300,
  possessionDistance: 80,
  possessionLookaheadTicks: 12,
  possessionMargin: 10,
  advantageLossGraceSeconds: 0.75,
  shotPredictionSeconds: 3,
  predictedShotSpeed: 5,
  defenderReachSpeed: 1.5,
  minimumOpenGoalLanes: 2,
  cardControlDistance: 100,
  cardForwardSpeed: 0.35,
  cardBackwardTolerance: 0.15,
  cardAttackStartX: -250,
  cardAttackHalfWidth: 650,
  cardDefenderCorridor: 220,
  cardRedMaxDefenders: 1,
  cardYellowMaxDefenders: 3,
  field: require('./pitch.config').field,
  penaltyAreas: require('./pitch.config').penaltyAreas,
  positions: {
    enabled: true,
    // Warn after 12 continuous live seconds; allow 10 more seconds to return.
    outsideSeconds: 12,
    warningScore: 35,
    returnSeconds: 10,
    areaPadding: 80,
    // Warning and direction alternate until compliance or expulsion.
    arrowSeconds: 0.5,
    // teams[teamId][slotKey] = { minX, maxX, minY, maxY }.
    // V11 role regions use position-profiles.config.js. Explicit overrides
    // can still share teams[teamId].defender across the defensive line.
    // Dizilis haritasinin koordinatlari mac sahasinin bolgeleri degildir.
    teams: {},
  },
});
