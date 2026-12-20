const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();

const FootballRoomConfig = require("../../src/room/football-room.config");
const {
  TEAM,
  createGoalKickSystem,
} = require("../../src/football/rules/goal-kick.system");
const { loadMatchStadium } = require("../../src/room/maps/stadium-loader");

function createRoom(sandbox) {
  return {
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
}

test("gercek fizikte kale alani rakibi tutar ve kullanan takimi gecirir", async () => {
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
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(1, "Red taker", "tr", null, "local", "red");
  sandbox.playerJoin(2, "Blue defender", "tr", null, "local", "blue");
  sandbox.setPlayerTeam(1, TEAM.RED, 0);
  sandbox.setPlayerTeam(2, TEAM.BLUE, 0);
  sandbox.startGame(0);
  const room = createRoom(sandbox);
  system = createGoalKickSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    OperationType: API.OperationType,
    config: {
      defenderBarrier: {
        redFlag: API.CollisionFlags.red,
        blueFlag: API.CollisionFlags.blue,
        redGoalDefenderFlag: API.CollisionFlags.c2,
        blueGoalDefenderFlag: API.CollisionFlags.c3,
      },
    },
  });

  try {
    const redSegments = room.stadium.segments.filter((segment) => (
      [0x100000, 0x200000, 0x300000].includes(segment.color)
    ));
    assert.equal(redSegments.length, 3);
    assert.ok(redSegments.every((segment) => (
      (segment.cMask & API.CollisionFlags.c2) !== 0
        && (segment.cGroup & (API.CollisionFlags.red | API.CollisionFlags.blue)) === 6
    )));
    // Inspect the stadium after native serialization into the sandbox, not
    // just the source object, to verify clients receive the same masks.
    const cornerVertices = room.stadium.vertices.filter(vertex =>
      Math.abs(vertex.pos.x) === 1120 && Math.abs(vertex.pos.y) === 550);
    assert.equal(cornerVertices.filter(vertex => vertex.cMask !== 0).length, 4);
    for (const vertex of cornerVertices.filter(vertex => vertex.cMask !== 0)) {
      assert.equal(vertex.cMask, vertex.pos.x < 0 ? API.CollisionFlags.c2 : API.CollisionFlags.c3);
      assert.equal(vertex.cGroup & 6, 6);
    }

    system.awardGoalKick({ side: "left", vertical: "top" });
    const ball = room.getBall();
    const red = room.getPlayerDisc(1);
    const blue = room.getPlayerDisc(2);
    const originalBlueGroup = blue.cGroup & ~API.CollisionFlags.c2;
    assert.equal(ball.invMass, 1.7);
    assert.equal(blue.cGroup & API.CollisionFlags.c2, API.CollisionFlags.c2);
    assert.equal(red.cGroup & API.CollisionFlags.c2, 0);

    sandbox.setDiscProperties(1, 1, { x: -1040, y: 0, xspeed: -5, yspeed: 0 }, 0);
    sandbox.setDiscProperties(2, 1, { x: -1040, y: 0, xspeed: -5, yspeed: 0 }, 0);
    for (let tick = 0; tick < 25; tick += 1) sandbox.runSteps(1);
    assert.ok(blue.pos.x >= -1120 + blue.radius - 0.2, `blue x=${blue.pos.x}`);
    assert.ok(red.pos.x < -1120 + red.radius, `red x=${red.pos.x}`);

    sandbox.setDiscProperties(1, 1, {
      x: ball.pos.x, y: ball.pos.y + 25, xspeed: 0, yspeed: 0,
    }, 0);
    sandbox.runSteps(5);
    system.handleOperationReceived(API.OperationType.SendInput, { byId: 1, input: 17 });
    assert.equal(ball.invMass, 1.7);
    sandbox.playerInput(17, 1);
    sandbox.runSteps(1);
    await Promise.resolve();
    assert.equal(system.state.restart, null);
    assert.equal(blue.cGroup, originalBlueGroup);
    assert.ok(Math.hypot(ball.speed.x, ball.speed.y) > 0);

    sandbox.setDiscProperties(2, 1, { x: -1040, y: 0, xspeed: -5, yspeed: 0 }, 0);
    for (let tick = 0; tick < 25; tick += 1) sandbox.runSteps(1);
    assert.ok(blue.pos.x < -1120 + blue.radius, `bitince blue gecebilmelidir: x=${blue.pos.x}`);
  } finally {
    sandbox.destroy();
  }
});

