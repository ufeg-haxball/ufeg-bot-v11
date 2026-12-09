const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createChargeBarSystem,
  configureChargeBarStadium,
  getChargeBarLayers,
} = require("../../src/football/ball/charge-bar.system");

const barConfig = {
  ...require("../../config/rules/ball-curve.config").chargeBar,
  transitionTicks: 0,
  hiddenPosition: { x: 0, y: -2000 },
  // These cases exercise the original update/hide path; pre-roll has its own suite.
  preRoll: { enabled: false },
};

function createFixture({ deferred = false, config = barConfig, prepare = true } = {}) {
  const pending = [];
  const updates = [];
  const createDisc = (x = 0, y = -2000) => ({
    pos: { x, y },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 0,
    invMass: 0,
    cMask: 0,
    cGroup: 0,
    color: -1,
    damping: 1,
  });
  const stadium = {
    discs: Array.from({ length: 37 }, () => createDisc()),
    joints: [
      { d0: 34, d1: 35, color: 0, strength: 0, length: [0, 56] },
      { d0: 34, d1: 36, color: 0xffffff, strength: 0, length: [0, 56] },
    ],
  };
  if (prepare) configureChargeBarStadium(stadium, config);
  const barDiscIds = getChargeBarLayers(stadium, config).flatMap(({ startDiscId }) =>
    [startDiscId, startDiscId + 1, startDiscId + 2]);
  const discs = Array.from({ length: stadium.discs.length }, () => createDisc());
  const ball = discs[0];
  ball.pos = { x: 0, y: 0 };
  ball.radius = 10;
  const player = {
    id: 7,
    team: { id: 1 },
    disc: {
      pos: { x: 100, y: 50 },
      speed: { x: 1, y: -0.5 },
      gravity: { x: 0, y: 0 },
      damping: 0.96,
      radius: 15,
    },
  };
  const room = {
    stadium,
    getBall: () => ball,
    getDisc: (id) => discs[id],
    getPlayer: (id) => (id === player.id ? player : null),
    setDiscProperties(discId, properties) {
      updates.push({ discId, ...properties });
      const disc = discs[discId];
      if (!disc) throw new Error(`Unexpected disc write: ${discId}`);
      for (const [property, value] of Object.entries(properties)) {
        if (property === "x") disc.pos.x = value;
        else if (property === "y") disc.pos.y = value;
        else if (property === "xspeed") disc.speed.x = value;
        else if (property === "yspeed") disc.speed.y = value;
        else if (property === "xgravity") disc.gravity.x = value;
        else if (property === "ygravity") disc.gravity.y = value;
        else disc[property] = value;
      }
    },
  };
  let currentRoom = room;
  const system = createChargeBarSystem({
    getRoom: () => currentRoom,
    config,
    runAfterGameTick: deferred
      ? (callback) => pending.push(callback)
      : (callback) => callback(),
  });
  return {
    ball,
    discs,
    player,
    room,
    stadium,
    system,
    updates,
    barDiscIds,
    flush() {
      for (const callback of pending.splice(0)) callback();
    },
    replaceRoom(nextRoom) {
      currentRoom = nextRoom;
    },
    barPositions() {
      return discs.slice(34, 37).map((disc) => ({ ...disc.pos }));
    },
  };
}

function assertHidden(fixture) {
  const anchor = { ...fixture.discs[barConfig.startDiscId].pos };
  for (const id of fixture.barDiscIds) {
    assert.deepEqual(fixture.discs[id].pos, anchor);
    assert.deepEqual(fixture.discs[id].speed, { x: 0, y: 0 });
  }
}

function assertPositions(fixture, expected) {
  const actual = fixture.barPositions();
  expected.forEach((position, index) => {
    assert.ok(Math.abs(actual[index].x - position.x) < 1e-10);
    assert.ok(Math.abs(actual[index].y - position.y) < 1e-10);
  });
}

