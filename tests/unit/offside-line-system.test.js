const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const API = require("node-haxball")();

const defaultConfig = require("../../config/rules/offside.config").line;
const {
  configureOffsideLineStadium,
  createOffsideLineSystem,
  getOffsideLineSlots,
} = require("../../src/football/rules/offside-line.system");
const {
  loadLittleMatchStadium,
  loadMatchStadium,
} = require("../../src/room/maps/stadium-loader");

function ghost() {
  return {
    pos: { x: 0, y: -2000 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 0,
    invMass: 0,
    bCoef: 0,
    cMask: 0,
    cGroup: 0,
    color: -1,
    damping: 1,
  };
}

function createFixture() {
  const stadium = {
    height: 100,
    discs: [ghost(), ghost()],
    joints: [{
      d0: 0,
      d1: 1,
      minLength: 0,
      maxLength: 30,
      strength: 0,
      color: 0,
    }],
  };
  configureOffsideLineStadium(stadium, {
    ...defaultConfig,
    reservedPlayerCount: 0,
    fieldHeightRatio: 0.5,
  });
  const liveDiscs = stadium.discs.map((disc) => structuredClone(disc));
  const room = {
    stadium,
    getDisc: (id) => liveDiscs[id] ?? null,
    setDiscProperties(id, properties) {
      const disc = liveDiscs[id];
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
    },
  };
  const config = {
    ...defaultConfig,
    reservedPlayerCount: 0,
    fieldHeightRatio: 0.5,
  };
  const system = createOffsideLineSystem({
    getRoom: () => room,
    config,
    runAfterGameTick: (callback) => callback(),
  });
  return { config, liveDiscs, room, stadium, system };
}

test("ofsayt cizgileri haritaya bir kez ve fiziksel olmayan yuvalar olarak eklenir", () => {
  const fixture = createFixture();
  const count = fixture.stadium.discs.length;
  const slots = getOffsideLineSlots(fixture.stadium, fixture.config);

  assert.ok(slots);
  assert.equal(count, 6);
  for (const discId of [
    ...slots.red.discIds,
    ...slots.blue.discIds,
  ]) {
    const disc = fixture.stadium.discs[discId];
    assert.equal(disc.radius, 0);
    assert.equal(disc.invMass, 0);
    assert.equal(disc.cMask, 0);
    assert.equal(disc.cGroup, 0);
  }

  configureOffsideLineStadium(fixture.stadium, fixture.config);
  assert.equal(fixture.stadium.discs.length, count);
});

test("kirmizi ve mavi dikey cizgiler istenen x konumlarinda gosterilip gizlenir", () => {
  const fixture = createFixture();
  const slots = getOffsideLineSlots(fixture.stadium, fixture.config);

  assert.equal(fixture.system.show({ redX: 125, blueX: -250 }), true);
  assert.deepEqual(
    slots.red.discIds.map((id) => fixture.liveDiscs[id].pos),
    [{ x: 125, y: -50 }, { x: 125, y: 50 }],
  );
  assert.deepEqual(
    slots.blue.discIds.map((id) => fixture.liveDiscs[id].pos),
    [{ x: -250, y: -50 }, { x: -250, y: 50 }],
  );
  assert.equal(fixture.system.isVisible(), true);

  fixture.system.hide();
  for (const id of [...slots.red.discIds, ...slots.blue.discIds]) {
    assert.deepEqual(fixture.liveDiscs[id].pos, defaultConfig.hiddenPosition);
  }
  assert.equal(fixture.system.isVisible(), false);
});

test("only the main match prepares offside line slots; little match has no offside", () => {
  assert.equal(getOffsideLineSlots(loadLittleMatchStadium(API.Utils), defaultConfig), null);
  const maps = [
    loadMatchStadium(
      API.Utils,
      path.resolve(__dirname, "../../assets/maps/match/ufeg-real-soccer.hbs"),
    ),
  ];

  for (const stadium of maps) {
    const slots = getOffsideLineSlots(stadium, defaultConfig);
    assert.ok(slots);
    assert.equal(slots.red.joint.color, defaultConfig.redColor);
    assert.equal(slots.blue.joint.color, defaultConfig.blueColor);
    for (const id of [...slots.red.discIds, ...slots.blue.discIds]) {
      assert.deepEqual(
        [stadium.discs[id].pos.x, stadium.discs[id].pos.y],
        [defaultConfig.hiddenPosition.x, defaultConfig.hiddenPosition.y],
      );
    }
  }
});