test("oda zinciri hucum dokunusunu kale vurusu, savunma dokunusunu korner yapar", () => {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    enableOffside: false,
    enableFouls: false,
    enableThrowIns: false,
    enableFormationPositions: false,
    enableMatchData: false,
  });
  const red = { id: 1, name: "Red", team: { id: TEAM.RED }, disc: { pos: { x: 0, y: -500 }, radius: 15, cGroup: 2 } };
  const blue = { id: 2, name: "Blue", team: { id: TEAM.BLUE }, disc: { pos: { x: 0, y: -500 }, radius: 15, cGroup: 4 } };
  const players = [red, blue];
  const ball = { pos: { x: 0, y: -500 }, speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 }, radius: 7.8, invMass: 1.7 };
  config.room = {
    players,
    gameState: { state: 1 },
    getPlayer: (id) => players.find((player) => player.id === id),
    getPlayerDisc: (id) => players.find((player) => player.id === id)?.disc,
    getBall: () => ball,
    getDisc: (id) => (id === 0 ? ball : null),
    setDiscProperties(id, properties) {
      if (id !== 0) return;
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) ball.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) ball.gravity.y = properties.ygravity;
      if (Number.isFinite(properties.invMass)) ball.invMass = properties.invMass;
    },
    setPlayerDiscProperties(id, properties) {
      const disc = players.find((player) => player.id === id)?.disc;
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isInteger(properties.cGroup)) disc.cGroup = properties.cGroup;
    },
    sendAnnouncement() {},
  };
  config.currentMapType = "match";

  config.onPlayerBallKick(blue.id);
  config.onGameTick();
  ball.pos = { x: -1610, y: -500 };
  config.onGameTick();
  assert.equal(config.goalKickSystem.isRestartActive(), true);
  assert.equal(config.cornerSystem.isRestartActive(), false);
  assert.deepEqual(ball.pos, { x: -1450, y: -200 });

  config.goalKickSystem.resetAll();
  ball.pos = { x: 0, y: 500 };
  config.onPlayerBallKick(red.id);
  config.onGameTick();
  ball.pos = { x: -1610, y: 500 };
  config.onGameTick();
  assert.equal(config.goalKickSystem.isRestartActive(), false);
  assert.equal(config.cornerSystem.isRestartActive(), true);
  assert.deepEqual(ball.pos, { x: -1581, y: 875 });
});

test("korner kullanicisi topu dogrudan auta atarsa kale vurusu verilir", () => {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    enableOffside: false,
    enableFouls: false,
    enableFormationPositions: false,
    enableMatchData: false,
  });
  const red = {
    id: 1,
    name: "Red",
    team: { id: TEAM.RED },
    disc: { pos: { x: 0, y: 0 }, radius: 15, cGroup: 2 },
  };
  const blue = {
    id: 2,
    name: "Blue",
    team: { id: TEAM.BLUE },
    disc: { pos: { x: -1581, y: -706 }, radius: 15, cGroup: 4 },
  };
  const players = [red, blue];
  const ball = {
    pos: { x: 0, y: 0 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 7.8,
    invMass: 1.7,
  };
  config.room = {
    players,
    gameState: { state: 1 },
    getPlayer: (id) => players.find((player) => player.id === id),
    getPlayerDisc: (id) => players.find((player) => player.id === id)?.disc,
    getBall: () => ball,
    getDisc: (id) => (id === 0 ? ball : null),
    setDiscProperties(id, properties) {
      if (id !== 0) return;
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) ball.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) ball.gravity.y = properties.ygravity;
      if (Number.isFinite(properties.invMass)) ball.invMass = properties.invMass;
    },
    setPlayerDiscProperties(id, properties) {
      const disc = players.find((player) => player.id === id)?.disc;
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isInteger(properties.cGroup)) disc.cGroup = properties.cGroup;
    },
    sendAnnouncement() {},
  };
  config.currentMapType = "match";

  config.cornerSystem.awardCorner({ side: "left", vertical: "top" });
  blue.disc.pos = { x: ball.pos.x, y: ball.pos.y + 20 };
  config.cornerSystem.handleOperationReceived(API.OperationType.SendInput, {
    byId: blue.id,
    input: 16,
  });
  config.onPlayerBallKick(blue.id);

  assert.equal(config.cornerSystem.isRestartActive(), false);
  assert.equal(config.goalKickSystem.state.lastTouch?.playerId, blue.id);
  assert.equal(config.goalKickSystem.state.lastTouch?.kind, "corner");

  ball.pos = { x: -1610, y: -875 };
  config.onGameTick();

  assert.equal(config.goalKickSystem.isRestartActive(), true);
  assert.equal(config.cornerSystem.isRestartActive(), false);
  assert.deepEqual(ball.pos, { x: -1450, y: -200 });

  config.goalKickSystem.resetAll();
  config.throwInSystem.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: -1600,
    reason: "test",
  });
  blue.disc.pos = { x: ball.pos.x, y: ball.pos.y + 20 };
  config.throwInSystem.handlePlayerBallKick(blue.id);
  ball.pos = { x: -1601, y: -899 };
  config.onGameTick();

  assert.equal(config.throwInSystem.isRestartActive(), false);
  assert.equal(config.goalKickSystem.isRestartActive(), true);
  assert.equal(config.goalKickSystem.state.restart?.reason, "throw_in_goal_line_exit");
  assert.deepEqual(ball.pos, { x: -1450, y: -200 });
});
