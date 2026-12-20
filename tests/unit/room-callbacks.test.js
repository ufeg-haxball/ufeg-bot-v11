const assert = require("node:assert/strict");
const test = require("node:test");

const FootballRoomConfig = require("../../src/room/football-room.config");
const {
  loadFormationStadium,
  loadLittleMatchStadium,
  loadMatchStadium,
  loadWarmupStadium,
} = require("../../src/room/maps/stadium-loader");
const {
  configureFreeKickStadium,
} = require("../../src/football/rules/free-kick.system");
const { ADMIN_AUTHS } = require("../../config/room/admins.config");

function RoomConfig(metadata) {
  this.metadata = metadata;
}

const API = {
  AllowFlags: {
    CreateRoom: 1,
    JoinRoom: 2,
  },
  OperationType: {
    SendChat: 1,
    SendInput: 2,
  },
  Utils: {
    parseStadium(stadiumText) {
      return { stadiumText };
    },
  },
  RoomConfig,
};

test("oda baslarken isinma haritasini acar", () => {
  let currentStadium;
  const operations = [];
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false });
  config.room = {
    setCurrentStadium(stadium) {
      currentStadium = stadium;
      operations.push("setCurrentStadium");
    },
    startGame() {
      operations.push("startGame");
    },
  };

  config.initialize();

  assert.match(currentStadium.stadiumText, /ISINMA/);
  assert.equal(config.currentMapType, "warmup");
  assert.deepEqual(operations, ["setCurrentStadium", "startGame"]);
});

test("isinma haritasi gercek node-haxball parseriyla acilabilir", () => {
  const nodeHaxballAPI = require("node-haxball")();
  const stadium = loadWarmupStadium(nodeHaxballAPI.Utils);

  assert.ok(stadium);
});

test("kucuk mac, dizilis ve ana mac haritalari gercek parserla acilabilir", () => {
  const nodeHaxballAPI = require("node-haxball")();

  assert.ok(loadLittleMatchStadium(nodeHaxballAPI.Utils));
  assert.ok(loadFormationStadium(nodeHaxballAPI.Utils));
  assert.ok(loadMatchStadium(nodeHaxballAPI.Utils));
});

test("yalnız gerekli node-haxball callbacklerini tanımlar", () => {
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false });

  assert.equal(typeof config.onPlayerJoin, "function");
  assert.equal(typeof config.onPlayerInputChange, "function");
  assert.equal(typeof config.onGameTick, "function");
  assert.equal(typeof config.onCollisionDiscVsDisc, "function");
  assert.equal(typeof config.onOperationReceived, "function");
  assert.equal(config.metadata.allowFlags, 3);
  assert.equal(typeof config.ruleControlSystem.setEnabled, "function");
  assert.equal(typeof config.throwInSystem.handleGameTick, "function");
  assert.equal(typeof config.cornerSystem.handleGameTick, "function");
  assert.equal(typeof config.goalKickSystem.handleGameTick, "function");
  assert.equal(typeof config.freeKickSystem.handleGameTick, "function");
  assert.equal(
    config.ruleControlSystem.getState().features.throwIn.available,
    true,
  );
  assert.equal(
    config.ruleControlSystem.getState().features.corner.available,
    true,
  );
  assert.equal(
    config.ruleControlSystem.getState().features.goalKick.available,
    true,
  );
  assert.equal(
    config.ruleControlSystem.getState().features.freeKick.available,
    true,
  );
});

test("slides are disabled with the bot off and enabled in both little and main matches", () => {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableOffside: false,
    enableFouls: false,
  });
  const player = {
    id: 7,
    team: { id: 1 },
    input: 0,
    isKicking: false,
    disc: {
      pos: { x: 0, y: 0 },
      speed: { x: 0, y: 0 },
      gravity: { x: 0, y: 0 },
      radius: 15,
      damping: 0.96,
    },
  };
  config.room = {
    players: [player],
    gameState: { state: 1 },
    stadium: { playerPhysics: { damping: 0.96 } },
    getPlayer: (id) => id === player.id ? player : null,
    getPlayerDisc: (id) => id === player.id ? player.disc : null,
  };
  config.currentMapType = "little_match";

  config.ruleControlSystem.setEnabled(false);
  config.onGameTick();
  assert.equal(config.slideSystem.getState().players.size, 0);

  config.ruleControlSystem.setEnabled(true);
  config.onGameTick();
  assert.equal(config.slideSystem.getState().players.size, 1);

  config.currentMapType = "match";
  config.onGameTick();
  assert.equal(config.slideSystem.getState().players.size, 1);
  config.finalize();
});

