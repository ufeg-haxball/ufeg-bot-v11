// Independent prestige systems. No Premium/admin modifiers.
module.exports = Object.freeze({
  version: 1,
  market: { initial: 100000, minimum: 50000, maximum: 1000000000,
    formWindow: 5, longWindow: 20, minimumSeconds: 120, confidenceMatches: 20,
    weights: { form: .35, longTerm: .25, career: .15, position: .15, competition: .10 },
    baseline: 6.5, maximumIncrease: .08, maximumDecrease: .05, adjustment: .12,
    targetLogMultiplier: 2.8,
    highValueResistance: .45, backfillMaximum: 5000000 },
  trend: { enabled: true, minimumMatches: 3, stablePercentage: .01, stableEuro: 1000 },
  form: { minimumMatches: 3, extraordinary: 8.5, good: 7.5, stable: 6.5, poor: 5.5 },
  attributes: { minimumMatches: 3, minimumMinutes: 10, priorMinutes: 90,
    weights: {
      goalkeeper: { goalkeeping: .50, positioning: .20, discipline: .10, consistency: .20 },
      defender: { defending: .45, positioning: .25, discipline: .15, passing: .10, consistency: .05 },
      midfielder: { passing: .45, positioning: .20, shooting: .10, defending: .10, discipline: .05, consistency: .10 },
      forward: { shooting: .50, passing: .15, positioning: .15, discipline: .05, consistency: .15 },
    } },
  leaderboards: { limit: 10, cacheMs: 10000, changeDays: 7, minimumChangeMatches: 2 },
});
