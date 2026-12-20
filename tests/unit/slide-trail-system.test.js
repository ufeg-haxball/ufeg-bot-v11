const assert = require("node:assert/strict");
const test = require("node:test");
const {
  configureSlideTrailStadium,
  createSlideTrailSystem,
  getSlideTrailSlots,
} = require("../../src/football/players/slide-trail.system");
const trailConfig = require("../../config/rules/slide.config").trail;

function fixture({ deferred = false, visible = true, segmentCount = 1, pattern = "solid" } = {}) {
  const config = { ...trailConfig, visible, slotCount: 2, segmentCount, pattern };
  const ghost = () => ({
    pos: { ...config.hiddenPosition }, speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 },
    radius: 0, invMass: 0, cMask: 0, cGroup: 0, bCoef: 0, color: -1, damping: 1,
  });
  const stadium = {
    discs: [ghost(), ghost(), ghost()],
    joints: [{ d0: 0, d1: 1, strength: 0, color: 0, minLength: 0, maxLength: 30 }],
  };
  configureSlideTrailStadium(stadium, config);
  const slots = getSlideTrailSlots(stadium, config);
  const discs = structuredClone(stadium.discs);
  const players = new Map([7, 8, 9].map((id, index) => [id, {
    id, team: { id: index % 2 + 1 },
    disc: {
      pos: { x: 100 + index * 100, y: 50 }, speed: { x: 2, y: 0 },
      gravity: { x: 0, y: 0 }, radius: 15, damping: 0.96,
    },
  }]));
  const pending = [];
  const updates = [];
  const timers = new Map();
  let timerId = 0;
  let time = 1000;
  const room = {
    stadium, getPlayer: (id) => players.get(id), getDisc: (id) => discs[id],
    setDiscProperties(id, properties) {
      updates.push({ id, ...properties });
      const disc = discs[id];
      for (const [key, value] of Object.entries(properties)) {
        if (key === "x" || key === "y") disc.pos[key] = value;
        else if (key === "xspeed" || key === "yspeed") disc.speed[key[0]] = value;
        else if (key === "xgravity" || key === "ygravity") disc.gravity[key[0]] = value;
        else disc[key] = value;
      }
    },
  };
  let currentRoom = room;
  const system = createSlideTrailSystem({
    config, getRoom: () => currentRoom, now: () => time,
    scheduleTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, deadline: time + delay });
      return id;
    },
    cancelTimeout(id) { timers.delete(id); },
    runAfterGameTick: deferred ? (callback) => pending.push(callback) : (callback) => callback(),
  });
  return {
    config, discs, players, room, slots, stadium, system, updates, timers,
    flush() { while (pending.length) pending.shift()(); },
    replaceRoom(next) { currentRoom = next; },
    advanceTime(milliseconds, { tick = true, fireTimers = false } = {}) {
      time += milliseconds;
      if (fireTimers) for (const [id, timer] of [...timers]) {
        if (timer.deadline <= time) { timers.delete(id); timer.callback(); }
      }
      if (tick) system.handleGameTick();
    },
  };
}

function hidden(f, slot) {
  slot.discIds.forEach((id) => {
    assert.deepEqual(f.discs[id].pos, f.config.hiddenPosition);
    assert.deepEqual(f.discs[id].speed, { x: 0, y: 0 });
  });
}

function endpoints(f, slot = f.slots[0]) {
  return slot.discIds.map((id) => f.discs[id]);
}

function move(f, id, x, y, direction) {
  Object.assign(f.players.get(id).disc.pos, { x, y });
  if (direction?.x !== undefined) {
    Object.assign(f.players.get(id).disc.speed, { x: direction.x * 2, y: direction.y * 2 });
  }
  f.system.update(id, direction);
  f.flush();
}

test("invisible trail mode keeps every segment hidden without disabling slide physics", () => {
  const f = fixture({ visible: false });
  assert.equal(f.system.start(7, { x: 1, y: 0 }), false);
  f.system.update(7, { predictNextStep: true });
  f.flush();
  for (const slot of f.slots) hidden(f, slot);
  assert.equal(f.updates.length, 0);
});

