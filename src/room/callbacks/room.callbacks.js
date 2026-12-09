function createRoomCallbacks(dispatch) {
  return {
    onRoomLink(link, customData) {
      return dispatch("roomLink", link, customData);
    },

    onStadiumChange(stadium, byId, customData) {
      return dispatch("stadiumChange", stadium, byId, customData);
    },

    onGamePauseChange(isPaused, byId, customData) {
      return dispatch("gamePauseChange", isPaused, byId, customData);
    },

    onPlayerSyncChange(playerId, isDesynchronized, customData) {
      return dispatch(
        "playerSyncChange",
        playerId,
        isDesynchronized,
        customData,
      );
    },
  };
}

module.exports = {
  createRoomCallbacks,
};
