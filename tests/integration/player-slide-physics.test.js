require("../fixtures/reference-physics");
const assert = require("node:assert/strict");
const test = require("node:test");
const API = require("node-haxball")();
const slideConfig = require("../../config/rules/slide.config");
const curveConfig = require("../../config/rules/ball-curve.config");
const FootballRoomConfig = require("../../src/room/football-room.config");
const { loadLittleMatchStadium } = require("../../src/room/maps/stadium-loader");
const { getSlideTrailSlots } = require("../../src/football/players/slide-trail.system");
const { getChargeBarLayers } = require("../../src/football/ball/charge-bar.system");

const shortTiming = { holdSeconds: 0.05, slideSeconds: 0.1, recoverySeconds: 0.2 };

// Sandbox uses the real HaxBall physics, but has no incoming-operation hook.
// Route both human and synthetic inputs through the production hook explicitly.
function createSlideFixture(options = {}) {
  const writes = [];
  let time = 1000;
  let timerId = 0;
  const timers = new Map();
  const requestedSlideConfig = options.slideConfig ?? {};
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    slideNow: () => time,
    slideScheduleTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, deadline: time + delay });
      return id;
    },
    slideCancelTimeout(id) { timers.delete(id); },
    ...options,
    slideConfig: {
      ...requestedSlideConfig,
      trail: {
        ...slideConfig.trail,
        ...requestedSlideConfig.trail,
        // Bu dosya görünür segment fiziğini test eder; üretim varsayılanı false.
        visible: requestedSlideConfig.trail?.visible ?? true,
      },
    },
  });
  const callbacks = {};
  for (const name of [
    "GameTick", "PlayerBallKick", "GameStart", "GameStop", "GameEnd", "TeamGoal",
    "PositionsReset", "StadiumChange", "PlayerLeave", "PlayerTeamChange",
    "GamePauseChange", "CollisionDiscVsDisc", "CollisionDiscVsSegment",
    "CollisionDiscVsPlane",
  ]) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);

  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const sendInput = (input, playerId = 7) => {
    const message = { byId: playerId, input };
    if (config.onOperationReceived(API.OperationType.SendInput, message, 0, 0) !== false) {
      sandbox.playerInput(message.input, playerId);
    }
    return message.input;
  };
  const room = {
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: (id) => sandbox.gameState?.physicsState.discs[id],
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    getPlayer: (id) => sandbox.state.getPlayer(id),
    get stadium() { return sandbox.state.stadium; },
    get gameState() { return sandbox.gameState; },
    get players() { return sandbox.state.players; },
    sendAnnouncement() {},
    setDiscProperties(id, properties) {
      writes.push({ kind: "disc", id, ...properties });
      sandbox.setDiscProperties(id, 0, properties, 0);
    },
    setPlayerDiscProperties(id, properties) {
      writes.push({ kind: "player", id, ...properties });
      sandbox.setDiscProperties(id, 1, properties, 0);
    },
    setPlayerAvatar(id, value, headless) {
      writes.push({ kind: "avatar", id, value, headless });
      sandbox.setPlayerAvatar(headless, value, id);
    },
    fakeSendPlayerInput: sendInput,
  };
  config.room = room;
  // Use the production V11 little-match map as a native physics sandbox.
  config.currentMapType = "match";
  const stadium = loadLittleMatchStadium(API.Utils);
  sandbox.setCurrentStadium(stadium, 0);
  sandbox.playerJoin(7, "Slide test", "tr", null, "local", "test");
  sandbox.setPlayerTeam(7, 1, 0);
  sandbox.startGame(0);
  sandbox.setDiscProperties(0, 0, { x: 500, y: 250, xspeed: 0, yspeed: 0 }, 0);
  sandbox.setDiscProperties(7, 1, { x: -650, y: -250, xspeed: 0, yspeed: 0 }, 0);

  async function step(count = 1) {
    for (let tick = 0; tick < count; tick += 1) {
      sandbox.runSteps(1);
      await Promise.resolve();
      await Promise.resolve();
    }
  }
  const state = () => config.slideSystem.getState().players.get(7);
  async function startSlide(direction = 8, holdTicks = 3) {
    sendInput(direction);
    await step(5);
    sendInput(direction | 16);
    await step(holdTicks);
    assert.equal(state().phase, "sliding");
    assert.equal(config.slideSystem.isPlayerLocked(7), true);
  }
  async function untilUnlocked(limit = 60) {
    for (let tick = 0; tick < limit && config.slideSystem.isPlayerLocked(7); tick += 1) {
      await step();
    }
    assert.equal(config.slideSystem.isPlayerLocked(7), false, "slide must finish within its configured duration");
  }
  return { sandbox, room, config, writes, sendInput, step, state, startSlide, untilUnlocked,
    async advanceTime(milliseconds) {
      time += milliseconds;
      for (const [id, timer] of [...timers]) {
        if (timer.deadline <= time) { timers.delete(id); timer.callback(); }
      }
      await Promise.resolve();
      await Promise.resolve();
    },
    close() { config.finalize(); sandbox.destroy(); } };
}

