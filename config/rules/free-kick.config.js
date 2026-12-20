module.exports = Object.freeze({
  enabled: true,
  trackedPhases: Object.freeze(["match"]),
  ballDiscId: 0,
  ticksPerSecond: 60,
  takeTimeoutSeconds: 20,
  takeWarningSeconds: 5,
  // Goal-line separation is 3200 map units, representing a 105-metre pitch.
  pitchLengthMetres: 105,
  kickDistance: 4,
  kickMask: 16,
  // Nearly infinite mass without zero/zero collision division between wall players.
  lockedInvMass: 0.00000001,
  defensiveReset: Object.freeze({ enabled: true, seconds: 0.75,
    ticksPerSecond: 60, keeperInset: 25, defenderInset: 160, defenderSpacing: 180 }),
  penaltyAreas: require('./pitch.config').penaltyAreas,
  field: require('./pitch.config').field,
  goalLines: Object.freeze({
    left: Object.freeze({ x: -1600, minY: -160, maxY: 160 }),
    right: Object.freeze({ x: 1600, minY: -160, maxY: 160 }),
  }),
  exclusionArea: Object.freeze({
    radius: 275,
    exclusiveDistance: 400,
    wallGap: 50,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
    // Haritada kullanilmayan free18, serbest vurus alanina giremeyecek
    // oyunculara gecici olarak eklenir.
    blockedFlag: 33554432,
    redFlag: 2,
    blueFlag: 4,
    markerColor: 0x000004,
  }),
  wall: Object.freeze({
    // Shortest Euclidean distance to the attacking penalty-area rectangle.
    // Every band includes its upper endpoint, including the 400-unit limit.
    firstBand: 150,
    secondBand: 275,
    thirdBand: 400,
    firstCount: 5,
    secondCount: 4,
    thirdCount: 3,
    spacingPadding: 1,
  }),
  announcementColor: 0xd7d7d7,
  historyLimit: 32,
});