test("slide trails grow on the ground with two-radius spacing without changing player physics", () => {
  const f = fixture();
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  const playerBefore = structuredClone(f.players.get(7));
  const first = endpoints(f);
  assert.deepEqual(first.map((disc) => disc.pos), [
    { x: 100, y: 35 }, { x: 140, y: 35 },
    { x: 100, y: 65 }, { x: 140, y: 65 },
  ]);
  assert.equal(Math.hypot(first[0].pos.x - first[2].pos.x,
    first[0].pos.y - first[2].pos.y), 2 * playerBefore.disc.radius);
  for (const [index, disc] of first.entries()) {
    assert.deepEqual(disc.speed, index % 2 === 0 ? { x: 0, y: 0 } : { x: 2, y: 0 },
      "the line tip must extrapolate along the original axis, never sideways");
    assert.deepEqual(disc.gravity, { x: 0, y: 0 });
    assert.equal(disc.damping, index % 2 === 0 ? 1 : playerBefore.disc.damping);
  }
  f.system.update(7, { x: 1, y: 0 });
  assert.deepEqual(f.players.get(7), playerBefore);
  assert.ok(f.updates.every(({ id }) => f.slots[0].discIds.includes(id)));
  f.system.finish(7);
  for (const disc of first) {
    assert.deepEqual(disc.speed, { x: 0, y: 0 });
    assert.equal(disc.damping, 1);
  }
});

test("diagonal skid spacing scales with the actual radius and length follows displacement", () => {
  const f = fixture();
  f.players.get(7).disc.radius = 20;
  f.system.start(7, { x: 1, y: 1 });
  move(f, 7, 130, 80, { x: 1, y: 1 });
  const discs = endpoints(f);
  const separation = Math.hypot(discs[0].pos.x - discs[2].pos.x,
    discs[0].pos.y - discs[2].pos.y);
  assert.ok(Math.abs(separation - 40) < 1e-9);
  for (const [start, end] of [[0, 1], [2, 3]]) {
    const dx = discs[end].pos.x - discs[start].pos.x;
    const dy = discs[end].pos.y - discs[start].pos.y;
    assert.ok(Math.abs(dx - 30) < 1e-9);
    assert.ok(Math.abs(dy - 30) < 1e-9);
  }
});

test("a deposited skid never shrinks or exceeds its configured maximum length", () => {
  const f = fixture();
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  const before = structuredClone(endpoints(f));
  move(f, 7, 120, 50, { x: 1, y: 0 });
  assert.deepEqual(endpoints(f), before, "rebounding cannot erase an already deposited trail");
  move(f, 7, 1000, 50, { x: 1, y: 0 });
  assert.equal(endpoints(f)[1].pos.x - endpoints(f)[0].pos.x, f.config.length);
  for (const disc of endpoints(f)) {
    assert.deepEqual(disc.speed, { x: 0, y: 0 }, 'extrapolation must not extend a capped trail');
  }
});

test("a stadium at the 256 geometry limit skips the visual without consuming a trail slot", () => {
  for (const field of ["vertices", "vertexes", "segments"]) {
    const f = fixture();
    f.stadium[field] = Array.from({ length: 256 }, () => ({}));
    assert.equal(f.system.start(7, { x: 1, y: 0 }), false);
    f.slots.forEach((slot) => hidden(f, slot));
    assert.equal(f.timers.size, 0);
  }
});

test("completed trails remain fixed after player motion, departure, and a hide request", () => {
  const f = fixture();
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 150, 50, { x: 1, y: 0 });
  f.system.finish(7);
  const footprint = structuredClone(endpoints(f));
  f.updates.length = 0;
  f.players.get(7).disc.pos.x = 600;
  f.system.update(7, { x: 0, y: 1 });
  f.system.hide(7);
  f.players.delete(7);
  f.advanceTime(29000);
  assert.deepEqual(endpoints(f), footprint);
  assert.equal(f.updates.length, 0, "stationary deposited marks need no repeated network events");
});