test("native slide needs the full three-quarter-second kick hold and movement", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false });
  try {
    assert.equal(slideConfig.holdSeconds, 0.75);
    const holdTicks = Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond);
    fixture.sendInput(8);
    await fixture.step(5);
    fixture.sendInput(8 | 16);
    await fixture.step(holdTicks - 1);
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false);
    assert.equal(fixture.state().holdTicks, holdTicks - 1);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, null);
    const speedBeforeActivation = Math.hypot(...Object.values(fixture.room.getPlayerDisc(7).speed));
    await fixture.step();
    assert.equal(fixture.state().phase, "sliding");
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, slideConfig.avatar);
    const activationSpeed = Math.hypot(...Object.values(fixture.room.getPlayerDisc(7).speed));
    assert.ok(activationSpeed < slideConfig.launchSpeed / 2,
      "the threshold frame must not jump directly to the configured slide speed");
    assert.ok(Math.abs(activationSpeed - speedBeforeActivation) < 0.2,
      "activation may only contain the ordinary native movement step");
    assert.equal(fixture.writes.some((write) => write.kind === "player" &&
      ("x" in write || "y" in write || "xspeed" in write || "yspeed" in write)), false,
    "launch must never write player position or velocity directly");
    const slideSpeeds = [activationSpeed];
    while (fixture.state().phase === "sliding") {
      await fixture.step();
      slideSpeeds.push(Math.hypot(...Object.values(fixture.room.getPlayerDisc(7).speed)));
    }
    const speedChanges = slideSpeeds.slice(1)
      .map((speed, index) => Math.abs(speed - slideSpeeds[index]));
    assert.ok(Math.max(...speedChanges) < 1,
      `launch must use small distributed impulses, speeds=${slideSpeeds.join(",")}`);
    assert.ok(Math.abs(Math.max(...slideSpeeds) - slideConfig.launchSpeed) < 0.1,
      "the smooth launch envelope must reach the configured peak speed");
    assert.equal(fixture.writes.some((write) => write.kind === "player" &&
      ("xgravity" in write || "ygravity" in write)), false,
    "temporary gravity must never be sent to extrapolating clients");
  } finally { fixture.close(); }
});

test("production can hide every slide segment without disabling the slide", async () => {
  const fixture = createSlideFixture({
    enableBallCurve: false,
    slideConfig: {
      ...shortTiming,
      trail: { ...slideConfig.trail, visible: false },
    },
  });
  try {
    await fixture.startSlide(8);
    assert.equal(fixture.state().phase, "sliding");
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, slideConfig.avatar);
    const trailDiscIds = new Set(getSlideTrailSlots(fixture.room.stadium)
      .flatMap((slot) => slot.discIds));
    assert.equal(fixture.writes.some((write) => write.kind === "disc" && trailDiscIds.has(write.id)), false,
      "hidden mode must never move a decorative segment disc");
    for (const slot of getSlideTrailSlots(fixture.room.stadium)) {
      for (const id of slot.discIds) {
        assert.deepEqual({ ...fixture.room.getDisc(id).pos }, slideConfig.trail.hiddenPosition);
      }
    }
  } finally { fixture.close(); }
});

test("225 ms client extrapolation sees a continuous slide instead of launch and recovery teleports", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false });
  try {
    const holdTicks = Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond);
    fixture.sendInput(8);
    await fixture.step(5);
    fixture.sendInput(8 | 16);
    await fixture.step(holdTicks - 3);
    const renderedPositions = [];
    const renderedTrailGaps = [];
    const trailSlots = getSlideTrailSlots(fixture.room.stadium);
    const sampleFrames = Math.round(slideConfig.slideSeconds * slideConfig.ticksPerSecond) + 35;
    for (let frame = 0; frame < sampleFrames; frame += 1) {
      await fixture.step();
      const extrapolated = fixture.sandbox.extrapolate(225, true);
      const renderedPlayer = extrapolated.getPlayer(7).disc;
      renderedPositions.push(renderedPlayer.pos.x);
      const activeSlot = trailSlots.find((slot) => slot.discIds.some((id) =>
        fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y));
      if (activeSlot && !fixture.state().trailFinished) {
        const renderedTrailEnd = extrapolated.gameState.physicsState.discs[activeSlot.discIds[1]];
        renderedTrailGaps.push(Math.abs(renderedPlayer.pos.x - renderedTrailEnd.pos.x));
      }
    }
    const renderedSteps = renderedPositions.slice(1)
      .map((position, index) => position - renderedPositions[index]);
    const stepChanges = renderedSteps.slice(1)
      .map((step, index) => Math.abs(step - renderedSteps[index]));
    assert.ok(renderedSteps.every((step) => step > 0),
      `extrapolated player must not snap backward, steps=${renderedSteps.join(",")}`);
    assert.ok(Math.max(...stepChanges) < 4,
      `extrapolated motion must not jump between frames, changes=${stepChanges.join(",")}`);
    assert.ok(renderedTrailGaps.length > 0 && Math.max(...renderedTrailGaps) < 2,
      `moving segment tips must stay aligned with the extrapolated player, gaps=${renderedTrailGaps.join(",")}`);
    assert.equal(fixture.writes.some((write) => write.kind === "player" &&
      ("xgravity" in write || "ygravity" in write || "x" in write || "y" in write)), false,
    "the extrapolation-safe path may not use temporary gravity or position correction");
  } finally { fixture.close(); }
});

test("a native kick of the ball or another kickable disc cancels sliding until kick is released", async () => {
  for (const kickedDiscId of [0, 1]) {
    const kicks = [];
    const fixture = createSlideFixture({
      enableBallCurve: false,
      handlers: { playerBallKick: (playerId) => kicks.push(playerId) },
    });
    try {
      fixture.sendInput(8);
      await fixture.step(5);
      const player = fixture.room.getPlayerDisc(7);
      fixture.sandbox.setDiscProperties(kickedDiscId, 0, {
        x: player.pos.x + player.radius + 10, y: player.pos.y,
        xspeed: 0, yspeed: 0, radius: 10, invMass: 1, cGroup: 64, cMask: 0,
      }, 0);
      fixture.sendInput(8 | 16);
      await fixture.step();
      assert.deepEqual(kicks, [7], `disc=${kickedDiscId}: native kick callback must occur`);
      assert.equal(fixture.room.getPlayer(7).isKicking, false);
      assert.equal(fixture.room.getPlayer(7).input & 16, 16,
        "a successful kick clears native isKicking while leaving the held input bit set");
      assert.equal(fixture.state().requiresRelease, true);
      await fixture.step(60);
      assert.equal(fixture.state().phase, "idle",
        `disc=${kickedDiscId}: the continued held input must not start a slide`);
      assert.equal(fixture.state().holdTicks, 0);
      assert.equal(fixture.room.getPlayer(7).headlessAvatar, null);

      fixture.sandbox.setDiscProperties(kickedDiscId, 0, {
        x: 500, y: 250, xspeed: 0, yspeed: 0,
      }, 0);
      fixture.sendInput(8);
      await fixture.step();
      fixture.sendInput(8 | 16);
      await fixture.step(44);
      assert.equal(fixture.state().phase, "idle");
      await fixture.step();
      assert.equal(fixture.state().phase, "sliding",
        `disc=${kickedDiscId}: releasing and pressing kick must rearm the slide`);
    } finally { fixture.close(); }
  }
});

