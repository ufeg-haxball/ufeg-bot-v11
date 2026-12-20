function createMatchCallbacks(dispatch) {
  return {
    onGameStart(byId, customData) {
      return dispatch("gameStart", byId, customData);
    },

    onGameStop(byId, customData) {
      return dispatch("gameStop", byId, customData);
    },

    onGameEnd(winningTeamId, customData) {
      return dispatch("gameEnd", winningTeamId, customData);
    },

    onGameTick(customData) {
      return dispatch("gameTick", customData);
    },

    onKickOff(customData) {
      return dispatch("kickOff", customData);
    },

    onPositionsReset(customData) {
      return dispatch("positionsReset", customData);
    },

    onPlayerBallKick(playerId, customData) {
      return dispatch("playerBallKick", playerId, customData);
    },

    onTeamGoal(teamId, goalId, goal, ballDiscId, ballDisc, customData) {
      return dispatch(
        "teamGoal",
        teamId,
        goalId,
        goal,
        ballDiscId,
        ballDisc,
        customData,
      );
    },
  };
}

module.exports = {
  createMatchCallbacks,
};