test("kayma faulu oda zincirinde serbest vurusu otomatik baslatir", async () => {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableMatchData: false,
    enableBallCurve: false,
    enableSlide: false,
    enableOffside: false,
    enableThrowIns: false,
    enableCorners: false,
    enableGoalKicks: false,
    enableFormationPositions: false,
  });
  const makePlayer = (id, teamId, x, y = 0) => ({
    id,
    name: `P${id}`,
    team: { id: teamId },
    input: 0,
    disc: {
      pos: { x, y }, speed: { x: 0, y: 0 }, radius: 15,
      invMass: 0.5, cGroup: teamId === 1 ? 2 : 4,
    },
  });
  const players = [
    makePlayer(1, 1, 860),
    makePlayer(2, 1, 500),
    makePlayer(3, 2, 900),
    makePlayer(4, 2, 1100, -30),
    makePlayer(5, 2, 1100, 30),
    makePlayer(6, 2, 1120, 60),
  ];
  const ball = {
    pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 },
    radius: 7.8, invMass: 1.5,
  };
  const stadium = configureFreeKickStadium({
    discs: [{
      pos: { x: 0, y: -1900 }, speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 },
      radius: 0, invMass: 0, cMask: 0, cGroup: 0, color: -1,
    }],
  });
  config.room = {
    players,
    stadium,
    gameState: { state: 1 },
    getPlayer: (id) => players.find((player) => player.id === id) ?? null,
    getPlayerDisc(id) { return this.getPlayer(id)?.disc ?? null; },
    getBall: () => ball,
    getDisc: (id) => id === 0 ? ball : stadium.discs[id],
    setDiscProperties(id, properties) {
      const disc = id === 0 ? ball : stadium.discs[id];
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.invMass)) disc.invMass = properties.invMass;
      if (Number.isFinite(properties.radius)) disc.radius = properties.radius;
      if (Number.isFinite(properties.cMask)) disc.cMask = properties.cMask;
      if (Number.isFinite(properties.cGroup)) disc.cGroup = properties.cGroup;
      if (Number.isFinite(properties.color)) disc.color = properties.color;
    },
    setPlayerDiscProperties(id, properties) {
      const disc = this.getPlayerDisc(id);
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.invMass)) disc.invMass = properties.invMass;
      if (Number.isFinite(properties.cGroup)) disc.cGroup = properties.cGroup;
    },
    sendAnnouncement() {},
  };
  config.currentMapType = "match";

  ball.pos.x = 860;
  players[2].disc.speed.x = -3;
  config.foulSystem.handleSlideStart(3);
  config.foulSystem.handleSlidePlayerCollision({
    slidingPlayerId: 3,
    otherPlayerId: 1,
  });

  // This fixture has no native scheduler. Finish the contact batch first.
  assert.equal(config.freeKickSystem.isRestartActive(), false);
  await Promise.resolve();
  assert.equal(config.freeKickSystem.isRestartActive(), true);
  assert.deepEqual(ball.pos, { x: 880, y: 0 });
  assert.equal(ball.invMass, 1.5);
  assert.equal(config.freeKickSystem.state.restart.wallPlayerIds.length, 4);
  config.finalize();
});

test("tacta falso kapanir fakat kornerde temas ve guc bari calisir", () => {
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableMatchData: false,
    enableOffside: false,
    enableFouls: false,
    enableSlide: false,
    enableFormationPositions: false,
  });
  const ball = {
    pos: { x: 0, y: -938 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 7.8,
    invMass: 1.5,
    cMask: 63,
    damping: 0.99,
    color: 0xffffff,
  };
  const player = {
    id: 7,
    name: "Thrower",
    team: { id: 2 },
    input: 17,
    disc: {
      pos: { x: 0, y: -772 },
      speed: { x: 1, y: 0 },
      gravity: { x: 0, y: 0 },
      radius: 15,
    },
  };
  config.room = {
    players: [player],
    gameState: { state: 1 },
    getPlayer: (id) => id === player.id ? player : null,
    getPlayerDisc: (id) => id === player.id ? player.disc : null,
    getBall: () => ball,
    setDiscProperties(id, properties) {
      assert.equal(id, 0);
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) ball.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) ball.gravity.y = properties.ygravity;
      if (Number.isFinite(properties.color)) ball.color = properties.color;
      if (Number.isFinite(properties.invMass)) ball.invMass = properties.invMass;
      if (Number.isFinite(properties.cMask)) ball.cMask = properties.cMask;
      if (Number.isFinite(properties.damping)) ball.damping = properties.damping;
    },
    sendAnnouncement() {},
  };
  config.currentMapType = "match";
  config.throwInSystem.awardThrowIn({
    teamId: 2,
    side: "top",
    x: 0,
    reason: "test",
  });

  for (let tick = 0; tick < 120; tick += 1) config.onGameTick();
  config.onPlayerBallKick(player.id);

  assert.equal(config.throwInSystem.isRestartActive(), true);
  assert.equal(config.ballCurveSystem.getState().players.size, 0);
  assert.equal(config.ballCurveSystem.getState().activeSpin, null);

  config.throwInSystem.resetAll();
  config.cornerSystem.awardCorner({ side: "left", vertical: "top" });
  assert.equal(ball.invMass, 1.5);
  assert.equal(ball.cMask, 63);
  player.disc.pos.x = ball.pos.x;
  player.disc.pos.y = ball.pos.y + 20;
  player.disc.speed.x = 1;
  player.disc.speed.y = 0;
  for (let tick = 0; tick < 60; tick += 1) config.onGameTick();

  assert.equal(config.cornerSystem.isRestartActive(), true);
  assert.ok(config.ballCurveSystem.getState().players.get(player.id).contactTicks > 0);

  let invMassSeenByCurve = null;
  const originalCurveKick = config.ballCurveSystem.handlePlayerBallKick;
  config.ballCurveSystem.handlePlayerBallKick = (playerId) => {
    invMassSeenByCurve = ball.invMass;
    return originalCurveKick(playerId);
  };
  assert.ok(
    Math.hypot(player.disc.pos.x - ball.pos.x, player.disc.pos.y - ball.pos.y) <= 26.8,
    `korner kullanicisi kick mesafesinde olmali: player=${JSON.stringify(player.disc.pos)}, `
      + `ball=${JSON.stringify(ball.pos)}`,
  );
  config.cornerSystem.handleOperationReceived(API.OperationType.SendInput, {
    byId: player.id,
    input: 17,
  });
  assert.equal(config.cornerSystem.state.restart?.takerId, player.id);
  assert.equal(ball.invMass, 1.5);
  config.onPlayerBallKick(player.id);
  assert.equal(invMassSeenByCurve, 1.5);
  assert.equal(config.cornerSystem.isRestartActive(), false);
});

