module.exports = Object.freeze({
  enabled: true,
  ticksPerSecond: 60,
  takeTimeoutSeconds: 20,
  takeWarningSeconds: 5,
  trackedPhases: Object.freeze(["match"]),
  ballDiscId: 0,
  field: require('./pitch.config').field,
  spots: Object.freeze({
    // Place the ball 19 units inside the goal line and 25 inside the touchline.
    leftTop: Object.freeze({ x: -1581, y: -875 }),
    leftBottom: Object.freeze({ x: -1581, y: 875 }),
    rightTop: Object.freeze({ x: 1581, y: -875 }),
    rightBottom: Object.freeze({ x: 1581, y: 875 }),
  }),
  kickDistance: 4,
  kickMask: 16,
  exclusionArea: Object.freeze({
    enabled: true,
    radius: 450,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
    // Haritada kullanilmayan free19, sadece korneri savunan oyunculara eklenir.
    defenderFlag: 67108864,
    redFlag: 2,
    blueFlag: 4,
    markerColor: 0x000003,
  }),
  announcementColor: 0xd7d7d7,
  historyLimit: 32,
});
