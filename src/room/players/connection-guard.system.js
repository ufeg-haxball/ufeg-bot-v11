const { getInitialLanguage, t } = require('../../i18n');

// Native `conn` identifies the connection's IP. Compare it before randomized
// test/account identities are used. This rule never creates a persistent ban.
function createConnectionGuardSystem({ getRoom, getIdentity = player => player,
  isInternalPlayer = () => false } = {}) {
  function handlePlayerJoin(player) {
    if (!player || isInternalPlayer(player)) return true;
    const incoming = getIdentity(player);
    if (!incoming?.auth || !incoming?.conn) return true;
    const room = getRoom();
    const players = room?.players ?? room?.getPlayerList?.() ?? [];
    const conflict = players.some(other => {
      if (other.id === player.id || isInternalPlayer(other)) return false;
      const identity = getIdentity(other);
      return Boolean(identity?.auth && identity.conn === incoming.conn && identity.auth !== incoming.auth);
    });
    if (!conflict) return true;
    room?.kickPlayer?.(player.id, t(getInitialLanguage(player), 'access.ipOccupied'), false);
    return false;
  }
  return { handlePlayerJoin };
}

module.exports = { createConnectionGuardSystem };
