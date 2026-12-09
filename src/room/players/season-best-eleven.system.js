const defaults = require('../../../config/rules/season-best-eleven.config');
const { getJerseyNumber } = require('../../football/players/jersey-numbers');

function createSeasonBestElevenSystem({ getRoom, getRepository, getPhase,
  settings = defaults, onError = () => {} } = {}) {
  const ids = new Set(), entries = new Map();
  let generation = 0, disposed = false, lastCount = null;
  const isInternal = value => ids.has(typeof value === 'number' ? value : value?.id);
  function publishCount() {
    const room = getRoom();
    if (!room?.setProperties) return;
    const count = Math.min(30, (room.players || []).filter(p => p.id !== 0 && !isInternal(p)).length);
    if (count === lastCount) return;
    lastCount = count;
    room.setProperties({ playerCount: count });
  }
  function clear() {
    generation++;
    const room = getRoom();
    for (const id of [...ids]) {
      // Keep the mark through the leave callback so it never reaches accounts,
      // team balancing, bans, replay reports or match statistics.
      if (room?.getPlayer(id)) room.fakePlayerLeave?.(id);
      ids.delete(id);
    }
    entries.clear();
    publishCount();
  }
  function place() {
    const room = getRoom();
    if (getPhase() !== 'formation' || !room?.gameState) return;
    for (const [id, entry] of entries) {
      const player = room.getPlayer(id);
      if (!player) continue;
      if ((typeof player.team === 'object' ? player.team.id : player.team) !== 1) room.setPlayerTeam(id, 1);
      const d = room.getPlayerDisc?.(id) ?? room.getPlayer(id)?.disc;
      // Native player ticks restore the stadium cMask; cGroup=0 keeps both
      // directions of collision disabled without sending eleven writes/tick.
      if (!d || d.pos.x !== entry.position.x || d.pos.y !== entry.position.y || d.invMass !== 0 || d.cGroup !== 0)
        room.setPlayerDiscProperties(id, { ...entry.position, xspeed: 0, yspeed: 0,
          xgravity: 0, ygravity: 0, invMass: 0, cMask: 0, cGroup: 0, color: 0xd4af37 });
    }
  }
  async function open() {
    clear();
    if (disposed || !settings.enabled || getPhase() !== 'formation') return;
    const revision = generation, room = getRoom(), stadium = room?.stadium;
    if (!room?.fakePlayerJoin || !room?.fakePlayerLeave) return;
    try {
      const repository = getRepository();
      if (!repository?.getSeasonBestEleven) return;
      const result = await repository.getSeasonBestEleven({ settings });
      if (disposed || revision !== generation || getPhase() !== 'formation'
        || getRoom() !== room || room.stadium !== stadium) return;
      for (const entry of result.entries) {
        if (!entry.player) continue;
        let id = 65535;
        while (id > 64000 && (ids.has(id) || room.getPlayer(id))) id--;
        if (id <= 64000) break;
        ids.add(id); entries.set(id, entry);
        const name = Array.from(String(entry.player.displayName)).slice(0, 25).join('');
        room.fakePlayerJoin(id, name, 'tr', getJerseyNumber(entry.slotKey), `best11-${id}`, `best11-${id}`);
        room.setPlayerTeam(id, 1);
        room.setPlayerAvatar?.(id, getJerseyNumber(entry.slotKey));
      }
      place(); publishCount();
    } catch {
      if (revision === generation) { clear(); onError('season_best_eleven_load_failed'); }
    }
  }
  return { isInternal, open, clear, place, publishCount,
    phaseChanged(phase) { if (phase === 'formation') void open(); else clear(); },
    getEntries: () => [...entries].map(([id, entry]) => ({ id, ...entry })),
    finalize() { disposed = true; clear(); } };
}
module.exports = { createSeasonBestElevenSystem };
