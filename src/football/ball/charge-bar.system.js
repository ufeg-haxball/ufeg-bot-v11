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

const stopped = { xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0, damping: 1 };
const fields = ['x', 'y', 'xspeed', 'yspeed', 'xgravity', 'ygravity', 'damping'];

function snapshot(disc) {
  return { x: disc.pos.x, y: disc.pos.y, xspeed: disc.speed.x, yspeed: disc.speed.y,
    xgravity: disc.gravity.x, ygravity: disc.gravity.y, damping: disc.damping };
}

// The native renderer extrapolates position with the current speed in one
// step, before applying gravity and damping. Squared separation is convex in
// time, so checking both ends covers every projection up to 250 ms at 60 Hz.
const predictionTicks = 15;
function fits(a, b, width) {
  const x = a.x - b.x, y = a.y - b.y;
  const limit = (width + 0.00015) ** 2;
  const px = x + predictionTicks * (a.xspeed - b.xspeed);
  const py = y + predictionTicks * (a.yspeed - b.yspeed);
  return x*x + y*y <= limit && px*px + py*py <= limit;
}

function writeConnectedBar(context, target, offsets, width, debug, tracking = false) {
  const live = context.discs.map(snapshot);
  const origin = live[0];
  const next = offsets.map(offset => ({ ...target, x: target.x + offset }));
  for (const point of next) for (const key of fields) point[key] = Math.fround(point[key]);
  if (![...live, ...next].every(point => fields.every(key => Number.isFinite(point[key])))) return;

  // Skip only a coherent group. Never leave one tip with a different speed,
  // or suppress a half-unit fill change. Bound both current and next-step lag.
  if (tracking && live.every((p, i) => {
    const q = next[i], dx = p.x - q.x, dy = p.y - q.y;
    const vx = p.xspeed - q.xspeed, vy = p.yspeed - q.yspeed;
    return p.damping === q.damping && p.xgravity === q.xgravity && p.ygravity === q.ygravity &&
      p.xspeed === origin.xspeed && p.yspeed === origin.yspeed && p.y === origin.y &&
      Math.abs(p.x - origin.x - offsets[i]) < 0.0002 &&
      Math.hypot(dx, dy) <= 0.1 && Math.hypot(vx, vy) <= 0.11 &&
      Math.hypot(dx + vx, dy + vy) <= 0.21 &&
      (vx === 0 && vy === 0 || p.xspeed * q.xspeed + p.yspeed * q.yspeed > 0);
  })) return;

  function send(i, point) {
    const previous = live[i];
    if (fields.every(key => previous[key] === point[key])) return;
    const id = context.discIds[i];
    const props = previous.damping === point.damping && previous.xgravity === point.xgravity &&
      previous.ygravity === point.ygravity
      ? { x: point.x, y: point.y, xspeed: point.xspeed, yspeed: point.yspeed } : point;
    const before = debug?.beforeWrite(context.room, id, props);
    context.room.setDiscProperties(id, props);
    live[i] = point;
    debug?.afterWrite(context.room, before, true);
  }

  // If a render step falls between packets, finish on the leading end.
  const tips = next[0].xspeed > 0 ? [2, 1] : [1, 2];
  if (tips.every(i => fits(live[i], next[0], width))) {
    send(0, next[0]);
  } else if (tips.every(i => fits(origin, next[i], width))) {
    if (next[0].xspeed > 0 && offsets[1] === width) {
      // A collision can shift the hub left while the player still runs right.
      const inset = { ...next[1], x: Math.fround(next[1].x - Math.min(width, Math.hypot(next[1].xspeed, next[1].yspeed))) };
      if (fits(origin, inset, width)) {
        send(2, next[2]);
        send(1, inset);
        send(0, next[0]);
        send(1, next[1]);
        return;
      }
    }
    for (const i of tips) send(i, next[i]);
    send(0, next[0]);
    return;
  } else {
    // Alternate hub and free tips along the same path. Each connected pair
    // remains at most one step apart, even when the owner or velocity flips.
    const end = next[0];
    const dx = end.x - origin.x, dy = end.y - origin.y;
    const travel = Math.max(Math.hypot(dx, dy), Math.hypot(
      dx + predictionTicks * (end.xspeed - origin.xspeed),
      dy + predictionTicks * (end.yspeed - origin.yspeed)));
    const steps = Math.ceil(travel / (width - 0.001));
    if (!Number.isFinite(steps) || steps > 256) return;
    if (steps <= 1) {
      // Small acceleration/damping changes can reverse the preferred order
      // during prediction. Retract only the affected tip by the safety margin.
      for (const i of tips) {
        if (fits(live[i], end, width)) continue;
        if (fits(origin, next[i], width)) send(i, next[i]);
        else send(i, { ...origin, x: Math.fround(origin.x + Math.max(0, width - travel - 0.001)) });
      }
      send(0, end);
      for (const i of tips) send(i, next[i]);
      return;
    }
    for (const i of tips) send(i, origin);
    for (let k = 1; k < steps; k++) {
      const point = {};
      for (const key of fields) point[key] = Math.fround(origin[key] + (end[key] - origin[key]) * k / steps);
      if (k % 2) send(0, point);
      else for (const i of tips) send(i, point);
    }
    if (steps % 2 === 0) for (const i of tips) send(i, end);
    send(0, end);
  }
  for (const i of tips) send(i, next[i]);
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

  function getContext(reuse = false) {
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
    if (reuse && renderedContext && renderedContext.room === room && renderedContext.stadium === stadium &&
        renderedContext.game === room.gameState && renderedContext.ball === ball &&
        renderedContext.discIds === discIds) return renderedContext;
    const discs = discIds.map((id) => room.getDisc(id));
    if (!ball || discs.some(disc => !disc || disc.radius !== 0 || disc.invMass !== 0 ||
      disc.cMask !== 0 || disc.cGroup !== 0)) return null;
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
    const context = visible && renderedContext;
    debug?.request({kind:'hide',generation:expectedGeneration,owner,visible});
    if (!context || !visible) {
      visible = false;
      owner = null;
      renderedContext = null;
      return;
    }
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) {
        if (generation === expectedGeneration) {
          visible = false;
          owner = renderedContext = null;
        }
        debug?.cancel({kind:'hide',generation:expectedGeneration,reason:'generation_or_context_changed'});
        return;
      }
      debug?.begin(context,{kind:'hide',generation:expectedGeneration,owner,visible});
      const anchor = context.discs[0].pos;
      const properties = { x: anchor.x, y: anchor.y, xspeed: 0, yspeed: 0,
        xgravity: 0, ygravity: 0, damping: 1 };
      // Close at the live hub without drawing a joint to off-field parking.
      if (config.preRoll?.enabled) {
        writeConnectedBar(context, properties, [0, 0, 0], config.width, debug);
      } else for (const endpoint of [1, 2, 0]) {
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
    const context = getContext(true);
    if (!context) {
      hide();
      return;
    }
    const expectedGeneration = ++generation;
    debug?.request({kind:'update',generation:expectedGeneration,owner,playerId,visible});
    runAfterGameTick(() => {
      if (!isCurrent(context, expectedGeneration)) {
        if (generation === expectedGeneration) renderedContext = null;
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
      const fill = Math.round(width * ratio * 2) / 2;
      const positions = [left, left + width, left + fill];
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
      if (!config.preRoll?.enabled && (!sameOwner || context.discs.some(endpoint =>
        Math.fround(endpoint.gravity.x) !== Math.fround(persistentMotion.xgravity) ||
        Math.fround(endpoint.gravity.y) !== Math.fround(persistentMotion.ygravity) ||
        Math.fround(endpoint.damping) !== Math.fround(persistentMotion.damping)))) {
        Object.assign(motion, persistentMotion);
      }
      // The legacy path uses position order. The connected path also checks motion.
      const order = left < context.discs[0].pos.x ? [1, 2, 0] : [0, 1, 2];
      debug?.begin(context,{kind:'update',generation:expectedGeneration,owner,playerId,visible,order});
      if (config.preRoll?.enabled) {
        writeConnectedBar(context, { x: left, y, ...motion, ...persistentMotion },
          [0, width, fill], width, debug, sameOwner);
      } else for (const endpoint of order) {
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

  function prepare(playerId, remaining) {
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
      if (!Number.isFinite(distance) || !Number.isFinite(hop) || hop <= 0) return;
      // Only actual progress of the live hub counts. Skipped callbacks, pauses
      // and changing targets are accounted for on every remaining contact.
      const stride = Math.min(hop, config.width - 0.01);
      let advance = stride;
      if (remaining != null) {
        if (distance <= Math.max(hop, (remaining - 1) * hop)) return;
        // Group paired substeps to amortize the final alignment write.
        const group = 4 * stride;
        advance = Math.min(distance, group * Math.ceil(distance / Math.max(1, remaining) / group));
      } else if (distance <= stride) return;
      const properties = { x: anchor.x + dx / distance * advance, y: anchor.y + dy / distance * advance, ...stopped };
      debug?.begin(context,{kind:'prepare',generation:expectedGeneration,playerId,owner,visible});
      writeConnectedBar(context, properties, [0, 0, 0], config.width, debug);
      debug?.end(context.room);
      preparedGame = game;
      preparedFrame = frame;
    });
  }

  return { update, hide, ...(config.preRoll?.enabled === true ? { prepare } : {}) };
}

module.exports = { createChargeBarSystem, configureChargeBarStadium, getChargeBarLayers };
