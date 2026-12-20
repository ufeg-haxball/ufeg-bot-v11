const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createSlideSystem,
} = require("../../src/football/players/slide.system");
const slideConfig = require("../../config/rules/slide.config");

const OperationType = { SendInput: 4, SendChat: 5 };
const holdTicks = Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond);
const slideTicks = Math.round(slideConfig.slideSeconds * slideConfig.ticksPerSecond);
const recoveryTicks = Math.round(slideConfig.recoverySeconds * slideConfig.ticksPerSecond);

function createDisc() {
  return {
    pos: { x: -500, y: -250 },
    speed: { x: 1, y: 0 },
    gravity: { x: 0, y: 0 },
    damping: 0.96,
    radius: 15,
    invMass: 0.5,
    cMask: 63,
    cGroup: 2,
  };
}

function createFixture({ config = {}, deferred = false, getLanguage, scheduleTimeout, cancelTimeout } = {}) {
  const players = [7, 9].map((id) => ({
    id,
    team: { id: id === 7 ? 1 : 2 },
    input: 0,
    isKicking: false,
    avatar: "30",
    headlessAvatar: null,
    disc: createDisc(),
  }));
  const ball = { pos: { x: 10000, y: 10000 }, radius: 10 };
  const updates = [];
  const syntheticInputs = [];
  const pending = [];
  const starts = [];
  const ballContacts = [];
  const collisions = [];
  const announcements = [];
  let system;
  let dispatchDepth = 0;
  let maximumDispatchDepth = 0;
  let clock = 1000;

  function dispatch(input, playerId = 7) {
    dispatchDepth += 1;
    maximumDispatchDepth = Math.max(maximumDispatchDepth, dispatchDepth);
    assert.ok(dispatchDepth < 5, "synthetic input must not recurse indefinitely");
    try {
      const message = { byId: playerId, input };
      const accepted = system.handleOperationReceived(OperationType.SendInput, message);
      if (accepted !== false) {
        const player = room.getPlayer(playerId);
        if (player) {
          player.input = message.input;
          player.isKicking = (message.input & 16) !== 0;
        }
      }
      return { accepted, input: message.input };
    } finally {
      dispatchDepth -= 1;
    }
  }

  const room = {
    sendAnnouncement: (...args) => announcements.push(args),
    players,
    stadium: { playerPhysics: { damping: 0.96, kickingDamping: 0.96, acceleration: 0.11 } },
    gameState: { state: 1, pauseGameTickCounter: 0 },
    getPlayer: (id) => players.find((player) => player.id === id),
    getPlayerDisc: (id) => room.getPlayer(id)?.disc,
    getBall: () => ball,
    setPlayerDiscProperties(id, properties) {
      const player = room.getPlayer(id);
      if (!player?.disc) return;
      updates.push({ id, ...properties });
      for (const [key, value] of Object.entries(properties)) {
        if (key === "xspeed") player.disc.speed.x = value;
        else if (key === "yspeed") player.disc.speed.y = value;
        else if (key === "xgravity") player.disc.gravity.x = value;
        else if (key === "ygravity") player.disc.gravity.y = value;
        else if (key === "x") player.disc.pos.x = value;
        else if (key === "y") player.disc.pos.y = value;
        else player.disc[key] = value;
      }
    },
    setPlayerAvatar(id, avatar, headless) {
      const player = room.getPlayer(id);
      if (player) player[headless ? "headlessAvatar" : "avatar"] = avatar;
    },
    fakeSendPlayerInput(input, id) {
      syntheticInputs.push({ id, input });
      dispatch(input, id);
    },
  };
  let currentRoom = room;
  system = createSlideSystem({
    getLanguage, scheduleTimeout, cancelTimeout,
    getRoom: () => currentRoom,
    now: () => clock,
    // Optional cooldown behavior is tested independently of production's one-second setting.
    // These regressions exercise the retained smooth profile. The production
    // replay profile has independent native-physics tests.
    config: { ...slideConfig, motionProfile: 'smooth', cooldownSeconds: 30, penaltyAreaCooldownSeconds: 10, ...config },
    OperationType,
    runAfterGameTick: deferred
      ? (callback) => pending.push(callback)
      : (callback) => callback(),
    onSlideStart: (...args) => starts.push(args),
    onSlideBallContact: (event) => ballContacts.push(event),
    onSlidePlayerCollision: (event) => collisions.push(event),
  });

  function tick(count = 1) {
    for (let index = 0; index < count; index += 1) system.handleGameTick();
  }

  function stepNativeMotion(count = 1) {
    for (let index = 0; index < count; index += 1) {
      for (const player of players) {
        const disc = player.disc;
        if (!disc) continue;
        const dx = Number(Boolean(player.input & 8)) - Number(Boolean(player.input & 4));
        const dy = Number(Boolean(player.input & 2)) - Number(Boolean(player.input & 1));
        const magnitude = Math.hypot(dx, dy);
        const acceleration = magnitude ? room.stadium.playerPhysics.acceleration / magnitude : 0;
        disc.speed.x += dx * acceleration;
        disc.speed.y += dy * acceleration;
        disc.pos.x += disc.speed.x;
        disc.pos.y += disc.speed.y;
        disc.speed.x = (disc.speed.x + disc.gravity.x) * disc.damping;
        disc.speed.y = (disc.speed.y + disc.gravity.y) * disc.damping;
      }
      // Production callbacks commit after native integration; the new gravity
      // belongs to the following physics frame rather than the current one.
      tick();
      if (deferred) for (const callback of pending.splice(0)) callback();
    }
  }

  return {
    room,
    player: players[0],
    opponent: players[1],
    ball,
    system,
    updates,
    syntheticInputs,
    starts,
    ballContacts,
    collisions,
    announcements,
    input: dispatch,
    tick,
    advanceTime(milliseconds) { clock += milliseconds; },
    stepNativeMotion,
    flush() {
      for (const callback of pending.splice(0)) callback();
    },
    replaceRoom(nextRoom) { currentRoom = nextRoom; },
    get maximumDispatchDepth() { return maximumDispatchDepth; },
    start(input = 24) {
      dispatch(input);
      tick(holdTicks);
      if (deferred) this.flush();
      assert.equal(system.isPlayerLocked(7), true);
    },
  };
}