test("bar is centered above the player and fill matches clamped charge", () => {
  const left = 100 - barConfig.width / 2;
  for (const [progress, ratio] of [[-1, 0], [0, 0], [0.5, 0.5], [1, 1], [2, 1]]) {
    const fixture = createFixture();
    const beforeBall = structuredClone(fixture.ball);
    const beforePlayer = structuredClone(fixture.player.disc);

    fixture.system.update(fixture.player.id, progress);

    assert.deepEqual(fixture.barPositions(), [
      { x: left, y: 50 - barConfig.offsetY },
      { x: left + barConfig.width, y: 50 - barConfig.offsetY },
      { x: left + barConfig.width * ratio, y: 50 - barConfig.offsetY },
    ]);
    assert.deepEqual(fixture.ball, beforeBall);
    assert.deepEqual(fixture.player.disc, beforePlayer);
    assert.ok(fixture.updates.every(({ discId }) => fixture.barDiscIds.includes(discId)));
  }
});

test('legacy transition settings still open instantly and hide locally with endpoint-first writes', () => {
  const fixture = createFixture({ config: { ...barConfig, transitionTicks: 6 } });
  fixture.system.update(7, 0.5);
  assertPositions(fixture, [{ x: 85, y: 24 }, { x: 115, y: 24 }, { x: 100, y: 24 }]);
  const anchor = { ...fixture.discs[34].pos }, samples = [];
  const original = fixture.room.setDiscProperties;
  fixture.room.setDiscProperties = (id, properties) => {
    original(id, properties);
    samples.push({ id, span: Math.max(...[35, 36].map(end => Math.hypot(
      fixture.discs[end].pos.x - fixture.discs[34].pos.x,
      fixture.discs[end].pos.y - fixture.discs[34].pos.y))) });
  };
  fixture.system.hide();
  assertHidden(fixture);
  assert.deepEqual(fixture.discs[34].pos, anchor);
  assert.deepEqual(samples.map(s => s.id), [35, 36, 34]);
  assert.ok(samples.every(s => s.span <= barConfig.width));
});

test('a direct owner change emits no intermediate hide or off-field position', () => {
  const fixture = createFixture({ deferred: true, config: { ...barConfig, transitionTicks: 6 } });
  fixture.system.update(7, 1); fixture.flush();
  const other = { id: 8, team: 2, disc: { ...fixture.player.disc,
    pos: { x: -1000, y: -500 }, speed: { x: -2, y: 3 } } };
  fixture.room.getPlayer = id => id === 8 ? other : fixture.player;
  fixture.updates.length = 0;
  fixture.system.update(8, 0.5);
  fixture.flush();
  assertPositions(fixture, [{ x: -1015, y: -526 }, { x: -985, y: -526 }, { x: -1000, y: -526 }]);
  assert.equal(fixture.updates.length, 3);
  assert.ok(fixture.updates.every(update => update.y === -526 && update.xspeed === -2 && update.yspeed === 3));
});

test('lifecycle cleanup collapses exactly even below the normal visual tolerance', () => {
  const fixture = createFixture({ config: { ...barConfig, transitionTicks: 6 } });
  fixture.system.update(7, 1);
  fixture.discs[36].pos.x = fixture.discs[34].pos.x + 0.01;
  fixture.system.hide({ immediate: true });
  assert.equal(fixture.discs[34].pos.x, fixture.discs[35].pos.x);
  assert.equal(fixture.discs[34].pos.x, fixture.discs[36].pos.x);
  assert.equal(fixture.discs[34].pos.y, 24);
  fixture.discs[35] = structuredClone(fixture.discs[35]);
  fixture.system.update(7, 1);
  assert.equal(fixture.discs[35].pos.x - fixture.discs[34].pos.x, barConfig.width);
});

test("bar follows the player's live position and velocity between updates", () => {
  const fixture = createFixture();
  fixture.system.update(fixture.player.id, 0.5);
  fixture.player.disc.pos = { x: -75, y: -30 };
  fixture.system.update(fixture.player.id, 0.25);

  assertPositions(fixture, [
    { x: -75 - barConfig.width / 2, y: -30 - barConfig.offsetY },
    { x: -75 + barConfig.width / 2, y: -30 - barConfig.offsetY },
    { x: -75 - barConfig.width / 4, y: -30 - barConfig.offsetY },
  ]);
  for (const disc of fixture.barDiscIds.map((id) => fixture.discs[id])) {
    assert.deepEqual(disc.speed, fixture.player.disc.speed);
    assert.deepEqual(disc.gravity, { x: 0, y: 0 });
    assert.equal(disc.damping, fixture.player.disc.damping);
  }
});

