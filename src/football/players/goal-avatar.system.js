const { createGoalAttribution } = require('../match/goal-attribution');

function createGoalAvatarSystem({ getRoom, getCurrentMapType, avatars,
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  let timer = null, generation = 0, celebration = null;
  let owner = null, previous = null, tick = 0;
  const player = id => getRoom()?.getPlayer?.(id) ?? getRoom()?.players?.find(p => p.id === id);
  const team = p => typeof p?.team === 'object' ? p.team?.id : p?.team;
  const ball = () => getRoom()?.getBall?.();
  const lobby = () => getCurrentMapType() === 'little_match';
  const attribution = createGoalAttribution({ getRoom, getBall: ball,
    getTick: () => tick, getOwner: () => owner });
  const playing = () => lobby() && getRoom()?.gameState?.state === 1
    && !(getRoom()?.gameState?.pauseGameTickCounter > 0);

  function stop() {
    generation++;
    if (timer !== null) cancelTimeout(timer);
    timer = null;
    if (celebration) for (const entry of celebration.players) {
      if (player(entry.id) === entry.player) avatars.clear(entry.id, 'goal');
    }
    celebration = null;
  }
  function resetAll() {
    stop(); clearTouches(); tick = 0;
  }
  function clearTouches() { owner = null; previous = null; attribution.reset(); }
  function render() {
    for (const entry of celebration.players) {
      avatars.set(entry.id, 'goal', celebration.icon
        ? entry.icon : avatars.getDefaultAvatar(entry.id));
    }
  }
  function schedule() {
    const expected = generation;
    timer = scheduleTimeout(() => {
      if (generation !== expected) return;
      timer = null;
      const room = getRoom();
      if (!celebration || room !== celebration.room || room?.gameState !== celebration.game
        || room?.stadium !== celebration.stadium || getCurrentMapType() !== celebration.map
        || ![2, 3].includes(room?.gameState?.state)) { stop(); return; }
      celebration.players = celebration.players.filter(entry => player(entry.id) === entry.player);
      if (!celebration.players.length) { stop(); return; }
      celebration.icon = !celebration.icon;
      render(); schedule();
    }, 500);
    timer?.unref?.();
  }
  function handleGoal(event) {
    stop();
    const room = getRoom(), map = getCurrentMapType();
    if (!['match', 'little_match'].includes(map) || ![2, 3].includes(room?.gameState?.state)) return;
    const participants = [[event?.scorerId, '\u26bd'], [event?.assistId, '\ud83c\udd70']];
    const players = [];
    for (const [id, icon] of participants) {
      const p = Number.isSafeInteger(id) && player(id);
      if (p && !players.some(entry => entry.id === id)) players.push({ id, icon, player: p });
    }
    if (!players.length) return;
    celebration = { room, game: room.gameState, stadium: room.stadium, map, players, icon: true };
    render(); schedule();
  }

  // Lobby goals need only two transient ownership records, never a match
  // statistics store, account write, archive or recording.
  function touch(id, kind, source) {
    if (!playing()) return;
    const p = player(id);
    if (!p || ![1, 2].includes(team(p))) return;
    const result = attribution.assessTouch(p, kind, source);
    if (!owner || result.action === 'claim') {
      if (owner && owner.player !== p) previous = owner;
      owner = { player: p, playerId: id, teamId: team(p) };
    }
  }
  function handleUntrackedGoal(teamId) {
    if (!lobby()) return;
    handleGoal({ scorerId: owner && player(owner.playerId) === owner.player ? owner.playerId : null,
      assistId: owner?.teamId === teamId && previous?.teamId === teamId
        && previous.player !== owner.player && player(previous.playerId) === previous.player
        ? previous.playerId : null });
    clearTouches();
  }
  function handleCollisionDiscVsDisc(d1, p1, d2, p2) {
    const id = d1 === 0 && p1 == null ? p2 : d2 === 0 && p2 == null ? p1 : null;
    if (id != null) touch(id, 'contact', 'collision');
  }
  function handleGameTick() {
    if (!playing()) return;
    tick++;
    const b = ball();
    const near = (getRoom()?.players ?? []).filter(p => {
      const d = p.disc;
      return [1, 2].includes(team(p)) && d?.pos && b?.pos
        && Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y) <= d.radius + b.radius + 0.1;
    });
    for (const p of attribution.controlledPlayers(near)) touch(p.id, 'control', 'proximity');
  }
  return { handleGoal, handleUntrackedGoal, handleGameTick, handleCollisionDiscVsDisc,
    handlePlayerBallKick: id => touch(id, 'kick', 'kick'),
    clearTouches,
    handleRestartTaken(id) {
      if (!lobby()) return;
      clearTouches(); touch(id, 'kick', 'kick');
    },
    captureBallMotion() { if (playing()) attribution.captureMotion(); },
    resetAll,
    forget(id) {
      if (celebration) {
        const entry = celebration.players.find(entry => entry.id === id);
        if (entry && player(id) === entry.player) avatars.clear(id, 'goal');
        celebration.players = celebration.players.filter(entry => entry.id !== id);
        if (!celebration.players.length) stop();
      }
      attribution.forget(id);
    },
  };
}

module.exports = { createGoalAvatarSystem };
