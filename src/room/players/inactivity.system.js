const defaults = require('../../../config/room/inactivity.config');
const { t } = require('../../i18n');
const { getPlayerDisplayName } = require('./player-display-name');

function createInactivitySystem({ getRoom, getCurrentMapType, getSession = () => null,
  isSuspended = () => false, isPlayerExcluded = () => false, config = {} } = {}) {
  const settings = { ...defaults, ...config };
  const state = new Map();
  let paused = false;
  const team = p => typeof p?.team === 'object' ? p.team.id : p?.team;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const eligible = p => p && [1, 2].includes(team(p)) && getSession(p.id)?.login !== false
    && !isPlayerExcluded(p.id);
  const enabled = () => settings.enabled && getCurrentMapType() === 'match';
  function entry(player) {
    let record = state.get(player.id);
    if (!record || record.player !== player) {
      record = { player, ticks: 0, warned: false, kicked: false, input: Number(player.input) & 31 };
      state.set(player.id, record);
    }
    return record;
  }
  function reset(record) { record.ticks = 0; record.warned = false; }
  function handleInputChange(playerId, input) {
    if (!enabled()) return;
    const player = players().find(p => p.id === playerId);
    if (!eligible(player)) return;
    const record = entry(player), nextInput = Number(input) & 31;
    if (record.input !== nextInput) reset(record);
    record.input = nextInput;
  }
  function handleGameTick() {
    if (!enabled()) { state.clear(); return; }
    const roster = [...players()], connected = new Set(roster.filter(eligible).map(p => p.id));
    for (const id of state.keys()) if (!connected.has(id)) state.delete(id);
    const game = getRoom()?.gameState;
    if (!game || paused || game.pauseGameTickCounter > 0 || game.state !== 1 || isSuspended()) return;
    for (const player of roster) {
      // A kick may synchronously finish the match or pause for a replacement.
      if (paused || isSuspended() || getRoom()?.gameState !== game || game.pauseGameTickCounter > 0) break;
      if (!eligible(player) || !players().some(p => p.id === player.id)) continue;
      const record = entry(player);
      if (record.kicked) continue;
      const input = Number(player.input) & 31;
      // Input changes are the activity signal; physical movement is irrelevant.
      if (record.input !== input) reset(record);
      record.input = input;
      record.ticks++;
      const session = getSession(player.id), language = session?.language;
      if (record.ticks >= Math.ceil(settings.kickSeconds * settings.ticksPerSecond)) {
        record.kicked = true;
        getRoom()?.kickPlayer?.(player.id, t(language, 'inactivity.kick', { seconds: settings.kickSeconds }), false);
      } else if (!record.warned && record.ticks >= Math.ceil(settings.warningSeconds * settings.ticksPerSecond)) {
        record.warned = true;
        getRoom()?.sendAnnouncement?.(t(language, 'inactivity.warning', {
          name: getPlayerDisplayName(player, session), seconds: settings.kickSeconds - settings.warningSeconds,
        }), player.id, 0xd1ca9d, 'normal', 1);
      }
    }
  }
  return { state, settings, handleGameTick, handleInputChange,
    handleGamePauseChange(value) { paused = Boolean(value); },
    forget(id) { state.delete(id); },
    replacePlayer(oldId, newId) {
      const record = state.get(oldId), replacement = players().find(p => p.id === newId);
      state.delete(oldId); state.delete(newId);
      if (record && replacement) state.set(newId, { ...record, player: replacement,
        input: Number(replacement.input) & 31 });
    },
    resetAll() { state.clear(); paused = false; },
  };
}

module.exports = { createInactivitySystem };
