const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();
const FootballRoomConfig = require("../../src/room/football-room.config");

const {
  TEAM,
  createCornerSystem,
  getCornerDiscId,
} = require("../../src/football/rules/corner.system");
const { loadMatchStadium } = require("../../src/room/maps/stadium-loader");

test("ayrilmis korner diski savunani 450 birim disarida tutarken kullanan takimi gecirir", () => {
  let system;
  const sandbox = API.Room.sandbox({
    onPlayerBallKick(playerId) {
      system?.handlePlayerBallKick(playerId);
    },
  }, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const stadium = loadMatchStadium(API.Utils);
  const areaId = getCornerDiscId(stadium);
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(7, "Red defender", "tr", null, "local", "red");
  sandbox.playerJoin(8, "Blue taker", "tr", null, "local", "blue");
  sandbox.setPlayerTeam(7, TEAM.RED, 0);
  sandbox.setPlayerTeam(8, TEAM.BLUE, 0);
  sandbox.startGame(0);

  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState.physicsState.discs[0],
    getDisc: (id) => sandbox.gameState.physicsState.discs[id],
    setDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 0, properties, 0),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
    sendAnnouncement() {},
  };
  system = createCornerSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    OperationType: API.OperationType,
    config: {
      exclusionArea: {
        redFlag: API.CollisionFlags.red,
        blueFlag: API.CollisionFlags.blue,
        defenderFlag: API.CollisionFlags.free19,
      },
    },
  });

  try {
    assert.notEqual(areaId, null);
    system.awardCorner({ side: "left", vertical: "top" });
    const area = room.getDisc(areaId);
    const ball = room.getBall();
    const red = room.getPlayerDisc(7);
    const blue = room.getPlayerDisc(8);
    assert.equal(area.radius, 450);
    assert.equal(area.color, -1);
    assert.equal(red.cGroup & API.CollisionFlags.free19, API.CollisionFlags.free19);
    assert.equal(blue.cGroup & API.CollisionFlags.free19, 0);
    assert.equal(ball.invMass, 1.7);
    assert.equal(ball.cMask, 63);

    sandbox.setDiscProperties(7, 1, {
      x: -1140,
      y: -875,
      xspeed: -5,
      yspeed: 0,
    }, 0);
    sandbox.setDiscProperties(8, 1, {
      x: -1140,
      y: -875,
      xspeed: -5,
      yspeed: 0,
    }, 0);
    for (let tick = 0; tick < 25; tick += 1) sandbox.runSteps(1);

    const redDistance = Math.hypot(red.pos.x + 1581, red.pos.y + 875);
    const blueDistance = Math.hypot(blue.pos.x + 1581, blue.pos.y + 875);
    assert.ok(redDistance >= 450 + red.radius - 0.1, `savunan mesafesi=${redDistance}`);
    assert.ok(blueDistance < 450 + blue.radius, `kullanan mesafesi=${blueDistance}`);

  } finally {
    sandbox.destroy();
  }
});

test("normal top fizigiyle native kick korneri baslatir", async () => {
  let kickEvents = 0;
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    enableOffside: false,
    enableFouls: false,
    enableThrowIns: false,
    enableFormationPositions: false,
    enableMatchData: false,
    handlers: { playerBallKick() {
      kickEvents += 1;
    } },
  });
  const callbacks = {};
  for (const name of [
    "GameTick", "PlayerBallKick", "GameStart", "GameStop", "GameEnd",
    "TeamGoal", "PositionsReset", "StadiumChange", "PlayerLeave",
    "PlayerTeamChange", "GamePauseChange", "CollisionDiscVsDisc",
  ]) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const stadium = loadMatchStadium(API.Utils);
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(8, "Blue taker", "tr", null, "local", "blue");
  sandbox.setPlayerTeam(8, TEAM.BLUE, 0);
  sandbox.startGame(0);
  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState.physicsState.discs[0],
    getDisc: (id) => sandbox.gameState.physicsState.discs[id],
    setDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 0, properties, 0),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
    sendAnnouncement() {},
  };
  config.room = room;
  config.currentMapType = "match";

  try {
    config.cornerSystem.awardCorner({ side: "left", vertical: "top" });
    const ball = room.getBall();
    assert.equal(ball.invMass, 1.7);
    assert.ok(Math.abs(room.stadium.playerPhysics.kickStrength - 4.7) < 1e-6);
    assert.equal(room.getPlayerDisc(8).invMass, 100000);
    assert.equal(ball.cMask, 63);
    sandbox.setDiscProperties(8, 1, {
      x: ball.pos.x,
      y: ball.pos.y + 25,
      xspeed: 0,
      yspeed: 0,
    }, 0);
    sandbox.runSteps(10);
    await Promise.resolve();
    assert.ok(Math.hypot(
      room.getPlayerDisc(8).pos.x - ball.pos.x,
      room.getPlayerDisc(8).pos.y - ball.pos.y,
    ) <= 26.8);
    const operation = { byId: 8, input: 17 };

    config.onOperationReceived(API.OperationType.SendInput, operation, 0, 0);
    assert.equal(ball.invMass, 1.7);
    assert.equal(ball.cMask, 63);
    sandbox.playerInput(operation.input, 8);
    sandbox.runSteps(1);
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(config.cornerSystem.state.restart, null);
    assert.equal(kickEvents, 1);
    assert.equal(ball.invMass, 1.7);
    assert.notEqual(room.getPlayerDisc(8).invMass, 100000);
    assert.ok(Math.abs(room.stadium.playerPhysics.kickStrength - 4.7) < 1e-6);
    assert.equal(ball.cMask, 63);
    assert.ok(Math.hypot(ball.speed.x, ball.speed.y) > 0);
  } finally {
    config.finalize();
    sandbox.destroy();
  }
});
