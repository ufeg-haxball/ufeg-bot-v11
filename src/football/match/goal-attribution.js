const defaults = require('../../../config/rules/match-data.config').goalAttribution;
const vector = value => value && Number.isFinite(value.x) && Number.isFinite(value.y)
  ? { x: value.x, y: value.y } : null;
const length = value => Math.hypot(value?.x ?? 0, value?.y ?? 0);
const team = player => typeof player?.team === 'object' ? player.team?.id : player?.team;

function targetGoal(room, attackingTeam, settings) {
  const goal = room?.stadium?.goals?.find(value => team(value) === 3 - attackingTeam);
  if (goal?.p0 && goal?.p1 && [goal.p0.x, goal.p0.y, goal.p1.x, goal.p1.y].every(Number.isFinite)) {
    return { x: (goal.p0.x + goal.p1.x) / 2,
      minY: Math.min(goal.p0.y, goal.p1.y), maxY: Math.max(goal.p0.y, goal.p1.y) };
  }
  return { x: attackingTeam === 1 ? settings.goalX : -settings.goalX,
    minY: -settings.goalHalfWidth, maxY: settings.goalHalfWidth };
}

// Read-only counterfactual: would the incoming ball reach the actual goal
// mouth without this contact? Includes natural damping/current curve gravity;
// it cannot predict a future human input or a later wall/player collision.
function onTarget(ball, goal, settings) {
  if (!ball?.pos || !ball?.speed) return false;
  const direction = goal.x >= 0 ? 1 : -1;
  if (ball.speed.x * direction <= 0) return false;
  let { x, y } = ball.pos;
  let vx = ball.speed.x, vy = ball.speed.y;
  const damping = Number.isFinite(ball.damping) ? Math.max(0, Math.min(1, ball.damping)) : 0.99;
  const gx = ball.gravity?.x ?? 0, gy = ball.gravity?.y ?? 0;
  if ((x - goal.x) * direction >= 0) return y >= goal.minY && y <= goal.maxY;
  for (let i = 0; i < settings.predictionTicks; i++) {
    const nextX = x + vx, nextY = y + vy;
    if ((nextX - goal.x) * direction >= 0) {
      const crossingY = y + (nextY - y) * (goal.x - x) / (nextX - x);
      return crossingY >= goal.minY && crossingY <= goal.maxY;
    }
    x = nextX; y = nextY;
    vx = (vx + gx) * damping; vy = (vy + gy) * damping;
    if (Math.hypot(vx, vy) < 0.05 && gx === 0 && gy === 0) break;
  }
  return false;
}

function createGoalAttribution({ getRoom, getBall, getTick, getOwner, ticksPerSecond = 60, config = {} }) {
  const settings = { ...defaults, ...config };
  let motion = null;
  const control = new Map();
  function captureMotion() {
    const ball = getBall();
    motion = ball?.pos && ball?.speed ? { ball, tick: getTick(), pos: vector(ball.pos),
      speed: vector(ball.speed), gravity: vector(ball.gravity), damping: ball.damping } : null;
  }
  function assessTouch(player, kind, source) {
    const owner = getOwner();
    if (kind === 'kick') { control.clear(); captureMotion(); return { action: 'claim', reason: 'new_kick' }; }
    if (!owner) { captureMotion(); return { action: 'claim', reason: 'first_touch' }; }
    // Proximity is enough for contact statistics, not proof of a new scorer.
    if (source !== 'collision') return { action: 'preserve', reason: 'proximity_only' };
    const ball = getBall();
    const sample = motion;
    captureMotion(); // Subsequent collisions in the same frame see this one.
    const displacement = sample?.pos && ball?.pos
      ? Math.hypot(sample.pos.x - ball.pos.x, sample.pos.y - ball.pos.y) : Infinity;
    if (!sample?.speed || sample.ball !== ball || getTick() - sample.tick > 2
      || displacement > Math.max(50, length(sample.speed) * 3)) {
      return { action: 'preserve', reason: 'unmeasured_contact' };
    }
    const before = { pos: vector(ball.pos), speed: sample.speed,
      gravity: sample.gravity, damping: sample.damping };
    const beforeSpeed = length(before.speed), afterSpeed = length(ball.speed);
    const dot = beforeSpeed && afterSpeed
      ? (before.speed.x * ball.speed.x + before.speed.y * ball.speed.y) / (beforeSpeed * afterSpeed) : 1;
    const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
    const delta = Math.hypot(ball.speed.x - before.speed.x, ball.speed.y - before.speed.y);
    const significant = delta >= settings.minimumVelocityChange
      && (angle >= settings.significantAngle || delta >= beforeSpeed * settings.significantSpeedRatio);
    const goal = targetGoal(getRoom(), owner.teamId, settings);
    const incomingOnTarget = onTarget(before, goal, settings);
    // An on-target shot saved/deflected into its original goal remains the
    // shooter's goal, unless the defender establishes control or kicks anew.
    if (incomingOnTarget && team(player) !== owner.teamId) {
      return { action: 'preserve', reason: 'on_target_opponent_deflection' };
    }
    const madeOnTarget = !incomingOnTarget && onTarget(ball, goal, settings);
    if (madeOnTarget || significant) return { action: 'claim',
      reason: madeOnTarget ? 'redirected_on_target' : 'significant_contact' };
    return { action: 'preserve', reason: 'slight_deflection' };
  }
  function controlledPlayers(players) {
    const ball = getBall();
    const present = new Set();
    const claimed = [];
    const candidates = players.map(player => {
      const disc = player.disc ?? getRoom()?.getPlayerDisc?.(player.id);
      if (!ball?.speed || !disc?.speed || length(ball.speed) > settings.controlMaxBallSpeed
        || !disc.pos || !ball.pos
        || Math.hypot(ball.speed.x - disc.speed.x, ball.speed.y - disc.speed.y) > settings.controlMaxRelativeSpeed) return null;
      return { player, distance: Math.hypot(disc.pos.x - ball.pos.x, disc.pos.y - ball.pos.y) };
    }).filter(Boolean).sort((a, b) => a.distance - b.distance);
    // Two players contesting the ball are not proof of either one's control.
    const controller = candidates.length === 1 || (candidates[1]?.distance - candidates[0]?.distance >= settings.controlDistanceMargin)
      ? candidates[0]?.player : null;
    if (controller) {
      const player = controller;
      present.add(player.id);
      const count = (control.get(player.id) || 0) + 1;
      control.set(player.id, count);
      if (count === Math.max(1, Math.round(settings.controlSeconds * ticksPerSecond))) claimed.push(player);
    }
    for (const id of control.keys()) if (!present.has(id)) control.delete(id);
    return claimed;
  }
  return { captureMotion, assessTouch, controlledPlayers,
    replacePlayer(oldId, newId) {
      const { replaceMapKey } = require('../../room/players/player-transfer');
      replaceMapKey(control, oldId, newId);
    },
    reset() { motion = null; control.clear(); }, forget(id) { control.delete(id); } };
}

module.exports = { createGoalAttribution };
