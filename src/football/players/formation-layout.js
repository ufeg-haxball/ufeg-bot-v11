const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const defaultField = require('../../../config/rules/pitch.config').field;

// Formation maps face upwards: their x is the lane, their y is depth.
// Normalize the complete formation, including vacant slots, so substitutions
// and future formations keep the same pitch coordinates.
function getMatchPosition(assignment, slots = [], field = defaultField) {
  const direction = assignment.teamId === 2 ? -1 : 1;
  const valid = slots.filter(slot => Number.isFinite(slot.position?.x) && Number.isFinite(slot.position?.y));
  const position = assignment.position ?? valid.find(slot => slot.key === assignment.slotKey)?.position;
  const keeper = valid.find(slot => slot.role === 'goalkeeper');
  const center = keeper?.position.x ?? (valid.length
    ? valid.reduce((sum, slot) => sum + slot.position.x, 0) / valid.length : -175 * direction);
  const minY = valid.length ? Math.min(...valid.map(slot => slot.position.y)) : -120;
  const maxY = valid.length ? Math.max(...valid.map(slot => slot.position.y)) : 150;
  const halfWidth = Math.max(1, ...valid.map(slot => Math.abs(slot.position.x - center)), 90);
  const depth = Number.isFinite(position?.y) ? clamp((maxY - position.y) / Math.max(1, maxY - minY), 0, 1) : 0.5;
  const ownGoal = direction === 1 ? field.left : field.right;
  const midfield = (field.left + field.right) / 2;
  const lane = Number.isFinite(position?.x) ? clamp((position.x - center) / halfWidth, -1, 1) : 0;
  return {
    x: assignment.role === 'goalkeeper' ? ownGoal + direction * 30
      : ownGoal + direction * (90 + depth * (Math.abs(midfield - ownGoal) - 350)),
    y: assignment.role === 'goalkeeper' ? 0 : direction * lane * (field.bottom - field.top) * 0.34,
  };
}

// Kickoff spacing is independent of the role geometry used by the referee
// and free-kick placement. Resolve from the full formation, even if slots
// are vacant, so jersey/slot identity remains stable after substitutions.
function getKickoffPosition(assignment, slots = [], field = defaultField) {
  const position = slots.find(slot => slot.key === (assignment.slotKey ?? assignment.key))?.kickoffPosition;
  return Number.isFinite(position?.x) && Number.isFinite(position?.y)
    ? { x: position.x, y: position.y } : getMatchPosition(assignment, slots, field);
}

module.exports = { getMatchPosition, getKickoffPosition };
