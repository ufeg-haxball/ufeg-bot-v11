const { redCardSpectatorSeconds } = require('../../../config/rules/little-match.config');

function createLittleMatchSuspensionSystem({ getRoom, getCurrentMapType,
  getIdentity = id => id, canReturn = () => true, seconds = redCardSpectatorSeconds,
  runAfterGameTick = callback => callback(), scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout } = {}) {
  const suspended = new Map();
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const teamId = player => typeof player?.team === 'object' ? player.team.id : player?.team;
  const active = () => getCurrentMapType() === 'little_match';
  const isSuspended = id => active() && suspended.has(getIdentity(id));

  function keepSpectator(id) {
    const room = getRoom(), key = getIdentity(id), record = suspended.get(key);
    if (!active() || !record) return;
    // Team changes replace native discs; defer them until the current frame's
    // collision/team events have been delivered to clients.
    runAfterGameTick(() => {
      if (getRoom() !== room || !active() || suspended.get(key) !== record
        || getIdentity(id) !== key) return;
      const player = players().find(p => p.id === id);
      if (player && teamId(player) !== 0) room?.setPlayerTeam?.(id, 0);
    });
  }

  function release(key, record) {
    if (suspended.get(key) !== record) return;
    suspended.delete(key);
    if (!active()) return;
    const player = players().find(p => getIdentity(p.id) === key && canReturn(p.id));
    if (!player) return;
    const count = team => players().filter(p => p !== player && teamId(p) === team).length;
    getRoom()?.setPlayerTeam?.(player.id, count(1) <= count(2) ? 1 : 2);
  }

  function start(id) {
    if (!active() || !players().some(p => p.id === id)) return false;
    const key = getIdentity(id);
    if (!suspended.has(key)) {
      const record = { timer: null };
      suspended.set(key, record);
      record.timer = scheduleTimeout(() => release(key, record), seconds * 1000);
      record.timer?.unref?.();
    }
    getRoom()?.fakeSendPlayerInput?.(0, id);
    keepSpectator(id);
    return true;
  }

  function resetAll() {
    for (const record of suspended.values()) cancelTimeout(record.timer);
    suspended.clear();
  }

  return { start, isSuspended, handlePlayerTeamChange: keepSpectator,
    handlePhaseChange(phase) { if (phase !== 'little_match') resetAll(); },
    resetAll, finalize: resetAll };
}

module.exports = { createLittleMatchSuspensionSystem };
