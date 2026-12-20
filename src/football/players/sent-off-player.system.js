const defaults = require('../../../config/rules/substitution.config');
const { t } = require('../../i18n');

// Independent of match/map resets: a red-card exit must finish even if the
// match ends, gets paused, or the player voluntarily leaves during the display.
function createSentOffPlayerSystem({ getRoom, getLanguage = () => 'en', OperationType = {},
  positions = defaults.positions, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  const locked = new Map();
  const player = id => getRoom()?.getPlayer?.(id) ?? getRoom()?.players?.find(p => p.id === id);
  function syncPlayer(id, record) {
    if (player(id) !== record.player) return;
    const disc = record.player.disc ?? getRoom()?.getPlayerDisc?.(id);
    if (!disc) return;
    if (disc.pos?.x !== record.position.x || disc.pos?.y !== record.position.y
      || disc.speed?.x || disc.speed?.y || disc.gravity?.x || disc.gravity?.y) {
      getRoom()?.setPlayerDiscProperties?.(id, { ...record.position,
        xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
    }
  }
  function forget(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    const record = locked.get(id);
    if (!record) return;
    cancelTimeout(record.timer);
    locked.delete(id);
  }
  function expel(id, record) {
    if (locked.get(id) !== record || record.expelled) return;
    cancelTimeout(record.timer);
    record.timer = null;
    record.expelled = true;
    if (player(id) === record.player) {
      getRoom()?.kickPlayer?.(id, t(getLanguage(id), 'redCard.banReason'), false);
    }
  }
  function start(id, teamId, seconds = 2, { display = true } = {}) {
    if (locked.has(id)) return true;
    const connected = player(id);
    if (!connected || !positions[teamId]) return false;
    const record = { player: connected, position: { ...positions[teamId] }, timer: null };
    locked.set(id, record);
    // Clear held keys too; filtering future inputs alone would leave them down.
    getRoom()?.fakeSendPlayerInput?.(0, id);
    // Match-end cards are committed/persisted before expelAll removes sessions.
    // They need neither a bench teleport nor a two-second avatar display.
    if (!display) return true;
    syncPlayer(id, record);
    record.timer = scheduleTimeout(() => expel(id, record), seconds * 1000);
    record.timer?.unref?.();
    return true;
  }
  return { start, forget, isLocked: id => locked.has(id),
    expelAll() { for (const [id, record] of [...locked]) expel(id, record); },
    syncPlayers() { for (const [id, record] of locked) syncPlayer(id, record); },
    handleOperationReceived(type, message) {
      if (OperationType.SendInput != null && type === OperationType.SendInput && locked.has(message?.byId)) {
        message.input = 0;
      }
      return true;
    },
    finalize() { for (const id of [...locked.keys()]) forget(id); } };
}

module.exports = { createSentOffPlayerSystem };