test("slide requires a full continuous kick hold and leaves short kicks unchanged", () => {
  const fixture = createFixture();
  const originalDisc = structuredClone(fixture.player.disc);
  fixture.input(24);
  fixture.tick(holdTicks - 1);
  assert.equal(fixture.system.isPlayerLocked(7), false);
  assert.deepEqual(fixture.player.disc, originalDisc);
  assert.equal(fixture.player.headlessAvatar, null);
  fixture.input(8);
  fixture.tick();
  fixture.input(24);
  fixture.tick(holdTicks - 1);
  assert.equal(fixture.starts.length, 0, "releasing kick resets the hold timer");
  fixture.tick();
  assert.equal(fixture.starts.length, 1);
  assert.equal(fixture.system.isPlayerLocked(7), true);
  assert.deepEqual(fixture.player.disc.speed, { x: 1, y: 0 },
    "slide start must not teleport the player by replacing velocity");
  assert.equal(fixture.player.disc.gravity.x, 0,
    "launch must not use temporary gravity that high extrapolation predicts too far");
  assert.equal(fixture.player.disc.gravity.y, 0);
  assert.equal(fixture.updates.some((update) =>
    "x" in update || "y" in update || "xspeed" in update || "yspeed" in update), false,
  "slide launch must never write position or velocity directly");
  assert.equal(fixture.player.headlessAvatar, slideConfig.avatar);
  assert.equal(fixture.player.avatar, "30");
  assert.equal(fixture.player.input, 16,
    "slide activation must lock the route while preserving kick");
});

test("production replay slide requires thirty-three ticks of continuous kick hold", () => {
  assert.equal(slideConfig.motionProfile, 'replay');
  assert.equal(holdTicks, 33);
});

test('match slide cooldown follows the configured field and own penalty area durations', () => {
  for (const [position, seconds] of [[{ x: 0, y: 0 }, slideConfig.cooldownSeconds],
    [{ x: -1300, y: 0 }, slideConfig.penaltyAreaCooldownSeconds]]) {
    const f = createFixture({ config: slideConfig }); f.player.disc.pos = position;
    f.start();
    assert.equal(f.system.getCooldownRemainingSeconds(7), seconds);
  }
});

