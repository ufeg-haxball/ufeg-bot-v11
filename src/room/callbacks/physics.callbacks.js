function createPhysicsCallbacks(dispatch) {
  return {
    onCollisionDiscVsDisc(
      discId1,
      discPlayerId1,
      discId2,
      discPlayerId2,
      customData,
    ) {
      return dispatch(
        "collisionDiscVsDisc",
        discId1,
        discPlayerId1,
        discId2,
        discPlayerId2,
        customData,
      );
    },

    onCollisionDiscVsSegment(discId, discPlayerId, segmentId, customData) {
      return dispatch(
        "collisionDiscVsSegment",
        discId,
        discPlayerId,
        segmentId,
        customData,
      );
    },

    onCollisionDiscVsPlane(discId, discPlayerId, planeId, customData) {
      return dispatch(
        "collisionDiscVsPlane",
        discId,
        discPlayerId,
        planeId,
        customData,
      );
    },
  };
}

module.exports = {
  createPhysicsCallbacks,
};
