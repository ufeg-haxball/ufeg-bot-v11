const defaultConfig = require("../../../config/rules/slide.config").trail;
const { writeVisualDisc } = require('../ball/visual-disc-write');
const STADIUM_GEOMETRY_LIMIT = 256;
const DIRECTION_TANGENT = Math.tan(2 * Math.PI / 180);
const POSITION_TOLERANCE = 1;
const SPEED_EPSILON = 0.0001;

function hasGeometryCapacity(stadium) {
  return ![stadium?.vertices, stadium?.vertexes, stadium?.segments]
    .some((items) => Array.isArray(items) && items.length >= STADIUM_GEOMETRY_LIMIT);
}

function isGhost(disc) {
  return disc?.radius === 0 && disc.invMass === 0 && disc.cMask === 0 && disc.cGroup === 0;
}

function clone(value) {
  return Object.assign(Object.create(Object.getPrototypeOf(value)), value);
}

function getSlideTrailSlots(stadium, config = defaultConfig) {
  if (!config.enabled || !Array.isArray(stadium?.discs) || !Array.isArray(stadium.joints)) return [];
  const pieces = Math.max(1, Math.floor(config.segmentCount || 1));
  const discsPerSlot = 4 * pieces; // her çizgide her parça için ayrı iki uç
  const lines = stadium.joints.filter((joint) => joint.color === config.color &&
    joint.strength === 0 && joint.d1 === joint.d0 + 1 && joint.maxLength === config.length);
  const byStart = new Map(lines.map((joint) => [joint.d0, joint]));
  const used = new Set();
  const slots = [];
  for (const joint of lines.sort((a, b) => a.d0 - b.d0)) {
    if (used.has(joint.d0)) continue;
    const discIds = Array.from({ length: discsPerSlot }, (_, index) => joint.d0 + index);
    if (!discIds.every((id) => isGhost(stadium.discs[id]))) continue;
    if (!discIds.every((id, index) => index % 2 || byStart.has(id))) continue;
    for (let index = 0; index < discsPerSlot; index += 2) used.add(joint.d0 + index);
    slots.push({ discIds });
  }
  return slots;
}

function configureSlideTrailStadium(stadium, config = defaultConfig) {
  if (!config.enabled || !Array.isArray(stadium?.discs) || !Array.isArray(stadium.joints)) return stadium;
  // Sınıra gelmiş bir haritaya kayma görseli ayırmayız. Kayma mekaniği
  // yine çalışır; yalnızca zemindeki dekoratif iz atlanır.
  if (!hasGeometryCapacity(stadium)) return stadium;
  const template = stadium.discs.find(isGhost);
  const jointTemplate = stadium.joints.find((joint) => joint.strength === 0 &&
    isGhost(stadium.discs[joint.d0]) && isGhost(stadium.discs[joint.d1]));
  if (!template || !jointTemplate) return stadium;
  const existing = getSlideTrailSlots(stadium, config).length;
  // Her izin iki paralel şeridi vardır; her şerit bağımsız kısa joint'lerden oluşur.
  const pieces = Math.max(1, Math.floor(config.segmentCount || 1));
  const perSlot = 4 * pieces;
  // Native kayıt/ağ biçiminde harita + oyuncular toplamı en fazla 255 disc'tir.
  const reserved = Math.max(0, Math.floor(config.reservedPlayerCount ?? 21));
  const maximum = existing + Math.max(0, Math.floor((255 - reserved - stadium.discs.length) / perSlot));
  const count = Math.max(0, Math.min(maximum, Math.floor(config.slotCount)));
  for (let slot = existing; slot < count; slot += 1) {
    const start = stadium.discs.length;
    for (let endpoint = 0; endpoint < perSlot; endpoint += 1) {
      const disc = clone(template);
      disc.pos = Object.assign(clone(template.pos), config.hiddenPosition);
      disc.speed = Object.assign(clone(template.speed), { x: 0, y: 0 });
      disc.gravity = Object.assign(clone(template.gravity), { x: 0, y: 0 });
      Object.assign(disc, {
        radius: 0, invMass: 0, bCoef: 0, cMask: 0, cGroup: 0,
        color: -1, damping: 1,
      });
      stadium.discs.push(disc);
    }
    for (let jointIndex = 0; jointIndex < 2 * pieces; jointIndex += 1) {
      stadium.joints.push(Object.assign(clone(jointTemplate), {
        d0: start + jointIndex * 2, d1: start + jointIndex * 2 + 1,
        minLength: 0, maxLength: config.length, strength: 0, color: config.color,
      }));
    }
  }
  return stadium;
}