for (const language of ['tr', 'en']) for (const ownArea of [false, true]) {
  test(`${language} slide cooldown warns only once per cooldown (${ownArea ? 'own area' : 'field'})`, () => {
    const timers = new Set();
    const f = createFixture({ getLanguage: () => language,
      scheduleTimeout(fn) { timers.add(fn); return fn; }, cancelTimeout: fn => timers.delete(fn) });
    f.player.name = '[7] Demo';
    if (ownArea) f.player.disc.pos = { x: -1300, y: 0 };
    f.start(); f.tick(slideTicks + recoveryTicks + 2);
    f.input(8); f.input(24); f.tick(holdTicks - 1);
    assert.equal(f.announcements.length, 0, 'ordinary short kick should not warn');
    f.tick();
    assert.equal(f.announcements.length, 1);
    const [message, recipient, color, style, sound] = f.announcements[0];
    assert.ok(message.startsWith('⏳ @Demo,'));
    assert.ok(message.includes(String(ownArea ? 10 : 30)));
    assert.ok(message.includes(language === 'tr' ? 'kullanılabilir' : 'is limited'));
    if (ownArea) assert.ok(message.includes(language === 'tr' ? 'kendi ceza sahanda' : 'in your own penalty area'));
    assert.equal(recipient, 7); assert.equal(color, 0xd7d7d7);
    assert.equal(style, 'normal'); assert.equal(sound, 0);
    assert.equal(f.player.headlessAvatar, '⌛');
    f.tick(100); f.input(8); f.input(24); f.tick(holdTicks);
    assert.equal(f.announcements.length, 1);
    for (const callback of [...timers]) callback();
    assert.equal(f.player.headlessAvatar, '30', 'temporary emoji restores the previous avatar');
    f.system.resetAll(); f.input(8); f.input(24); f.tick(holdTicks);
    assert.equal(f.announcements.length, 1, 'stoppage must not reset one-time suppression');
    f.advanceTime((ownArea ? 10 : 30) * 1000);
    f.input(8); f.start(); f.tick(slideTicks + recoveryTicks + 2);
    f.input(8); f.input(24); f.tick(holdTicks);
    assert.equal(f.announcements.length, 2, 'the next actual slide gets a new warning allowance');
    f.system.resetAll({ clearCooldowns: true });
    assert.equal(timers.size, 0);
  });
}

test('cooldown warning cannot replace a disciplinary avatar, and leave cancels its timer', () => {
  const { createPlayerAvatarSystem } = require('../../src/football/players/player-avatar.system');
  const timers = new Set();
  const f = createFixture({ scheduleTimeout(fn) { timers.add(fn); return fn; },
    cancelTimeout: fn => timers.delete(fn) });
  f.start(); f.tick(slideTicks + recoveryTicks + 2);
  f.input(8); f.input(24); f.tick(holdTicks);
  assert.equal(f.player.headlessAvatar, '⌛');
  f.system.handlePlayerLeave(7);
  assert.equal(timers.size, 0); assert.equal(f.player.headlessAvatar, '30');
  const avatars = createPlayerAvatarSystem({ getRoom: () => f.room });
  avatars.set(7, 'card', '🟨'); avatars.set(7, 'cooldown', '⌛');
  assert.equal(f.player.headlessAvatar, '🟨');
  avatars.clear(7, 'cooldown'); avatars.clear(7, 'card');
  assert.equal(f.player.headlessAvatar, '30');
});

for (const teamId of [1, 2]) for (const [x, y, areaSeconds] of [
  [0, 0, 30], [1119.99, 0, 30], [-1119.99, 0, 30], [1300, 550.01, 30],
  [-1300, -550.01, 30], [1740.01, 0, 30], [-1740.01, 0, 30],
  [1300, 0, 10], [-1300, 0, 10], [1120, -550, 10], [-1120, 550, 10],
  [1740, 550, 10], [-1740, -550, 10],
]) {
  const seconds = areaSeconds === 10 && (teamId === 1 ? x < 0 : x > 0) ? 10 : 30;
  test(`team ${teamId} slide starting at (${x}, ${y}) gets ${seconds} seconds of cooldown`, () => {
    const f = createFixture();
    f.player.team = { id: teamId };
    f.player.disc.pos = { x, y };
    f.start();
    assert.equal(f.system.getCooldownRemainingSeconds(7), seconds);
    f.tick(slideTicks + recoveryTicks + 2);
    f.player.disc.pos = { x: seconds === 30 ? (teamId === 1 ? -1300 : 1300) : 0, y: 0 };
    f.input(8); f.input(24); f.tick(holdTicks);
    assert.equal(f.starts.length, 1, 'moving into/out of a penalty area cannot change the existing cooldown');
    assert.equal(f.player.input, 24, 'ordinary movement and kick are not filtered during cooldown');
    f.advanceTime(seconds * 1000 - 1); f.tick(holdTicks);
    assert.equal(f.starts.length, 1, 'the complete cooldown is required');
    f.advanceTime(1); f.tick(holdTicks - 1);
    assert.equal(f.starts.length, 1, 'charging cannot accumulate during cooldown');
    f.tick(); assert.equal(f.starts.length, 2);
  });
}

for (const action of ['restart', 'goal', 'teamChange']) {
  test(`${action} cleanup does not erase an active slide cooldown`, () => {
    const f = createFixture(); f.start();
    f.advanceTime(5000);
    if (action === 'restart') f.system.resetAll({ clearTrails: false, restoreTrails: false });
    else if (action === 'goal') f.system.resetAll({ clearTrails: false });
    else f.system.handlePlayerTeamChange(7);
    assert.equal(f.system.isPlayerLocked(7), false);
    assert.equal(f.system.getCooldownRemainingSeconds(7), 25);
    f.input(8); f.input(24); f.tick(holdTicks);
    assert.equal(f.starts.length, 1);
  });
}

