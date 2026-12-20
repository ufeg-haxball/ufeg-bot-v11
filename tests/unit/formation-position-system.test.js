const assert = require("node:assert/strict");
const test = require("node:test");

const formationV11 = require("../../config/formations/4-2-3-1");
const {
  createFormationPositionSystem,
} = require("../../src/phases/formation/formation-position.system");

const C1 = 536870912;
const TEAM_FLAGS = { 1: 2, 2: 4 };

function createFixture({ expected = [[1, 1], [2, 2]], systemOptions = {} } = {}) {
  const writes = [];
  const completed = [];
  const selected = [];
  const discs = [];
  for (const teamId of [1, 2]) {
    for (const slot of formationV11.teams[teamId]) {
      discs.push({
        pos: { ...slot.position },
        radius: 15,
        cGroup: TEAM_FLAGS[teamId],
        cMask: C1,
        invMass: 0,
        speed: { x: 0, y: 0 },
      });
    }
  }
  for (const teamId of [1, 2]) {
    for (const slot of formationV11.teams[teamId]) {
      discs.push({
        pos: { ...slot.position },
        radius: 8,
        cGroup: 268435456,
        cMask: 268435456,
        invMass: 0,
        speed: { x: 0, y: 0 },
      });
    }
  }
  const players = [
    {
      id: 1,
      team: { id: 1 },
      input: 0,
      disc: {
        pos: { x: -330, y: 0 }, radius: 18, cGroup: C1 | 2,
        invMass: 0.5, speed: { x: 0, y: 0 },
      },
    },
    {
      id: 2,
      team: { id: 2 },
      input: 0,
      disc: {
        pos: { x: 330, y: 0 }, radius: 18, cGroup: C1 | 4,
        invMass: 0.5, speed: { x: 0, y: 0 },
      },
    },
  ];
  const room = {
    stadium: { discs },
    players,
    getPlayer(id) {
      return this.players.find((player) => player.id === id) ?? null;
    },
    setDiscProperties(id, properties) {
      const disc = this.stadium.discs[id];
      if (properties.x !== undefined) disc.pos.x = properties.x;
      if (properties.y !== undefined) disc.pos.y = properties.y;
      if (properties.xspeed !== undefined) disc.speed.x = properties.xspeed;
      if (properties.yspeed !== undefined) disc.speed.y = properties.yspeed;
      Object.assign(disc, Object.fromEntries(
        Object.entries(properties).filter(([key]) => !["x", "y", "xspeed", "yspeed"].includes(key)),
      ));
      writes.push(["disc", id, properties]);
    },
    setPlayerDiscProperties(id, properties) {
      const disc = this.getPlayer(id).disc;
      if (properties.x !== undefined) disc.pos.x = properties.x;
      if (properties.y !== undefined) disc.pos.y = properties.y;
      if (properties.xspeed !== undefined) disc.speed.x = properties.xspeed;
      if (properties.yspeed !== undefined) disc.speed.y = properties.yspeed;
      Object.assign(disc, Object.fromEntries(
        Object.entries(properties).filter(([key]) => !["x", "y", "xspeed", "yspeed"].includes(key)),
      ));
      writes.push(["player", id, properties]);
    },
  };
  const system = createFormationPositionSystem({
    getRoom: () => room,
    getCurrentMapType: () => "formation",
    isCaptain: (playerId, teamId) => playerId === teamId,
    onComplete: (snapshot) => completed.push(snapshot),
    onPositionSelected: (assignment) => selected.push(assignment),
    ...systemOptions,
  });
  assert.equal(system.startSelection(new Map(expected)), true);
  writes.length = 0;
  return { completed, players, room, selected, system, writes };
}

function moveTo(player, position) {
  player.disc.pos = { ...position };
}

