// node-haxball 2.3.1 can report the NEXT score disc in onTeamGoal.
// Resolve the crossing from physics instead of trusting that index or assuming
// every native goal belongs to the main ball (maps also contain helper discs).
function createNativeGoalEventSystem({ getRoom, scoreFlag = 128 }) {
  let observedPhysics = null;
  const positions = new Map();
  function observe() {
    const physics = getRoom()?.gameState?.physicsState;
    observedPhysics = physics;
    positions.clear();
    for (const [id, disc] of (physics?.discs ?? []).entries()) {
      if ((disc.cGroup & scoreFlag) && disc.pos) positions.set(id, { ...disc.pos });
    }
  }
  function crosses(from, to, goal) {
    const a = goal?.p0, b = goal?.p1;
    if (!from || !to || !a || !b) return false;
    const dx = to.x - from.x, dy = to.y - from.y;
    const gx = b.x - a.x, gy = b.y - a.y;
    const denominator = dx * gy - dy * gx;
    if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-9) return false;
    const ax = a.x - from.x, ay = a.y - from.y;
    const t = (ax * gy - ay * gx) / denominator;
    const u = (ax * dy - ay * dx) / denominator;
    return t > 0 && t <= 1 && u >= 0 && u <= 1;
  }
  function normalize(args) {
    const physics = getRoom()?.gameState?.physicsState;
    if (!physics || physics !== observedPhysics) return args;
    const goal = args[2];
    const crossings = [...positions].filter(([id, from]) =>
      crosses(from, physics.discs[id]?.pos, goal));
    // Ambiguous/synthetic events retain their explicit ID. Only a verified
    // crossing can override it, including a helper crossing the goal line.
    if (crossings.length !== 1) return args;
    const id = crossings[0][0];
    positions.delete(id);
    const normalized = [...args];
    normalized[3] = id;
    normalized[4] = physics.discs[id];
    return normalized;
  }
  return { observe, normalize };
}

module.exports = { createNativeGoalEventSystem };