test("a native kick on the forty-fifth hold tick cancels the pending slide and preserves the charged kick", async () => {
  const kicks = [];
  let fixture;
  fixture = createSlideFixture({
    ballCurveConfig: {
      ...curveConfig, contact: { ...curveConfig.contact, minSeconds: 0 }, debugAnnouncements: false,
    },
    handlers: { playerBallKick(playerId) {
      kicks.push({ playerId, speed: Math.hypot(fixture.room.getBall().speed.x, fixture.room.getBall().speed.y) });
    } },
  });
  try {
    fixture.sendInput(8);
    await fixture.step(5);
    fixture.sendInput(8 | 16);
    await fixture.step(44);
    assert.equal(fixture.state().holdTicks, 44);
    const player = fixture.room.getPlayerDisc(7);
    fixture.sandbox.setDiscProperties(0, 0, {
      x: player.pos.x + player.radius + fixture.room.getBall().radius,
      y: player.pos.y, xspeed: 0, yspeed: 0,
    }, 0);
    fixture.writes.length = 0;
    await fixture.step();
    assert.equal(kicks.length, 1, "the native kick must happen on the threshold tick");
    assert.equal(fixture.state().phase, "idle");
    assert.equal(fixture.state().requiresRelease, true);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, null);
    assert.equal(fixture.writes.some((write) => write.kind === "avatar" && write.value === slideConfig.avatar), false,
      "a canceled pending slide must never display its avatar");
    assert.equal(fixture.writes.some((write) => write.kind === "player" && "xspeed" in write), false,
      "a canceled pending slide must not apply its launch speed");
    const chargedLaunch = fixture.writes.find((write) =>
      write.kind === "disc" && write.id === 0 && "xspeed" in write);
    assert.ok(chargedLaunch, "same-frame slide cancellation must preserve the ordinary ball-curve kick handler");
    assert.ok(Math.hypot(chargedLaunch.xspeed, chargedLaunch.yspeed) > kicks[0].speed,
      "a bar-ready ordinary shot must retain its configured charged launch speed");
    await fixture.step(60);
    assert.equal(fixture.state().phase, "idle");
  } finally { fixture.close(); }
});

test("native horizontal, vertical, and diagonal slides start equally and keep natural damping", async () => {
  const distances = [];
  for (const input of [8, 4, 1, 2, 9, 10, 5, 6]) {
    const fixture = createSlideFixture({
      enableBallCurve: false, slideConfig: { holdSeconds: shortTiming.holdSeconds },
    });
    try {
      await fixture.startSlide(input);
      const player = fixture.room.getPlayerDisc(7);
      const origin = { ...player.pos };
      const startSpeed = { ...player.speed };
      const damping = player.damping;
      assert.equal(fixture.room.getPlayer(7).input, 16,
        "native slide must preserve kick while locking its captured route");
      let peakSpeed = Math.hypot(startSpeed.x, startSpeed.y);
      while (fixture.state().phase === "sliding") {
        await fixture.step();
        const speed = Math.hypot(player.speed.x, player.speed.y);
        peakSpeed = Math.max(peakSpeed, speed);
        assert.ok(Math.abs(player.speed.x * startSpeed.y - player.speed.y * startSpeed.x) < 1e-5,
          `input=${input}: native momentum must stay on the captured movement direction`);
      }
      assert.ok(Math.abs(peakSpeed - slideConfig.launchSpeed) < 0.1,
        `input=${input}: peak speed must be direction-independent, actual=${peakSpeed}`);
      distances.push(Math.hypot(player.pos.x - origin.x, player.pos.y - origin.y));
      assert.equal(player.damping, damping);
      assert.equal(fixture.writes.filter((write) => write.kind === "player" && "damping" in write).length, 0);
      const motionWrites = fixture.writes.filter((write) => write.kind === "player" &&
        ("xspeed" in write || "yspeed" in write || "x" in write || "y" in write));
      assert.ok(motionWrites.length > 1,
        "launch speed must be distributed across several small velocity impulses");
      assert.equal(motionWrites.some((write) => "x" in write || "y" in write), false,
        "slide must never teleport the player's position");
      assert.equal(fixture.writes.some((write) => write.kind === "player" &&
        ("xgravity" in write || "ygravity" in write)), false,
      "slide must never create temporary gravity for extrapolation");
      const trailDiscIds = new Set(getSlideTrailSlots(fixture.room.stadium)
        .flatMap((slot) => slot.discIds));
      const decorativeWrites = fixture.writes.filter((write) => write.kind === "disc" && trailDiscIds.has(write.id));
      assert.ok(decorativeWrites.length > 0, "sliding must render its trail");
    } finally { fixture.close(); }
  }
  assert.ok(Math.max(...distances) - Math.min(...distances) < 0.001,
    `all eight directions must travel the same distance, distances=${distances.join(",")}`);
});

