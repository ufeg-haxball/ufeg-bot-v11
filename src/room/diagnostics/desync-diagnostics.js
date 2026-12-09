const fs = require('node:fs/promises');
const path = require('node:path');

const scalar = v => typeof v === 'number' && !Number.isFinite(v) ? String(v) : v ?? null;
const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, scalar(value?.[key])]));
const discKeys = ['radius', 'invMass', 'damping', 'bCoef', 'cGroup', 'cMask', 'color'];
const playerKeys = ['id', 'input', 'isKicking', 'isAdmin', 'sync', 'avatarNumber',
  'kickRateMaxTickCounter', 'kickRateMinTickCounter'];
const boundaries = new Set(['onTeamGoal', 'onPositionsReset', 'onGameStart', 'onGameStop',
  'onGameEnd', 'onStadiumChange', 'onPlayerJoin', 'onPlayerLeave', 'onGamePauseChange']);
const ruleTransitions = new Set(['foul_assessed', 'referee_decision',
  'free_kick_awarded', 'free_kick_taken', 'free_kick_expired']);

// Only deterministic public gameplay fields. Never serialize Room/Player,
// account objects, names, auth, conn, chat, passwords or room settings.
function physicsSnapshot(state) {
  const game = state?.gameState;
  const checksums = new Map();
  const checksum = stadium => {
    if (checksums.has(stadium)) return checksums.get(stadium);
    const value = stadium?.calculateChecksum?.();
    const result = ArrayBuffer.isView(value) ? Array.from(value) : scalar(value);
    checksums.set(stadium,result);
    return result;
  };
  return {
    ...pick(state, ['teamsLocked', 'scoreLimit', 'timeLimit', 'kickRate_max', 'kickRate_rate', 'kickRate_min']),
    stadiumChecksum: checksum(state?.stadium),
    teamColors: (state?.teamColors ?? []).map(c => c == null ? null
      : ({ ...pick(c, ['angle', 'text']), inner: [...(c.inner ?? [])] })),
    game: game ? { ...pick(game, ['state', 'redScore', 'blueScore', 'timeElapsed',
      'timeLimit', 'scoreLimit', 'goalTickCounter', 'pauseGameTickCounter']),
      stadiumChecksum: checksum(game.stadium), goalConcedingTeam: game.goalConcedingTeam?.id ?? null,
      discs: (game.physicsState?.discs ?? []).map(d => ({ ...pick(d, discKeys),
        pos: pick(d.pos, ['x', 'y']), speed: pick(d.speed, ['x', 'y']), gravity: pick(d.gravity, ['x', 'y']) })) } : null,
    players: (state?.players ?? []).map(p => ({ ...pick(p, playerKeys),
      team: typeof p.team === 'object' ? p.team.id : p.team })),
  };
}

function comparePhysics(host, client, limit = 100) {
  const differences = [];
  function compare(a, b, field) {
    if (differences.length >= limit || a === b) return;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      if (Array.isArray(a) && a.length !== b.length) compare(a.length, b.length, `${field}.length`);
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(a[key], b[key], `${field}.${key}`);
    } else differences.push({ field, host: a ?? null, client: b ?? null });
  }
  compare(physicsSnapshot(host), physicsSnapshot(client), 'state');
  return differences;
}

