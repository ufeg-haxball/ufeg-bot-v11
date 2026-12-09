const { getJerseyNumber, canUseAvatar } = require('./jersey-numbers');
function createPlayerAvatarSystem({ getRoom, canCustomize = () => true } = {}) {
  const records = new Map();
  const originalNumbers = new Map();
  const customAvatars = new Map();
  const priorities = { jersey: -2, custom: -1, cooldown: 0, slide: 1, position: 2, goal: 3, card: 4 };
  const player = id => getRoom()?.getPlayer?.(id)
    ?? getRoom()?.players?.find(p => p.id === id);
  function render(id, record) {
    if (!player(id)) return;
    const top = [...record.layers].sort((a, b) => priorities[b[0]] - priorities[a[0]])[0];
    getRoom()?.setPlayerAvatar?.(id, top ? top[1] : record.base, true);
  }
  function set(id, layer, avatar) {
    const p = player(id);
    if (!p) return;
    let record = records.get(id);
    if (!record) {
      record = { base: p.headlessAvatar ?? p.avatar ?? null, layers: new Map() };
      records.set(id, record);
    }
    if (record.layers.get(layer) === avatar) return;
    record.layers.set(layer, avatar);
    render(id, record);
  }
  function clear(id, layer) {
    const record = records.get(id);
    if (!record || !record.layers.delete(layer)) return;
    render(id, record);
    if (!record.layers.size) records.delete(id);
  }
  function syncJerseys(assignments) {
    const assigned = new Set();
    const refresh = new Set();
    for (const assignment of assignments) {
      const number = getJerseyNumber(assignment.slotKey);
      if (!number) continue;
      assigned.add(assignment.playerId);
      originalNumbers.set(assignment.playerId, number);
    }
    for (const id of originalNumbers.keys()) if (!assigned.has(id)) originalNumbers.delete(id);
    for (const [id, avatar] of customAvatars) {
      if (!canCustomize(id) || !canUseAvatar(avatar, originalNumbers.get(id))) {
        customAvatars.delete(id);
        // Render after syncing the new jersey, so a role change never restores
        // the now-forbidden old number even briefly.
        records.get(id)?.layers.delete('custom');
        refresh.add(id);
      }
    }
    for (const assignment of assignments) {
      const number = originalNumbers.get(assignment.playerId);
      if (!number) continue;
      const unchanged = records.get(assignment.playerId)?.layers.get('jersey') === number;
      set(assignment.playerId, 'jersey', number);
      const record = records.get(assignment.playerId);
      if (unchanged && refresh.has(assignment.playerId) && record) render(assignment.playerId, record);
    }
    for (const [id, record] of records) {
      if (record.layers.has('jersey') && !assigned.has(id)) clear(id, 'jersey');
    }
    for (const id of refresh) {
      const record = records.get(id);
      if (record && !assigned.has(id)) {
        render(id, record);
        if (!record.layers.size) records.delete(id);
      }
    }
  }
  function setCustomAvatar(id, value) {
    if (!player(id) || !canCustomize(id) || !canUseAvatar(value, originalNumbers.get(id))) return false;
    if (value === null || value === '') {
      customAvatars.delete(id); clear(id, 'custom');
    } else {
      customAvatars.set(id, value); set(id, 'custom', value);
    }
    return true;
  }
  return { set, clear, syncJerseys, getOriginalNumber: id => originalNumbers.get(id) ?? null,
    getDefaultAvatar: id => customAvatars.get(id) ?? originalNumbers.get(id)
      ?? records.get(id)?.base ?? player(id)?.avatar ?? null,
    setCustomAvatar,
    replacePlayer(oldId, newId, slotKey) {
      const number = getJerseyNumber(slotKey);
      if (number) originalNumbers.set(newId, number);
      const value = customAvatars.get(oldId);
      if (value !== undefined) setCustomAvatar(newId, value);
    },
    forget(id) { records.delete(id); originalNumbers.delete(id); customAvatars.delete(id); } };
}

module.exports = { createPlayerAvatarSystem };
