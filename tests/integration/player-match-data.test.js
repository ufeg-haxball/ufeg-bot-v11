const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();
const FootballRoomConfig = require("../../src/room/football-room.config");

function createFixture() {
  let nativeKickEvents = 0;
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    slideConfig: {
      holdSeconds: 0.05,
      slideSeconds: 0.1,
      recoverySeconds: 0.2,
      trail: { enabled: false },
    },
    handlers: { playerBallKick() { nativeKickEvents += 1; } },
  });
  config.currentMapType = "match";
  const callbacks = {};
  for (const name of [
    "GameTick", "PlayerBallKick", "GameStart", "GameStop", "GameEnd", "TeamGoal",
    "PositionsReset", "StadiumChange", "PlayerJoin", "PlayerLeave", "PlayerTeamChange",
    "GamePauseChange", "CollisionDiscVsDisc",
  ]) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);

  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const input = (value) => {
    const operation = { byId: 7, input: value };
    if (config.onOperationReceived(API.OperationType.SendInput, operation, 0, 0)) {
      sandbox.playerInput(operation.input, 7);
    }
  };
  config.room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: (id) => sandbox.gameState?.physicsState.discs[id],
    fakeSendPlayerInput: (value) => input(value),
    setPlayerAvatar: (id, value, headless) => sandbox.setPlayerAvatar(headless, value, id),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
  };
  // Isolated open field: tests don't depend on user-authored map geometry.
  const stadium = API.Utils.parseStadium(JSON.stringify({
    name: "Match data test",
    width: 800,
    height: 400,
    bg: { type: "none" },
    traits: {},
    spawnDistance: 100,
    ballPhysics: "disc0",
    playerPhysics: { radius: 15, kickStrength: 4.7 },
    vertexes: [], segments: [], goals: [], planes: [], joints: [],
    discs: [
      { pos: [0, 0], radius: 7, cGroup: ["ball", "kick", "score"] },
      { pos: [200, 0], radius: 7, cGroup: ["kick"] },
    ],
  }));
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(7, "Match player", "tr", null, "local", "match-test");
  sandbox.setPlayerTeam(7, 1, 0);
  sandbox.startGame(0);

  async function step(count = 1) {
    for (let tick = 0; tick < count; tick += 1) {
      sandbox.runSteps(1);
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  return {
    config, sandbox, input, step,
    kickEvents: () => nativeKickEvents,
    close() { config.finalize(); sandbox.destroy(); },
  };
}

test("native ball kicks count once and kicking a different disc does not count as a ball kick", async () => {
  const fixture = createFixture();
  try {
    fixture.sandbox.setDiscProperties(7, 1, { x: -25, y: 0, xspeed: 0, yspeed: 0 }, 0);
    fixture.input(24);
    await fixture.step(2);
    assert.equal(fixture.kickEvents(), 1);
    assert.equal(fixture.config.matchData.get(7).stats.kicks, 1);
    assert.equal(fixture.config.matchData.getState().ball.lastKick.playerId, 7);

    fixture.input(0);
    await fixture.step();
    fixture.sandbox.setDiscProperties(0, 0, { x: -300, y: 0, xspeed: 0, yspeed: 0 }, 0);
    fixture.sandbox.setDiscProperties(7, 1, { x: 175, y: 0, xspeed: 0, yspeed: 0 }, 0);
    fixture.input(24);
    await fixture.step(2);
    assert.equal(fixture.kickEvents(), 2, "the other disc must really trigger native BallKick");
    assert.equal(fixture.config.matchData.get(7).stats.kicks, 1);
  } finally {
    fixture.close();
  }
});

test("only committed native slides increase match counters; cancelled holds do not", async () => {
  const fixture = createFixture();
  try {
    fixture.sandbox.setDiscProperties(0, 0, { x: 300, y: 150, xspeed: 0, yspeed: 0 }, 0);
    fixture.sandbox.setDiscProperties(7, 1, { x: -300, y: -150, xspeed: 0, yspeed: 0 }, 0);
    fixture.input(8);
    await fixture.step(5);
    fixture.input(24);
    await fixture.step(2);
    assert.equal(fixture.config.matchData.get(7).stats.slides, 0);
    fixture.input(8);
    await fixture.step();
    fixture.input(24);
    await fixture.step(3);
    assert.equal(fixture.config.slideSystem.getState().players.get(7).phase, "sliding");
    assert.equal(fixture.config.matchData.get(7).stats.slides, 1);
    await fixture.step(5);
    assert.equal(fixture.config.matchData.get(7).stats.slides, 1);
  } finally {
    fixture.close();
  }
});
