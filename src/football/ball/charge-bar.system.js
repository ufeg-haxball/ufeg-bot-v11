const defaultConfig = require("../../../config/rules/ball-curve.config").chargeBar;
const { writeVisualDisc } = require('./visual-disc-write');

function getBarJoints(stadium, config, startDiscId = config.startDiscId) {
  const ids = [startDiscId, startDiscId + 1, startDiscId + 2];
  if (!ids.every((id) => {
    const disc = stadium?.discs?.[id];
    return disc?.radius === 0 && disc.invMass === 0 &&
      disc.cMask === 0 && disc.cGroup === 0;
  })) return null;
  const joints = ids.slice(1).map((id) => stadium.joints?.find((joint) =>
    joint.d0 === ids[0] && joint.d1 === id && joint.strength === 0));
  if (joints.some((joint) => !joint)) return null;
  // Eski siyah/beyaz barı veya yüklemede hazırlanmış kırmızı barı tanı.
  const palettes = [[0x000000, 0xffffff], [config.backgroundColor, config.fillColor]];
  return palettes.some((colors) => joints.every((joint, i) => joint.color === colors[i]))
    ? joints : null;
}

function getChargeBarLayers(stadium, config = defaultConfig) {
  const candidates = [config.startDiscId, ...(stadium?.joints ?? []).map(joint => joint.d0)];
  const startDiscId = candidates.find(id => getBarJoints(stadium, config, id));
  return startDiscId == null ? [] : [{ startDiscId, offsetY: 0 }];
}

function configureChargeBarStadium(stadium, config = defaultConfig) {
  if (!config.enabled) return stadium;
  const [layer] = getChargeBarLayers(stadium, config);
  if (!layer) return stadium;
  const { startDiscId } = layer;
  const joints = getBarJoints(stadium, config, startDiscId);
  if (config.preRoll?.enabled === true) {
    const { x, y } = config.preRoll.parkPosition ?? {};
    if (Number.isFinite(x) && Number.isFinite(y)) {
      for (let i = 0; i < 3; i++) {
        Object.assign(stadium.discs[startDiscId + i].pos, { x, y });
      }
    }
  }
  // Yalnız yükleme aşamasında: değişiklikler tüm istemcilere haritayla birlikte gider.
  // .hbs kaynakları ve top/oyuncu fiziği değişmez.
  const ownedJoints = new Set(joints);
  joints.forEach((joint, index) => {
    joint.color = index === 0 ? config.backgroundColor : config.fillColor;
    joint.maxLength = config.width;
  });
  // Siyah zemin önce, kırmızı dolgu sonra çizilir. Disc indeksleri değişmez.
  stadium.joints = [
    ...stadium.joints.filter((joint) => !ownedJoints.has(joint)),
    ...joints,
  ];
  return stadium;
}

