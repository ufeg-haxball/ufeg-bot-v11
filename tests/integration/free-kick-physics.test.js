const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();
const FootballRoomConfig = require("../../src/room/football-room.config");
const curveConfig = require("../../config/rules/ball-curve.config");

const {
  TEAM,
  createFreeKickSystem,
  getFreeKickDiscId,
} = require("../../src/football/rules/free-kick.system");
const { loadMatchStadium } = require("../../src/room/maps/stadium-loader");

test("serbest vurus diski ve baraj gercek fizikte ayrilir, kilitlenir ve geri acilir", () => {
  const sandbox = API.Room.sandbox({}, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const stadium = loadMatchStadium(API.Utils);
  const areaId = getFreeKickDiscId(stadium);
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(1, "Red victim", "tr", null, "local", "r1");
  sandbox.playerJoin(2, "Red teammate", "tr", null, "local", "r2");
  for (const id of [3, 4, 5, 6]) {
    sandbox.playerJoin(id, `Blue ${id}`, "tr", null, "local", `b${id}`);
  }
  sandbox.setPlayerTeam(1, TEAM.RED, 0);
  sandbox.setPlayerTeam(2, TEAM.RED, 0);
  for (const id of [3, 4, 5, 6]) sandbox.setPlayerTeam(id, TEAM.BLUE, 0);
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
    fakeSendPlayerInput: (input, id) => sandbox.playerInput(input, id),
    sendAnnouncement() {},
  };
  const system = createFreeKickSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    OperationType: API.OperationType,
    config: {
      exclusionArea: {
        redFlag: API.CollisionFlags.red,
        blueFlag: API.CollisionFlags.blue,
        blockedFlag: API.CollisionFlags.free18,
      },
    },
  });

  try {
    assert.notEqual(areaId, null);
    sandbox.setDiscProperties(1, 1, { x: 1020, y: 0 }, 0);
    sandbox.setDiscProperties(2, 1, { x: 500, y: 0 }, 0);
    [3, 4, 5, 6].forEach((id, index) => {
      sandbox.setDiscProperties(id, 1, { x: 1120, y: -60 + index * 40 }, 0);
    });
    const teammateOriginalGroup = room.getPlayerDisc(2).cGroup;
    const wallOriginalInvMass = new Map(
      [3, 4, 5, 6].map((id) => [id, room.getPlayerDisc(id).invMass]),
    );
    const event = system.handleFoul({
      id: 1,
      victimId: 1,
      victimName: "Red victim",
      victimTeamId: TEAM.RED,
      offenderId: 3,
      offenderTeamId: TEAM.BLUE,
      position: { x: 1020, y: 0 },
    });

    assert.equal(event.wallCount, 4);
    assert.equal(room.getDisc(areaId).radius, 275);
    assert.equal(room.getBall().invMass, 1.7);
    assert.equal(room.getPlayerDisc(1).cGroup & API.CollisionFlags.free18, 0);
    assert.equal(
      room.getPlayerDisc(2).cGroup & API.CollisionFlags.free18,
      API.CollisionFlags.free18,
    );
    for (const id of event.wallPlayerIds) {
      assert.equal(room.getPlayerDisc(id).invMass, Math.fround(0.00000001));
      assert.equal(room.getPlayerDisc(id).pos.x, event.wallCenter.x);
    }

    const wallId = event.wallPlayerIds[0];
    const origin = { ...room.getPlayerDisc(wallId).pos };
    for (const bits of [1, 2, 4, 8, 16, 31]) {
      const operation = { byId: wallId, input: bits };
      system.handleOperationReceived(API.OperationType.SendInput, operation);
      assert.equal(operation.input, bits & 16);
      sandbox.playerInput(operation.input, wallId);
    }
    sandbox.setDiscProperties(2, 1, { x: origin.x - 35, y: origin.y, xspeed: 8, yspeed: 0 }, 0);
    for (let tick = 0; tick < 60; tick++) {
      sandbox.runSteps(1); system.handleGameTick();
      assert.ok(Math.hypot(room.getPlayerDisc(wallId).pos.x - origin.x,
        room.getPlayerDisc(wallId).pos.y - origin.y) < 0.01, 'opponents cannot meaningfully push the wall');
    }
    system.resetAll();
    assert.equal(room.getDisc(areaId).radius, 0);
    assert.equal(room.getBall().invMass, 1.7);
    assert.equal(room.getPlayerDisc(2).cGroup, teammateOriginalGroup);
    for (const id of event.wallPlayerIds) {
      assert.equal(room.getPlayerDisc(id).invMass, wallOriginalInvMass.get(id));
    }
  } finally {
    sandbox.destroy();
  }
});

