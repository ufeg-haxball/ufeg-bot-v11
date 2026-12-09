const defaults = require('../../../config/rules/ball-curve.config');
const shotDefaults = require('../../../config/rules/penalty-shot.config');
const { createBallCurveSystem } = require('./ball-curve.system');
const { getChargeBarLayers } = require('./charge-bar.system');

// Countdown (220 units) and player charge (30 units) own separate discs.
function findPenaltyChargeBar(stadium, config = defaults.chargeBar) {
  for (const joint of stadium?.joints ?? []) {
    if (joint.maxLength !== config.width || joint.strength !== 0) continue;
    const candidate = { ...config, startDiscId: joint.d0, layerCount: 1 };
    if (getChargeBarLayers(stadium, candidate).length) return candidate;
  }
  return null;
}

const clone = value => Object.assign(Object.create(Object.getPrototypeOf(value)), value);
function configurePenaltyChargeBarStadium(stadium) {
  if (findPenaltyChargeBar(stadium)) return stadium;
  const template = stadium?.joints?.find(joint => joint.strength === 0
    && stadium.discs[joint.d0]?.radius === 0);
  const source = stadium?.discs?.[template?.d0];
  if (!template || !source) return stadium;
  const start = stadium.discs.length;
  for (let i = 0; i < 3; i++) {
    const disc = clone(source);
    disc.pos = Object.assign(clone(source.pos), defaults.chargeBar.hiddenPosition);
    disc.speed = Object.assign(clone(source.speed), { x: 0, y: 0 });
    disc.gravity = Object.assign(clone(source.gravity), { x: 0, y: 0 });
    Object.assign(disc, { radius: 0, invMass: 0, cMask: 0, cGroup: 0, damping: 1 });
    stadium.discs.push(disc);
  }
  for (let i = 0; i < 2; i++) stadium.joints.push(Object.assign(clone(template), {
    d0: start, d1: start + i + 1, strength: 0, minLength: 0,
    maxLength: defaults.chargeBar.width,
    color: i === 0 ? defaults.chargeBar.backgroundColor : defaults.chargeBar.fillColor,
  }));
  return stadium;
}

function createPenaltyCurveSystem({ getRoom, getBall, getBallDiscId,
  curveConfig = defaults, shotConfig = {}, runAfterGameTick,
  isEnabled = () => true, isPlayerBlocked = () => false } = {}) {
  const settings = { ...shotDefaults.curve, ...shotConfig.curve };
  let curve = null, takerId = null, tracking = false, paused = false;
  const enabled = () => isEnabled() && curveConfig.enabled !== false && settings.enabled;
  function resetAll() {
    curve?.resetAll(); curve = null; takerId = null; tracking = false;
  }
  function startDribble(playerId) {
    resetAll();
    if (!enabled()) return;
    takerId = playerId; tracking = true;
    const baseSpin = { ...defaults.spin, ...curveConfig.spin };
    const multiplier = Math.max(0, Math.min(1, Number(settings.angleMultiplier) || 0));
    const bar = { ...defaults.chargeBar, ...curveConfig.chargeBar };
    const config = {
      ...defaults, ...curveConfig,
      contact: { ...defaults.contact, ...curveConfig.contact, minSeconds: 0 },
      turn: { ...defaults.turn, ...curveConfig.turn },
      slowdown: { ...defaults.slowdown, ...curveConfig.slowdown },
      spin: { ...baseSpin, gravityPerDegree: baseSpin.gravityPerDegree * multiplier,
        maxGravity: baseSpin.maxGravity * multiplier },
      // Charge readiness is tracked independently of the visual bar.
      chargeBar: { ...bar, enabled: false },
    };
    curve = createBallCurveSystem({ getRoom, getBall, getBallDiscId, config,
      runAfterGameTick, isPlayerBlocked: id => !tracking || id !== takerId || isPlayerBlocked(id) });
    curve.handleGamePauseChange(paused);
    // Seed contact now, not after the ordinary 0.65-second threshold.
    curve.handleGameTick();
  }
  function handleShotApplied(event) {
    if (!enabled()) { resetAll(); return null; }
    if (!tracking || event.playerId !== takerId) return null;
    const result = curve.handlePlayerBallKick(takerId, { isSetPiece: true, preserveSpeed: true });
    tracking = false;
    curve.handlePlayerLeave(takerId); // Clear charge, retain the released flight.
    return result;
  }
  function handleCollisionDiscVsDisc(...args) {
    const [a, pa, b, pb] = args;
    const id = a === getBallDiscId() && pa == null ? pb
      : b === getBallDiscId() && pb == null ? pa : null;
    if (tracking && id != null && id !== takerId) {
      tracking = false; curve?.handlePlayerLeave(takerId);
    }
    curve?.handleCollisionDiscVsDisc(...args);
  }
  return { startDribble, handleShotApplied, resetAll, handleCollisionDiscVsDisc,
    replacePlayer(oldId, newId) {
      if (takerId === oldId) takerId = newId;
      curve?.replacePlayer(oldId, newId);
    },
    handleCollisionDiscVsSurface: (...args) => curve?.handleCollisionDiscVsSurface(...args),
    handlePlayerLeave(player) {
      const id = player?.id ?? player;
      if (id === takerId) tracking = false;
      curve?.handlePlayerLeave(id);
    },
    handleGamePauseChange(value) { paused = Boolean(value); curve?.handleGamePauseChange(value); },
    handleGameTick() {
      if (!enabled()) resetAll();
      else if (!paused && !(getRoom()?.gameState?.pauseGameTickCounter > 0)) curve?.handleGameTick();
    },
    getState: () => curve?.getState() ?? { flight: null, activeSpin: null, players: new Map() },
  };
}

module.exports = { createPenaltyCurveSystem, configurePenaltyChargeBarStadium, findPenaltyChargeBar };
