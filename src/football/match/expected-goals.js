const defaults = require('../../../config/rules/expected-goals.config');

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const sigmoid = value => 1 / (1 + Math.exp(-value));
const round = (value, digits = 3) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

function pointToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return { distance: Math.hypot(point.x - start.x, point.y - start.y), t: 0 };
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  return {
    distance: Math.hypot(point.x - (start.x + dx * t), point.y - (start.y + dy * t)),
    t,
  };
}

function goalAngle(origin, goal) {
  const first = Math.atan2(goal.minY - origin.y, goal.x - origin.x);
  const second = Math.atan2(goal.maxY - origin.y, goal.x - origin.x);
  return Math.abs(Math.atan2(Math.sin(second - first), Math.cos(second - first)));
}

function calculateExpectedGoals({
  origin,
  goal,
  crossingY,
  speed = 0,
  shooterId,
  shooterTeamId,
  players = [],
  underPressure = false,
  restart = null,
} = {}, config = {}) {
  const settings = { ...defaults, ...config };
  if (!settings.enabled || !origin || !goal || !Number.isFinite(origin.x)
    || !Number.isFinite(origin.y) || !Number.isFinite(goal.x)) return null;
  const target = {
    x: goal.x,
    y: clamp(Number.isFinite(crossingY) ? crossingY : 0, goal.minY, goal.maxY),
  };
  const distance = Math.hypot(goal.x - origin.x, target.y - origin.y);
  const angle = goalAngle(origin, goal);
  const opponents = players.filter(player => player.id !== shooterId
    && player.teamId !== shooterTeamId && player.position);
  const goalkeeper = opponents.find(player => player.isGoalkeeper) ?? null;
  const blockers = opponents.filter(player => player !== goalkeeper).filter(player => {
    const lane = pointToSegment(player.position, origin, target);
    return lane.t > 0.04 && lane.t < 0.97
      && lane.distance <= (Number(player.radius) || 15) + settings.lanePadding;
  });
  let goalkeeperCoverage = 0;
  if (goalkeeper) {
    const lane = pointToSegment(goalkeeper.position, origin, target);
    const laneCoverage = clamp(1 - lane.distance / settings.goalkeeperLaneWidth, 0, 1);
    const depthCoverage = clamp(
      1 - Math.abs(goal.x - goalkeeper.position.x) / settings.goalkeeperDepthRange,
      0.25,
      1,
    );
    goalkeeperCoverage = lane.t > 0.05 ? laneCoverage * depthCoverage : 0;
  }
  const speedAdjustment = clamp(
    (Number(speed) - settings.referenceShotSpeed) * settings.speedLogitPerUnit,
    -settings.maximumSpeedAdjustment,
    settings.maximumSpeedAdjustment,
  );
  let logit = settings.baseLogit
    - distance * settings.distancePenaltyPerUnit
    + clamp(angle / (Math.PI / 2), 0, 1) * settings.angleBonus
    + speedAdjustment
    - (underPressure ? settings.pressurePenalty : 0)
    - Math.min(blockers.length, settings.maximumCountedBlockers) * settings.blockerPenalty;
  logit += goalkeeper
    ? -settings.goalkeeperPenalty * goalkeeperCoverage
    : settings.openGoalBonus;
  let value = clamp(sigmoid(logit), settings.minimumXg, settings.maximumXg);
  if (restart === 'penalty') {
    value = clamp(value, settings.penaltyMinimumXg, settings.penaltyMaximumXg);
  }
  return {
    value: round(value),
    distance: round(distance, 1),
    angleDegrees: round(angle * 180 / Math.PI, 1),
    blockers: blockers.map(player => player.id),
    goalkeeperId: goalkeeper?.id ?? null,
    goalkeeperCoverage: round(goalkeeperCoverage),
    underPressure: Boolean(underPressure),
    speed: round(Number(speed) || 0, 2),
    modelVersion: 'geometric-v1',
  };
}

module.exports = { calculateExpectedGoals, goalAngle, pointToSegment };
