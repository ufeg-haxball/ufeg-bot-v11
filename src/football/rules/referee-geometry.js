const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const { getMatchPosition } = require('../players/formation-layout');
const positionProfiles = require('../../../config/rules/position-profiles.config');
const pitch = require('../../../config/rules/pitch.config');

function assessV11Position(assignment, snapshot, settings, player) {
  const profile = positionProfiles[assignment.slotKey];
  if (!profile) return null;
  const direction = assignment.teamId === 1 ? 1 : -1;
  const length = (settings.field.right - settings.field.left) / 2;
  const width = (settings.field.bottom - settings.field.top) / 2;
  const ball = snapshot.ball?.pos ?? { x: 0, y: 0 };
  const roles = new Map((snapshot.assignments ?? []).map(a => [a.playerId, a.role]));
  const mates = snapshot.players.filter(p => p.teamId === player.teamId && p.pos
    && p.id !== player.id && roles.get(p.id) !== 'goalkeeper');
  const centroid = mates.length ? mates.reduce((sum, p) => sum + p.pos.x * direction, 0) / mates.length : 0;
  const keeper = assignment.slotKey === 'gk';
  const target = {
    x: direction * clamp(profile.x * length + (keeper ? 0 : ball.x * direction * 0.25
      + centroid * 0.2), -length + 50, length - 50),
    y: clamp(direction * profile.lane * width + ball.y * (keeper ? 0.1 : 0.18),
      settings.field.top + 50, settings.field.bottom - 50),
  };
  const padding = Math.max(0, Number(settings.positions.areaPadding) || 0);
  const dx = Math.max(0, Math.abs(player.pos.x - target.x) - profile.depth * length - padding);
  const dy = Math.max(0, Math.abs(player.pos.y - target.y) - profile.width * width - padding);
  let deviation = Math.hypot(dx / (length * 0.20), dy / (width * 0.25));
  if (keeper) {
    const ownGoal = direction === 1 ? settings.field.left : settings.field.right;
    const deepest = mates.length ? Math.min(...mates.map(p => p.pos.x * direction)) : ownGoal * direction;
    // Sweeper keepers may follow a high defensive line while staying behind it.
    if ((player.pos.x - ownGoal) * direction >= -30 && player.pos.x * direction <= deepest - 40
      && Math.abs(player.pos.y) <= width * 0.65) deviation = 0;
  } else if (distance(player.pos, ball) <= settings.possessionDistance + 40) {
    // Brief challenges and legitimate attempts to play the ball are allowed.
    deviation = 0;
  }
  const severity = clamp(deviation / 1.15, 0, 1);
  return { score: 100 * (1 - severity * severity * (3 - 2 * severity)), target, deviation: 0.65 + deviation };
}

function penaltyDistance(pos, teamId, settings) {
  const side = teamId === 1 ? 'right' : 'left';
  const area = settings?.penaltyAreas?.[side] ?? pitch.penaltyAreas[side];
  return Math.hypot(Math.max(0, area.minX - pos.x, pos.x - area.maxX),
    Math.max(0, area.minY - pos.y, pos.y - area.maxY));
}

function segmentDistance(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy)
    / Math.max(Number.EPSILON, dx * dx + dy * dy), 0, 1);
  return distance(point, { x: start.x + t * dx, y: start.y + t * dy });
}