test("completed footprints last thirty real seconds from slide completion and then release their slot", () => {
  const f = fixture();
  assert.equal(f.config.lifetimeSeconds, 30);
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 150, 50, { x: 1, y: 0 });
  f.advanceTime(500);
  f.system.finish(7);
  f.advanceTime(29999);
  assert.notDeepEqual(endpoints(f)[0].pos, f.config.hiddenPosition);
  f.advanceTime(1);
  hidden(f, f.slots[0]);
  f.system.start(8, { x: 0, y: 1 });
  move(f, 8, 200, 70, { x: 0, y: 1 });
  assert.notDeepEqual(endpoints(f)[0].pos, f.config.hiddenPosition);
});

test("wall-clock expiry clears a footprint even without game ticks", () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 150, 50, { x: 1, y: 0 });
  f.system.finish(7);
  f.flush();
  assert.ok(f.timers.size > 0);
  f.advanceTime(29999, { tick: false, fireTimers: true });
  f.flush();
  assert.notDeepEqual(endpoints(f)[0].pos, f.config.hiddenPosition);
  f.advanceTime(1, { tick: false, fireTimers: true });
  f.flush();
  hidden(f, f.slots[0]);
});

test("simultaneous and repeated slides keep separate footprints without overwriting an occupied pool", () => {
  const f = fixture();
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  f.system.finish(7);
  const first = structuredClone(endpoints(f));
  f.system.start(7, { x: 0, y: 1 });
  move(f, 7, 140, 80, { x: 0, y: 1 });
  assert.deepEqual(endpoints(f), first);
  f.system.finish(7);
  const before = structuredClone(f.discs);
  f.updates.length = 0;
  f.system.start(9, { x: -1, y: 0 });
  f.system.update(9, { x: -1, y: 0 });
  assert.equal(f.updates.length, 0);
  assert.deepEqual(f.discs, before);
});

test("a queued hide cannot erase a fresh anchored trail in a reused slot", () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  f.system.hide(7);
  f.players.get(7).disc.pos.x = 400;
  f.system.start(7, { x: -1, y: 0 });
  move(f, 7, 360, 50, { x: -1, y: 0 });
  const visibleSlots = f.slots.filter((slot) => slot.discIds.some((id) =>
    f.discs[id].pos.y !== f.config.hiddenPosition.y));
  assert.equal(visibleSlots.length, 1);
  const discs = endpoints(f, visibleSlots[0]);
  assert.equal(discs[0].pos.x, 400);
  assert.equal(discs[1].pos.x, 360);
});

test("reset cancels pending updates, timers, and active and completed footprints", () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  f.system.finish(7);
  f.flush();
  f.system.start(8, { x: 0, y: 1 });
  move(f, 8, 200, 70, { x: 0, y: 1 });
  f.updates.length = 0;
  f.system.update(8, { x: 0, y: 1 });
  f.system.resetAll();
  f.flush();
  f.slots.forEach((slot) => hidden(f, slot));
  assert.equal(f.timers.size, 0);
  assert.ok(f.updates.every(({ x, y }) => x === 0 && y === -2000));
});

for (const replacement of ["stadium", "room", "endpoint"]) {
  test(`queued skid updates and expiry cannot cross a ${replacement} replacement`, () => {
    const f = fixture({ deferred: true });
    f.system.start(7, { x: 1, y: 0 });
    f.players.get(7).disc.pos.x = 140;
    f.system.update(7, { x: 1, y: 0 });
    f.system.finish(7);
    if (replacement === "stadium") f.room.stadium = structuredClone(f.stadium);
    else if (replacement === "room") f.replaceRoom({ ...f.room });
    else f.discs[f.slots[0].discIds[2]] = structuredClone(f.discs[f.slots[0].discIds[2]]);
    f.flush();
    f.advanceTime(30000, { fireTimers: true });
    f.flush();
    assert.equal(f.updates.length, 0);
  });
}

