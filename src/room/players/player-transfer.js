// Preserve Map order: draft order and shootout rotation must not change on reconnect.
function replaceMapKey(map, oldId, newId) {
  if (!map?.has(oldId)) return;
  const entries = [...map].map(([id, value]) => [id === oldId ? newId : id, value]);
  map.clear();
  for (const [id, value] of entries) map.set(id, value);
}

function replaceSetValue(set, oldId, newId) {
  if (set?.delete(oldId)) set.add(newId);
}

const playerFields = new Set(['playerId', 'passerId', 'receiverId', 'offenderId', 'victimId',
  'takerId', 'keeperId', 'throwerId', 'captainId', 'ownerId', 'goalkeeperId', 'controllerId']);
const playerLists = new Set(['playerIds', 'wallIds', 'wallPlayerIds', 'unavailableIds', 'blockedPlayerIds']);
const nativeFields = new Set(['room', 'stadium', 'disc', 'player', 'timer', 'ball']);

// Only explicitly player-typed fields are rewritten. Team IDs, disc IDs, tick
// counters and historical results must never be treated as player identifiers.
function replacePlayerReferences(value, oldId, newId, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) replacePlayerReferences(item, oldId, newId, seen);
    return;
  }
  for (const [field, child] of Object.entries(value)) {
    if (nativeFields.has(field)) continue;
    if (playerFields.has(field) && child === oldId) value[field] = newId;
    else if (playerLists.has(field) && child instanceof Set) replaceSetValue(child, oldId, newId);
    else if (playerLists.has(field) && Array.isArray(child)) value[field] = child.map(id => id === oldId ? newId : id);
    else if (field === 'players' && child instanceof Map) {
      replaceMapKey(child, oldId, newId);
      for (const [id, sample] of child) {
        if (sample?.id === oldId && id === newId) sample.id = newId;
        replacePlayerReferences(sample, oldId, newId, seen);
      }
    } else if (field === 'players' && Array.isArray(child)) {
      for (const sample of child) {
        if (sample?.id === oldId) sample.id = newId;
        replacePlayerReferences(sample, oldId, newId, seen);
      }
    } else replacePlayerReferences(child, oldId, newId, seen);
  }
}

function rebindPlayerMap(map, oldId, newId, player, disc) {
  replaceMapKey(map, oldId, newId);
  const record = map?.get(newId);
  if (!record || typeof record !== 'object') return;
  if (record.playerId === oldId) record.playerId = newId;
  if ('player' in record) record.player = player;
  if ('disc' in record) record.disc = disc;
}

module.exports = { replaceMapKey, replaceSetValue, replacePlayerReferences, rebindPlayerMap };
