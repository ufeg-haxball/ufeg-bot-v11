const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createSentOffPlayerSystem } = require('../../src/football/players/sent-off-player.system');

test('native physics: both sent-off players lose held inputs and stay on their own benches until exit', () => {
  const sandbox = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  for (const id of [1, 2]) {
    sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth-${id}`);
    sandbox.setPlayerTeam(id, id, 0);
  }
  sandbox.startGame(0);
  sandbox.gameState.state = 1;
  const room = { getPlayer: id => sandbox.state.getPlayer(id),
    fakeSendPlayerInput: (input, id) => sandbox.playerInput(input, id),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0) };
  const system = createSentOffPlayerSystem({ getRoom: () => room, OperationType: API.OperationType,
    scheduleTimeout: () => 1, cancelTimeout() {} });
  try {
    const masses = [1, 2].map(id => room.getPlayer(id).disc.invMass);
    for (const id of [1, 2]) {
      sandbox.playerInput(25, id);
      system.start(id, id);
      assert.equal(room.getPlayer(id).input, 0);
    }
    for (let i = 0; i < 120; i++) {
      for (const id of [1, 2]) {
        const message = { byId: id, input: 25 };
        system.handleOperationReceived(API.OperationType.SendInput, message);
        sandbox.playerInput(message.input, id);
      }
      system.syncPlayers();
      sandbox.runSteps(1);
    }
    for (const id of [1, 2]) {
      const disc = room.getPlayer(id).disc;
      assert.equal(disc.invMass, masses[id - 1]);
      assert.ok(Math.abs(disc.pos.x - (id === 1 ? -700 : 700)) < 0.001);
      assert.ok(Math.abs(disc.pos.y - 975) < 0.001);
    }
  } finally { system.finalize(); sandbox.destroy(); }
});