test("native player collision is exposed once as a future foul candidate without moving by teleport", async () => {
  const collisions = [];
  const fixture = createSlideFixture({
    enableBallCurve: false,
    onSlidePlayerCollision: (event) => collisions.push(event),
  });
  try {
    fixture.sandbox.playerJoin(9, "Tackle target", "tr", null, "local-2", "test-2");
    fixture.sandbox.setPlayerTeam(9, 2, 0);
    await fixture.startSlide(8, 45);
    const slider = fixture.room.getPlayerDisc(7);
    fixture.sandbox.setDiscProperties(9, 1, {
      x: slider.pos.x + slider.radius * 2 + 4,
      y: slider.pos.y,
      xspeed: 0,
      yspeed: 0,
    }, 0);
    for (let tick = 0; tick < 12 && collisions.length === 0; tick += 1) await fixture.step();
    assert.equal(collisions.length, 1,
      "physical player contact during the slide must become one foul candidate");
    assert.equal(collisions[0].slidingPlayerId, 7);
    assert.equal(collisions[0].otherPlayerId, 9);
    assert.equal(collisions[0].slidingPlayer.id, 7);
    assert.equal(collisions[0].otherPlayer.id, 9);
    const writesAtCollision = fixture.writes.filter((write) => write.kind === "player" &&
      ("xspeed" in write || "yspeed" in write)).length;
    await fixture.step(3);
    assert.equal(collisions.length, 1,
      "continuous overlap must not report the same tackle repeatedly");
    const motionWrites = fixture.writes.filter((write) => write.kind === "player" &&
      ("xspeed" in write || "yspeed" in write));
    assert.equal(motionWrites.length, writesAtCollision,
      "a player collision must stop all remaining launch impulses");
    assert.equal(fixture.writes.some((write) => write.kind === "player" &&
      ("x" in write || "y" in write)), false,
    "the collision path must never write player position");
  } finally { fixture.close(); }
});

test("the normal-length native slide leaves its segment tips close to the player's final slide position", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false });
  try {
    await fixture.startSlide(8, 45);
    const origin = { ...fixture.room.getPlayerDisc(7).pos };
    while (fixture.state().phase === "sliding") await fixture.step();
    const player = fixture.room.getPlayerDisc(7);
    const slot = getSlideTrailSlots(fixture.room.stadium).find((candidate) => candidate.discIds.some((id) =>
      fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y));
    assert.ok(slot, "the slide must leave a ground mark");
    for (const endId of [slot.discIds[1], slot.discIds[3]]) {
      const end = fixture.room.getDisc(endId).pos;
      const trailDistance = end.x - origin.x;
      assert.ok(trailDistance > 40,
        "the shortened slide must still leave a visible ground mark");
      assert.ok(trailDistance <= slideConfig.trail.length + 0.001,
        "the shortened slide may not exceed its one-hundred-forty-unit safety limit");
      const gap = Math.abs(player.pos.x - end.x);
      assert.ok(gap < 0.001,
        `the end of a normal slide's ground mark must reach the player's final position; gap=${gap}, speed=${player.speed.x}`);
    }
    let recoveryFrames = 0;
    let previousSpeed = Math.hypot(player.speed.x, player.speed.y);
    while (!fixture.state().trailFinished && fixture.config.slideSystem.isPlayerLocked(7)) {
      assert.equal(fixture.room.getPlayer(7).headlessAvatar, slideConfig.avatar,
        "the shoe avatar must remain until the moving skid effect is complete");
      await fixture.step();
      recoveryFrames += 1;
      const speed = Math.hypot(player.speed.x, player.speed.y);
      assert.ok(previousSpeed - speed < 0.25,
        `the ending brake must stay smooth; before=${previousSpeed}, after=${speed}`);
      previousSpeed = speed;
      for (const endId of [slot.discIds[1], slot.discIds[3]]) {
        assert.ok(fixture.room.getDisc(endId).pos.x + 0.001 >= player.pos.x,
          "the player must not slide beyond the segment while residual momentum remains");
      }
    }
    assert.ok(recoveryFrames < 70,
      `the slide must finish before natural damping turns into a long crawl; frames=${recoveryFrames}`);
    assert.equal(fixture.state().trailFinished, true,
      "the segment must be deposited once high-speed slide momentum is finished");
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), true,
      "slow stand-up control may continue after the visible slide has ended");
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, slideConfig.avatar,
      "the shoe avatar must remain while the player is still recovering");
    await fixture.untilUnlocked(180);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, null,
      "the original avatar must return only when normal control is restored");
  } finally { fixture.close(); }
});