test("deferred bar position uses the live player position", () => {
  const fixture = createFixture({ deferred: true });
  fixture.system.update(fixture.player.id, 0.5);
  fixture.player.disc.pos = { x: 200, y: 120 };
  fixture.flush();

  assertPositions(fixture, [
    { x: 200 - barConfig.width / 2, y: 120 - barConfig.offsetY },
    { x: 200 + barConfig.width / 2, y: 120 - barConfig.offsetY },
    { x: 200, y: 120 - barConfig.offsetY },
  ]);
});

test("hide collapses all three endpoints at the live hub", () => {
  const fixture = createFixture();
  fixture.system.update(fixture.player.id, 0.75);
  fixture.system.hide();
  assertHidden(fixture);
});

test("a queued update cannot show the bar after hide", () => {
  const fixture = createFixture({ deferred: true });
  fixture.system.update(fixture.player.id, 0.75);
  fixture.system.hide();
  fixture.flush();

  assertHidden(fixture);
  assert.ok(fixture.updates.every((update) => update.y === -2000));
});

test("repeated hides retain the pending hide of a visible bar", () => {
  const fixture = createFixture({ deferred: true });
  fixture.system.update(fixture.player.id, 0.5);
  fixture.flush();
  fixture.system.update(fixture.player.id, 0.75);
  fixture.system.hide();
  fixture.system.hide();
  fixture.flush();

  assertHidden(fixture);
});

test("a fresh charge can show the bar after an older queued hide", () => {
  const fixture = createFixture({ deferred: true });
  fixture.system.update(fixture.player.id, 0.5);
  fixture.flush();
  fixture.system.hide();
  fixture.system.update(fixture.player.id, 1);
  fixture.flush();

  assertPositions(fixture, [
    { x: 100 - barConfig.width / 2, y: 50 - barConfig.offsetY },
    { x: 100 + barConfig.width / 2, y: 50 - barConfig.offsetY },
    { x: 100 + barConfig.width / 2, y: 50 - barConfig.offsetY },
  ]);
});

for (const change of ["leave", "spectator", "no-disc"]) {
  test(`a deferred update does not show the bar after player ${change}`, () => {
    const fixture = createFixture({ deferred: true });
    fixture.system.update(fixture.player.id, 0.5);
    if (change === "leave") fixture.room.getPlayer = () => null;
    else if (change === "spectator") fixture.player.team = { id: 0 };
    else fixture.player.disc = null;
    fixture.flush();

    assertHidden(fixture);
    assert.ok(fixture.updates.every((update) => update.y === -2000));
  });
}

for (const change of ["stadium", "game", "ball", "live-disc", "room"]) {
  test(`a queued update cannot write across ${change} replacement`, () => {
    const fixture = createFixture({ deferred: true });
    fixture.system.update(fixture.player.id, 0.5);
    if (change === "stadium") fixture.room.stadium = structuredClone(fixture.stadium);
    else if (change === "game") fixture.room.gameState = {};
    else if (change === "ball") fixture.room.getBall = () => ({ ...fixture.ball });
    else if (change === "live-disc") fixture.discs[35] = structuredClone(fixture.discs[35]);
    else fixture.replaceRoom({ ...fixture.room });
    fixture.flush();

    assert.equal(fixture.updates.length, 0);
  });
}

for (const change of ["missing-joint", "wrong-joint-color", "physical-disc", "disabled"]) {
  test(`unsupported bar configuration ${change} leaves all discs untouched`, () => {
    const config = change === "disabled" ? { ...barConfig, enabled: false } : barConfig;
    const fixture = createFixture({ config });
    if (change === "missing-joint") fixture.stadium.joints = fixture.stadium.joints.filter((j) =>
      j.d0 !== 34 || j.d1 !== 36);
    else if (change === "wrong-joint-color") {
      fixture.stadium.joints.find((j) => j.d0 === 34 && j.d1 === 36).color = 0x00ff00;
    }
    else if (change === "physical-disc") fixture.stadium.discs[34].radius = 15;
    const beforeBall = structuredClone(fixture.ball);
    const beforePlayer = structuredClone(fixture.player.disc);

    fixture.system.update(fixture.player.id, 0.5);
    fixture.system.hide();

    assert.equal(fixture.updates.length, 0);
    assert.deepEqual(fixture.ball, beforeBall);
    assert.deepEqual(fixture.player.disc, beforePlayer);
  });
}

