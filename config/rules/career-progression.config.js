module.exports = Object.freeze({
  level: Object.freeze({ baseXp: 1000, exponent: 1.30, barLength: 20 }),
  rewards: Object.freeze({
    minimumPlayedSeconds: 120,
    fullMatchSeconds: require('../server.config').loadServerSettings().matchDurationMinutes * 60,
    ticksPerSecond: 60,
    baselineRating: 6.5,
    rankPerRating: 6,
    winRank: 24,
    lossRank: -20,
    drawRank: 0,
    xpBase: 300,
    xpBaselineRating: 6,
    xpPerRating: 70,
    winXp: 100,
    motmXp: 100,
  }),
});