test("native sliding deposits static parallel segments that persist thirty seconds after the slide", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
  try {
    const slots = getSlideTrailSlots(fixture.room.stadium);
    assert.equal(slots.length, slideConfig.trail.slotCount);
    const allTrailDiscs = slots.flatMap((slot) => slot.discIds);
    const isVisible = (id) => fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y;
    assert.ok(allTrailDiscs.every((id) => !isVisible(id)), "idle players must have no visible slide segments");
    const ballBefore = fixture.room.getBall();
    await fixture.startSlide(8);
    const launchOrigin = { ...fixture.room.getPlayerDisc(7).pos };
    await fixture.step(2);
    const activeSlots = slots.filter((slot) => slot.discIds.some(isVisible));
    assert.equal(activeSlots.length, 1, "one sliding player occupies one trail slot");
    const slot = activeSlots[0];
    const endpoints = slot.discIds.map((id) => fixture.room.getDisc(id));
    const activePlayer = fixture.room.getPlayerDisc(7);
    for (const [index, disc] of endpoints.entries()) {
      assert.equal(disc.radius, 0);
      assert.equal(disc.invMass, 0);
      assert.equal(disc.cMask, 0);
      assert.equal(disc.cGroup, 0);
      assert.equal(disc.pos.y === slideConfig.trail.hiddenPosition.y, false);
      assert.deepEqual({ ...disc.speed }, index % 2 === 0
        ? { x: 0, y: 0 }
        : { ...activePlayer.speed });
      assert.deepEqual({ ...disc.gravity }, { x: 0, y: 0 });
    }
    const segmentVectors = [[0, 1], [2, 3]].map(([start, end]) => ({
      x: endpoints[end].pos.x - endpoints[start].pos.x,
      y: endpoints[end].pos.y - endpoints[start].pos.y,
    }));
    assert.ok(segmentVectors.every((vector) => Math.abs(vector.x) > 0.1));
    assert.ok(segmentVectors.every((vector) => Math.abs(vector.y) < 0.001),
      "a horizontal slide renders two horizontal lines");
    assert.ok(Math.abs(Math.abs(endpoints[0].pos.y - endpoints[2].pos.y) -
      2 * fixture.room.getPlayerDisc(7).radius) < 0.001,
      "the two skid segments must be separated by exactly the player's diameter");
    assert.ok(Math.abs(endpoints[0].pos.x - launchOrigin.x) < 0.001,
      "the first endpoint must stay at the launch position rather than follow the player");
    const slotDiscIds = new Set(slot.discIds);
    const joints = fixture.room.stadium.joints.filter((joint) =>
      slotDiscIds.has(joint.d0) && slotDiscIds.has(joint.d1));
    assert.equal(joints.length, 2);
    for (const joint of joints) {
      assert.equal(joint.color, slideConfig.trail.color);
      assert.equal(joint.strength, 0, "decorative segments must not constrain native physics");
    }
    while (fixture.state().phase === "sliding") await fixture.step();
    assert.equal(fixture.state().phase, "recovering");
    const recoveryStartEndX = endpoints[1].pos.x;
    assert.ok(slot.discIds.some(isVisible), "the skid visual must remain during recovery");
    await fixture.untilUnlocked();
    assert.ok(endpoints[1].pos.x > recoveryStartEndX,
      "the skid endpoint must follow the remaining slide momentum during recovery");
    assert.ok(endpoints.every((disc) => disc.speed.x === 0 && disc.speed.y === 0),
      "the deposited skid must stop following the player");
    const footprint = endpoints.map((disc) => ({ ...disc.pos }));
    fixture.sendInput(2);
    await fixture.step(10);
    assert.deepEqual(endpoints.map((disc) => ({ ...disc.pos })), footprint,
      "movement after the slide momentum ends must not drag or shrink the deposited footprint");
    await fixture.advanceTime(29999);
    assert.ok(slot.discIds.some(isVisible), "the footprint must last the complete thirty seconds");
    await fixture.advanceTime(1);
    assert.ok(allTrailDiscs.every((id) => !isVisible(id)), "the footprint must expire after thirty real seconds");
    assert.equal(fixture.room.getBall(), ballBefore);
    assert.deepEqual({ ...ballBefore.pos }, { x: 500, y: 250 });
    assert.deepEqual({ ...ballBefore.speed }, { x: 0, y: 0 });
  } finally { fixture.close(); }
});

test("native repeated slides preserve older footprints and pause does not extend their lifetime", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
  try {
    const slots = getSlideTrailSlots(fixture.room.stadium);
    const visible = (slot) => slot.discIds.some((id) =>
      fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y);
    await fixture.startSlide(8);
    await fixture.untilUnlocked();
    const firstSlot = slots.find(visible);
    const firstFootprint = firstSlot.discIds.map((id) => ({ ...fixture.room.getDisc(id).pos }));
    // Begin the second slide without residual motion from the first one's axis.
    fixture.room.setPlayerDiscProperties(7, { xspeed: 0, yspeed: 0 });
    await fixture.startSlide(2);
    await fixture.untilUnlocked();
    assert.equal(slots.filter(visible).length, 2, "a second slide must use a new footprint");
    assert.deepEqual(firstSlot.discIds.map((id) => ({ ...fixture.room.getDisc(id).pos })), firstFootprint);
    fixture.sandbox.setGamePaused(true, 0);
    await fixture.advanceTime(29999);
    assert.equal(slots.filter(visible).length, 2);
    await fixture.advanceTime(1);
    assert.equal(slots.filter(visible).length, 0, "wall-clock cleanup must work while native play is paused");
  } finally { fixture.close(); }
});

test("native kickoff resets retain completed ground marks but game stop clears them", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
  try {
    await fixture.startSlide();
    await fixture.untilUnlocked();
    const slots = getSlideTrailSlots(fixture.room.stadium);
    const visible = () => slots.flatMap((slot) => slot.discIds)
      .filter((id) => fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y);
    const footprint = visible().map((id) => ({ id, pos: { ...fixture.room.getDisc(id).pos } }));
    assert.equal(footprint.length, 4);
    await fixture.advanceTime(10000);
    const rightGoal = fixture.room.stadium.goals.find((goal) => goal.team?.id === 2);
    fixture.sandbox.setDiscProperties(0, 0, {
      x: rightGoal.p0.x - 25, y: 0, xspeed: 12, yspeed: 0,
    }, 0);
    await fixture.step(160);
    assert.equal(fixture.room.gameState.redScore, 1,
      `the real native goal must be scored; ball=${JSON.stringify(fixture.room.getBall()?.pos)}`);
    assert.equal(fixture.room.gameState.state, 0, "the native full kickoff reset must have completed");
    assert.deepEqual(visible().map((id) => ({ id, pos: { ...fixture.room.getDisc(id).pos } })), footprint);
    await fixture.advanceTime(19999);
    assert.equal(visible().length, 4);
    await fixture.advanceTime(1);
    assert.equal(visible().length, 0, "kickoff restoration must not restart a footprint's lifetime");
    await fixture.startSlide();
    await fixture.untilUnlocked();
    assert.equal(visible().length, 4);
    fixture.sandbox.stopGame(0);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false);
    fixture.sandbox.startGame(0);
    assert.equal(visible().length, 0, "a new game must start with a clean ground-mark pool");
  } finally { fixture.close(); }
});

