const detailedSlots = new Set(['gk', 'dl', 'dr', 'dcl', 'dcr', 'dml', 'dmr', 'ml', 'mc', 'mr', 'st']);
function getPositionLabel(assignment) {
  return assignment?.formationId === '4-2-3-1' && detailedSlots.has(assignment.slotKey)
    ? assignment.slotKey : ['ml', 'mr'].includes(assignment?.slotKey) ? assignment.slotKey : assignment?.role;
}
const isPositionSlot = slot => detailedSlots.has(slot);
module.exports = { getPositionLabel, isPositionSlot };
