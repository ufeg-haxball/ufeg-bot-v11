const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();

const FootballRoomConfig = require("../../src/room/football-room.config");
const offsideConfig = require("../../config/rules/offside.config");
const {
  configureOffsideLineStadium,
  getOffsideLineSlots,
} = require("../../src/football/rules/offside-line.system");
const {
  configureFreeKickStadium,
  getFreeKickDiscId,
} = require("../../src/football/rules/free-kick.system");

function createFixture() {
  const announcements = [];
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    enableMatchData: false,
    enableFormationPositions: false,
    offsideConfig: { reviewPauseMs: 0 },
  });
  config.currentMapType = "match";
  const callbacks = {};
  for (const name of [
    "GameTick",
    "PlayerBallKick",
    "GameStart",
    "GameStop",
    "GameEnd",
    "TeamGoal",
    "PositionsReset",
    "StadiumChange",
    "PlayerJoin",
    "PlayerLeave",
    "PlayerTeamChange",
    "CollisionDiscVsDisc",
  ]) {
    callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
  }

  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  config.room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: (id) => sandbox.gameState?.physicsState.discs[id],
    setPlayerDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 1, properties, 0)
    ),
    setDiscProperties: (id, properties) => (
      sandbox.setDiscProperties(id, 0, properties, 0)
    ),
    updateStadiumPlayerPhysics: (properties) => (
      sandbox.state.updateStadiumPlayerPhysics(properties)
    ),
    sendAnnouncement(message, playerId) {
      announcements.push({ message, playerId });
    },
  };

  const stadium = configureFreeKickStadium(
    configureOffsideLineStadium(API.Utils.parseStadium(JSON.stringify({
    name: "Offside integration",
    width: 800,
    height: 400,
    bg: { type: "none" },
    traits: {},
    spawnDistance: 100,
    ballPhysics: "disc0",
    playerPhysics: { radius: 15, kickStrength: 4.7 },
    vertexes: [],
    segments: [],
    goals: [],
    planes: [],
    discs: [
      { pos: [0, 0], radius: 7.8, cGroup: ["ball", "kick", "score"] },
      {
        pos: [0, -1000], radius: 0, invMass: 0, bCoef: 0,
        cMask: [], cGroup: [], color: "transparent", damping: 1,
      },
      {
        pos: [0, -1000], radius: 0, invMass: 0, bCoef: 0,
        cMask: [], cGroup: [], color: "transparent", damping: 1,
      },
    ],
    joints: [{ d0: 1, d1: 2, length: [0, 20], strength: 0, color: "000000" }],
    }))),
  );
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(7, "Blue passer", "tr", null, "local", "blue-passer");
  sandbox.playerJoin(8, "Blue receiver", "tr", null, "local", "blue-receiver");
  sandbox.playerJoin(9, "Red defender", "tr", null, "local", "red-defender");
  sandbox.setPlayerTeam(7, 2, 0);
  sandbox.setPlayerTeam(8, 2, 0);
  sandbox.setPlayerTeam(9, 1, 0);
  sandbox.startGame(0);

  async function step(count = 1) {
    for (let tick = 0; tick < count; tick += 1) {
      sandbox.runSteps(1);
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  return {
    announcements,
    config,
    sandbox,
    step,
    close() {
      config.finalize();
      sandbox.destroy();
    },
  };
}

for (const attackingTeam of [1, 2]) test(`native waiting substitute cannot move team ${attackingTeam}'s offside line`, async () => {
  const f = createFixture();
  const direction = attackingTeam === 1 ? 1 : -1;
  try {
    f.sandbox.setPlayerTeam(7, attackingTeam, 0);
    f.sandbox.setPlayerTeam(8, attackingTeam, 0);
    f.sandbox.setPlayerTeam(9, 3 - attackingTeam, 0);
    f.sandbox.playerJoin(10, 'Waiting defender', 'tr', null, 'local', 'waiting-auth');
    f.sandbox.setPlayerTeam(10, 3 - attackingTeam, 0);
    f.sandbox.gameState.state = 1;
    f.config.substitutionSystem.handleSelected({ playerId: 10, teamId: 3 - attackingTeam });
    f.config.substitutionSystem.syncPlayers();
    assert.equal(f.config.substitutionSystem.isWaiting(10), true);
    assert.equal(f.config.room.getPlayer(10).disc.pos.x, 700 * direction);
    for (const [id, x] of [[7, 0], [8, 400 * direction], [9, 200 * direction]]) {
      f.config.room.setPlayerDiscProperties(id, { x, y: 0, xspeed: 0, yspeed: 0 });
    }
    f.config.room.setDiscProperties(0, { x: 10, y: 0, xspeed: 0, yspeed: 0 });
    f.config.onPlayerBallKick(7);
    assert.equal(f.config.offsideSystem.state.pendingPass.snapshot.players.has(10), false);
    f.config.room.setDiscProperties(0, { x: 400 * direction, y: 0 });
    f.config.onCollisionDiscVsDisc(0, null, 8, 8);
    await f.step();
    assert.equal(f.config.offsideSystem.state.active, true);
    assert.equal(f.config.offsideSystem.state.event.defenderId, null);
  } finally { f.close(); }
});

test("native offside restart uses the receiver involvement position and matching exclusion area", async () => {
  const fixture = createFixture();
  const originalInvMass = fixture.config.room.getBall().invMass;
  fixture.sandbox.playerJoin(11, 'Red keeper', 'tr', null, 'local', 'keeper-auth');
  fixture.sandbox.setPlayerTeam(11, 1, 0);
  fixture.sandbox.setDiscProperties(11, 1, { x: -700, y: 0 }, 0);
  try {
    fixture.sandbox.setDiscProperties(7, 1, {
      x: 200, y: 0, xspeed: 0, yspeed: 0,
    }, 0);
    fixture.sandbox.setDiscProperties(8, 1, {
      x: -500, y: 80, xspeed: 0, yspeed: 0,
    }, 0);
    fixture.sandbox.setDiscProperties(9, 1, {
      x: -400, y: -20, xspeed: 0, yspeed: 0,
    }, 0);
    fixture.sandbox.setDiscProperties(0, 0, {
      x: 210, y: 0, xspeed: 0, yspeed: 0,
    }, 0);

    fixture.config.onPlayerBallKick(7);

    fixture.sandbox.setDiscProperties(7, 1, { x: 300, y: 50 }, 0);
    fixture.sandbox.setDiscProperties(8, 1, { x: -650, y: 160 }, 0);
    fixture.sandbox.setDiscProperties(9, 1, { x: -300, y: -100 }, 0);
    fixture.sandbox.setDiscProperties(0, 0, {
      x: -650, y: 160, xspeed: 5, yspeed: 2,
    }, 0);
    fixture.config.onCollisionDiscVsDisc(0, null, 8, 8);
    await fixture.step();

    assert.equal(fixture.config.offsideSystem.state.active, true);
    assert.equal(fixture.config.room.getBall().invMass, originalInvMass);
    assert.ok(Math.abs(
      fixture.config.room.stadium.playerPhysics.kickStrength - 4.7,
    ) < 1e-6);
    assert.notEqual(fixture.config.offsideSystem.state.event.areaDiscId, null);
    assert.deepEqual(
      [fixture.sandbox.state.getPlayer(7).disc.pos.x,
        fixture.sandbox.state.getPlayer(7).disc.pos.y],
      [200, 0],
    );
    const receiver = fixture.sandbox.state.getPlayer(8).disc;
    assert.equal(
      receiver.cGroup & API.CollisionFlags.free18,
      API.CollisionFlags.free18,
      `ofsayt oyuncusu engel katmanini almali: cGroup=${receiver.cGroup}`,
    );
    const offsideDistance = Math.hypot(receiver.pos.x + 650, receiver.pos.y - 160);
    assert.ok(
      offsideDistance >= offsideConfig.restartArea.radius + receiver.radius - 0.1,
      `ofsayt oyuncusu alan disinda olmali: pos=${JSON.stringify(receiver.pos)}, mesafe=${offsideDistance}`,
    );
    assert.deepEqual(
      [fixture.sandbox.gameState.physicsState.discs[0].pos.x,
        fixture.sandbox.gameState.physicsState.discs[0].pos.y],
      [-650, 160],
    );

    const slots = getOffsideLineSlots(fixture.config.room.stadium, offsideConfig.line);
    assert.ok(slots);
    assert.ok(slots.red.discIds.every((id) => (
      fixture.config.room.getDisc(id).pos.x === -400
    )));
    assert.ok(slots.blue.discIds.every((id) => (
      fixture.config.room.getDisc(id).pos.x === -500
    )));
    const areaId = getFreeKickDiscId(fixture.config.room.stadium);
    assert.notEqual(areaId, null);
    assert.equal(fixture.config.room.getDisc(areaId).radius, offsideConfig.restartArea.radius);
    assert.equal(
      fixture.sandbox.state.getPlayer(8).disc.cGroup & API.CollisionFlags.free18,
      API.CollisionFlags.free18,
    );
    assert.equal(
      fixture.sandbox.state.getPlayer(9).disc.cGroup & API.CollisionFlags.free18,
      0,
    );
    assert.ok(fixture.announcements.some(({ message }) => /OFSAYT|OFFSIDE/u.test(message)));

    fixture.sandbox.setDiscProperties(9, 1, {
      x: -625, y: 160, xspeed: 0, yspeed: 0,
    }, 0);
    fixture.config.onPlayerBallKick(9);
    assert.equal(fixture.config.offsideSystem.state.active, false);
    assert.equal(fixture.config.room.getBall().invMass, originalInvMass);
    assert.ok(Math.abs(
      fixture.config.room.stadium.playerPhysics.kickStrength - 4.7,
    ) < 1e-6);
  } finally {
    fixture.close();
  }
});