test('slide cooldown is per player, advances during pause, and clears for a new match', () => {
  const f = createFixture(); f.start();
  f.input(24, 9); f.tick(holdTicks);
  assert.equal(f.starts.length, 2, 'another player has an independent cooldown');
  f.system.handleGamePauseChange(true); f.advanceTime(10000);
  assert.equal(f.system.getCooldownRemainingSeconds(7), 20);
  assert.equal(f.system.getCooldownRemainingSeconds(9), 20);
  f.system.resetAll({ clearCooldowns: true });
  assert.equal(f.system.getCooldownRemainingSeconds(7), 0);
  assert.equal(f.system.getCooldownRemainingSeconds(9), 0);
  f.start(); assert.equal(f.starts.length, 3);
  f.system.handlePlayerLeave(7);
  assert.equal(f.system.getCooldownRemainingSeconds(7), 0);
});

test('a pending launch cancelled by a native kick never consumes the slide cooldown', () => {
  const f = createFixture({ deferred: true });
  f.input(24); f.tick(holdTicks);
  assert.equal(f.starts.length, 0);
  f.player.isKicking = false;
  f.system.handlePlayerBallKick(7); f.flush();
  assert.equal(f.starts.length, 0);
  assert.equal(f.system.getCooldownRemainingSeconds(7), 0);
});

test("a successful disc kick consumes the hold until the player releases kick", () => {
  const fixture = createFixture();
  fixture.input(24);
  fixture.tick(holdTicks - 1);
  const disc = structuredClone(fixture.player.disc);
  fixture.player.isKicking = false;
  fixture.system.handlePlayerBallKick(7);
  assert.equal(fixture.system.getState().players.get(7).holdTicks, 0);
  assert.equal(fixture.system.getState().players.get(7).requiresRelease, true);
  fixture.tick(holdTicks * 2);
  assert.equal(fixture.starts.length, 0);
  assert.deepEqual(fixture.player.disc, disc);
  assert.equal(fixture.input(24).input, 8, "holding or steering cannot rearm the consumed kick");
  fixture.input(8);
  fixture.input(24);
  fixture.tick(holdTicks);
  assert.equal(fixture.starts.length, 1, "a fresh kick press can slide again");
});

test("native consumed kick cancels the hold even if no kick callback was delivered", () => {
  const fixture = createFixture();
  fixture.input(24);
  fixture.tick(holdTicks - 1);
  fixture.player.isKicking = false;
  fixture.tick();
  assert.equal(fixture.system.getState().players.get(7).requiresRelease, true);
  assert.equal(fixture.system.getState().players.get(7).holdTicks, 0);
  fixture.tick(holdTicks * 2);
  assert.equal(fixture.starts.length, 0);
  assert.equal(fixture.player.headlessAvatar, null);
  assert.deepEqual(fixture.player.disc.speed, { x: 1, y: 0 });
});

test("a successful kick on the threshold tick cancels a deferred slide before launch", () => {
  const fixture = createFixture({ deferred: true });
  const disc = structuredClone(fixture.player.disc);
  fixture.input(24);
  fixture.tick(holdTicks);
  assert.equal(fixture.system.getState().players.get(7).phase, "pending");
  assert.equal(fixture.starts.length, 0, "slide effects wait for the native kick outcome");
  fixture.player.isKicking = false;
  fixture.system.handlePlayerBallKick(7);
  fixture.flush();
  assert.equal(fixture.system.getState().players.get(7).phase, "idle");
  assert.equal(fixture.system.getState().players.get(7).requiresRelease, true);
  assert.equal(fixture.system.isPlayerLocked(7), false);
  assert.equal(fixture.starts.length, 0);
  assert.equal(fixture.updates.length, 0);
  assert.equal(fixture.syntheticInputs.length, 0);
  assert.equal(fixture.player.headlessAvatar, null);
  assert.deepEqual(fixture.player.disc, disc);
});

test("standing players cannot slide until directional movement actually begins", () => {
  const fixture = createFixture();
  fixture.player.disc.speed = { x: 0, y: 0 };
  fixture.input(24);
  fixture.tick(holdTicks + 60);
  assert.equal(fixture.starts.length, 0);
  assert.equal(fixture.system.isPlayerLocked(7), false);
  fixture.player.disc.speed = { x: 0.4, y: 0 };
  fixture.tick();
  assert.equal(fixture.starts.length, 1, "the existing hold can trigger once movement starts");
});

