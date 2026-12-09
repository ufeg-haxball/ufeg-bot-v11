const config = require('../../../config/rules/player-career.config');
const { getMostPlayedPosition, getMostPlayedSlot } = require('./played-position');
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const number = n => Number.isFinite(Number(n)) ? Number(n) : 0;
const mean = rows => rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : 0;
const deviation = rows => Math.sqrt(mean(rows.map(n => (n - mean(rows)) ** 2)));
const slots = { gk:'GK', dl:'LB', dcl:'LCB', dcr:'RCB', dr:'RB', dml:'LDM', dmr:'RDM', ml:'LM', mc:'CAM', mr:'RM', st:'ST' };

function shortEuro(value) {
  let n = Math.max(0, Math.round(number(value)));
  const units = ['', 'K', 'M', 'B']; let unit = 0;
  while (n >= 1000 && unit < 3) { n /= 1000; unit++; }
  n = Number(n.toFixed(2));
  if (n >= 1000 && unit < 3) { n /= 1000; unit++; }
  return `€${n}${units[unit]}`;
}
const fullEuro = (value, language = 'tr') => `€${Math.round(number(value)).toLocaleString(language === 'en' ? 'en-US' : 'tr-TR')}`;
function trend(history, settings = config.trend) {
  const rows = history.slice(-config.market.formWindow);
  if (rows.length < settings.minimumMatches) return null;
  const change = rows.reduce((n, r) => n + r.marketValueChange, 0);
  const threshold = Math.max(settings.stableEuro, rows[0].marketValueBefore * settings.stablePercentage);
  return Math.abs(change) <= threshold ? 'stable' : change > 0 ? 'up' : 'down';
}
function initializeCareer(profile = {}, at = Date.now()) {
  if (profile.career?.version === config.version) {
    const career = structuredClone(profile.career);
    delete career.achievements;
    delete career.activeBadge;
    return career;
  }
  const count = Number.isFinite(profile.ratedMatchCount) ? number(profile.ratedMatchCount)
    : number(profile.stats?.wins) + number(profile.stats?.losses);
  const rating = clamp(number(profile.stats?.averageRating) || config.market.baseline, 1, 10);
  const confidence = Math.min(1, count / config.market.confidenceMatches);
  // Conservative one-time baseline; no fabricated match/form/chart history.
  const value = Math.round(clamp(config.market.initial * Math.exp((rating - config.market.baseline) * confidence),
    config.market.minimum, config.market.backfillMaximum));
  const career = { version: config.version, revision: 0, marketValue: count ? value : config.market.initial,
    peakMarketValue: count ? value : config.market.initial, previousMarketValue: count ? value : config.market.initial,
    lastMarketValueChange: 0, marketValueTrend: null, marketValueUpdatedAt: at,
    marketValueEligibleMatchCount: 0, marketValueAlgorithmVersion: config.version,
    baseline: { kind: count ? 'backfill' : 'initial', createdAt: at, value: count ? value : config.market.initial },
    history: [], attributes: null };
  return career;
}
function eligible(player, context = {}) {
  return context.phase === 'match' && context.reason === 'ended' && typeof player?.uid === 'string' && !!player.uid
    && [1, 2].includes(Number(player.teamId)) && player.rating != null && Number.isFinite(Number(player.rating))
    && number(player.time?.inPlayTicks ?? player.time?.onFieldTicks) / 60 >= config.market.minimumSeconds;
}
function weightedRating(rows) {
  const weight = rows.reduce((n, r) => n + r.participation, 0);
  return weight ? rows.reduce((n, r) => n + r.matchRating * r.participation, 0) / weight : config.market.baseline;
}
function positionPerformance(row) {
  const stats = row.stats || row;
  const scale = Math.max(.25, row.participation);
  // Small bounded role supplement: rating remains the main signal.
  const contribution = row.role === 'goalkeeper' ? number(stats.saves) * .04 + number(stats.cleanSheets) * .10
    : row.role === 'defender' ? (number(stats.tackles) + number(stats.interceptions)) * .025 + number(stats.cleanSheets) * .10
    : row.role === 'midfielder' ? number(stats.completedPasses) * .003 + number(stats.expectedAssists) * .04
    : number(stats.shotsOnTarget) * .025 + number(stats.goals) * .04;
  const positioning = Number.isFinite(row.positioning) ? clamp((row.positioning - 70) * .003, -.10, .10) : 0;
  return clamp(row.matchRating + clamp(contribution / scale + (number(row.playerOfTheMatch)>0?.02:0), 0, .20) + positioning, 1, 10);
}
function calculateMarket(career, row, careerRating, cfg = config.market) {
  const rows = [...career.history, row].sort((a,b)=>a.playedAt-b.playedAt||a.matchId.localeCompare(b.matchId)).slice(-cfg.longWindow);
  const confidence = Math.min(1, (career.marketValueEligibleMatchCount + 1) / cfg.confidenceMatches);
  const competition = clamp(weightedRating(rows) - deviation(rows.map(r => r.matchRating)) * .15
    + mean(rows.map(r => r.result === 'win' ? .15 : r.result === 'loss' ? -.15 : 0)), 1, 10);
  const w = cfg.weights;
  const quality = weightedRating(rows.slice(-cfg.formWindow)) * w.form + weightedRating(rows) * w.longTerm
    + careerRating * w.career + positionPerformance(row) * w.position + competition * w.competition;
  const resistance = 1 / (1 + Math.log10(Math.max(1, career.marketValue / cfg.initial)) * cfg.highValueResistance);
  // Quality determines an independent target, rather than compounding the
  // same positive percentage forever just because another match was played.
  const target = clamp(cfg.initial * Math.exp((quality - cfg.baseline) * cfg.targetLogMultiplier * confidence), cfg.minimum, cfg.maximum);
  const rate = clamp((target - career.marketValue) / Math.max(target, career.marketValue)
    * cfg.adjustment * row.participation * resistance, -cfg.maximumDecrease, cfg.maximumIncrease);
  return Math.round(clamp(career.marketValue * (1 + rate), cfg.minimum, cfg.maximum));
}
function attributes(rows) {
  const seconds = rows.reduce((n, r) => n + r.seconds, 0);
  if (rows.length < config.attributes.minimumMatches || seconds < config.attributes.minimumMinutes * 60) return null;
  const minutes = seconds / 60, certainty = minutes / (minutes + config.attributes.priorMinutes);
  const total = key => rows.reduce((n, r) => n + number(r.stats[key]), 0);
  const rate = key => total(key) / Math.max(1, minutes) * 15;
  const score = n => Math.round(clamp(50 + (n - 50) * certainty, 0, 99));
  const pos = rows.filter(r => Number.isFinite(r.positioning));
  const keepers = rows.filter(r => r.goalkeeperSeconds > 0);
  const kpMinutes = keepers.reduce((n, r) => n + r.goalkeeperSeconds / 60, 0);
  const result = { shooting: score(45 + rate('goals') * 10 + rate('shotsOnTarget') * 3 - rate('shots') * .5),
    passing: total('passes') ? score(30 + total('completedPasses') / total('passes') * 60 + rate('expectedAssists') * 3) : null,
    defending: score(45 + rate('tackles') * 4 + rate('interceptions') * 4 - rate('foulsCommitted') * 2),
    goalkeeping: kpMinutes ? score(45 + keepers.reduce((n,r) => n + number(r.stats.saves) * 4 - number(r.stats.goalsConceded) * 3,0) / kpMinutes * 15) : null,
    positioning: pos.length ? score(mean(pos.map(r => r.positioning))) : null,
    discipline: score(90 - rows.reduce((n,r) => n + r.yellow * 5 + r.red * 20,0) / rows.length - rate('foulsCommitted') * 2),
    consistency: score(90 - deviation(rows.map(r => r.matchRating)) * 18),
    sampleSize: rows.length, updatedAt: rows.at(-1).playedAt, algorithmVersion: config.version };
  const roleSeconds = {};
  for (const row of rows) roleSeconds[row.role] = (roleSeconds[row.role] || 0) + row.seconds;
  const role = Object.entries(roleSeconds).sort((a,b)=>b[1]-a[1])[0]?.[0];
  const weights = config.attributes.weights[role] || config.attributes.weights.midfielder;
  const available = Object.entries(weights).filter(([key]) => result[key] != null);
  result.overall = available.length ? Math.round(available.reduce((n,[key,w]) => n + result[key]*w,0)
    / available.reduce((n,[,w])=> n+w,0)) : null;
  result.provisional = rows.length < config.market.confidenceMatches;
  return result;
}
function applyCareerMatch(profile, player, context, updatedStats) {
  const career = initializeCareer(profile, context.endedAt);
  if (!eligible(player, context)) return { career, row: null };
  const seconds = number(player.time?.inPlayTicks ?? player.time?.onFieldTicks) / 60;
  const row = { matchId: context.matchId, uid: player.uid, playedAt: number(context.endedAt) || Date.now(),
    matchRating: clamp(number(player.rating), 1, 10), result: context.winningTeamId === Number(player.teamId) ? 'win'
      : [1,2].includes(context.winningTeamId) ? 'loss' : 'draw',
    position: getMostPlayedSlot(player), role: getMostPlayedPosition(player),
    participation: Math.min(1, seconds / require('../../../config/rules/career-progression.config').rewards.fullMatchSeconds),
    seconds, goalkeeperSeconds: number(player.time?.goalkeeperInPlayTicks) / 60,
    positioning: Number.isFinite(player.extra?.positioning?.averageScore) ? player.extra.positioning.averageScore : null,
    stats: { ...player.stats }, yellow: number(player.cards?.yellow), red: number(player.cards?.red),
    slotTicks: { ...player.extra?.slotTicks }, roleTicks: { ...player.extra?.positionTicks },
    goals: number(player.stats?.goals), assists: number(player.stats?.assists), tackles: number(player.stats?.tackles),
    interceptions: number(player.stats?.interceptions), saves: number(player.stats?.saves),
    cleanSheet: number(player.stats?.cleanSheets), playerOfTheMatch: number(player.stats?.playerOfTheMatch),
    marketValueBefore: career.marketValue, algorithmVersion: config.version };
  row.marketValueAfter = calculateMarket(career, row, number(updatedStats?.averageRating) || row.matchRating);
  row.marketValueChange = row.marketValueAfter - row.marketValueBefore;
  row.changePercentage = row.marketValueChange / row.marketValueBefore * 100;
  const previousPeak = career.peakMarketValue;
  Object.assign(career, { previousMarketValue: row.marketValueBefore, marketValue: row.marketValueAfter,
    revision: number(career.revision) + 1,
    lastMarketValueChange: row.marketValueChange, peakMarketValue: Math.max(previousPeak, row.marketValueAfter),
    marketValueUpdatedAt: row.playedAt, marketValueEligibleMatchCount: career.marketValueEligibleMatchCount + 1,
    history: [...career.history, row].sort((a,b)=>a.playedAt-b.playedAt||a.matchId.localeCompare(b.matchId)).slice(-config.market.longWindow) });
  career.marketValueTrend = trend(career.history);
  career.attributes = attributes(career.history);
  return { career, row, newRecord: career.peakMarketValue > previousPeak };
}
function formStatus(rows) {
  if (rows.length < config.form.minimumMatches) return 'insufficient';
  const rating = weightedRating(rows), f = config.form;
  return rating >= f.extraordinary ? 'extraordinary' : rating >= f.good ? 'good' : rating >= f.stable ? 'stable'
    : rating >= f.poor ? 'poor' : 'declining';
}
module.exports = { config, slots, number, mean, deviation, shortEuro, fullEuro, trend,
  initializeCareer, eligible, weightedRating, positionPerformance, calculateMarket, attributes, applyCareerMatch, formStatus };
