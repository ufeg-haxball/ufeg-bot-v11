// Fixed stadium decoration. Independent of player charge and shooting physics.
function findCountdownBar(stadium) {
  const discs = stadium?.discs ?? [];
  for (const background of stadium?.joints ?? []) {
    if (background.color !== 0 || background.strength !== 0 || background.maxLength !== 220) continue;
    const left = discs[background.d0], right = discs[background.d1];
    if (left?.pos.x !== 35 || left.pos.y !== 230 || right?.pos.x !== 255 || right.pos.y !== 230) continue;
    const fill = stadium.joints.find(j => j.d0 === background.d0 && j.d1 !== background.d1
      && j.color === 0xff0000 && j.strength === 0 && j.maxLength === 220);
    if (!fill) continue;
    const ids = [background.d0, background.d1, fill.d1];
    if (ids.every(id => discs[id]?.radius === 0 && discs[id].invMass === 0
      && discs[id].cMask === 0 && discs[id].cGroup === 0)) return ids;
  }
  return null;
}

function createPenaltyCountdownBarSystem({ getRoom, now = Date.now,
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  let active = null;
  let timer = null;
  function stop() {
    if (timer != null) cancelTimeout(timer);
    timer = null;
    active = null;
  }
  function draw() {
    if (!active || getRoom()?.stadium !== active.stadium) return;
    const progress = active.manual ? active.progress
      : Math.min(1, Math.max(0, (now() - active.startedAt) / 10000));
    const room = getRoom();
    // Standard synchronized disc events; never mutate live stadium geometry.
    const positions = [35, 255, 255 - 220 * progress];
    active.ids.forEach((id, index) => {
      if (active.positions[index] === positions[index]) return;
      active.positions[index] = positions[index];
      room.setDiscProperties?.(id, {
        x: positions[index], y: 230, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0,
      });
    });
    return progress;
  }
  function update() {
    timer = null;
    if (!active) return;
    if (getRoom()?.stadium !== active.stadium) { stop(); return; }
    if (draw() < 1) {
      timer = scheduleTimeout(update, 1000 / 30);
      timer?.unref?.();
    }
  }
  function start({ manual = false } = {}) {
    stop();
    const stadium = getRoom()?.stadium;
    const ids = findCountdownBar(stadium);
    if (!ids) return;
    active = { stadium, ids, startedAt: now(), manual, progress: 0, drawnProgress: 0, positions: [] };
    if (manual) { draw(); return; }
    update();
  }
  return { start, stop, redraw() { if (active) active.positions = []; return draw(); }, setProgress(value) {
    if (!active?.manual) return;
    active.progress = Math.max(0, Math.min(1, Number(value) || 0));
    // The fixed bar needs only one moving endpoint, at most 30 updates/sec.
    if (active.progress < 1 && Math.abs(active.progress - active.drawnProgress) < 1 / 300 - 1e-10) return;
    active.drawnProgress = active.progress;
    draw();
  } };
}
module.exports = { createPenaltyCountdownBarSystem, findCountdownBar };