test("kick-only input does not turn residual momentum into a slide", () => {
  const fixture = createFixture();
  fixture.input(16);
  fixture.tick(holdTicks + 30);
  assert.equal(fixture.starts.length, 0);
  assert.deepEqual(fixture.player.disc.speed, { x: 1, y: 0 });
});

test("launch captures the latest real velocity without changing it on the activation frame", () => {
  for (const velocity of [{ x: -2, y: 0 }, { x: 0, y: -2 }, { x: 2, y: -2 }]) {
    const fixture = createFixture();
    fixture.input(24);
    fixture.tick(holdTicks - 1);
    fixture.player.disc.speed = velocity;
    // The input still says right: momentum at the trigger is the slide direction.
    fixture.tick();
    const speed = fixture.player.disc.speed;
    assert.deepEqual(speed, velocity, "triggering a slide must not replace native velocity");
    assert.deepEqual(fixture.player.disc.gravity, { x: 0, y: 0 });
    assert.ok(fixture.system.getState().players.get(7).launchImpulse > 0,
      "the captured direction must prepare a distributed launch impulse");
  }
});

test("launch impulse is distributed over the full slide without gravity or a velocity snap", () => {
  const fixture = createFixture();
  fixture.start();
  const speeds = [Math.hypot(fixture.player.disc.speed.x, fixture.player.disc.speed.y)];
  for (let tick = 0; tick < slideTicks; tick += 1) {
    fixture.stepNativeMotion();
    speeds.push(Math.hypot(fixture.player.disc.speed.x, fixture.player.disc.speed.y));
  }
  const changes = speeds.slice(1).map((speed, index) => Math.abs(speed - speeds[index]));
  assert.ok(Math.max(...changes) < 1,
    `no frame may replace velocity with a large jump, changes=${changes.join(",")}`);
  assert.ok(Math.abs(Math.max(...speeds) - slideConfig.launchSpeed) < 0.01,
    "the smooth impulse envelope must reach the configured peak speed");
  assert.equal(fixture.updates.some((update) => "x" in update || "y" in update), false,
    "slide must never write player position");
  assert.equal(fixture.updates.some((update) => "xgravity" in update || "ygravity" in update), false,
    "slide must not create an extrapolated gravity discontinuity");
  assert.deepEqual(fixture.player.disc.gravity, { x: 0, y: 0 },
    "ordinary gravity must remain untouched throughout the launch");
});

test("sliding locks its route after activation and keeps its trail", () => {
  const fixture = createFixture();
  fixture.start();
  const ignoredDirection = fixture.input(17);
  assert.equal(ignoredDirection.accepted, true);
  assert.equal(ignoredDirection.input, 16);
  assert.equal(fixture.player.input, 16);
  assert.deepEqual(fixture.system.getState().players.get(7).direction, { x: 1, y: 0 });
  assert.equal(fixture.system.getState().players.get(7).trailSuppressed, false);
  assert.ok(fixture.player.disc.speed.x > 0);
  assert.ok(Math.abs(fixture.player.disc.speed.y) < 0.000001,
    "direction input after activation must not turn the slide");
  const released = fixture.input(1);
  assert.equal(released.input, 0,
    "native movement stays filtered while the system controls the slide");
  const heldAgain = fixture.input(17);
  assert.equal(heldAgain.input, 16,
    "kick remains available while the activated route stays locked");
  fixture.tick(slideTicks + 1);
  assert.equal(fixture.system.getState().players.get(7).phase, "recovering");
  assert.equal(fixture.player.input, 16, "recovery must preserve the held kick bit");
  fixture.tick(recoveryTicks + 2);
  assert.equal(fixture.system.isPlayerLocked(7), false);
  assert.equal(fixture.player.input, 17, "natural unlock must restore the latest direction and held kick");
  assert.equal(fixture.player.headlessAvatar, null);
  fixture.tick(holdTicks * 2);
  assert.equal(fixture.starts.length, 1, "one held press cannot repeatedly slide");
  fixture.input(1);
  fixture.player.disc.speed = { x: 0, y: -1 };
  fixture.advanceTime(30000);
  fixture.input(17);
  fixture.tick(holdTicks);
  assert.equal(fixture.starts.length, 2, "release and another hold rearms the slide");
  assert.ok(fixture.maximumDispatchDepth < 5);
});