test('new formation masks and reordered discs select the outer circle only on kick', () => {
  const { system, room, players } = createFixture();
  system.resetAll();
  room.stadium.discs.reverse();
  for (const disc of room.stadium.discs) {
    disc.cGroup = disc.cMask = disc.radius === 15 ? C1 : 6;
  }
  for (const player of players) player.disc.cGroup = 6;
  system.startSelection(new Map([[1, 1], [2, 2]]));
  try {
    for (const player of players) {
      const teamId = player.team.id;
      const marker = system.state.markerPools.get(teamId)[0];
      assert.equal(marker.outerRadius, 15);
      assert.equal(room.stadium.discs[marker.innerDiscId].radius, 8);
      moveTo(player, { x: marker.position.x + 31, y: marker.position.y });
      system.handleGameTick();
      assert.equal(system.state.assignments.has(player.id), false);
      system.handlePlayerInputChange(player.id, 16);
      system.handleGameTick();
      assert.equal(system.state.assignments.get(player.id).slotKey, 'st');
      assert.equal(player.disc.cGroup, 6);
      assert.ok(room.stadium.discs[marker.outerDiscId].pos.x >= 10000);
      assert.ok(room.stadium.discs[marker.innerDiscId].pos.x >= 10000);
      assert.equal(system.changePosition(player.id), true);
      assert.deepEqual(room.stadium.discs[marker.outerDiscId].pos, marker.position);
      assert.deepEqual(room.stadium.discs[marker.innerDiscId].pos, marker.position);
      assert.equal(player.disc.cGroup, 6);
      system.handlePlayerInputChange(player.id, 0);
    }
  } finally {
    system.resetAll();
  }
});

test("changing a position restores both discs, the original spawn and a fresh selection deadline", () => {
  const timers = [];
  const released = [];
  const fixture = createFixture({ expected: [[1, 1]], systemOptions: {
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout() {},
    onPositionReleased: (assignment) => released.push(assignment),
  } });
  const player = fixture.players[0];
  const origin = { ...player.disc.pos };
  moveTo(player, formationV11.teams[1][0].position);
  fixture.system.selectPosition(1, "st");
  assert.equal(fixture.completed.length, 1);
  assert.equal(fixture.system.changePosition(1), true);
  assert.deepEqual(player.disc.pos, origin);
  assert.equal(player.disc.invMass, 0.5);
  assert.equal(player.disc.cGroup, C1 | 2);
  assert.equal(fixture.system.state.assignments.has(1), false);
  assert.deepEqual(fixture.room.stadium.discs[0].pos, formationV11.teams[1][0].position);
  assert.deepEqual(fixture.room.stadium.discs[22].pos, formationV11.teams[1][0].position);
  assert.equal(released.length, 1);
  assert.equal(timers.length, 4);
  assert.equal(timers.at(-1).delay, 15_000);
  fixture.system.handleGameTick();
  assert.equal(fixture.system.state.assignments.size, 0);
  assert.equal(fixture.system.selectPosition(1, "gk"), true);
  assert.equal(fixture.completed.length, 2);
  fixture.system.resetAll();
});

test('reconnecting before selecting returns to the entry position with a fresh deadline', () => {
  const timers = [], kicked = [];
  const f = createFixture({ expected: [[1, 1]], systemOptions: {
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout() {},
  } });
  f.room.kickPlayer = id => kicked.push(id);
  const old = f.players[0], origin = { ...old.disc.pos };
  f.system.handlePlayerInputChange(old.id, 16);
  moveTo(old, { x: -100, y: 200 });
  const replacement = { ...old, id: 3, input: 0,
    disc: { ...old.disc, pos: { ...old.disc.pos }, speed: { ...old.disc.speed } } };
  f.players.push(replacement);
  const stale = [...timers];
  f.system.replacePlayer(old.id, replacement.id);
  assert.equal(f.system.state.expectedTeams.has(old.id), false);
  assert.equal(f.system.state.expectedTeams.get(replacement.id), 1);
  assert.equal(f.system.state.assignments.has(replacement.id), false);
  assert.deepEqual(replacement.disc.pos, origin);
  assert.equal(replacement.disc.invMass, 0.5);
  assert.equal(replacement.disc.cGroup, C1 | 2);
  assert.equal(timers.length, 4);
  for (const timer of stale) timer.callback();
  assert.deepEqual(kicked, []);
  timers.at(-1).callback();
  assert.deepEqual(kicked, [replacement.id]);
  f.system.resetAll();
});

