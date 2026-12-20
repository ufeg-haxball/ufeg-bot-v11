const ROLES = new Set(['goalkeeper', 'defender', 'midfielder', 'forward']);
const { isPositionSlot } = require('../players/position-label');
function getMostPlayedPosition(player) {
  let role = null, maximum = 0;
  for (const [candidate, ticks] of Object.entries(player?.extra?.positionTicks ?? {})) {
    if (ROLES.has(candidate) && Number.isSafeInteger(ticks) && ticks > maximum) {
      role = candidate; maximum = ticks;
    }
  }
  return role ?? String(player?.primaryPosition ?? '').toLowerCase();
}
function getMostPlayedSlot(player) {
  let slot = null, maximum = 0;
  for (const [candidate, ticks] of Object.entries(player?.extra?.slotTicks ?? {})) {
    if (isPositionSlot(candidate) && Number.isSafeInteger(ticks) && ticks > maximum) {
      slot = candidate; maximum = ticks;
    }
  }
  return slot ?? (isPositionSlot(player?.positionSlot) ? player.positionSlot : null);
}
module.exports = { getMostPlayedPosition, getMostPlayedSlot };
