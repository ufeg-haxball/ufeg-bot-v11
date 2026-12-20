const defaultConfig = require("../../../config/rules/offside.config").line;

const MAX_NATIVE_DISCS = 255;

function clone(value) {
  if (value == null || typeof value !== "object") return {};
  return Object.assign(Object.create(Object.getPrototypeOf(value)), value);
}

function isGhost(disc) {
  return disc?.radius === 0 && disc.invMass === 0
    && disc.cMask === 0 && disc.cGroup === 0;
}

function findLine(stadium, color, config) {
  const candidates = (stadium?.joints ?? []).filter((joint) => (
    joint.color === color
    && joint.strength === 0
    && joint.maxLength === config.markerLength
    && joint.d1 === joint.d0 + 1
    && isGhost(stadium?.discs?.[joint.d0])
    && isGhost(stadium?.discs?.[joint.d1])
  ));
  const joint = candidates.at(-1);
  return joint ? { joint, discIds: [joint.d0, joint.d1] } : null;
}

function getOffsideLineSlots(stadium, config = defaultConfig) {
  if (!config.enabled) return null;
  const red = findLine(stadium, config.redColor, config);
  const blue = findLine(stadium, config.blueColor, config);
  return red && blue ? { red, blue } : null;
}

function configureOffsideLineStadium(stadium, config = defaultConfig) {
  if (!config.enabled || !Array.isArray(stadium?.discs)
    || !Array.isArray(stadium?.joints)) return stadium;
  if (getOffsideLineSlots(stadium, config)) return stadium;

  const reservedPlayers = Math.max(0, Math.floor(config.reservedPlayerCount ?? 21));
  if (stadium.discs.length + 4 + reservedPlayers > MAX_NATIVE_DISCS) return stadium;

  const discTemplate = stadium.discs.find(isGhost);
  const jointTemplate = stadium.joints.find((joint) => (
    joint.strength === 0
    && isGhost(stadium.discs[joint.d0])
    && isGhost(stadium.discs[joint.d1])
  ));
  if (!discTemplate || !jointTemplate) return stadium;

  for (const color of [config.redColor, config.blueColor]) {
    const startDiscId = stadium.discs.length;
    for (let endpoint = 0; endpoint < 2; endpoint += 1) {
      const disc = clone(discTemplate);
      disc.pos = Object.assign(clone(discTemplate.pos), config.hiddenPosition);
      disc.speed = Object.assign(clone(discTemplate.speed), { x: 0, y: 0 });
      disc.gravity = Object.assign(clone(discTemplate.gravity), { x: 0, y: 0 });
      Object.assign(disc, {
        radius: 0,
        invMass: 0,
        bCoef: 0,
        cMask: 0,
        cGroup: 0,
        color: -1,
        damping: 1,
      });
      stadium.discs.push(disc);
    }

    stadium.joints.push(Object.assign(clone(jointTemplate), {
      d0: startDiscId,
      d1: startDiscId + 1,
      minLength: 0,
      maxLength: config.markerLength,
      strength: 0,
      color,
    }));
  }

  return stadium;
}

const { writeVisualDisc } = require('../ball/visual-disc-write');
function createOffsideLineSystem({
  getRoom,
  config = defaultConfig,
  runAfterGameTick = (callback) => callback(),
} = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");

  let generation = 0;
  let visible = false;

  function getContext() {
    const room = getRoom();
    const stadium = room?.stadium;
    if (!config.enabled || !stadium || typeof room.getDisc !== "function"
      || typeof room.setDiscProperties !== "function") return null;
    const slots = getOffsideLineSlots(stadium, config);
    if (!slots) return null;
    const discIds = [
      ...slots.red.discIds,
      ...slots.blue.discIds,
    ];
    const discs = discIds.map((id) => room.getDisc(id));
    if (discs.some((disc) => !disc)) return null;
    return { room, stadium, slots, discIds, discs };
  }

  function isCurrent(context, expectedGeneration) {
    if (generation !== expectedGeneration) return false;
    const current = getContext();
    return current && current.room === context.room
      && current.stadium === context.stadium
      && current.discs.every((disc, index) => disc === context.discs[index]);
  }

  function getHalfHeight(stadium) {
    const height = Number(stadium?.height ?? stadium?.bg?.height);
    return (Number.isFinite(height) && height > 0 ? height : 850)
      * Math.max(0.1, Math.min(1, Number(config.fieldHeightRatio) || 0.88));
  }

  function show({ redX, blueX }) {
    const context = getContext();
    if (!context || !Number.isFinite(redX) || !Number.isFinite(blueX)) return false;
    const expectedGeneration = ++generation;
    const halfHeight = getHalfHeight(context.stadium);
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) return;
      for (const [slot, x] of [
        [context.slots.red, redX],
        [context.slots.blue, blueX],
      ]) {
        writeVisualDisc(context.room, slot.discIds[0], {
          x,
          y: -halfHeight,
          xspeed: 0,
          yspeed: 0,
          xgravity: 0,
          ygravity: 0,
          damping: 1,
        });
        writeVisualDisc(context.room, slot.discIds[1], {
          x,
          y: halfHeight,
          xspeed: 0,
          yspeed: 0,
          xgravity: 0,
          ygravity: 0,
          damping: 1,
        });
      }
      visible = true;
    });
    return true;
  }

  function hide() {
    const context = getContext();
    const expectedGeneration = ++generation;
    visible = false;
    if (!context) return false;
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) return;
      for (const discId of context.discIds) {
        writeVisualDisc(context.room, discId, {
          ...config.hiddenPosition,
          xspeed: 0,
          yspeed: 0,
          xgravity: 0,
          ygravity: 0,
          damping: 1,
        });
      }
    });
    return true;
  }

  return {
    hide,
    show,
    isVisible: () => visible,
  };
}

module.exports = {
  configureOffsideLineStadium,
  createOffsideLineSystem,
  getOffsideLineSlots,
};
