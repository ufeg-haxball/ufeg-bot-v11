function createChatCallbacks(dispatch) {
  return {
    onPlayerChat(playerId, message, customData) {
      return dispatch("playerChat", playerId, message, customData);
    },

    onOperationReceived(
      type,
      message,
      globalFrameNo,
      clientFrameNo,
      customData,
    ) {
      const result = dispatch(
        "operationReceived",
        type,
        message,
        globalFrameNo,
        clientFrameNo,
        customData,
      );

      // node-haxball olayları yalnız açıkça false döndürülürse engellenir.
      return result !== false;
    },
  };
}

module.exports = {
  createChatCallbacks,
};