test('position deadlines warn with ten seconds left, expire at fifteen and survive roster refreshes', () => {
  const timers = [];
  const announcements = [];
  const kicked = [];
  const f = createFixture({ expected: [[1, 1]], systemOptions: {
    scheduleTimeout(callback, delay) {
      const timer = { callback, delay, cancelled: false };
      timers.push(timer);
      return timer;
    },
    cancelTimeout(timer) { if (timer) timer.cancelled = true; },
  } });
  f.room.sendAnnouncement = (...args) => announcements.push(args);
  f.room.kickPlayer = (...args) => kicked.push(args);
  f.players[0].name = '[1] Demo';
  assert.deepEqual(timers.map(t => t.delay), [5000, 15000]);
  f.system.syncExpectedTeams(new Map([[1, 1], [2, 2]]));
  assert.equal(timers.length, 4);
  f.system.syncExpectedTeams(new Map([[1, 1], [2, 2]]));
  assert.equal(timers.length, 4); // Existing players do not get a fresh deadline.
  timers[0].callback();
  assert.equal(announcements[0][1], 1);
  assert.equal(announcements[0][0], '▲ @Demo, 10 sn içinde mevki seçmezsen odadan atılacaksın.');
  timers[1].callback();
  assert.equal(kicked[0][0], 1);
  assert.equal(kicked[0][2], false);
  f.system.resetAll();
  timers[3].callback();
  assert.equal(kicked.length, 1);
});

test('selecting a position or removing a player cancels their old deadline', () => {
  const timers = [];
  const kicked = [];
  const f = createFixture({ systemOptions: {
    scheduleTimeout(callback, delay) {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    cancelTimeout(timer) { if (timer) timer.cancelled = true; },
  } });
  f.room.kickPlayer = (...args) => kicked.push(args);
  moveTo(f.players[0], formationV11.teams[1][0].position);
  f.system.handlePlayerInputChange(1, 16);
  f.system.handleGameTick();
  assert.equal(timers[1].cancelled, true);
  f.system.syncExpectedTeams(new Map([[1, 1]]));
  assert.equal(timers[3].cancelled, true);
  for (const timer of timers) timer.callback();
  assert.deepEqual(kicked, []);
  f.system.resetAll();
});

test('changing an unselected player team replaces only that players stale selection deadline', () => {
  const timers = [], announcements = [], kicked = [];
  const f = createFixture({ systemOptions: {
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout(timer) { if (timer) timer.cancelled = true; },
  } });
  f.room.sendAnnouncement = (...args) => announcements.push(args);
  f.room.kickPlayer = (...args) => kicked.push(args);
  const old = timers.slice(0, 2), teammateTimers = timers.slice(2);
  f.players[0].team = { id: 2 };
  f.system.syncExpectedTeams(new Map([[1, 2], [2, 2]]));
  assert.ok(old.every(timer => timer.cancelled));
  assert.ok(teammateTimers.every(timer => !timer.cancelled));
  assert.equal(timers.length, 6);
  for (const timer of old) timer.callback();
  assert.deepEqual(announcements, []);
  assert.deepEqual(kicked, []);
  timers[4].callback();
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0][1], 1);
  timers[5].callback();
  assert.equal(kicked.length, 1);
  assert.equal(kicked[0][0], 1);
  f.system.resetAll();
});

test('untimed formation tests cancel selection deadlines and do not schedule new ones', () => {
  const timers = [];
  const f = createFixture({ systemOptions: {
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout(timer) { if (timer) timer.cancelled = true; },
  } });
  assert.equal(timers.length, 4);
  f.system.startSelection(new Map([[1, 1]]), { timed: false });
  assert.ok(timers.every(t => t.cancelled));
  f.system.syncExpectedTeams(new Map([[1, 1], [2, 2]]));
  assert.equal(timers.length, 4);
  f.system.resetAll();
});

test("kick basiliyken c1 kalkar, kick birakilinca ayni cGroup geri gelir", () => {
  const fixture = createFixture();
  const player = fixture.players[0];

  fixture.system.handlePlayerInputChange(player.id, 16);
  assert.equal(player.disc.cGroup, 2);

  fixture.system.handlePlayerInputChange(player.id, 0);
  assert.equal(player.disc.cGroup, C1 | 2);
});