test("duran top kullanan oyuncunun invMass degeri vurus sonrasinda geri yuklenir", async () => {
  let kickState = null;
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableSlide: false,
    enableOffside: false,
    enableFouls: false,
    enableThrowIns: false,
    enableFormationPositions: false,
    enableMatchData: false,
    handlers: {
      playerBallKick() {
        kickState = config.ballCurveSystem.getState();
      },
    },
  });
  const callbacks = {};
  for (const name of [
    "GameTick", "PlayerBallKick", "GameStart", "GameStop", "GameEnd",
    "TeamGoal", "PositionsReset", "StadiumChange", "PlayerLeave",
    "PlayerTeamChange", "GamePauseChange", "CollisionDiscVsDisc",
    "CollisionDiscVsSegment", "CollisionDiscVsPlane",
  ]) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);

  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  sandbox.playerJoin(7, "Curve taker", "tr", null, "local", "curve");
  sandbox.setPlayerTeam(7, TEAM.RED, 0);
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
    updateStadiumPlayerPhysics: (properties) => (
      sandbox.state.updateStadiumPlayerPhysics(properties)
    ),
    sendAnnouncement() {},
  };
  config.room = room;
  config.currentMapType = "match";

  async function step(count = 1) {
    for (let index = 0; index < count; index += 1) {
      sandbox.runSteps(1);
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  try {
    const event = config.freeKickSystem.handleFoul({
      id: 10,
      victimId: 7,
      victimName: "Curve taker",
      victimTeamId: TEAM.RED,
      offenderId: 8,
      offenderTeamId: TEAM.BLUE,
      position: { x: 0, y: 0 },
    });
    assert.equal(event.type, "free_kick_awarded");
    assert.equal(room.getBall().invMass, 1.7);
    assert.ok(Math.abs(room.stadium.playerPhysics.kickStrength - 4.7) < 1e-6);
    assert.equal(room.getPlayerDisc(7).invMass, 100000);

    const contactTicks = Math.round(
      curveConfig.contact.minSeconds * curveConfig.ticksPerSecond,
    ) + 18;
    for (let tick = 0; tick < contactTicks; tick += 1) {
      const turnStart = contactTicks - 16;
      const progress = Math.max(0, (tick - turnStart) / 15);
      const angle = Math.PI + progress;
      sandbox.setDiscProperties(0, 0, { x: 0, y: 0, xspeed: 0, yspeed: 0 }, 0);
      sandbox.setDiscProperties(7, 1, {
        x: Math.cos(angle) * 25,
        y: Math.sin(angle) * 25,
        xspeed: -Math.sin(angle) * 0.5,
        yspeed: Math.cos(angle) * 0.5,
      }, 0);
      await step();
    }

    const operation = { byId: 7, input: 24 };
    config.onOperationReceived(API.OperationType.SendInput, operation, 0, 0);
    sandbox.playerInput(operation.input, 7);
    await step();

    assert.equal(config.freeKickSystem.state.restart, null);
    assert.equal(room.getBall().invMass, 1.7);
    assert.notEqual(room.getPlayerDisc(7).invMass, 100000);
    assert.ok(Math.abs(room.stadium.playerPhysics.kickStrength - 4.7) < 1e-6);
    assert.ok(Math.hypot(room.getBall().speed.x, room.getBall().speed.y) > 0);
    assert.ok(kickState?.activeSpin,
      "duran top native hizla ciktiktan sonra falso sistemi devreye girmeli");
  } finally {
    config.finalize();
    sandbox.destroy();
  }
});
