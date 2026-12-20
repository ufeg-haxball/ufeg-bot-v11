// Runtime names contain a room-generated [ID] prefix. Prefer the original
// account name; remove only this player's exact prefix when no session exists.
function getPlayerDisplayName(player, session) {
  if (typeof session?.name === 'string' && session.name) return session.name;
  const id = player?.id ?? player?.playerId;
  const name = String(player?.name ?? id ?? '');
  const prefix = `[${id}] `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

module.exports = { getPlayerDisplayName };