test("a replacement player cannot move the old skid and its mark still expires normally", () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  f.system.finish(7);
  f.flush();
  const completed = structuredClone(endpoints(f));
  f.system.start(8, { x: 1, y: 0 });
  move(f, 8, 240, 50, { x: 1, y: 0 });
  const second = structuredClone(endpoints(f, f.slots[1]));
  f.players.set(8, structuredClone(f.players.get(8)));
  f.players.get(8).disc.pos.y = 500;
  f.system.update(8, { x: 0, y: 1 });
  f.flush();
  assert.deepEqual(endpoints(f), completed);
  assert.deepEqual(endpoints(f, f.slots[1]), second);
  f.advanceTime(30000);
  f.flush();
  f.slots.forEach((slot) => hidden(f, slot));
});

for (const deferred of [false, true]) for (const segmentCount of [1, 3]) {
  test(`turn deposits the actual extrapolated joint without a position write (${deferred}, ${segmentCount})`, () => {
    const f = fixture({ deferred, segmentCount, pattern: segmentCount === 3 ? 'dashed' : 'solid' });
    f.system.start(7, { x: 1, y: 0 });
    move(f, 7, 140, 50, { x: 1, y: 0 });
    // Simulate one native physics step advancing the visible tips beyond the
    // last submitted geometry. Rebuilding from extent would shorten them.
    const points = endpoints(f);
    for (const index of [segmentCount * 2 - 1, segmentCount * 4 - 1]) points[index].pos.x += 3.25;
    const positions = points.map(d => ({ ...d.pos }));
    f.updates.length = 0;
    f.players.get(7).disc.speed.y = 2;
    f.system.update(7, { predictNextStep: true });
    f.flush();
    assert.deepEqual(points.map(d => ({ ...d.pos })), positions);
    assert.ok(points.every(d => d.speed.x === 0 && d.speed.y === 0));
    assert.ok(f.updates.every(w => !('x' in w) && !('y' in w)), 'freeze writes velocity only');
    const footprint = structuredClone(points);
    f.updates.length = 0;
    move(f, 7, 200, 100, { x: 1, y: 1 });
    move(f, 7, 90, 50, { x: -1, y: 0 });
    f.system.setPattern(7, 'dashed');
    f.system.finish(7);
    f.flush();
    assert.deepEqual(endpoints(f), footprint);
    assert.equal(f.updates.length, 0, 'deposited joints get no further growth or shrink writes');
    // A kickoff reset must restore the exact deposited geometry, including
    // native tip displacement, rather than its older requested extent.
    for (const d of points) Object.assign(d.pos, f.config.hiddenPosition);
    f.system.restoreAfterPositionsReset(); f.flush();
    assert.deepEqual(endpoints(f), footprint);
    f.advanceTime(30000); f.flush();
    hidden(f, f.slots[0]);
  });
}

test('a queued turn freezes the visible joint before a pending growth write', () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  const positions = endpoints(f).map(d => ({ ...d.pos }));
  f.players.get(7).disc.pos.x = 160;
  f.system.update(7, { predictNextStep: true });
  f.players.get(7).disc.speed.y = 2;
  f.updates.length = 0;
  f.flush();
  assert.deepEqual(endpoints(f).map(d => ({ ...d.pos })), positions);
  assert.ok(f.updates.every(w => !('x' in w) && !('y' in w)));
});

test('a turn before the first visible write leaves no parked joint or timer', () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  f.players.get(7).disc.pos.x = 140;
  f.system.update(7);
  f.players.get(7).disc.speed.y = 2;
  f.flush();
  f.slots.forEach(slot => hidden(f, slot));
  assert.equal(f.timers.size, 0);
});

