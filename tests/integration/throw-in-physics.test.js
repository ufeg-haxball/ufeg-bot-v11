const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();
const FootballRoomConfig = require("../../src/room/football-room.config");

const {
  TEAM,
  createThrowInSystem,
} = require("../../src/football/rules/throw-in.system");
const {
  loadMatchStadium,
} = require("../../src/room/maps/stadium-loader");

function createProductionThrowInFixture() {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    enableOffside: false,
    enableFouls: false,
    enableMatchData: false,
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
  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    setDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 0, properties, 0)
    ),
    setPlayerDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 1, properties, 0)
    ),
    sendAnnouncement() {},
  };
  config.room = room;
  config.currentMapType = "match";
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  sandbox.playerJoin(7, "Red thrower", "tr", null, "local", "red");
  sandbox.playerJoin(8, "Blue defender", "tr", null, "local", "blue");
  sandbox.setPlayerTeam(7, TEAM.RED, 0);
  sandbox.setPlayerTeam(8, TEAM.BLUE, 0);
  sandbox.startGame(0);

  async function step(count = 1) {
    for (let tick = 0; tick < count; tick += 1) {
      sandbox.runSteps(1);
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  return {
    config,
    room,
    sandbox,
    step,
    close() {
      config.finalize();
      sandbox.destroy();
    },
  };
}

test("gercek fizikte 000001 segmenti c0 grubundaki savunmaciyi tutar", () => {
  const sandbox = API.Room.sandbox({}, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  sandbox.playerJoin(7, "Red thrower", "tr", null, "local", "red");
  sandbox.playerJoin(8, "Blue defender", "tr", null, "local", "blue");
  sandbox.setPlayerTeam(7, TEAM.RED, 0);
  sandbox.setPlayerTeam(8, TEAM.BLUE, 0);
  sandbox.startGame(0);
  sandbox.setDiscProperties(8, 1, { x: 0, y: -700 }, 0);

  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState.physicsState.discs[0],
    setDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 0, properties, 0)
    ),
    setPlayerDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 1, properties, 0)
    ),
    sendAnnouncement() {},
  };
  const system = createThrowInSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
  });

  const topBarrier = sandbox.gameState.physicsState.segments
    .find((segment) => segment.color === 0x000001);
  const staticBarrierGroup = topBarrier.cGroup;
  const staticBarrierMask = topBarrier.cMask;
  const originalBlueGroup = sandbox.state.getPlayer(8).disc.cGroup;
  const originalBlueMask = sandbox.state.getPlayer(8).disc.cMask;

  assert.equal(staticBarrierGroup & API.CollisionFlags.red, API.CollisionFlags.red);
  assert.equal(staticBarrierGroup & API.CollisionFlags.blue, API.CollisionFlags.blue);
  assert.equal(staticBarrierMask & API.CollisionFlags.c0, API.CollisionFlags.c0);

  system.awardThrowIn({
    teamId: TEAM.RED,
    side: "top",
    x: 0,
    reason: "test",
  });

  const blueDisc = sandbox.state.getPlayer(8).disc;
  assert.equal(topBarrier.cGroup, staticBarrierGroup);
  assert.equal(topBarrier.cMask, staticBarrierMask);
  assert.equal(
    blueDisc.cGroup,
    originalBlueGroup | API.CollisionFlags.c0,
  );
  assert.equal(blueDisc.cMask, originalBlueMask);
  assert.equal(blueDisc.pos.y, -700 + blueDisc.radius);

  sandbox.setDiscProperties(8, 1, { yspeed: -5 }, 0);
  for (let tick = 0; tick < 10; tick += 1) sandbox.runSteps(1);
  assert.ok(
    blueDisc.pos.y >= -700 + blueDisc.radius - 0.001,
    `c0 alan savunmaci 000001 segmentini gecmemeli: y=${blueDisc.pos.y}`,
  );

  system.resetAll();

  assert.equal(topBarrier.cGroup, staticBarrierGroup);
  assert.equal(topBarrier.cMask, staticBarrierMask);
  assert.equal(blueDisc.cGroup, originalBlueGroup);
  assert.equal(blueDisc.cMask, originalBlueMask);
});

test("uretim callbackleriyle kicksiz suruklenen tac sahaya girince normale doner", async () => {
  const fixture = createProductionThrowInFixture();
  try {
    fixture.config.throwInSystem.awardThrowIn({
      teamId: TEAM.RED,
      side: "top",
      x: 0,
      reason: "test",
    });
    fixture.sandbox.setDiscProperties(7, 1, {
      x: 0,
      y: -960,
      xspeed: 0,
      yspeed: 2,
    }, 0);

    for (let tick = 0; tick < 90 && fixture.config.throwInSystem.state.restart; tick += 1) {
      fixture.sandbox.setDiscProperties(7, 1, { xspeed: 0, yspeed: 2 }, 0);
      await fixture.step();
    }

    assert.equal(fixture.config.throwInSystem.state.restart, null);
    assert.ok(fixture.room.getBall().pos.y >= -900);
  } finally {
    fixture.close();
  }
});
