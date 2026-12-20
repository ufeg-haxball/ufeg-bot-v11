const assert = require("node:assert/strict");
const test = require("node:test");

// This fixture must work in a clean checkout with no private .env file.
const previousToken = process.env.HAXBALL_TOKEN;
process.env.HAXBALL_TOKEN = 'synthetic-room-config-token';
const {
  LOCAL_ROOM_SETTINGS,
  loadRoomSettings,
} = require("../../config/room/room.config");
if (previousToken === undefined) delete process.env.HAXBALL_TOKEN;
else process.env.HAXBALL_TOKEN = previousToken;
const { startRoom } = require("../../src/bootstrap/create-room");

test("oda ayarlari local yapilandirmadan okunur", () => {
  const settings = loadRoomSettings({
    token: "test-token",
    name: "Test Room",
    password: "room-pass",
    showInRoomList: false,
    maxPlayerCount: 12,
    noPlayer: true,
    hostName: "Test Bot",
    hostAvatar: "BOT",
  });

  assert.deepEqual(settings, {
    name: "Test Room",
    password: "room-pass",
    showInRoomList: false,
    maxPlayerCount: 12,
    premiumReservedSlots: 0,
    adminReservedSlots: 0,
    premiumDiscordUrl: '',
    noPlayer: true,
    token: "test-token",
    hostName: "Test Bot",
    hostAvatar: "BOT",
  });
});

test("local oda ayarlari varsayilan olarak yuklenir", () => {
  const settings = loadRoomSettings();

  assert.equal(settings.name, LOCAL_ROOM_SETTINGS.name);
  assert.equal(settings.password, String(LOCAL_ROOM_SETTINGS.password ?? '').trim() || null);
  assert.equal(settings.showInRoomList, LOCAL_ROOM_SETTINGS.showInRoomList);
  assert.equal(settings.maxPlayerCount, LOCAL_ROOM_SETTINGS.maxPlayerCount);
  assert.equal(settings.adminReservedSlots, LOCAL_ROOM_SETTINGS.adminReservedSlots);
  assert.equal(settings.premiumReservedSlots, LOCAL_ROOM_SETTINGS.premiumReservedSlots);
  assert.equal(settings.noPlayer, LOCAL_ROOM_SETTINGS.noPlayer);
  assert.equal(settings.token, LOCAL_ROOM_SETTINGS.token);
  if (LOCAL_ROOM_SETTINGS.geo) {
    assert.deepEqual(settings.geo, { ...LOCAL_ROOM_SETTINGS.geo,
      flag: LOCAL_ROOM_SETTINGS.geo.flag.trim().toLowerCase() });
  }
});

test("token olmadan oda baslatilamaz", () => {
  assert.throws(() => loadRoomSettings({}), /local\.config\.js/);
});

test('geo koordinatlari korunur, bayrak normalize edilir ve ayar kopyalanir', () => {
  const geo = { lat: 41.0082, lon: 28.9784, flag: 'TR' };
  const settings = loadRoomSettings({ token: 'test-token', geo });
  assert.deepEqual(settings.geo, { ...geo, flag: 'tr' });
  assert.notEqual(settings.geo, geo);
  assert.ok(Object.isFrozen(settings.geo));
  assert.equal(Object.hasOwn(loadRoomSettings({ token: 'test-token' }), 'geo'), false);
});

for (const geo of [
  { lat: 91, lon: 0, flag: 'tr' }, { lat: 0, lon: -181, flag: 'tr' },
  { lat: NaN, lon: 0, flag: 'tr' }, { lat: 0, lon: Infinity, flag: 'tr' },
  { lat: 0, lon: 0, flag: 'tur' }, {},
]) test(`gecersiz geo reddedilir: ${JSON.stringify(geo)}`, () => {
  assert.throws(() => loadRoomSettings({ token: 'test-token', geo }), /Gecersiz geo/);
});

test("startRoom ayarlari node-haxball Room.create cagrisina aktarir", () => {
  let receivedCreateParams;
  let receivedCommonParams;

  function RoomConfig(metadata) {
    this.metadata = metadata;
  }

  const API = {
    AllowFlags: { CreateRoom: 1, JoinRoom: 2 },
    OperationType: { SendChat: 1 },
    RoomConfig,
    Room: {
      create(createParams, commonParams) {
        receivedCreateParams = createParams;
        receivedCommonParams = commonParams;
        return { cancel() {} };
      },
    },
  };
  const logger = { log() {}, error() {} };

  const control = startRoom({
    API,
    logger,
    settings: {
      name: "Test Room",
      password: null,
      showInRoomList: true,
      maxPlayerCount: 10,
      noPlayer: true,
      token: "secret-token",
      hostName: "Test Bot",
      hostAvatar: null,
      geo: { lat: 41.0082, lon: 28.9784, flag: 'tr' },
    },
  });

  assert.equal(receivedCreateParams.name, "Test Room");
  assert.deepEqual(receivedCreateParams.geo, { lat: 41.0082, lon: 28.9784, flag: 'tr' });
  assert.equal(receivedCreateParams.password, null);
  assert.equal(receivedCreateParams.token, "secret-token");
  assert.equal(receivedCreateParams.maxPlayerCount, 10);
  assert.equal(receivedCreateParams.unlimitedPlayerCount, true, 'Best 11 display bots require native overflow; admission still limits humans');
  assert.equal(receivedCommonParams.storage.player_name, "Test Bot");
  assert.equal(receivedCommonParams.config.metadata.name, "ufeg-real-soccer");
  assert.equal(typeof control.cancel, "function");
});

test('reserved admin slots keep the advertised capacity at 30 and enable overflow with admission checks', t => {
  let params, common;
  const API = { RoomConfig: function () {}, AllowFlags: { CreateRoom: 1, JoinRoom: 2 },
    OperationType: { SendChat: 1 }, Room: { create(p, c) { params = p; common = c; return {}; } } };
  const settings = loadRoomSettings({ token: 'synthetic-token', maxPlayerCount: 30, premiumReservedSlots: 0, adminReservedSlots: 3 });
  startRoom({ API, settings });
  t.after(() => common.config.finalize());
  assert.equal(params.maxPlayerCount, 30);
  assert.equal(params.unlimitedPlayerCount, true);
  assert.equal(Object.hasOwn(params, 'playerCount'), false);
  common.config.room = { players: Array.from({ length: 30 }, (_, id) => ({ id: id + 1 })) };
  assert.equal(common.config.modifyPlayerDataBefore(31, 'Ordinary', 'tr', null, 'conn', 'ordinary-auth'), null);
});

for (const reserved of [-1, 1.5, 13, 'invalid']) test(`invalid reserved capacity is rejected: ${reserved}`, () => {
  assert.throws(() => loadRoomSettings({ token: 'synthetic', maxPlayerCount: 21,
    adminReservedSlots: reserved }), /adminReservedSlots/);
});

for (const reserved of [-1, 1.5, 21, 'invalid']) test(`invalid premium capacity is rejected: ${reserved}`, () => {
  assert.throws(() => loadRoomSettings({ token: 'synthetic', maxPlayerCount: 21,
    premiumReservedSlots: reserved }), /premiumReservedSlots/);
});
