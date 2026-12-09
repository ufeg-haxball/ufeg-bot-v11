const TEAM = Object.freeze({
  SPECTATORS: 0,
  RED: 1,
  BLUE: 2,
});

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  if (typeof room?.getPlayerList === "function") return room.getPlayerList();
  return [];
}

function createWarmupTeamSystem({ getRoom, getCurrentMapType, sessions } = {}) {
  if (typeof getRoom !== "function") throw new TypeError("getRoom gereklidir.");
  if (typeof getCurrentMapType !== "function") {
    throw new TypeError("getCurrentMapType gereklidir.");
  }
  if (!sessions || typeof sessions.get !== "function") {
    throw new TypeError("Oyuncu session deposu gereklidir.");
  }

  function isEligible(player) {
    const session = sessions.get(player?.id);
    return Boolean(session?.login && !session.afk);
  }

  function assignPlayer(player) {
    if (getCurrentMapType() !== "warmup" || !player || !isEligible(player)) {
      return false;
    }

    const room = getRoom();
    let redCount = 0;
    let blueCount = 0;

    for (const candidate of getPlayers(room)) {
      if (candidate.id === player.id || !isEligible(candidate)) continue;

      const teamId = getTeamId(candidate);
      if (teamId === TEAM.RED) redCount += 1;
      if (teamId === TEAM.BLUE) blueCount += 1;
    }

    const targetTeam = redCount <= blueCount ? TEAM.RED : TEAM.BLUE;
    if (getTeamId(player) !== targetTeam) {
      room?.setPlayerTeam?.(player.id, targetTeam);
    }

    return targetTeam;
  }

  function balancePlayers() {
    if (getCurrentMapType() !== "warmup") return false;

    const room = getRoom();
    const players = getPlayers(room)
      .filter(isEligible)
      .sort((first, second) => first.id - second.id);

    players.forEach((player, index) => {
      const targetTeam = index % 2 === 0 ? TEAM.RED : TEAM.BLUE;
      if (getTeamId(player) !== targetTeam) {
        room?.setPlayerTeam?.(player.id, targetTeam);
      }
    });

    return true;
  }

  return {
    assignPlayer,
    balancePlayers,
  };
}

module.exports = {
  TEAM,
  createWarmupTeamSystem,
};