test("three-piece skid stops permanently where the player leaves the line", () => {
  const f = fixture({ segmentCount: 3, pattern: "solid" });
  assert.equal(f.slots[0].discIds.length, 12);
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 190, 50);
  const marks = endpoints(f);
  const top = marks.slice(0, 6);
  const bottom = marks.slice(6, 12);
  for (const d of top) assert.ok(Math.abs(d.pos.y - 35) < 1e-10);
  for (const d of bottom) assert.ok(Math.abs(d.pos.y - 65) < 1e-10);
  assert.ok(Math.abs(top[5].pos.x - 190) < 1e-10);
  assert.ok(Math.abs(bottom[5].pos.x - 190) < 1e-10);
  f.system.setPattern(7, 'dashed');
  const dotted = endpoints(f);
  assert.ok(dotted[1].pos.x < dotted[2].pos.x,
    "an intentional gap must exist between the first and second pieces");
  assert.ok(dotted[3].pos.x < dotted[4].pos.x,
    "an intentional gap must exist between the second and third pieces");
  assert.ok(dotted[0].pos.y === dotted[5].pos.y,
    "the dashed trail also preserves the original straight axis");
  move(f, 7, 195, 51, { x: 1, y: 1 });
  const after = structuredClone(endpoints(f));
  f.players.get(7).disc.pos.y = 300;
  f.system.update(7, { predictNextStep: true });
  assert.deepEqual(endpoints(f), after, "the deposited trail must not follow the player");
  assert.ok(after.every(disc => disc.speed.x === 0 && disc.speed.y === 0));
  move(f, 7, 220, 50, { x: 1, y: 0 });
  assert.deepEqual(endpoints(f), after, "returning to the original axis must not restart the trail");
});

for (const deferred of [false, true]) test(`first lateral velocity freezes the trail without changing player physics (deferred=${deferred})`, () => {
  const f = fixture({ deferred });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  f.players.get(7).disc.speed.y = 0.1;
  const player = structuredClone(f.players.get(7));
  f.system.update(7, { predictNextStep: true });
  f.flush();
  assert.equal(endpoints(f)[1].pos.x, 140);
  assert.ok(endpoints(f).every(disc => disc.speed.x === 0 && disc.speed.y === 0));
  assert.deepEqual(f.players.get(7), player);
  const footprint = structuredClone(endpoints(f));
  move(f, 7, 180, 70, { x: 1, y: 1 });
  f.system.finish(7, { predictNextStep: true });
  f.flush();
  assert.deepEqual(endpoints(f), footprint);
});

test("steering applied between update and its queued write cannot leave a moving trail tip", () => {
  const f = fixture({ deferred: true });
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 120, 50, { x: 1, y: 0 });
  f.players.get(7).disc.pos.x = 140;
  f.system.update(7);
  f.players.get(7).disc.speed.y = 0.1;
  f.flush();
  assert.equal(endpoints(f)[1].pos.x, 120);
  assert.ok(endpoints(f).every(disc => disc.speed.x === 0 && disc.speed.y === 0));
  move(f, 7, 180, 60);
  assert.equal(endpoints(f)[1].pos.x, 120);
});

for (const sign of [-1, 1]) test(`natural angular drift is tolerated but a turn beyond two degrees stops growth (${sign})`, () => {
  const f = fixture();
  f.system.start(7, { x: 1, y: 0 });
  move(f, 7, 140, 50, { x: 1, y: 0 });
  const disc = f.players.get(7).disc;
  disc.pos.x = 160;
  disc.pos.y = 50 + sign * 60 * Math.tan(1.9 * Math.PI / 180);
  disc.speed.y = sign * disc.speed.x * Math.tan(1.9 * Math.PI / 180);
  f.system.update(7);
  assert.equal(endpoints(f)[1].pos.x, 160, "small drift must still allow visible growth");
  const playerBefore = structuredClone(f.players.get(7));
  disc.speed.y = sign * disc.speed.x * Math.tan(2.1 * Math.PI / 180);
  f.system.update(7, { predictNextStep: true });
  const frozen = structuredClone(endpoints(f));
  assert.equal(frozen[1].pos.x, 160);
  assert.ok(frozen.every(d => d.speed.x === 0 && d.speed.y === 0));
  assert.deepEqual(disc.pos, playerBefore.disc.pos);
  disc.pos.x = 200;
  disc.pos.y = 50;
  disc.speed.y = 0;
  f.system.update(7);
  assert.deepEqual(endpoints(f), frozen, "straight movement cannot restart the stopped line");
});
