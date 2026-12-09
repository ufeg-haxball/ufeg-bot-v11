const test = require('node:test');
const assert = require('node:assert/strict');
const { getLevelFromXP, getXpRequirement, getLevelProgress, calculateMatchRewards }
  = require('../../src/room/players/player-progression');
const { getRankProgress } = require('../../src/commands/rank-card');

test('rank thresholds include unranked at zero and retain the existing higher boundaries', () => {
  for (const [points, rank] of [[0, 'unranked'], [1, 'bronze'], [1499, 'bronze'], [1500, 'silver'],
    [2999, 'silver'], [3000, 'gold'], [4499, 'gold'], [4500, 'elite'],
    [5999, 'elite'], [6000, 'legend'], [7499, 'legend'], [7500, 'unreachable'], [100000, 'unreachable']]) {
    assert.equal(getRankProgress(points).currentRank.key, rank);
  }
});

test('all seven ranks use the requested colors and zero points lead to bronze', () => {
  for (const [points, color] of [[0, 0x8d8078], [1, 0x9c8b83], [1500, 0xc1b9b9],
    [3000, 0xd1ca9d], [4500, 0xa4c4cb], [6000, 0xe6aeae], [7500, 0x279075]]) {
    assert.equal(getRankProgress(points).currentRank.color, color);
  }
  const zero = getRankProgress(0);
  assert.equal(zero.nextRank.key, 'bronze');
  assert.equal(zero.target, 1);
  assert.equal(zero.percent, 0);
});

test('XP starts at 1000, level costs increase, progress is within the current level', () => {
  assert.equal(getXpRequirement(1), 1000);
  for (const level of [0, 1, 2, 34, 1000, 100000]) {
    const floor = getXpRequirement(level), next = getXpRequirement(level + 1);
    assert.equal(getLevelFromXP(floor), level);
    assert.equal(getLevelFromXP(next - 1), level);
    const progress = getLevelProgress(floor + Math.floor((next - floor) / 2));
    assert.ok(progress.percent >= 49 && progress.percent <= 50);
    assert.equal(progress.bar.length, 20);
  }
  assert.ok(getXpRequirement(36) - getXpRequirement(35) > getXpRequirement(2) - 1000);
  assert.ok(Number.isFinite(getLevelFromXP(Number.MAX_SAFE_INTEGER)));
});

test('match rewards depend on rating, result and live minutes, not shootout goals', () => {
  const duration = require('../../config/rules/career-progression.config').rewards.fullMatchSeconds;
  const player = { teamId: 1, rating: 7.5, time: { inPlayTicks: duration * 60 }, stats: {} };
  assert.deepEqual(calculateMatchRewards(player, 1), { xpGained: 505, rankDelta: 30 });
  assert.deepEqual(calculateMatchRewards(player, 2), { xpGained: 405, rankDelta: -14 });
  const higher = calculateMatchRewards({ ...player, rating: 9 }, 1);
  assert.ok(higher.xpGained > 505 && higher.rankDelta > 30);
  assert.deepEqual(calculateMatchRewards({ ...player, stats: { penaltiesScored: 50 } }, 1),
    calculateMatchRewards(player, 1));
  assert.deepEqual(calculateMatchRewards({ ...player, time: { inPlayTicks: 119 * 60 } }, 1),
    { xpGained: 0, rankDelta: 0 });
  assert.deepEqual(calculateMatchRewards({ ...player, rating: null }, 1), { xpGained: 0, rankDelta: 0 });
  assert.deepEqual(calculateMatchRewards({ ...player, time: { inPlayTicks: duration * 0.5 * 60 } }, 1),
    { xpGained: 253, rankDelta: 15 });
  assert.deepEqual(calculateMatchRewards({ ...player, time: { inPlayTicks: duration * 0.7 * 60 } }, 1),
    { xpGained: 354, rankDelta: 21 });
});