test("callback argümanlarını ilgili handlera aktarır", () => {
  const player = { id: 7, name: "Demo" };
  let receivedPlayer;

  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    handlers: {
      playerJoin(joinedPlayer) {
        receivedPlayer = joinedPlayer;
      },
    },
  });

  config.onPlayerJoin(player);

  assert.equal(receivedPlayer, player);
});

test("ham operasyon yalnız handler false döndürürse engellenir", () => {
  const defaultConfig = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
  });
  const blockingConfig = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    handlers: {
      operationReceived() {
        return false;
      },
    },
  });

  assert.equal(defaultConfig.onOperationReceived(0, {}, 1, 1), true);
  assert.equal(blockingConfig.onOperationReceived(0, {}, 1, 1), false);
});

test("ana oda configi oyuncu erişim sistemini varsayılan olarak bağlar", () => {
  const player = {
    id: 12,
    name: "Oyuncu",
    auth: "hax-auth",
    conn: "127.0.0.1",
    team: { id: 0 },
  };
  const room = {
    getPlayer: () => player,
    kickPlayer() {},
    sendAnnouncement() {},
    setPlayerTeam() {},
  };
  const config = new FootballRoomConfig(API, {
    accountRepository: {
      async listTimedBans() { return []; },
      async tryAutoLogin() {
        return { status: "unregistered" };
      },
      async authenticateOrRegister() {
        throw new Error("Bu testte çağrılmamalı.");
      },
    },
  });
  config.room = room;

  config.onPlayerJoin(player);

  assert.equal(config.playerSessions.get(player.id).login, false);
  assert.equal(config.playerSessions.get(player.id).auth, "hax-auth");
  config.finalize();
});

test("join oyuncusu gecici olarak authsiz gelse de ilk kimlik kayit ve admin akisini korur", async () => {
  const announcements = [];
  const adminChanges = [];
  // node-haxball's real Player model exposes these through non-enumerable
  // accessors. Keep the fixture faithful so an object-spread regression
  // cannot silently erase `id` again.
  const player = {};
  Object.defineProperties(player, {
    id: { value: 75 },
    name: { value: "[75] Demo" },
    auth: { value: null },
    conn: { value: null },
    flag: { value: "tr" },
    team: { value: { id: 0 } },
  });
  const room = {
    getPlayer: () => player,
    kickPlayer() {},
    sendAnnouncement(message, targetId) { announcements.push({ message, targetId }); },
    setPlayerTeam() {},
    setPlayerAdmin(id, value) { adminChanges.push({ id, value }); },
  };
  const config = new FootballRoomConfig(API, {
    accountRepository: {
      async listTimedBans() { return []; },
      async tryAutoLogin() { return { status: "unregistered" }; },
      async accountExists() { return false; },
      async authenticateOrRegister({ displayName, nameKey }) {
        return { uid: "demo-uid", created: true, displayName, normalizedName: nameKey };
      },
    },
  });
  config.room = room;

  config.modifyPlayerDataBefore(
    player.id,
    "Demo",
    "tr",
    null,
    "127.0.0.1",
    ADMIN_AUTHS[0],
  );
  config.onPlayerJoin(player);
  await new Promise(resolve => setTimeout(resolve, 120));
  config.onOperationReceived(API.OperationType.SendChat, {
    byId: player.id,
    text: "!Kayıt Deneme123",
  });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(config.playerSessions.get(player.id)?.login, true);
  assert.equal(config.playerSessions.get(player.id)?.name, "Demo");
  assert.deepEqual(adminChanges, [{ id: player.id, value: true }]);
  assert.ok(announcements.some(a => /hoş geldin.*Demo/iu.test(a.message)));
  assert.ok(!announcements.some(a => /!kayıt.*!giriş/iu.test(a.message)),
    "automatic accounts do not receive a mandatory registration prompt");
  config.finalize();
});
