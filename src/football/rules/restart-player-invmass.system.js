const LOCKED_PLAYER_INV_MASS = 100000;
const { rebindPlayerMap, replaceSetValue } = require('../../room/players/player-transfer');

function createRestartPlayerInvMassSystem({ getRoom, lockedInvMass = LOCKED_PLAYER_INV_MASS } = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");

  const owners = new Map();
  const players = new Map();

  function getDisc(playerId) {
    const room = getRoom();
    return room?.getPlayerDisc?.(playerId)
      ?? room?.getPlayer?.(playerId)?.disc
      ?? null;
  }

  function begin(owner, playerIds = []) {
    if (owner == null) return false;
    end(owner);

    const room = getRoom();
    const ids = new Set(playerIds.filter((id) => id != null));
    owners.set(owner, ids);
    for (const playerId of ids) {
      const disc = getDisc(playerId);
      if (!disc) continue;
      let record = players.get(playerId);
      if (!record) {
        const invMass = Number(disc.invMass);
        record = {
          invMass: Number.isFinite(invMass) ? invMass : 1,
          owners: new Set(),
          room,
          stadium: room?.stadium,
          disc,
        };
        players.set(playerId, record);
      }
      record.owners.add(owner);
      room?.setPlayerDiscProperties?.(playerId, { invMass: lockedInvMass });
    }
    return true;
  }

  function end(owner) {
    const ids = owners.get(owner);
    if (!ids) return false;
    owners.delete(owner);
    const room = getRoom();
    for (const playerId of ids) {
      const record = players.get(playerId);
      if (!record) continue;
      record.owners.delete(owner);
      if (record.owners.size > 0) continue;
      players.delete(playerId);
      if (room === record.room && room?.stadium === record.stadium
        && getDisc(playerId) === record.disc) {
        room.setPlayerDiscProperties?.(playerId, { invMass: record.invMass });
      }
    }
    return true;
  }

  function resetAll() {
    for (const owner of [...owners.keys()]) end(owner);
  }

  function forgetPlayer(playerId, restore = false) {
    const record = players.get(playerId);
    if (!record) return false;
    if (restore && getRoom() === record.room && getRoom()?.stadium === record.stadium
      && getDisc(playerId) === record.disc) {
      getRoom()?.setPlayerDiscProperties?.(playerId, { invMass: record.invMass });
    }
    players.delete(playerId);
    for (const owner of record.owners) owners.get(owner)?.delete(playerId);
    return true;
  }

  function syncPlayers() {
    if (!owners.size) return;
    const room = getRoom();
    const currentPlayers = room?.players ?? room?.getPlayerList?.() ?? [];
    for (const player of currentPlayers) {
      const teamId = typeof player.team === 'object' ? player.team?.id : player.team;
      const disc = getDisc(player.id);
      const record = players.get(player.id);
      if (record && (record.disc !== disc || record.stadium !== room?.stadium)) {
        forgetPlayer(player.id);
      }
      if (![1, 2].includes(teamId) || !disc) {
        forgetPlayer(player.id, true);
        continue;
      }
      if (players.has(player.id)) continue;
      players.set(player.id, {
        invMass: Number.isFinite(Number(disc.invMass)) ? Number(disc.invMass) : 1,
        room, stadium: room?.stadium, disc, owners: new Set(owners.keys()),
      });
      for (const ids of owners.values()) ids.add(player.id);
      room.setPlayerDiscProperties?.(player.id, { invMass: lockedInvMass });
    }
  }

  return { lockedInvMass, begin, end, resetAll, forgetPlayer, syncPlayers,
    replacePlayer(oldId, newId) {
      rebindPlayerMap(players, oldId, newId, getRoom()?.getPlayer?.(newId), getDisc(newId));
      for (const ids of owners.values()) replaceSetValue(ids, oldId, newId);
    },
  };
}

module.exports = { createRestartPlayerInvMassSystem };