test("reference style uses a player-diameter bar with a black track and bright red fill", () => {
  const fixture = createFixture();
  assert.equal(barConfig.width, fixture.player.disc.radius * 2);
  assert.equal(barConfig.offsetY, 26);
  assert.equal(barConfig.backgroundColor, 0x000000);
  assert.equal(barConfig.fillColor, 0xff0000);
  fixture.system.update(7, 0.25);
  const [left, right, fill] = fixture.barPositions();
  assert.equal(right.x - left.x, 30);
  assert.equal(fill.x - left.x, 7.5);
  assert.equal(fixture.player.disc.pos.y - left.y - fixture.player.disc.radius, 11);
});

test("bar keeps a fixed offset during intermediate render frames", () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  const player = fixture.player.disc;
  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    for (const [index, bar] of fixture.discs.slice(34, 37).entries()) {
      const playerX = player.pos.x + player.speed.x * fraction;
      const playerY = player.pos.y + player.speed.y * fraction;
      const barX = bar.pos.x + bar.speed.x * fraction;
      const barY = bar.pos.y + bar.speed.y * fraction;
      assert.ok(Math.abs(barX - playerX - [-barConfig.width / 2, barConfig.width / 2, 0][index]) < 1e-10);
      assert.ok(Math.abs(barY - playerY + barConfig.offsetY) < 1e-10);
    }
  }
});

test("hide clears inherited motion, and a new owner gets its own velocity", () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  fixture.system.hide();
  assertHidden(fixture);
  for (const disc of fixture.barDiscIds.map((id) => fixture.discs[id])) {
    assert.deepEqual(disc.speed, { x: 0, y: 0 });
    assert.deepEqual(disc.gravity, { x: 0, y: 0 });
    assert.equal(disc.damping, 1);
  }
  fixture.player.disc.speed = { x: -2, y: 3 };
  fixture.system.update(7, 0.1);
  for (const disc of fixture.barDiscIds.map((id) => fixture.discs[id])) {
    assert.deepEqual(disc.speed, { x: -2, y: 3 });
  }
});

test("stadium preparation preserves all disc indices and ignores legacy extra layers", () => {
  const config = { ...barConfig, layerCount: 3 };
  const fixture = createFixture({ config, prepare: false });
  const before = structuredClone(fixture.stadium);
  assert.equal(configureChargeBarStadium(fixture.stadium, config), fixture.stadium);
  assert.deepEqual(fixture.stadium.discs.slice(0, before.discs.length), before.discs);
  assert.equal(fixture.stadium.discs.length, 37);
  assert.deepEqual(fixture.stadium.joints.map((j) => j.color), [0, 0xff0000]);
  const expected = structuredClone(fixture.stadium);
  configureChargeBarStadium(fixture.stadium, config);
  assert.deepEqual(fixture.stadium, expected);
});

test("stadium preparation does not change unrelated or disabled maps", () => {
  for (const reason of ["physical-disc", "wrong-joint", "disabled"]) {
    const fixture = createFixture({ prepare: false });
    if (reason === "physical-disc") fixture.stadium.discs[34].invMass = 1;
    if (reason === "wrong-joint") fixture.stadium.joints[0].d0 = 0;
    const before = structuredClone(fixture.stadium);
    configureChargeBarStadium(fixture.stadium, {
      ...barConfig, enabled: reason !== "disabled",
    });
    assert.deepEqual(fixture.stadium, before);
  }
});