test("oyuncu yalniz kendi takim dairesini secer, iki disc gizlenir ve oyuncu kilitlenir", () => {
  const fixture = createFixture();
  const red = fixture.players[0];
  moveTo(red, formationV11.teams[1][0].position);
  fixture.system.handlePlayerInputChange(red.id, 16);
  fixture.system.handleGameTick();

  const assignment = fixture.system.state.assignments.get(red.id);
  assert.equal(assignment.slotKey, "st");
  assert.equal(red.disc.invMass, fixture.system.config.lockedInvMass);
  assert.deepEqual(red.disc.pos, formationV11.teams[1][0].position);
  assert.equal(red.disc.cGroup, C1 | 2);
  assert.equal(fixture.selected.length, 1);
  assert.ok(fixture.room.stadium.discs[0].pos.x >= 10000);
  assert.ok(fixture.room.stadium.discs[22].pos.x >= 10000);

  fixture.system.releasePlayer(red.id);
  assert.deepEqual(fixture.room.stadium.discs[0].pos, formationV11.teams[1][0].position);
  assert.deepEqual(fixture.room.stadium.discs[22].pos, formationV11.teams[1][0].position);
  assert.equal(red.disc.invMass, 0.5);
});

test("rakip takim dairesi ve dolu daire secilemez", () => {
  const fixture = createFixture({ expected: [[1, 1], [3, 1], [2, 2]] });
  const red = fixture.players[0];
  const secondRed = {
    id: 3,
    team: { id: 1 },
    input: 0,
    disc: {
      pos: { ...formationV11.teams[2][0].position }, radius: 18,
      cGroup: C1 | 2, invMass: 0.5, speed: { x: 0, y: 0 },
    },
  };
  fixture.room.players.push(secondRed);
  fixture.system.handlePlayerInputChange(secondRed.id, 16);
  fixture.system.handleGameTick();
  assert.equal(fixture.system.state.assignments.has(secondRed.id), false);

  moveTo(red, formationV11.teams[1][0].position);
  fixture.system.handlePlayerInputChange(red.id, 16);
  fixture.system.handleGameTick();
  moveTo(secondRed, formationV11.teams[1][0].position);
  fixture.system.handleGameTick();
  assert.equal(fixture.system.state.assignments.has(secondRed.id), false);
});

test("tum beklenen oyuncular mevki secmeden tamamlanma olayi gelmez", () => {
  const fixture = createFixture();
  moveTo(fixture.players[0], formationV11.teams[1][6].position);
  fixture.system.handlePlayerInputChange(1, 16);
  fixture.system.handleGameTick();
  assert.equal(fixture.completed.length, 0);

  moveTo(fixture.players[1], formationV11.teams[2][6].position);
  fixture.system.handlePlayerInputChange(2, 16);
  fixture.system.handleGameTick();
  assert.equal(fixture.completed.length, 1);
  assert.equal(fixture.completed[0].assignments.length, 2);
});

test("kilitli oyuncunun yalnizca kick inputu korunur", () => {
  const fixture = createFixture({ expected: [[1, 1]] });
  moveTo(fixture.players[0], formationV11.teams[1][0].position);
  fixture.system.handlePlayerInputChange(1, 16);
  fixture.system.handleGameTick();

  const operation = { byId: 1, input: 16 | 8 | 2 };
  fixture.system.handleOperationReceived(3, operation, { SendInput: 3 });
  assert.equal(operation.input, 16);
});

test('inherited formation selections also clear held directions once without dropping kick', async () => {
  const f = createFixture(); f.system.resetAll();
  const p = f.players[0]; p.input = 31;
  p.disc.damping = 0.87;
  f.room.fakeSendPlayerInput = (input, id) => { f.room.getPlayer(id).input = input; };
  f.system.startSelection(new Map([[1, 1], [2, 2]]), { timed: false,
    initialAssignments: [{ playerId: 1, teamId: 1, slotKey: 'st' }] });
  await Promise.resolve();
  assert.equal(p.input, 16);
  assert.equal(p.disc.invMass, f.system.config.lockedInvMass);
  assert.equal(p.disc.damping, 0);
  // Emulate native float storage so repeated checks cannot hide a mismatch.
  p.disc.invMass = Math.fround(p.disc.invMass);
  f.writes.length = 0;
  for (let i = 0; i < 120; i++) f.system.handleGameTick();
  assert.equal(f.writes.filter(([kind,id]) => kind === 'player' && id === 1).length, 0);
  f.system.resetAll();
  assert.equal(p.disc.damping, 0.87);
});