test("charging direction change still produces a visible trail from the committed native velocity", async () => {
  const fixture = createSlideFixture({
    enableBallCurve: false,
    slideConfig: { ...shortTiming, holdSeconds: 0.1, slideSeconds: 0.2 },
  });
  try {
    fixture.sendInput(8);
    await fixture.step(5);
    fixture.sendInput(8 | 16);
    await fixture.step(2);
    fixture.sendInput(2 | 16);
    await fixture.step(3);
    const momentum = { ...fixture.room.getPlayerDisc(7).speed };
    const magnitude = Math.hypot(momentum.x, momentum.y);
    await fixture.step(1);

    assert.equal(fixture.state().phase, "sliding");
    assert.equal(fixture.state().trailSuppressed, false);
    assert.ok(Math.abs(fixture.state().direction.x - momentum.x / magnitude) < 1e-12);
    assert.ok(Math.abs(fixture.state().direction.y - momentum.y / magnitude) < 1e-12);
    const speed = fixture.room.getPlayerDisc(7).speed;
    assert.ok(speed.y > 0 && speed.x > 0,
      `slide must preserve its forward momentum: ${JSON.stringify(speed)}`);
    const trailIds = getSlideTrailSlots(fixture.room.stadium)
      .flatMap((slot) => slot.discIds);
    assert.ok(trailIds.some((id) => (
      fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y
    )), "the first committed slide frame must draw a visible trail despite the charge-direction change");
    const slot = getSlideTrailSlots(fixture.room.stadium).find(slot =>
      slot.discIds.some(id => fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y));
    const start = fixture.room.getDisc(slot.discIds[0]).pos;
    const end = fixture.room.getDisc(slot.discIds[1]).pos;
    assert.ok(Math.hypot(end.x - start.x, end.y - start.y) > 0.1);
    // Native disc-position events use float32; allow their coordinate rounding.
    assert.ok(Math.abs((end.x - start.x) * speed.y - (end.y - start.y) * speed.x) < 0.0001,
      `visual direction must match post-step velocity: ${JSON.stringify({ start, end, speed, momentum })}`);
  } finally { fixture.close(); }
});

for (const direction of [1, 2, 4, 8, 5, 9, 6, 10]) {
  test(`native slide draws a visible growing trail in direction ${direction}`, async () => {
    const fixture = createSlideFixture({ enableBallCurve: false });
    try {
      await fixture.startSlide(direction, Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond));
      const slot = getSlideTrailSlots(fixture.room.stadium).find(slot => slot.discIds.some(id =>
        fixture.room.getDisc(id).pos.y !== slideConfig.trail.hiddenPosition.y));
      assert.ok(slot, "starting a slide must visibly draw its ground mark");
      const extent = () => {
        const start = fixture.room.getDisc(slot.discIds[0]).pos;
        const end = fixture.room.getDisc(slot.discIds[1]).pos;
        return Math.hypot(end.x - start.x, end.y - start.y);
      };
      const initialExtent = extent();
      assert.ok(initialExtent > 0.1);
      await fixture.step(3);
      assert.ok(extent() > initialExtent + 1, "straight sliding must keep growing the visible mark");
    } finally { fixture.close(); }
  });
}

test("native slide locks its direction after activation, keeps its trail, and preserves kick", async () => {
  const kicks = [];
  const fixture = createSlideFixture({
    enableBallCurve: false,
    slideConfig: { ...shortTiming, slideSeconds: 0.2, recoverySeconds: 1.5 },
    handlers: { playerBallKick: (playerId) => kicks.push(playerId) },
  });
  try {
    await fixture.startSlide(8);
    fixture.sendInput(4 | 1 | 16);
    assert.equal(fixture.room.getPlayer(7).input, 16,
      "native direction stays filtered while kick remains available");
    await fixture.step(2);
    const locked = fixture.room.getPlayerDisc(7).speed;
    assert.ok(locked.x > 0 && Math.abs(locked.y) < 0.01,
      `slide must remain on its activated rightward route: ${JSON.stringify(locked)}`);
    assert.deepEqual(fixture.state().direction, { x: 1, y: 0 });
    assert.equal(fixture.state().trailSuppressed, false);
    while (fixture.state().phase === "sliding") {
      await fixture.step();
    }
    assert.equal(fixture.state().phase, "recovering");
    fixture.sendInput(2 | 4);
    await fixture.step();
    const player = fixture.room.getPlayerDisc(7);
    const ball = fixture.room.getBall();
    fixture.sandbox.setDiscProperties(0, 0, {
      x: player.pos.x + player.radius + ball.radius, y: player.pos.y,
      xspeed: 0, yspeed: 0,
    }, 0);
    fixture.sendInput(2 | 4 | 16);
    assert.equal(fixture.room.getPlayer(7).input, 16);
    await fixture.step();
    assert.deepEqual(kicks, [7], "releasing and pressing kick during recovery must kick the ball");
    for (let tick = 0; tick < 80; tick += 1) {
      const disc = fixture.room.getPlayerDisc(7);
      if (fixture.state().trailFinished && disc.speed.x < 0 && disc.speed.y > 0) break;
      await fixture.step();
    }
    const recovering = fixture.room.getPlayerDisc(7);
    assert.equal(fixture.state().phase, "recovering");
    assert.ok(recovering.speed.x < 0 && recovering.speed.y > 0,
      "the player must be able to slowly move and steer while getting up");
    assert.ok(Math.hypot(recovering.speed.x, recovering.speed.y) <= slideConfig.recoveryMaxMoveSpeed + 0.05,
      "recovery control must remain much slower than native running");
    assert.equal(fixture.room.getPlayer(7).input, 16,
      "recovery movement must preserve the held kick bit");
    await fixture.untilUnlocked(120);
    assert.equal(fixture.room.getPlayer(7).input, 2 | 4 | 16,
      "unlock must restore the last requested direction with the held kick");
    assert.equal(fixture.state().requiresRelease, true);
  } finally { fixture.close(); }
});

test("a held kick cannot retrigger a native slide until it is released and pressed again", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
  try {
    await fixture.startSlide();
    await fixture.untilUnlocked();
    await fixture.step(15);
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false);
    fixture.sendInput(8 | 16);
    await fixture.step(6);
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false,
      "repeated held-input packets must not rearm the slide");
    fixture.sendInput(8);
    await fixture.step();
    fixture.sendInput(8 | 16);
    await fixture.step(3);
    assert.equal(fixture.state().phase, "sliding");
  } finally { fixture.close(); }
});