test("legacy layer settings retain a single three-disc bar with half-unit fill steps", () => {
  const config = { ...barConfig, layerCount: 3 };
  const fixture = createFixture({ config });
  assert.deepEqual(getChargeBarLayers(fixture.stadium, config), [
    { startDiscId: 34, offsetY: 0 },
  ]);
  for (const progress of [0, 0.25, 0.5, 1]) {
    fixture.system.update(7, progress);
    for (const [start, offset] of [[34, 0]]) {
      assert.equal(fixture.discs[start].pos.x, 85);
      assert.equal(fixture.discs[start + 1].pos.x, 115);
      assert.equal(fixture.discs[start + 2].pos.x, 85 + 30 * progress);
      for (let i = 0; i < 3; i += 1) {
        assert.equal(fixture.discs[start + i].pos.y, 24 + offset);
        assert.deepEqual(fixture.discs[start + i].speed, fixture.player.disc.speed);
      }
    }
  }
  fixture.system.hide();
  assertHidden(fixture);
});

test("production default restores the thin bar with only three endpoint updates", () => {
  assert.equal(barConfig.layerCount, 1);
  const fixture = createFixture();
  assert.equal(fixture.stadium.discs.length, 37);
  assert.equal(fixture.stadium.joints.length, 2);
  fixture.system.update(7, 0.5);
  assert.equal(fixture.updates.length, 3);
  assertPositions(fixture, [{ x: 85, y: 24 }, { x: 115, y: 24 }, { x: 100, y: 24 }]);
});

test('sub-half-unit charge changes do not emit a new fill event until the next quantized step', () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  const before = fixture.updates.length;
  fixture.system.update(7, 0.501);
  assert.equal(fixture.updates.length, before);
  fixture.system.update(7, 0.51);
  assert.equal(fixture.updates.length, before + 1);
  assert.equal(fixture.discs[36].pos.x, 100.5);
});

test('steady updates send only position and speed; reopening initializes damping and gravity again', () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  assert.ok(fixture.updates.every(p => Object.hasOwn(p, 'damping') && Object.hasOwn(p, 'xgravity') && Object.hasOwn(p, 'ygravity')));
  fixture.updates.length = 0;
  fixture.player.disc.pos.x += 1;
  fixture.system.update(7, 0.5);
  assert.equal(fixture.updates.length, 3);
  assert.ok(fixture.updates.every(p => !Object.hasOwn(p, 'damping') && !Object.hasOwn(p, 'xgravity') && !Object.hasOwn(p, 'ygravity')));
  fixture.system.hide(); fixture.updates.length = 0;
  fixture.system.update(7, 0.5);
  assert.ok(fixture.updates.every(p => Object.hasOwn(p, 'damping') && Object.hasOwn(p, 'xgravity') && Object.hasOwn(p, 'ygravity')));
});

test('fill-only changes cannot leave endpoints with different extrapolation velocities', () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  fixture.updates.length = 0;
  // Below the individual visual-write tolerance: previously only the moving
  // fill tip received the new speed, while the other two kept their old speed.
  fixture.player.disc.speed.x += 0.004;
  fixture.system.update(7, 0.75);
  for (const disc of fixture.discs.slice(34, 37)) {
    assert.equal(disc.speed.x, fixture.discs[34].speed.x);
    assert.equal(disc.speed.y, fixture.discs[34].speed.y);
  }
});

test('a visible bar repairs changed damping and gravity without reopening', () => {
  const fixture = createFixture();
  fixture.system.update(7, 0.5);
  fixture.player.disc.gravity = { x: 0.02, y: -0.01 };
  fixture.player.disc.damping = 0.99;
  fixture.system.update(7, 0.75);
  for (const disc of fixture.discs.slice(34, 37)) {
    assert.deepEqual(disc.gravity, fixture.player.disc.gravity);
    assert.equal(disc.damping, fixture.player.disc.damping);
  }
});

test("queued bar updates cannot leak through a hide or an endpoint replacement", () => {
  const fixture = createFixture({ deferred: true, config: { ...barConfig, layerCount: 3 } });
  fixture.system.update(7, 0.5);
  fixture.flush();
  fixture.system.update(7, 1);
  fixture.system.hide();
  fixture.flush();
  assertHidden(fixture);
  const count = fixture.updates.length;
  fixture.system.update(7, 0.5);
  fixture.discs[36] = structuredClone(fixture.discs[36]);
  fixture.flush();
  assert.equal(fixture.updates.length, count);
});
