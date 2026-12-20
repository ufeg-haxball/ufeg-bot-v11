function createPlayerCallbacks(dispatch) {
  return {
    onPlayerJoin(player, customData) {
      return dispatch("playerJoin", player, customData);
    },

    onPlayerLeave(player, reason, isBanned, byId, customData) {
      return dispatch(
        "playerLeave",
        player,
        reason,
        isBanned,
        byId,
        customData,
      );
    },

    onPlayerTeamChange(playerId, teamId, byId, customData) {
      return dispatch("playerTeamChange", playerId, teamId, byId, customData);
    },

    onPlayerAdminChange(playerId, isAdmin, byId, customData) {
      return dispatch(
        "playerAdminChange",
        playerId,
        isAdmin,
        byId,
        customData,
      );
    },

    onPlayerInputChange(playerId, input, customData) {
      return dispatch("playerInputChange", playerId, input, customData);
    },
  };
}

module.exports = {
  createPlayerCallbacks,
};