test("native pause freezes slide recovery and restores the original headless avatar and gravity", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
  try {
    fixture.sandbox.setPlayerAvatar(true, "30", 7);
    const disc = fixture.room.getPlayerDisc(7);
    const originalGravity = { ...disc.gravity };
    const originalDamping = disc.damping;
    await fixture.startSlide();
    while (fixture.state().phase === "sliding") await fixture.step();
    await fixture.step();
    const remainingTicks = fixture.state().remainingTicks;
    fixture.sandbox.setGamePaused(true, 0);
    await fixture.step(120);
    assert.equal(fixture.state().phase, "recovering");
    assert.equal(fixture.state().remainingTicks, remainingTicks);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, slideConfig.avatar);
    fixture.sandbox.setGamePaused(false, 0);
    await fixture.untilUnlocked(240);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, "30");
    assert.deepEqual({ ...disc.gravity }, originalGravity);
    assert.equal(disc.damping, originalDamping);
  } finally { fixture.close(); }
});

test("native lifecycle resets remove the slide lock and restore null or custom avatars", async () => {
  for (const event of ["team", "stop", "positions"]) {
    const fixture = createSlideFixture({ enableBallCurve: false, slideConfig: shortTiming });
    try {
      const originalAvatar = event === "team" ? "GK" : null;
      fixture.sandbox.setPlayerAvatar(true, originalAvatar, 7);
      await fixture.startSlide();
      if (event === "team") fixture.sandbox.setPlayerTeam(7, 2, 0);
      else if (event === "stop") fixture.sandbox.stopGame(0);
      else fixture.config.onPositionsReset();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false, event);
      assert.equal(fixture.room.getPlayer(7).headlessAvatar, originalAvatar, event);
      if (fixture.room.gameState) {
        for (const slot of getSlideTrailSlots(fixture.room.stadium)) {
          for (const discId of slot.discIds) {
            assert.equal(fixture.room.getDisc(discId).pos.y,
              slideConfig.trail.hiddenPosition.y, `${event}: trail must be hidden after reset`);
          }
        }
      }
    } finally { fixture.close(); }
  }
});

test("ball contact cannot charge or display a bar during native sliding and recovery", async () => {
  const fixture = createSlideFixture({ slideConfig: shortTiming });
  try {
    async function placeBallAtContact() {
      const player = fixture.room.getPlayerDisc(7);
      fixture.sandbox.setDiscProperties(0, 0, {
        x: player.pos.x + 25, y: player.pos.y, xspeed: 0, yspeed: 0,
      }, 0);
      await fixture.step();
    }
    const [chargeBar] = getChargeBarLayers(fixture.room.stadium, curveConfig.chargeBar);
    assert.ok(chargeBar, "V11 bar is found from its joints, not a fixed disc index");
    for (let tick = 0; tick < 50; tick += 1) await placeBallAtContact();
    assert.ok(fixture.config.ballCurveSystem.getState().players.get(7).contactTicks >= 45);
    assert.equal(fixture.room.getDisc(chargeBar.startDiscId + 1).pos.x
      - fixture.room.getDisc(chargeBar.startDiscId).pos.x, curveConfig.chargeBar.width);
    // Start the slide away from the ball: a successful ordinary kick now consumes
    // this hold instead of arming the slide.
    fixture.sandbox.setDiscProperties(0, 0, { x: 500, y: 250, xspeed: 0, yspeed: 0 }, 0);
    await fixture.startSlide();
    for (let tick = 0; tick < 15; tick += 1) {
      await placeBallAtContact();
      assert.equal(fixture.config.slideSystem.isPlayerLocked(7), true);
      assert.equal(fixture.config.ballCurveSystem.getState().players.get(7)?.contactTicks ?? 0, 0,
        "locked player must not start a new charge");
      for (let endpoint = 0; endpoint < 3; endpoint += 1) {
        const barDisc = fixture.room.getDisc(chargeBar.startDiscId + endpoint);
        assert.deepEqual({ ...barDisc.pos }, { ...fixture.room.getDisc(chargeBar.startDiscId).pos });
        assert.deepEqual({ ...barDisc.speed }, { x: 0, y: 0 });
      }
    }
  } finally { fixture.close(); }
});

