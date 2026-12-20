// A 2-3-1 shape on the existing 2080 x 1080 lobby pitch. Smaller sides keep
// balanced lanes; the full seven-player shape is available without a draft.
const slots = {
  st: { x: -200, y: 0 }, ml: { x: -440, y: -350 }, mc: { x: -440, y: 0 },
  mr: { x: -440, y: 350 }, dl: { x: -720, y: -190 }, dr: { x: -720, y: 190 },
  dc: { x: -720, y: 0 }, gk: { x: -1000, y: 0 },
};
const shapes = [[], ['st'], ['st', 'gk'], ['st', 'mc', 'gk'],
  ['st', 'dl', 'dr', 'gk'], ['st', 'ml', 'mr', 'dc', 'gk'],
  ['st', 'ml', 'mr', 'dl', 'dr', 'gk'], ['st', 'ml', 'mc', 'mr', 'dl', 'dr', 'gk']];

function getLittleMatchSlots(teamId, count) {
  const direction = teamId === 2 ? -1 : 1;
  return (shapes[Math.max(0, Math.min(7, count))] ?? []).map(key => ({
    key, role: key === 'gk' ? 'goalkeeper' : key === 'st' ? 'forward'
      : key.startsWith('d') ? 'defender' : 'midfielder',
    position: { x: slots[key].x * direction, y: slots[key].y === 0 ? 0 : slots[key].y * direction },
  }));
}
module.exports = { getLittleMatchSlots };