test("the activated direction stays locked through the final slide tick", () => {
  const fixture = createFixture();
  fixture.start();
  fixture.input(17);
  fixture.tick(slideTicks);
  assert.equal(fixture.system.getState().players.get(7).phase, "sliding");
  assert.deepEqual(fixture.system.getState().players.get(7).direction, { x: 1, y: 0 });
  assert.equal(fixture.system.getState().players.get(7).trailSuppressed, false);
  assert.equal(fixture.player.input, 16,
    "the final slide frame keeps native steering filtered while preserving kick");
  fixture.tick();
  assert.equal(fixture.system.getState().players.get(7).phase, "recovering");
  assert.equal(fixture.player.input, 16,
    "recovery must continue preserving kick while the remaining momentum is controlled");
});

test("last-millisecond input changes cannot snap existing momentum to a new axis", () => {
  const redirected = createFixture();
  redirected.input(8 | 16);
  redirected.tick(holdTicks - 1);
  redirected.input(4 | 2 | 16);
  redirected.tick();
  const direction = redirected.system.getState().players.get(7).direction;
  assert.ok(direction.x > 0.99 && Math.abs(direction.y) < 0.001,
    "the actual forward momentum rather than the last input must determine the slide axis");
  assert.deepEqual(redirected.player.disc.speed, { x: 1, y: 0 },
    "activation must not replace the velocity vector");
  assert.equal(redirected.system.getState().players.get(7).trailSuppressed, false);
  assert.equal(redirected.player.input, 16);
});

test("late lateral input gives a bounded curved slide rather than a 90-degree snap", () => {
  const f = createFixture();
  f.start(24);
  const origin = { ...f.player.disc.pos };
  f.input(17); // slide right while requesting upward motion
  const angles = [];
  for (let i = 0; i < slideTicks; i++) {
    f.stepNativeMotion();
    const velocity = f.player.disc.speed;
    angles.push(Math.atan2(velocity.y, velocity.x));
    assert.ok(velocity.x > 0, "the old forward momentum cannot vanish");
  }
  const changes = angles.slice(1).map((angle, i) => Math.abs(angle - angles[i]));
  assert.ok(Math.max(...changes) < 0.2, "no abrupt angular steering step is permitted");
  assert.ok(Math.abs(Math.min(...angles)) > 0.07, "the input must create a small side movement");
  assert.ok(Math.abs(Math.min(...angles)) <= (31 * Math.PI / 180),
    "the slide may not rotate beyond its initial-axis limit");
  assert.ok(f.player.disc.pos.x > origin.x + 15);
  assert.ok(f.player.disc.pos.y < origin.y - 2);
});

test("recovery permits gentle steering that strengthens while the player stands up", () => {
  const fixture = createFixture();
  fixture.player.headlessAvatar = "GK";
  fixture.start();
  fixture.tick(slideTicks + 1);
  assert.equal(fixture.system.getState().players.get(7).phase, "recovering");
  fixture.player.disc.speed = { x: 0, y: 0 };
  const steering = fixture.input(20);
  assert.equal(steering.accepted, true);
  assert.equal(steering.input, 16, "recovery keeps kick while native directions stay controlled");
  fixture.stepNativeMotion(10);
  const initialSpeed = Math.hypot(fixture.player.disc.speed.x, fixture.player.disc.speed.y);
  assert.ok(fixture.player.disc.speed.x < 0, "the held left direction is accepted during recovery");
  assert.ok(initialSpeed > 0.1 && initialSpeed < 0.4, "initial recovery motion is deliberately slow");
  fixture.stepNativeMotion(115);
  const laterSpeed = Math.hypot(fixture.player.disc.speed.x, fixture.player.disc.speed.y);
  assert.ok(laterSpeed > initialSpeed + 0.25, "steering strength grows as recovery progresses");
  assert.ok(laterSpeed <= slideConfig.recoveryMaxMoveSpeed + 0.001);
  assert.equal(fixture.player.input, 16);
  assert.equal(fixture.system.isPlayerLocked(7), true);
  fixture.tick(recoveryTicks - 125);
  assert.equal(fixture.player.headlessAvatar, "GK");
  assert.equal(fixture.player.avatar, "30");
  assert.equal(fixture.player.input, 20);
  assert.equal(fixture.player.isKicking, true, "natural unlock preserves a kick that is still held");
});

