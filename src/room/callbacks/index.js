const { createChatCallbacks } = require("./chat.callbacks");
const { createDispatcher } = require("./dispatcher");
const { createMatchCallbacks } = require("./match.callbacks");
const { createPhysicsCallbacks } = require("./physics.callbacks");
const { createPlayerCallbacks } = require("./player.callbacks");
const {
  createRoomCallbacks: createRoomLifecycleCallbacks,
} = require("./room.callbacks");

function createRoomCallbacks(handlers, context) {
  const dispatch = createDispatcher(handlers, context);

  return {
    ...createPlayerCallbacks(dispatch),
    ...createChatCallbacks(dispatch),
    ...createMatchCallbacks(dispatch),
    ...createPhysicsCallbacks(dispatch),
    ...createRoomLifecycleCallbacks(dispatch),
  };
}

module.exports = {
  createRoomCallbacks,
};