function createChargeBarSystem({
  getRoom,
  config = defaultConfig,
  runAfterGameTick = (callback) => callback(),
  debug = null,
} = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");

  let generation = 0;
  let visible = false;
  let owner = null;
  let renderedContext = null;
  let layout = null;
  let prepareRevision = 0;
  let preparedGame = null;
  let preparedFrame = null;

  function getContext() {
    const room = getRoom();
    const stadium = room?.stadium;
    if (!config.enabled || !stadium || typeof room.getDisc !== "function" ||
      typeof room.setDiscProperties !== "function") return null;

    // Aynı indeksin başka haritada bir oyuncuya veya direğe ait olması yeterli
    // değildir. Yalnız barın kendi disc/joint yapısını taşıyan haritada çiz.
    if (!layout || layout.room !== room || layout.stadium !== stadium
      || layout.discCount !== stadium.discs?.length) {
      const layers = getChargeBarLayers(stadium, config);
      layout = {room, stadium, discCount: stadium.discs?.length, layers,
        discIds: layers.flatMap(({ startDiscId }) => [startDiscId, startDiscId + 1, startDiscId + 2])};
    }
    const { layers, discIds } = layout;
    if (layers.length === 0) return null;

    const ball = room.getBall?.();
    const discs = discIds.map((id) => room.getDisc(id));
    if (!ball || discs.some((disc) => !disc)) return null;
    return { room, stadium, game: room.gameState, ball, discs, discIds };
  }

  function isCurrent(context, expectedGeneration) {
    if (generation !== expectedGeneration) return false;
    const current = getContext();
    return current && current.room === context.room &&
      current.stadium === context.stadium && current.game === context.game && current.ball === context.ball &&
      current.discs.length === context.discs.length &&
      current.discs.every((disc, index) => disc === context.discs[index]);
  }

  function hide({ immediate = false } = {}) {
    // Both lifecycle and ordinary hides collapse immediately at the live hub.
    // The argument remains supported for existing callers; no animation runs.
    const expectedGeneration = ++generation;
    const context = getContext();
    debug?.request({kind:'hide',generation:expectedGeneration,owner,visible});
    if (!context || !visible) {
      visible = false;
      owner = null;
      renderedContext = null;
      return;
    }
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) {
        debug?.cancel({kind:'hide',generation:expectedGeneration,reason:'generation_or_context_changed'});
        return;
      }
      debug?.begin(context,{kind:'hide',generation:expectedGeneration,owner,visible});
      const anchor = context.discs[0].pos;
      const properties = { x: anchor.x, y: anchor.y, xspeed: 0, yspeed: 0,
        xgravity: 0, ygravity: 0, damping: 1 };
      // Close the free endpoints first. Never draw a joint to off-field parking.
      // Exact writes make all endpoints coincide, even below visual tolerance.
      for (const endpoint of [1, 2, 0]) {
        const id=context.discIds[endpoint];
        const before=debug?.beforeWrite(context.room,id,properties);
        const sent=writeVisualDisc(context.room, id, properties, { exact: true });
        debug?.afterWrite(context.room,before,sent);
      }
      debug?.end(context.room);
      visible = false;
      owner = null;
      renderedContext = null;
    });
  }

  function update(playerId, progress) {
    const context = getContext();
    if (!context) {
      hide();
      return;
    }
    const expectedGeneration = ++generation;
    debug?.request({kind:'update',generation:expectedGeneration,owner,playerId,visible});
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) {
        debug?.cancel({kind:'update',generation:expectedGeneration,reason:'generation_or_context_changed'});
        return;
      }
      const player = context.room.getPlayer?.(playerId);
      const teamId = typeof player?.team === "object" ? player.team?.id : player?.team;
      const disc = player?.disc ?? context.room.getPlayerDisc?.(playerId);
      if ((teamId !== 1 && teamId !== 2) ||
        !Number.isFinite(disc?.pos?.x) || !Number.isFinite(disc?.pos?.y)) {
        hide();
        return;
      }

      const ratio = Math.min(1, Math.max(0, Number(progress) || 0));
      const sameOwner = visible && owner === playerId && renderedContext?.game === context.game
        && renderedContext?.stadium === context.stadium
        && renderedContext.discs.every((item, index) => item === context.discs[index]);
      const width = config.width;
      const left = disc.pos.x - width / 2;
      const y = disc.pos.y - config.offsetY;
      const positions = [left, left + width, left + Math.round(width * ratio * 2) / 2];
      const motion = {
        xspeed: Number(disc.speed?.x) || 0,
        yspeed: Number(disc.speed?.y) || 0,
      };
      const persistentMotion = {
        xgravity: Number(disc.gravity?.x) || 0,
        ygravity: Number(disc.gravity?.y) || 0,
        damping: Number.isFinite(disc.damping) ? disc.damping : 1,
      };
      // A player can enter/leave a braking or acceleration state while holding
      // the ball. Reinitialize only when the LIVE ghosts need it, not each tick.
      if (!sameOwner || context.discs.some(endpoint =>
        Math.fround(endpoint.gravity.x) !== Math.fround(persistentMotion.xgravity) ||
        Math.fround(endpoint.gravity.y) !== Math.fround(persistentMotion.ygravity) ||
        Math.fround(endpoint.damping) !== Math.fround(persistentMotion.damping))) {
        Object.assign(motion, persistentMotion);
      }
      // Owner changes go straight to the new owner, without an off-field hide.
      // Moving left: close the right end before moving the hub. Moving right:
      // move the hub first. All writes still run in this one post-tick callback.
      const order = left < context.discs[0].pos.x ? [1, 2, 0] : [0, 1, 2];
      debug?.begin(context,{kind:'update',generation:expectedGeneration,owner,playerId,visible,order});
      for (const endpoint of order) {
        // Independent speed/position tolerances are unsafe for connected discs:
        // a fill-only write could update one tip's velocity while skipping the
        // hub and track. Exact transport equality still skips real no-ops.
        const id=context.discIds[endpoint];
        const properties={
          x: positions[endpoint], y, ...motion,
        };
        const before=debug?.beforeWrite(context.room,id,properties);
        const sent=writeVisualDisc(context.room, id, properties, { exact: true });
        debug?.afterWrite(context.room,before,sent);
      }
      debug?.end(context.room);
      visible = true;
      owner = playerId;
      renderedContext = context;
    });
  }

  function prepare(playerId) {
    if (config.preRoll?.enabled !== true || visible) return;
    const context = getContext();
    if (!context) return;
    // Never advance generation here: a queued hide/update must keep priority.
    const expectedGeneration = generation;
    const revision = ++prepareRevision;
    debug?.request({kind:'prepare',generation:expectedGeneration,playerId,owner,visible});
    runAfterGameTick(() => {
      if (visible || revision !== prepareRevision || !isCurrent(context, expectedGeneration)) {
        debug?.cancel({kind:'prepare',generation:expectedGeneration,reason:'generation_or_context_changed'});
        return;
      }
      const game = context.room.gameState;
      if (game?.pauseGameTickCounter > 0 || game?.state === 2 || game?.state === 3) return;
      const frame = context.room.currentFrameNo;
      if (Number.isInteger(frame) && preparedGame === game && preparedFrame === frame) return;
      const player = context.room.getPlayer?.(playerId);
      const teamId = typeof player?.team === 'object' ? player.team?.id : player?.team;
      const disc = player?.disc ?? context.room.getPlayerDisc?.(playerId);
      if ((teamId !== 1 && teamId !== 2) ||
        !Number.isFinite(disc?.pos?.x) || !Number.isFinite(disc?.pos?.y)) return;
      const anchor = context.discs[0].pos;
      const dx = disc.pos.x - config.width / 2 - anchor.x;
      const dy = disc.pos.y - config.offsetY - anchor.y;
      const distance = Math.hypot(dx, dy);
      const hop = config.preRoll.maxHop;
      if (!Number.isFinite(distance) || !Number.isFinite(hop) || hop <= 0 || distance <= hop) return;
      const properties = { x: anchor.x + dx / distance * hop, y: anchor.y + dy / distance * hop,
        xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0, damping: 1 };
      debug?.begin(context,{kind:'prepare',generation:expectedGeneration,playerId,owner,visible});
      for (const id of context.discIds) {
        const before = debug?.beforeWrite(context.room,id,properties);
        const sent = writeVisualDisc(context.room,id,properties,{exact:true});
        debug?.afterWrite(context.room,before,sent);
      }
      debug?.end(context.room);
      preparedGame = game;
      preparedFrame = frame;
    });
  }

  return { update, hide, ...(config.preRoll?.enabled === true ? { prepare } : {}) };
}

module.exports = { createChargeBarSystem, configureChargeBarStadium, getChargeBarLayers };