test("recovery normalizes diagonal steering and gently brakes when directions are released", () => {
  const cardinal = createFixture();
  const diagonal = createFixture();
  for (const [fixture, input] of [[cardinal, 4], [diagonal, 5]]) {
    fixture.start();
    fixture.input(input);
    fixture.tick(slideTicks + 1);
    fixture.player.disc.speed = { x: 0, y: 0 };
    fixture.player.disc.gravity = { x: 0, y: 0 };
  }
  cardinal.input(4);
  diagonal.input(5);
  cardinal.stepNativeMotion(40);
  diagonal.stepNativeMotion(40);
  const cardinalSpeed = Math.hypot(cardinal.player.disc.speed.x, cardinal.player.disc.speed.y);
  const diagonalSpeed = Math.hypot(diagonal.player.disc.speed.x, diagonal.player.disc.speed.y);
  assert.ok(Math.abs(cardinalSpeed - diagonalSpeed) < 1e-10, "diagonals do not move faster");
  assert.ok(diagonal.player.disc.speed.x < 0 && diagonal.player.disc.speed.y < 0);
  const priorX = diagonal.player.disc.speed.x;
  diagonal.input(0);
  diagonal.stepNativeMotion();
  assert.ok(diagonal.player.disc.speed.x < 0,
    "releasing a direction must preserve momentum on its first frame");
  diagonal.stepNativeMotion(5);
  assert.ok(diagonal.player.disc.speed.x > priorX && diagonal.player.disc.speed.x < 0,
    "smoothed steering must gently brake after release");
  diagonal.stepNativeMotion(30);
  assert.ok(Math.hypot(diagonal.player.disc.speed.x, diagonal.player.disc.speed.y) < 0.1);
  assert.equal(diagonal.system.isPlayerLocked(7), true);
});

test("each player has an independent hold, lock, and avatar", () => {
  const fixture = createFixture();
  const firstHalf = Math.floor(holdTicks / 2);
  fixture.input(24, 7);
  fixture.tick(firstHalf);
  fixture.input(18, 9);
  fixture.opponent.disc.speed = { x: 0, y: 1 };
  fixture.tick(holdTicks - firstHalf);
  assert.equal(fixture.system.isPlayerLocked(7), true);
  assert.equal(fixture.system.isPlayerLocked(9), false);
  assert.equal(fixture.opponent.input, 18);
  assert.equal(fixture.opponent.headlessAvatar, null);
  fixture.tick(firstHalf);
  assert.equal(fixture.system.isPlayerLocked(9), true);
  assert.deepEqual(fixture.opponent.disc.speed, { x: 0, y: 1 },
    "each player's launch preserves its current native velocity at activation");
  assert.equal(fixture.opponent.disc.gravity.x, 0);
  assert.equal(fixture.opponent.disc.gravity.y, 0);
  assert.ok(fixture.system.getState().players.get(9).launchImpulse > 0,
    "each player receives an independent smooth impulse envelope");
  fixture.system.handlePlayerLeave(7);
  assert.equal(fixture.system.isPlayerLocked(7), false);
  assert.equal(fixture.system.isPlayerLocked(9), true);
});

test("player contacts during a slide are reported once and ball contacts are excluded", () => {
  const fixture = createFixture();
  fixture.start();
  const customData = { native: true };
  fixture.system.handleCollisionDiscVsDisc(7, 7, 9, 9, customData);
  fixture.system.handleCollisionDiscVsDisc(7, 7, 9, 9, customData);
  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 7, customData);
  assert.equal(fixture.collisions.length, 1,
    "continuous contact with the same player must produce one foul candidate per slide");
  assert.equal(fixture.ballContacts.length, 1,
    "a real ball collision must mark the slide as a ball intervention");
  assert.equal(fixture.ballContacts[0].slidingPlayerId, 7);
  assert.equal(fixture.ballContacts[0].source, "collision");
  assert.equal(fixture.system.getState().players.get(7).ballIntervened, true);
  assert.deepEqual(fixture.collisions[0], {
    slidingPlayerId: 7,
    otherPlayerId: 9,
    slidingDiscId: 7,
    otherDiscId: 9,
    slidingPlayer: fixture.player,
    otherPlayer: fixture.opponent,
    customData,
  });
  fixture.tick(slideTicks + 1);
  fixture.system.handleCollisionDiscVsDisc(7, 7, 9, 9, customData);
  assert.equal(fixture.collisions.length, 1,
    "recovery contact must not be treated as a sliding tackle collision");
});

test("a real ball kick during the slide is exposed as a ball intervention", () => {
  const fixture = createFixture();
  fixture.start();
  fixture.ball.pos = { ...fixture.player.disc.pos };
  fixture.system.handlePlayerBallKick(7);
  fixture.system.handlePlayerBallKick(7);
  assert.equal(fixture.ballContacts.length, 1);
  assert.equal(fixture.ballContacts[0].source, "kick");
  assert.equal(fixture.system.getState().players.get(7).ballIntervened, true);
});