function createSlideTrailSystem({
  getRoom, config = defaultConfig, runAfterGameTick = (callback) => callback(),
  now = Date.now, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout,
} = {}) {
  const active = new Map();
  const marks = new Set();
  let layout = null;
  let epoch = 0;

  function getLayout() {
    const room = getRoom();
    if (!config.enabled || !room?.stadium || typeof room.getDisc !== "function" ||
      typeof room.setDiscProperties !== "function") return null;
    if (!hasGeometryCapacity(room.stadium)) return null;
    if (!layout || layout.room !== room || layout.stadium !== room.stadium ||
      layout.discCount !== room.stadium.discs?.length) {
      layout = {
        room, stadium: room.stadium, discCount: room.stadium.discs?.length,
        slots: getSlideTrailSlots(room.stadium, config),
      };
    }
    return layout;
  }

  function sameGhosts(lease) {
    return getRoom() === lease.layout.room && getRoom()?.stadium === lease.layout.stadium &&
      lease.discs.every((disc, index) => lease.layout.room.getDisc(lease.slot.discIds[index]) === disc);
  }

  function current(mark, revision) {
    return marks.has(mark) && mark.revision === revision && sameGhosts(mark);
  }

  function erase(mark) {
    if (mark.phase === "erasing") return;
    mark.phase = "erasing";
    if (mark.timer !== null) cancelTimeout(mark.timer);
    mark.timer = null;
    if (active.get(mark.playerId) === mark) active.delete(mark.playerId);
    const revision = ++mark.revision;
    runAfterGameTick(() => {
      if (!marks.has(mark) || mark.revision !== revision) return;
      if (sameGhosts(mark)) {
        for (const id of mark.slot.discIds) writeVisualDisc(mark.layout.room, id, {
          ...config.hiddenPosition, xspeed: 0, yspeed: 0,
          xgravity: 0, ygravity: 0, damping: 1,
        });
      }
      marks.delete(mark);
    });
  }

  function handleGameTick() {
    const time = now();
    for (const mark of marks) {
      if (!sameGhosts(mark) || (mark.phase === "retained" && time >= mark.expiresAt)) erase(mark);
    }
  }

  function start(playerId, direction, options = {}) {
    // Görünürlük kapalıyken kayma mekaniği çalışmaya devam eder; yalnızca
    // dekoratif segment için slot alınmaz ve hiçbir disc ekrana taşınmaz.
    if (config.visible === false) return false;
    if (active.has(playerId)) finish(playerId);
    handleGameTick();
    const context = getLayout();
    const magnitude = Math.hypot(direction?.x, direction?.y);
    if (!context || !(magnitude > 0)) return false;
    const player = context.room.getPlayer?.(playerId);
    const disc = player?.disc ?? context.room.getPlayerDisc?.(playerId);
    if (!disc?.pos) return false;
    const team = typeof player?.team === "object" ? player.team?.id : player?.team;
    if (team !== 1 && team !== 2) return false;
    const used = new Set([...marks].filter((mark) => mark.layout === context).map((mark) => mark.slot));
    const slot = context.slots.find((candidate) => !used.has(candidate));
    // Süresi dolmamış izi yeni kayma için erken silmeyiz.
    if (!slot) return false;
    const discs = slot.discIds.map((id) => context.room.getDisc(id));
    if (discs.some((endpoint) => !endpoint)) return false;
    const dx = direction.x / magnitude;
    const dy = direction.y / magnitude;
    const radius = Number(disc.radius) || 0;
    const mark = {
      playerId, player, playerDisc: disc, layout: context, slot, discs,
      revision: 0, phase: "drawing", timer: null, expiresAt: Infinity,
      dx, dy, radius, origin: { x: disc.pos.x, y: disc.pos.y },
      pattern: options.pattern ?? (config.pattern === 'dashed' ? 'dashed' : 'solid'),
      startPosition: { x: disc.pos.x, y: disc.pos.y }, extent: 0, drawnExtent: null,
      drawnPattern: null,
      frozenPositions: null,
    };
    marks.add(mark);
    active.set(playerId, mark);
    return true;
  }

  function draw(mark, followPlayer = false) {
    const revision = ++mark.revision;
    const extent = mark.extent;
    const pattern = mark.pattern;
    const pieces = mark.slot.discIds.length / 4;
    const duty = Math.max(0.1, Math.min(1, Number(config.dashDutyCycle) || 0.7));
    const halfWidth = mark.radius * config.widthRadiusMultiplier / 2;
    runAfterGameTick(() => {
      if (!current(mark, revision)) return;
      const player = mark.layout.room.getPlayer?.(mark.playerId);
      const disc = player?.disc ?? mark.layout.room.getPlayerDisc?.(mark.playerId);
      if (mark.frozenPositions) {
        mark.slot.discIds.forEach((id, index) => writeVisualDisc(mark.layout.room, id, {
          ...mark.frozenPositions[index], xspeed: 0, yspeed: 0,
          xgravity: 0, ygravity: 0, damping: 1,
        }));
        return;
      }
      if (followPlayer && mark.phase === 'drawing' && player === mark.player &&
        disc === mark.playerDisc && leftStraightPath(mark, disc)) {
        finish(mark.playerId, { keepExtent: true });
        return;
      }
      const followsCurrentPlayer = followPlayer && mark.phase === "drawing" && extent < config.length &&
        player === mark.player && disc === mark.playerDisc && disc?.speed;
      // Yanal hız çizginin ucunu oyuncuyla beraber bükmemeli; yalnız ilk
      // kayma eksenindeki ileri hız ağ extrapolation'ına katılabilir.
      const forwardSpeed = followsCurrentPlayer
        ? Math.max(0, (Number(disc.speed.x) || 0) * mark.dx +
          (Number(disc.speed.y) || 0) * mark.dy)
        : 0;
      const endSpeed = { x: mark.dx * forwardSpeed, y: mark.dy * forwardSpeed };
      const endDamping = followsCurrentPlayer && Number.isFinite(Number(disc.damping))
        ? Number(disc.damping) : 1;
      for (let line = 0; line < 2; line += 1) {
        const side = (line === 0 ? -1 : 1) * halfWidth;
        for (let part = 0; part < pieces; part += 1) {
          const first = extent * part / pieces;
          const last = extent * (part + (pattern === 'dashed' ? duty : 1)) / pieces;
          for (let end = 0; end < 2; end += 1) {
            const distance = end ? last : first;
            const isTip = part === pieces - 1 && end === 1;
            const velocity = isTip ? endSpeed : { x: 0, y: 0 };
            writeVisualDisc(mark.layout.room, mark.slot.discIds[(line * pieces + part) * 2 + end], {
              x: mark.origin.x + mark.dx * distance - mark.dy * side,
              y: mark.origin.y + mark.dy * distance + mark.dx * side,
              xspeed: velocity.x, yspeed: velocity.y,
              xgravity: 0, ygravity: 0,
              damping: isTip ? endDamping : 1,
            });
          }
        }
      }
      mark.drawnExtent = extent;
      mark.drawnPattern = pattern;
    });
  }

  function distanceAlongTrail(mark, disc, predictNextStep) {
    const travelled = (disc.pos.x - mark.startPosition.x) * mark.dx +
      (disc.pos.y - mark.startPosition.y) * mark.dy;
    if (!predictNextStep) return travelled;
    // onGameTick fizik adımından önce çalışır, görsel yazı ise
    // runAfterGameTick ile sonra uygulanır. Bir karelik hareketi önden ekleyerek
    // segment ucunun oyuncunun ekrandaki konumunun gerisinde kalmasını önleriz.
    return travelled + disc.speed.x * mark.dx + disc.speed.y * mark.dy;
  }

  function leftStraightPath(mark, disc) {
    const x = disc.pos.x - mark.startPosition.x;
    const y = disc.pos.y - mark.startPosition.y;
    const vx = Number(disc.speed?.x) || 0;
    const vy = Number(disc.speed?.y) || 0;
    const forward = vx * mark.dx + vy * mark.dy;
    const lateral = Math.abs(vx * mark.dy - vy * mark.dx);
    // Ignore tiny native drift; a real turn or rebound deposits the mark.
    return (Math.hypot(vx, vy) > SPEED_EPSILON &&
      (forward < 0 || lateral > Math.max(SPEED_EPSILON, forward * DIRECTION_TANGENT))) ||
      Math.abs(x * mark.dy - y * mark.dx) > Math.max(POSITION_TOLERANCE,
        Math.abs(x * mark.dx + y * mark.dy) * DIRECTION_TANGENT);
  }

  function stopDrawnMark(mark) {
    const revision = ++mark.revision;
    runAfterGameTick(() => {
      if (!current(mark, revision)) return;
      // Native extrapolation may already have moved a tip beyond the last
      // requested extent. Stop exactly there: never rebuild or teleport it.
      mark.frozenPositions = mark.slot.discIds.map(id => {
        const pos = mark.layout.room.getDisc(id).pos;
        return { x: pos.x, y: pos.y };
      });
      for (const id of mark.slot.discIds) writeVisualDisc(mark.layout.room, id, {
        xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0, damping: 1,
      });
    });
  }

  function update(playerId, options = {}) {
    const mark = active.get(playerId);
    if (!mark || mark.phase !== "drawing") return;
    const player = mark.layout.room.getPlayer?.(playerId);
    const disc = player?.disc ?? mark.layout.room.getPlayerDisc?.(playerId);
    if (!sameGhosts(mark) || player !== mark.player || disc !== mark.playerDisc) {
      finish(playerId);
      return;
    }
    if (leftStraightPath(mark, disc)) {
      finish(playerId, { keepExtent: true });
      return;
    }
    const distance = distanceAlongTrail(mark, disc, options?.predictNextStep === true);
    mark.extent = Math.max(mark.extent, Math.min(config.length, Math.max(0, distance)));
    if (mark.extent > 0 && (mark.drawnExtent !== mark.extent ||
      mark.drawnPattern !== mark.pattern)) draw(mark, true);
  }

  function setPattern(playerId, pattern) {
    const mark = active.get(playerId);
    if (!mark || mark.phase !== 'drawing' || !['solid', 'dashed'].includes(pattern)) return;
    if (mark.pattern !== pattern) {
      mark.pattern = pattern;
      if (mark.extent > 0) draw(mark, true);
    }
  }

  function finish(playerId, options = {}) {
    const mark = active.get(playerId);
    if (!mark) return;
    // Son fizik adımını da zemine yaz; daha sonra oyuncuyla hiçbir bağı kalmaz.
    const player = mark.layout.room.getPlayer?.(playerId);
    const disc = player?.disc ?? mark.layout.room.getPlayerDisc?.(playerId);
    const freezeVisible = options.keepExtent || (player === mark.player && disc === mark.playerDisc &&
      disc?.pos && leftStraightPath(mark, disc));
    if (sameGhosts(mark) && freezeVisible) {
      if (mark.drawnExtent > 0) stopDrawnMark(mark);
      else mark.extent = 0;
    } else if (sameGhosts(mark) && player === mark.player && disc === mark.playerDisc) {
      if (!options.keepExtent) {
        const distance = distanceAlongTrail(mark, disc, options?.predictNextStep === true);
        mark.extent = Math.max(mark.extent, Math.min(config.length, Math.max(0, distance)));
      }
      // Aktif uçlar istemci extrapolation'ında oyuncunun hızını takip eder. İz
      // bırakılırken aynı konumu bir kez daha sıfır hızla yazarak zemine sabitle.
      if (mark.extent > 0) draw(mark, false);
    }
    active.delete(playerId);
    if (!(mark.extent > 0) || !sameGhosts(mark)) { erase(mark); return; }
    mark.phase = "retained";
    mark.expiresAt = now() + config.lifetimeSeconds * 1000;
    mark.timer = scheduleTimeout(() => {
      if (mark.phase === "retained") erase(mark);
    }, config.lifetimeSeconds * 1000);
    mark.timer?.unref?.();
  }

  function hide(playerId) {
    const mark = active.get(playerId);
    if (mark) erase(mark);
  }

  function resetAll() {
    epoch += 1;
    for (const mark of marks) erase(mark);
  }

  function restoreAfterPositionsReset() {
    const expectedEpoch = epoch;
    const room = getRoom();
    const stadium = room?.stadium;
    runAfterGameTick(() => {
      if (epoch !== expectedEpoch || getRoom() !== room || room?.stadium !== stadium) return;
      // kickOffReset:"full" görsel disc'leri de ilk konumuna döndürür.
      // Yalnız açık pozisyon sıfırlama olayında aynı haritanın iz uçlarını yeniden bağla.
      for (const mark of marks) {
        if (mark.phase === "erasing" || mark.layout.room !== room || mark.layout.stadium !== stadium) continue;
        if (mark.phase === "retained" && now() >= mark.expiresAt) { erase(mark); continue; }
        const discs = mark.slot.discIds.map((id) => room.getDisc(id));
        if (!discs.every(isGhost)) { erase(mark); continue; }
        mark.discs = discs;
        if (mark.extent > 0) draw(mark);
      }
    });
  }

  return { start, update, setPattern, finish, hide, resetAll, handleGameTick, restoreAfterPositionsReset };
}

module.exports = { configureSlideTrailStadium, getSlideTrailSlots, createSlideTrailSystem };