function assessAttack(snapshot, victimId, offenderId, settings) {
  const victim = snapshot.players.find(p => p.id === victimId);
  const ball = snapshot.ball;
  if (!victim?.pos || !ball?.pos) return null;
  const direction = victim.teamId === 1 ? 1 : -1;
  const goalX = direction === 1 ? settings.field.right : settings.field.left;
  const ballDistance = distance(victim.pos, ball.pos);
  const forward = (victim.speed?.x ?? 0) * direction;
  const ballForward = (ball.speed?.x ?? 0) * direction;
  const control = ballDistance <= settings.cardControlDistance
    && (ball.pos.x - victim.pos.x) * direction >= -settings.cardControlDistance / 2;
  const progressing = Number.isFinite(victim.speed?.x) && Number.isFinite(ball.speed?.x) && Math.max(forward, ballForward) >= settings.cardForwardSpeed
    && Math.min(forward, ballForward) >= -settings.cardBackwardTolerance;
  // Players who have permission to enter may still be walking in from the
  // bench. Their off-pitch position cannot cover an on-pitch attack yet.
  const onPitch = p => p.pos && p.pos.x >= settings.field.left && p.pos.x <= settings.field.right
    && p.pos.y >= settings.field.top && p.pos.y <= settings.field.bottom;
  const opponents = snapshot.players.filter(p => onPitch(p) && [1, 2].includes(p.teamId)
    && p.teamId !== victim.teamId && p.id !== offenderId);
  const goal = { x: goalX, y: 0 };
  const covering = opponents.filter(p => (p.pos.x - victim.pos.x) * direction >= -30
    && segmentDistance(p.pos, victim.pos, goal) <= settings.cardDefenderCorridor);
  // Sample a wide fan towards the whole goal mouth, including players'
  // reachable area, instead of checking only their x coordinate.
  const goalSamples = [-0.8, -0.4, 0, 0.4, 0.8].map(f => ({ x: goalX, y: settings.field.goalHalfWidth * f }));
  const openLanes = goalSamples.filter(target => !opponents.some(p => {
    if ((p.pos.x - ball.pos.x) * direction < -p.radius) return false;
    const travelTicks = distance(ball.pos, p.pos) / settings.predictedShotSpeed;
    const reach = p.radius + (ball.radius ?? 8) + Math.min(90, travelTicks * settings.defenderReachSpeed);
    return segmentDistance(p.pos, ball.pos, target) <= reach;
  })).length;
  const friends = snapshot.players.filter(p => p.teamId === victim.teamId && onPitch(p)
    && distance(p.pos, victim.pos) <= 350).length;
  const nearbyOpponents = opponents.filter(p => distance(p.pos, victim.pos) <= 350).length;
  return { control, progressing, ballDistance, areaDistance: penaltyDistance(victim.pos, victim.teamId, settings),
    coveringDefenders: covering.length, openLanes, forward, ballForward,
    nearbyAttackers: friends, nearbyDefenders: nearbyOpponents,
    attackingX: victim.pos.x * direction, y: victim.pos.y };
}

// One detached forecast per observation. Test interception only on a scoring arc.
function forecast(state, settings) {
  const b = state.ball, field = settings.field;
  if (!b?.pos || !b.speed) return {};
  let { x, y } = b.pos, { x: vx, y: vy } = b.speed;
  const { x: gx = 0, y: gy = 0 } = b.gravity ?? {};
  const r = b.radius ?? 8, damping = b.damping ?? 0.99;
  if (![x,y,vx,vy,gx,gy,damping,r].every(Number.isFinite) || damping < 0 || damping > 1 || r <= 0) return {};
  const unknown = (gx || gy) && !Number.isFinite(b.spinTicks);
  const horizon = settings.possessionLookaheadTicks;
  const inside = () => x >= field.left && x <= field.right && y >= field.top && y <= field.bottom;
  const result = {};
  let playable = inside();
  const path = [b.pos];
  for (let k = 1; k <= Math.min(180, settings.shotPredictionSeconds * settings.ticksPerSecond); k++) {
    const prev = path[k-1];
    x += vx; y += vy;
    const team = x > field.right && prev.x <= field.right ? 1
      : x < field.left && prev.x >= field.left ? 2 : null;
    if (team) {
      const line = team === 1 ? field.right : field.left;
      const cross = prev.y + (line - prev.x) / vx * vy;
      if (unknown || Math.abs(cross) > field.goalHalfWidth + r) break;
      result.near = team;
      if (Math.abs(cross) > field.goalHalfWidth - r) break;
      result.aimed = team;
      result.eta = k;
      path.push({ x: line, y: cross });
      const blocked = state.players.some(p => {
        if (!p.pos || p.teamId !== 3-team) return false;
        for (let i=1; i<=k; i++) {
          if (segmentDistance(p.pos, path[i-1], path[i]) <= (p.radius ?? 15) + r
            + Math.min(90, i * settings.defenderReachSpeed)) return true;
        }
        return false;
      });
      if (!blocked) result.flight = team;
      break;
    }
    playable &&= inside();
    if (y < field.top-r || y > field.bottom+r || x < field.left-r || x > field.right+r) break;
    path.push({ x,y });
    if (k === horizon && playable) result.target = path[k];
    vx = (vx + (k <= b.spinTicks ? gx : 0)) * damping;
    vy = (vy + (k <= b.spinTicks ? gy : 0)) * damping;
    if (k >= horizon && k >= (b.spinTicks ?? 0) &&
      Math.abs(vx) * (180-k) < Math.min(field.right-x, x-field.left)) break;
  }
  return result;
}