test('selecting anchors the disc and masks directions including during transition', async () => {
  const f = createFixture({ expected: [[1, 1], [2, 2]] });
  const p = f.players[0], sent = [];
  f.room.fakeSendPlayerInput = (value, id) => {
    sent.push({ value, id });
    // Faithful callback ordering: listeners may run before the player field
    // changes. An input correction must not recurse on that stale field.
    f.system.handlePlayerInputChange(id, value);
    f.room.getPlayer(id).input = value;
  };
  moveTo(p, formationV11.teams[1][0].position);
  p.input = 16 | 8 | 2;
  f.system.handlePlayerInputChange(1, p.input);
  f.system.handleGameTick();
  await Promise.resolve();
  assert.equal(p.input, 16);
  assert.equal(p.disc.invMass, f.system.config.lockedInvMass);
  assert.equal(f.system.state.playerStates.get(1).input, p.input);
  assert.deepEqual(sent, [{ value: 16, id: 1 }]);
  for (const bits of [1, 2, 4, 8, 15, 31]) {
    const op = { byId: 1, input: bits };
    f.system.handleOperationReceived(3, op, { SendInput: 3 });
    assert.equal(op.input, bits & 16);
    assert.equal(f.system.state.playerStates.get(1).input, bits & 16);
  }
  // Selection can close while the three-second map transition is running.
  f.system.state.selectionOpen = false;
  p.input = 9;
  f.system.handlePlayerInputChange(1, 9);
  f.system.handleGameTick();
  assert.equal(p.input, 9);
  const transitioning = { byId: 1, input: 31 };
  f.system.handleOperationReceived(3, transitioning, { SendInput: 3 });
  assert.equal(transitioning.input, 16);
  f.system.state.selectionOpen = true;
  f.system.releasePlayer(1);
  const unlocked = { byId: 1, input: 8 };
  f.system.handleOperationReceived(3, unlocked, { SendInput: 3 });
  assert.equal(unlocked.input, 8, 'changing position restores ordinary movement');
  f.system.resetAll();
});

test('formation selection targets expose actual outer radius and disappear after a claim', () => {
  const f = createFixture();
  const marker = f.system.state.markerPools.get(1)[0];
  marker.outerRadius = 25;
  const target = f.system.getSelectionTarget(1, 'st');
  assert.equal(target.radius, 25);
  assert.deepEqual(target.position, marker.position);
  target.position.x = 0;
  assert.notEqual(marker.position.x, 0);
  assert.equal(f.system.getSelectionTarget(999, 'st'), null);
  f.system.selectPosition(1, 'st');
  assert.equal(f.system.getSelectionTarget(1, 'st'), null);
  f.system.resetAll();
});

test("mevki birakilinca oyuncu daireden cikana kadar c1 geri eklenmez", () => {
  const fixture = createFixture({ expected: [[1, 1]] });
  const red = fixture.players[0];
  moveTo(red, formationV11.teams[1][0].position);
  fixture.system.handlePlayerInputChange(1, 16);
  fixture.system.handleGameTick();
  fixture.system.handlePlayerInputChange(1, 0);
  fixture.system.releasePlayer(1);
  assert.equal(red.disc.cGroup, 2);

  moveTo(red, { x: -330, y: 0 });
  fixture.system.handleGameTick();
  assert.equal(red.disc.cGroup, C1 | 2);
});

test("dizilisi sadece o takimin kaptani degistirebilir", () => {
  const fixture = createFixture();
  assert.equal(fixture.system.setTeamFormation(1, "4-2-3-1", 2), false);
  assert.equal(fixture.system.setTeamFormation(1, "4-2-3-1", 1), true);
});