function createDesyncDiagnostics({ getRoom, enabled = true, directory = path.resolve('logs/desync'),
  logger = console, writeReport = async (file, report) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(report, null, 2), { flag: 'wx' });
  } } = {}) {
  let tick = 0, serial = 0, source = 'external', disposed = false, suppressedReports = 0;
  const recent = [], events = [], checkpoints = [], restores = [], pending = new Set();
  const reportDirectory = path.resolve(directory);
  function warn(...args) {
    try { logger.warn?.(...args); } catch { /* Logging cannot interrupt gameplay. */ }
  }
  function checkpoint(kind) {
    if (!enabled || disposed) return;
    try {
      const room = getRoom();
      checkpoints.push({ tick, kind, frame: scalar(room?.currentFrameNo), snapshot: physicsSnapshot(room) });
      if (checkpoints.length > 12) checkpoints.shift();
    } catch {
      // Diagnostics must never replace a gameplay callback's result/error.
      record('checkpoint_failed', { event: kind });
    }
  }
  function record(kind, values = {}) {
    if (!enabled || disposed) return;
    const entry = { tick, source, kind, ...values };
    recent.push(entry);
    if (recent.length > 180) recent.shift();
    if (boundaries.has(kind) || ruleTransitions.has(kind)) {
      events.push(entry);
      if (events.length > 40) events.shift();
    }
  }
  function event(name, args, callback) {
    if (!enabled || disposed) return callback();
    const previous = source; source = name;
    if (name === 'onGameTick') tick++;
    else record(name, { ids: args.slice(0, 4).map(a => typeof a === 'number' ? a : a?.id ?? null) });
    try { return callback(); } finally {
      // Sync notifications may arrive well after the first bad frame. Retain
      // bounded earlier states, especially around goals and native resets.
      if (boundaries.has(name) || (name === 'onGameTick' && tick % 60 === 0)) checkpoint(name);
      source = previous;
    }
  }
  function attach() {
    if (!enabled) return;
    for (const restore of restores.splice(0).reverse()) restore();
    warn('[SYNC DIAGNOSTICS]', reportDirectory);
    const room = getRoom();
    for (const name of ['setDiscProperties', 'setPlayerDiscProperties', 'setPlayerTeam',
      'setGamePaused', 'startGame', 'stopGame', 'setCurrentStadium']) {
      const original = room?.[name];
      if (typeof original !== 'function') continue;
      const wrapper = function (...args) {
        record(name, { id: typeof args[0] === 'number' ? args[0] : null,
          properties: name.endsWith('DiscProperties') ? pick(args[1], [
            'x', 'y', 'xspeed', 'yspeed', 'xgravity', 'ygravity', 'bCoeff', ...discKeys]) : undefined });
        return original.apply(this, args);
      };
      try {
        room[name] = wrapper;
        if (room[name] === wrapper) restores.push(() => { if (room[name] === wrapper) room[name] = original; });
      } catch { /* A sealed adapter can still provide snapshots and events. */ }
    }
  }
  function report(details) {
    if (!enabled || disposed || serial >= 30) return;
    // One fault can notify many peers in the same turn. A single full report
    // retains the root frame; don't queue 30 copies while the disk is stalled.
    if (pending.size) { suppressedReports++; return; }
    const room = getRoom();
    const file = path.join(reportDirectory, `desync-${Date.now()}-${process.pid}-${++serial}.json`);
    let snapshot = null, snapshotError = null;
    try { snapshot = physicsSnapshot(room); }
    catch { snapshotError = 'snapshot_failed'; }
    const report = { version: 2, at: new Date().toISOString(), tick, details, suppressedReports,
      runtime: { node: process.version, nodeHaxball: require('node-haxball/package.json').version },
      snapshot, ...(snapshotError ? { snapshotError } : {}),
      checkpoints: [...checkpoints], events: [...events], recent: [...recent] };
    const work = Promise.resolve().then(() => writeReport(file, report)).then(() => {
      warn('[DESYNC REPORT]', file);
    }).catch(error => warn('[DESYNC REPORT] write_failed',
      typeof error?.code === 'string' && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : 'unknown', file))
      .finally(() => pending.delete(work));
    pending.add(work);
  }
  return { attach, event, report, record,
    getState:()=>({tick,reports:serial,pending:pending.size,recent:recent.length,checkpoints:checkpoints.length,suppressedReports}),
    async finalize() { disposed = true; for (const restore of restores.splice(0).reverse()) restore(); await Promise.allSettled([...pending]);
      recent.length=events.length=checkpoints.length=0; },
  };
}

module.exports = { physicsSnapshot, comparePhysics, createDesyncDiagnostics };
