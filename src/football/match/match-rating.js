const defaultConfig = require('../../../config/rules/match-rating.config');
const { getMostPlayedPosition } = require('./played-position');

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const count = value => Math.max(0, Number(value) || 0);

function calculatePlayerRating(player, match, config = defaultConfig) {
  const playedTicks = count(player?.time?.inPlayTicks ?? player?.time?.onFieldTicks);
  const requiredTicks = Number(config.minimumPlayedSeconds ?? defaultConfig.minimumPlayedSeconds)
    * Number(config.ticksPerSecond ?? defaultConfig.ticksPerSecond);
  // A short match must still rate its starters. Only late entrants need the
  // minimum active playing time; zero-play participants never receive a rating.
  if (playedTicks === 0 || (player?.extra?.startedMatch !== true && playedTicks < requiredTicks)) return null;
  const weights = { ...defaultConfig.weights, ...config.weights };
  const stats = player?.stats ?? {};
  const cards = player?.cards ?? {};
  const passes = count(stats.passes);
  const completedPasses = Math.min(passes, count(stats.completedPasses));
  const shots = count(stats.shots);
  const shotsOnTarget = Math.min(shots, count(stats.shotsOnTarget));
  const defensiveWins = count(stats.tackles) + count(stats.interceptions);
  const failedSlides = Math.max(0, count(stats.slides) - defensiveWins);
  const isGoalkeeper = Boolean(player?.isGoalkeeper)
    || count(player?.time?.goalkeeperTicks) > 0
    || String(player?.primaryPosition ?? '').toLowerCase() === 'goalkeeper';

  let value = Number(config.baseRating ?? defaultConfig.baseRating);
  value += count(stats.goals) * weights.goal;
  value += count(stats.assists) * weights.assist;
  // Missing a high-quality chance has a modest cost; creating one rewards the
  // passer even when the receiver does not score. Goals and assists remain the
  // dominant outcomes.
  value += count(stats.expectedGoals) * weights.expectedGoal;
  value += count(stats.expectedAssists) * weights.expectedAssist;
  value += count(stats.ownGoals) * weights.ownGoal;
  value += shotsOnTarget * weights.shotOnTarget;
  value += Math.max(0, shots - shotsOnTarget) * weights.shotOffTarget;
  value += completedPasses * weights.completedPass;
  value += Math.max(0, passes - completedPasses) * weights.failedPass;
  value += count(stats.tackles) * weights.tackle;
  value += count(stats.interceptions) * weights.interception;
  value += count(stats.ballLosses) * weights.ballLoss;
  value += count(stats.saves) * weights.save;
  value += (isGoalkeeper ? count(stats.goalsConceded) : 0) * weights.goalConcededAsGoalkeeper;
  value += count(stats.foulsCommitted) * weights.foulCommitted;
  value += count(stats.foulsSuffered) * weights.foulSuffered;
  value += count(stats.offsides) * weights.offside;
  value += count(cards.yellow) * weights.yellowCard;
  value += count(cards.red) * weights.redCard;
  value += count(stats.cleanSheets) * weights.cleanSheet;
  value += Math.min(count(stats.slidePlayerContacts), defensiveWins) * weights.successfulSlide;
  value += failedSlides * weights.failedSlide;

  const positioning = Number(player?.extra?.positioning?.averageScore);
  if (Number.isFinite(positioning)) value += clamp((positioning - 70) * 0.008, -0.35, 0.25);

  if (match?.winningTeamId === player?.teamId) value += weights.winner;
  else if ([1, 2].includes(match?.winningTeamId) && [1, 2].includes(player?.teamId)) {
    value += weights.loser;
  }

  // Reward involvement only very lightly; raw touches must never outweigh
  // productive actions such as goals, passes, tackles or saves.
  const minutes = count(player?.time?.onFieldTicks)
    / (Number(config.ticksPerSecond ?? defaultConfig.ticksPerSecond) * 60);
  if (minutes > 0) value += Math.min(0.12, count(stats.touches) / Math.max(1, minutes) * 0.002);

  return Math.round(clamp(
    value,
    Number(config.minimumRating ?? defaultConfig.minimumRating),
    Number(config.maximumRating ?? defaultConfig.maximumRating),
  ) * 10) / 10;
}

function applyMatchRatings(match, config = defaultConfig) {
  if (!match || !Array.isArray(match.players)) return null;
  const players = match.players.filter(player => [1, 2].includes(player.teamId));
  for (const player of players) {
    const conceded = player.teamId === 1 ? count(match.score?.blue) : count(match.score?.red);
    if (conceded === 0 && ['goalkeeper', 'defender'].includes(getMostPlayedPosition(player))) {
      player.stats.cleanSheets = Math.max(1, count(player.stats.cleanSheets));
    }
    player.rating = calculatePlayerRating(player, match, config);
    player.stats.playerOfTheMatch = 0;
  }
  const best = players.filter(player => Number.isFinite(player.rating)).sort((first, second) =>
    count(second.rating) - count(first.rating)
    || count(second.time?.onFieldTicks) - count(first.time?.onFieldTicks)
    || count(second.stats?.goals) - count(first.stats?.goals)
    || count(second.stats?.assists) - count(first.stats?.assists)
    || first.playerId - second.playerId)[0] ?? null;
  if (best) best.stats.playerOfTheMatch = 1;
  match.playerOfTheMatch = best ? {
    playerId: best.playerId,
    uid: best.uid,
    name: best.name,
    rating: best.rating,
  } : null;
  return best;
}

module.exports = { applyMatchRatings, calculatePlayerRating };