test("pause freezes both the initial hold and active slide timers", () => {
  const fixture = createFixture();
  fixture.input(24);
  fixture.tick(holdTicks - 1);
  fixture.system.handleGamePauseChange(true);
  fixture.tick(holdTicks);
  assert.equal(fixture.starts.length, 0);
  fixture.system.handleGamePauseChange(false);
  fixture.tick();
  assert.equal(fixture.starts.length, 1);
  const state = fixture.system.getState().players.get(7);
  fixture.system.handleGamePauseChange(true);
  fixture.tick(slideTicks + recoveryTicks + 2);
  assert.equal(fixture.system.isPlayerLocked(7), true);
  assert.equal(fixture.system.getState().players.get(7).remainingTicks, state.remainingTicks);
  fixture.system.handleGamePauseChange(false);
  fixture.tick(slideTicks + recoveryTicks + 2);
  assert.equal(fixture.system.isPlayerLocked(7), false);
});

test("reset cancels deferred launch and prevents old writes reaching a new disc", () => {
  const fixture = createFixture({ deferred: true });
  fixture.input(24);
  fixture.tick(holdTicks);
  fixture.player.disc = createDisc();
  fixture.player.disc.speed = { x: -0.5, y: 0.2 };
  const replacement = structuredClone(fixture.player.disc);
  fixture.system.resetAll();
  fixture.flush();
  assert.equal(fixture.system.isPlayerLocked(7), false);
  assert.deepEqual(fixture.player.disc, replacement);
  assert.equal(fixture.player.headlessAvatar, null);
});

test("team changes and resets restore the avatar even after the player disc disappears", () => {
  for (const event of ["handlePlayerTeamChange", "resetAll"]) {
    const fixture = createFixture();
    fixture.start();
    fixture.player.disc = null;
    fixture.player.team = { id: 0 };
    fixture.system[event](7);
    assert.equal(fixture.player.headlessAvatar, null);
    assert.equal(fixture.system.isPlayerLocked(7), false);
  }
});

test("a replaced room never receives an old scheduled launch", () => {
  const fixture = createFixture({ deferred: true });
  fixture.input(24);
  fixture.tick(holdTicks);
  fixture.replaceRoom({
    ...fixture.room,
    setPlayerDiscProperties() { assert.fail("old callback must not write into a new room"); },
  });
  fixture.flush();
  assert.deepEqual(fixture.player.disc.speed, { x: 1, y: 0 });
});

test("disabled slide and unrelated operations preserve ordinary input and physics", () => {
  const fixture = createFixture({ config: { enabled: false } });
  const disc = structuredClone(fixture.player.disc);
  const message = { byId: 7, text: "!rank" };
  assert.equal(fixture.system.handleOperationReceived(OperationType.SendChat, message), true);
  assert.deepEqual(message, { byId: 7, text: "!rank" });
  fixture.input(24);
  fixture.tick(holdTicks + slideTicks + recoveryTicks);
  assert.equal(fixture.player.input, 24);
  assert.equal(fixture.starts.length, 0);
  assert.equal(fixture.player.headlessAvatar, null);
  assert.deepEqual(fixture.player.disc, disc);
  assert.equal(fixture.updates.length, 0);
});

test("spectators and ended matches cannot start a slide", () => {
  for (const mode of ["spectator", "ended"]) {
    const fixture = createFixture();
    if (mode === "spectator") fixture.player.team = { id: 0 };
    else fixture.room.gameState.state = 3;
    fixture.input(24);
    fixture.tick(holdTicks + 10);
    assert.equal(fixture.starts.length, 0);
    assert.equal(fixture.player.headlessAvatar, null);
    assert.deepEqual(fixture.player.disc.speed, { x: 1, y: 0 });
  }
});

test('goal celebration permits new slides and does not interrupt an ongoing slide', () => {
  const f = createFixture();
  f.room.gameState.state = 2;
  f.start();
  f.tick(3);
  assert.equal(f.system.getState().players.get(7).phase, 'sliding');
  assert.equal(f.starts.length, 1);
  f.tick(slideTicks + recoveryTicks + 2);
  assert.equal(f.system.isPlayerLocked(7), false);
  assert.ok(f.system.getCooldownRemainingSeconds(7) > 0, 'ordinary cooldown still applies until kickoff');
});

test("recovery cleanup restores the player's original gravity without changing collision physics", () => {
  const fixture = createFixture();
  fixture.player.disc.gravity = { x: 0.01, y: -0.02 };
  const collisionProperties = {
    radius: fixture.player.disc.radius,
    invMass: fixture.player.disc.invMass,
    cMask: fixture.player.disc.cMask,
    cGroup: fixture.player.disc.cGroup,
  };
  fixture.start();
  fixture.tick(slideTicks + recoveryTicks + 1);
  assert.deepEqual(fixture.player.disc.gravity, { x: 0.01, y: -0.02 });
  for (const [key, value] of Object.entries(collisionProperties)) {
    assert.equal(fixture.player.disc[key], value);
  }
});
