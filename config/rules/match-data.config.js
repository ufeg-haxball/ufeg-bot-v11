module.exports = Object.freeze({
  // Little match is only a lobby game. The permanent match archive starts
  // after the formation phase, on the full match map.
  trackedPhases: Object.freeze(["match"]),
  ticksPerSecond: 60,
  ballDiscId: 0,
  // Gerçek temas ölçülür; falso barının 6 birimlik yakınlık payı kullanılmaz.
  touchTolerance: 0.1,
  kickDistance: 4,
  touchHistoryLimit: 32,
  // Santra/yeniden doğma gibi konum sıçramaları koşu mesafesine eklenmez.
  maxMovementPerTick: 50,
  goalAttribution: Object.freeze({
    // Real last touches remain independent of scorer/assist ownership.
    significantAngle: (12 * Math.PI) / 180,
    significantSpeedRatio: 0.22,
    minimumVelocityChange: 1.2,
    controlSeconds: 0.25,
    controlMaxBallSpeed: 3,
    controlMaxRelativeSpeed: 1.5,
    controlDistanceMargin: 4,
    predictionTicks: 600,
    goalX: 1600,
    goalHalfWidth: 160,
  }),
});