function predictShot(state, team, settings, { ownGoal = false } = {}) {
  const arc = forecast(state, settings);
  return ownGoal ? arc.aimed === 3-team : arc.flight === team;
}

function assessPosition(assignment, snapshot, settings) {
  const player = snapshot.players.find(p => p.id === assignment.playerId);
  if (!player?.pos || !snapshot.ball?.pos || player.teamId !== assignment.teamId) return null;
  if (assignment.formationId === '4-2-3-1') {
    const explicit = settings.positions.teams?.[assignment.teamId];
    if (!explicit?.[assignment.slotKey] && !(assignment.role === 'defender' && explicit?.defender)) {
      const assessment = assessV11Position(assignment, snapshot, settings, player);
      return assessment;
    }
  }
  const direction = player.teamId === 1 ? 1 : -1;
  const role = assignment.role ?? '';
  const keeper = /goalkeeper/i.test(role);
  const defender = /defen/i.test(role);
  const forward = /forward|striker/i.test(role);
  const formationX = assignment.position?.x;
  const slots = snapshot.formations?.[player.teamId];
  const lateral = slots?.length ? getMatchPosition(assignment, slots, settings.field).y
    : Number.isFinite(formationX) ? direction * clamp((formationX + direction * 175) / 90, -1, 1) * 380 : 0;
  const ball = snapshot.ball?.pos ?? { x: 0, y: 0 };
  const mates = snapshot.players.filter(p => p.teamId === player.teamId && p.pos && p.id !== player.id);
  const centroid = mates.length ? mates.reduce((sum, p) => sum + p.pos.x * direction, 0) / mates.length : 0;
  const baseX = keeper ? -1250 : defender ? -650 : forward ? 650 : 0;
  const x = keeper ? baseX : clamp(baseX + ball.x * direction * 0.4
    + clamp(centroid, -1000, 1000) * 0.3, -1250, 1250);
  const target = { x: x * direction,
    y: clamp((keeper || defender ? 0 : lateral) + ball.y * (keeper ? 0.12 : 0.22), -600, 600) };
  const regions = settings.positions.teams?.[player.teamId] ?? {};
  let explicit = regions[assignment.slotKey];
  if (defender) {
    // Both centre-backs defend one shared region; formation slot sides must
    // not change their compliance score, arrow target or disciplinary area.
    const legacy = [regions.dl, regions.dr].filter(region => region
      && ['minX', 'maxX', 'minY', 'maxY'].every(key => Number.isFinite(region[key])));
    explicit = regions.defender ?? (legacy.length ? {
      minX: Math.min(...legacy.map(region => region.minX)),
      maxX: Math.max(...legacy.map(region => region.maxX)),
      minY: Math.min(...legacy.map(region => region.minY)),
      maxY: Math.max(...legacy.map(region => region.maxY)),
    } : null);
  }
  let radiusX = keeper ? 280 : defender ? 650 : forward ? 750 : 700;
  let radiusY = keeper ? 240 : defender
    ? Math.max(Math.abs(settings.field.top), Math.abs(settings.field.bottom)) : 480;
  if (explicit) {
    target.x = (explicit.minX + explicit.maxX) / 2;
    target.y = (explicit.minY + explicit.maxY) / 2;
    radiusX = Math.max(1, (explicit.maxX - explicit.minX) / 2);
    radiusY = Math.max(1, (explicit.maxY - explicit.minY) / 2);
  }
  // Spatial grace follows the moving team/ball target, not a fixed spawn point.
  const padding = Math.max(0, Number(settings.positions.areaPadding) || 0);
  radiusX += padding;
  radiusY += padding;
  let deviation = Math.hypot((player.pos.x - target.x) / radiusX, (player.pos.y - target.y) / radiusY);
  if (!explicit) {
    // The normal role area is a rectangle with a soft margin, rather than
    // an ellipse that penalizes legitimate diagonal/lateral coverage.
    deviation = 0.65 + Math.hypot(
      Math.max(0, Math.abs(player.pos.x - target.x) - radiusX * 0.75) / 400,
      Math.max(0, Math.abs(player.pos.y - target.y) - radiusY) / 300);
    const attackingX = player.pos.x * direction;
    const roles = new Map((snapshot.assignments ?? []).map(a => [a.playerId, a.role]));
    const outfield = mates.filter(p => roles.get(p.id) !== 'goalkeeper');
    if (keeper) {
      const ownX = (direction === 1 ? settings.field.left : settings.field.right) * direction;
      const inGoalArea = attackingX >= ownX - 30 && attackingX <= ownX + 450
        && Math.abs(player.pos.y) <= 480 + padding;
      const deepest = outfield.length ? Math.min(...outfield.map(p => p.pos.x * direction)) : ownX;
      const width = Math.min(700, Math.max(240, ...outfield.map(p => Math.abs(p.pos.y))) + 100);
      const behindTeam = outfield.length && attackingX >= ownX - 30
        && attackingX <= deepest - 40 && Math.abs(player.pos.y) <= width;
      if (inGoalArea || behindTeam) deviation = 0;
      else if (outfield.length && attackingX > ownX && attackingX < deepest + 250) {
        target.x = Math.max(ownX + 30, deepest - 150) * direction;
        target.y = clamp(ball.y * 0.2, -240, 240);
      }
    } else if (outfield.length) {
      // A team can push up or retreat together. Preserve role ordering while
      // accepting the lane between its neighbouring lines and the ball.
      const ahead = outfield.filter(p => defender ? /midfielder|forward|striker/.test(roles.get(p.id) ?? '')
        : !forward && /forward|striker/.test(roles.get(p.id) ?? ''));
      const behind = outfield.filter(p => forward ? /midfielder|defender/.test(roles.get(p.id) ?? '')
        : !defender && /defender/.test(roles.get(p.id) ?? ''));
      const low = behind.length ? Math.max(...behind.map(p => p.pos.x * direction)) - 220
        : Math.min(x - radiusX * 0.75, ball.x * direction - 350);
      const high = ahead.length ? Math.min(...ahead.map(p => p.pos.x * direction)) + 150
        : Math.max(x + radiusX * 0.75, ball.x * direction + 250);
      if ((ahead.length || behind.length) && attackingX >= low && attackingX <= high
        && Math.abs(player.pos.y - target.y) <= radiusY) deviation = 0;
    }
  }
  const t = clamp((deviation - 0.65) / 1.15, 0, 1);
  return { score: 100 * (1 - t * t * (3 - 2 * t)), target, deviation };
}

module.exports = { assessAttack, assessPosition, forecast, segmentDistance, predictShot, penaltyDistance, distance };