test("standard slide events keep a second native physics engine synchronized through launch and recovery", async () => {
  const fixture = createSlideFixture({ enableBallCurve: false });
  const mirror = API.Room.sandbox({}, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  mirror.setSimulationSpeed(0);
  try {
    fixture.sandbox.setPlayerAvatar(true, "30", 7);
    mirror.useSnapshot(fixture.sandbox.takeSnapshot());
    const originalProperties = fixture.room.setPlayerDiscProperties;
    fixture.room.setPlayerDiscProperties = (id, properties) => {
      originalProperties(id, properties);
      mirror.setDiscProperties(id, 1, properties, 0);
    };
    const originalDiscProperties = fixture.room.setDiscProperties;
    fixture.room.setDiscProperties = (id, properties) => {
      originalDiscProperties(id, properties);
      mirror.setDiscProperties(id, 0, properties, 0);
    };
    const originalAvatar = fixture.room.setPlayerAvatar;
    fixture.room.setPlayerAvatar = (id, value, headless) => {
      originalAvatar(id, value, headless);
      mirror.setPlayerAvatar(headless, value, id);
    };
    const originalSyntheticInput = fixture.room.fakeSendPlayerInput;
    fixture.room.fakeSendPlayerInput = (input, id) => {
      const filtered = originalSyntheticInput(input, id);
      mirror.playerInput(filtered, id);
      return filtered;
    };
    function inputBoth(input) {
      const filtered = fixture.sendInput(input);
      mirror.playerInput(filtered, 7);
    }
    let frame = 0;
    async function stepBoth(count = 1) {
      for (let tick = 0; tick < count; tick += 1) {
        fixture.sandbox.runSteps(1);
        mirror.runSteps(1);
        await Promise.resolve();
        await Promise.resolve();
        frame += 1;
        const host = fixture.room.getPlayer(7);
        const client = mirror.state.getPlayer(7);
        for (const field of ["pos", "speed", "gravity"]) {
          assert.deepEqual({ ...host.disc[field] }, { ...client.disc[field] },
            `frame=${frame}, player ${field} must match using only native events`);
        }
        assert.equal(host.input, client.input, `frame=${frame}, input`);
        assert.equal(host.headlessAvatar, client.headlessAvatar, `frame=${frame}, avatar`);
        const decorativeIds = new Set(fixture.writes
          .filter((write) => write.kind === "disc").map((write) => write.id));
        for (const discId of decorativeIds) {
          const hostDisc = fixture.room.getDisc(discId);
          const clientDisc = mirror.gameState.physicsState.discs[discId];
          for (const field of ["pos", "speed", "gravity"]) {
            assert.deepEqual({ ...hostDisc[field] }, { ...clientDisc[field] },
              `frame=${frame}, decorative disc=${discId} ${field} must stay synchronized`);
          }
        }
      }
    }

    inputBoth(8 | 2);
    await stepBoth(5);
    inputBoth(8 | 2 | 16);
    await stepBoth(Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond));
    assert.equal(fixture.state().phase, "sliding");
    const launch = { ...fixture.room.getPlayerDisc(7).speed };
    let previousSpeed = Math.hypot(launch.x, launch.y);
    let peakSpeed = previousSpeed;
    assert.ok(previousSpeed < slideConfig.launchSpeed / 2,
      "both engines must begin from native velocity instead of a launch teleport");
    assert.equal(mirror.state.getPlayer(7).input, 16);
    assert.equal(mirror.state.getPlayer(7).headlessAvatar, slideConfig.avatar);

    const launchChanges = [];
    while (fixture.state().phase === "sliding") {
      await stepBoth();
      const speed = Math.hypot(...Object.values(fixture.room.getPlayerDisc(7).speed));
      launchChanges.push(Math.abs(speed - previousSpeed));
      previousSpeed = speed;
      peakSpeed = Math.max(peakSpeed, speed);
    }
    assert.ok(Math.max(...launchChanges) < 1,
      "standard velocity events must distribute launch acceleration across frames");
    assert.ok(Math.abs(peakSpeed - slideConfig.launchSpeed) < 0.1,
      "the synchronized launch curve must reach the configured peak speed");
    assert.deepEqual({ ...fixture.room.getPlayerDisc(7).gravity }, { x: 0, y: 0 });

    // Recovery keeps kick while its direction bits are handled through bounded
    // slow steering after native damping has reduced the slide momentum.
    inputBoth(4 | 1 | 16);
    let observedNaturalDamping = false;
    let observedRecoveryMovement = false;
    const recoveryTicks = Math.round(slideConfig.recoverySeconds * slideConfig.ticksPerSecond);
    let recoveringTicks = 0;
    while (fixture.config.slideSystem.isPlayerLocked(7)) {
      if (fixture.state().phase === "recovering") {
        recoveringTicks += 1;
        if (recoveringTicks === 5) inputBoth(4 | 2 | 16);
      }
      await stepBoth();
      const disc = fixture.room.getPlayerDisc(7);
      const speed = Math.hypot(disc.speed.x, disc.speed.y);
      if (fixture.state().phase === "sliding") {
        assert.equal(fixture.room.getPlayer(7).input, 16,
          "the captured route must stay locked while kick remains native");
        peakSpeed = Math.max(peakSpeed, speed);
      }
      previousSpeed = speed;
      if (fixture.state().phase === "recovering") {
        observedNaturalDamping ||= speed < peakSpeed;
        assert.deepEqual({ ...disc.gravity }, { x: 0, y: 0 },
          "recovery must never use extrapolation-sensitive gravity braking");
        assert.equal(fixture.room.getPlayer(7).input, 16);
        if (fixture.state().remainingTicks < recoveryTicks / 2) {
          assert.ok(speed > slideConfig.recoveryMinMoveSpeed * 0.9,
            "late recovery must allow a small amount of movement");
          assert.ok(speed <= slideConfig.recoveryMaxMoveSpeed + 0.001,
            "late recovery movement must stay below its slow speed cap");
          assert.ok(disc.speed.x < 0 && disc.speed.y > 0,
            "the latest requested direction must steer recovery movement");
          observedRecoveryMovement = true;
        }
      }
    }
    assert.equal(observedNaturalDamping, true);
    assert.equal(observedRecoveryMovement, true);
    assert.ok(Math.abs(peakSpeed - slideConfig.launchSpeed) < 0.1,
      "the synchronized launch must use the configured slide speed");
    assert.equal(fixture.config.slideSystem.isPlayerLocked(7), false);
    assert.equal(fixture.room.getPlayer(7).input, 4 | 2 | 16);
    assert.equal(fixture.room.getPlayer(7).headlessAvatar, "30");
    assert.deepEqual({ ...fixture.room.getPlayerDisc(7).gravity }, { x: 0, y: 0 });
    await stepBoth();
    assert.ok(fixture.room.getPlayerDisc(7).speed.x < 0);
    assert.ok(fixture.room.getPlayerDisc(7).speed.y > 0);
    await fixture.advanceTime(30000);
    await stepBoth();
    for (const slot of getSlideTrailSlots(fixture.room.stadium)) {
      for (const id of slot.discIds) {
        assert.equal(fixture.room.getDisc(id).pos.y, slideConfig.trail.hiddenPosition.y,
          "standard expiration events must also synchronize on the second engine");
      }
    }
  } finally { fixture.close(); mirror.destroy(); }
});
