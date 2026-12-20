const assert = require("node:assert/strict");
const test = require("node:test");

const API = require("node-haxball")();
const { loadFormationStadium } = require("../../src/room/maps/stadium-loader");
const {
  createFormationPositionSystem,
} = require("../../src/phases/formation/formation-position.system");
const { createMatchFlowSystem } = require('../../src/phases/match-flow/match-flow.system');
const maps = require('../../src/room/maps/stadium-loader');

for (const teamId of [1, 2]) test(`native team ${teamId}: selection anchors the disc and permits only kick`, async () => {
  let system;
  const sandbox = API.Room.sandbox({
    onPlayerInputChange: (id, input) => system?.handlePlayerInputChange(id, input),
    onGameTick: () => system?.handleGameTick(),
  }, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  const room = {
    get players() { return sandbox.state.players; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: id => sandbox.state.getPlayer(id),
    getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
    setDiscProperties: (id, props) => sandbox.setDiscProperties(id, 0, props, 0),
    setPlayerDiscProperties: (id, props) => sandbox.setDiscProperties(id, 1, props, 0),
    fakeSendPlayerInput: (input, id) => sandbox.playerInput(input, id),
  };
  system = createFormationPositionSystem({ getRoom: () => room, getCurrentMapType: () => 'formation' });
  try {
    sandbox.setCurrentStadium(loadFormationStadium(API.Utils), 0);
    sandbox.playerJoin(7, 'SelectedPlayer', 'tr', null, 'local', 'formation-lock');
    sandbox.setPlayerTeam(7, teamId, 0);
    sandbox.startGame(0);
    system.startSelection(new Map([[7, teamId]]), { timed: false });
    const marker = system.state.markerPools.get(teamId)[0];
    const center = { ...marker.position };
    sandbox.setDiscProperties(7, 1, { x: center.x + 31, y: center.y, xspeed: 0, yspeed: 0 }, 0);
    sandbox.playerInput(16 | 4, 7);
    sandbox.runSteps(1);
    await Promise.resolve();
    assert.equal(system.state.assignments.get(7)?.slotKey, 'st');
    assert.equal(room.getPlayer(7).input, 16, 'held directional input is released');
    assert.equal(room.getPlayerDisc(7).invMass, Math.fround(system.config.lockedInvMass));
    for (const raw of [1, 2, 4, 8, 15, 31, 16, 0]) {
      const op = { byId: 7, input: raw };
      system.handleOperationReceived(API.OperationType.SendInput, op, API.OperationType);
      sandbox.playerInput(op.input, 7);
      sandbox.runSteps(2);
      assert.equal(room.getPlayer(7).input, raw & 16);
      assert.ok(Math.hypot(room.getPlayerDisc(7).pos.x - center.x, room.getPlayerDisc(7).pos.y - center.y) < 0.5,
        JSON.stringify({ raw, center, pos: room.getPlayerDisc(7).pos }));
    }
    assert.equal(system.changePosition(7), true);
    const releasedX = room.getPlayerDisc(7).pos.x;
    const direction = teamId === 1 ? 1 : -1;
    const movement = { byId: 7, input: teamId === 1 ? 8 : 4 };
    system.handleOperationReceived(API.OperationType.SendInput, movement, API.OperationType);
    sandbox.playerInput(movement.input, 7);
    sandbox.runSteps(25);
    assert.equal(room.getPlayer(7).input, movement.input);
    assert.ok(room.getPlayerDisc(7).invMass < 1000);
    assert.ok((room.getPlayerDisc(7).pos.x - releasedX) * direction > 1,
      'changing position restores movement away from the spawn wall');
  } finally { system.resetAll(); sandbox.destroy(); }
});

test('native formation starts with spectators, positions open during draft and selections survive until match', () => {
  const sandbox = API.Room.sandbox({}, {
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const timers = new Set();
  const scheduleTimeout = (callback, delay) => {
    const timer = { callback, delay };
    timers.add(timer);
    return timer;
  };
  const cancelTimeout = timer => timers.delete(timer);
  const sessions = new Map();
  let flow;
  const room = {
    get players() { return sandbox.state.players; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: id => sandbox.state.getPlayer(id),
    getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
    setDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 0, properties, 0),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
    setPlayerTeam(id, team) {
      sandbox.setPlayerTeam(id, team, 0);
      positions.handlePlayerTeamChange(id, team);
      flow.handlePlayerTeamChange(id, team);
    },
    setCurrentStadium: stadium => sandbox.setCurrentStadium(stadium, 0),
    startGame: () => sandbox.startGame(0),
    stopGame() { positions.resetAll(); sandbox.stopGame(0); },
    sendAnnouncement() {},
  };
  const positions = createFormationPositionSystem({
    getRoom: () => room, getCurrentMapType: () => flow.state.phase,
    onComplete: lineup => flow.handleFormationComplete(lineup),
    scheduleTimeout, cancelTimeout,
  });
  const sync = ({ assignments }) => positions.state.active
    ? positions.syncExpectedTeams(assignments) : positions.startSelection(assignments);
  flow = createMatchFlowSystem({
    config: { mapTransitionMs: 0, postMatchDelayMs: 0 },
    getRoom: () => room, sessions, OperationType: { SendChat: 1 }, random: () => 0,
    loadStadium: phase => ({ warmup: maps.loadWarmupStadium, little_match: maps.loadLittleMatchStadium,
      formation: maps.loadFormationStadium, match: maps.loadMatchStadium })[phase](API.Utils),
    onDraftRosterChanged: sync, onDraftComplete: sync,
    onPositioningCancelled: () => positions.resetAll(),
    scheduleTimeout, cancelTimeout,
  });
  try {
    flow.initialize();
    for (let id = 1; id <= 14; id++) {
      sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `formation-${id}`);
      sessions.set(id, { login: true, afk: false, language: 'tr' });
      flow.handleAuthenticated();
    }
    assert.equal(flow.state.phase, 'formation');
    assert.ok(sandbox.gameState);
    assert.ok(room.players.every(p => p.team.id === 0));
    flow.selectCaptains();
    assert.equal(positions.state.expectedTeams.size, 2);
    assert.ok(room.getPlayerDisc(1));
    positions.selectPosition(1, 'st');
    while (flow.state.captainStage === 'draft') {
      const next = room.players.find(p => !flow.state.assignments.has(p.id));
      flow.handleOperationReceived(1, { byId: flow.state.captains[flow.state.pickTeam], text: String(next.id) });
    }
    assert.equal(positions.state.assignments.get(1).slotKey, 'st');
    for (const [id, teamId] of flow.state.assignments) {
      if (positions.state.assignments.has(id)) continue;
      const slot = positions.config.formations['4-2-3-1'].teams[teamId].find(s =>
        ![...positions.state.assignments.values()].some(a => a.teamId === teamId && a.slotKey === s.key));
      positions.selectPosition(id, slot.key);
    }
    assert.equal(flow.state.captainStage, 'positions');
    assert.equal(flow.state.matchStartTimer.delay, 3000);
    flow.state.matchStartTimer.callback();
    assert.equal(flow.state.phase, 'match');
    assert.ok(room.players.every(p => p.disc && p.disc.invMass < 1000));
  } finally {
    flow.finalize(); positions.resetAll(); sandbox.destroy();
  }
});

for (const teamId of [1, 2]) {
test(`native formation team ${teamId}: outer disc is passable, inner is solid, kick selects the intersecting role`, () => {
  const sandbox = API.Room.sandbox({}, {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  sandbox.setSimulationSpeed(0);
  const room = {
    get players() { return sandbox.state.players; },
    get stadium() { return sandbox.state.stadium; },
    getPlayer: (id) => sandbox.state.getPlayer(id),
    getPlayerDisc: (id) => sandbox.state.getPlayer(id)?.disc,
    setDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 0, properties, 0),
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
  };
  const system = createFormationPositionSystem({
    getRoom: () => room,
    getCurrentMapType: () => "formation",
    config: { c1Flag: API.CollisionFlags.c1 },
  });

  try {
    sandbox.setCurrentStadium(loadFormationStadium(API.Utils), 0);
    sandbox.playerJoin(7, "Formation player", "tr", null, "local", "formation-test");
    sandbox.setPlayerTeam(7, teamId, 0);
    sandbox.startGame(0);
    assert.equal(system.startSelection(new Map([[7, teamId]]), { timed: false }), true);
    const marker = system.state.markerPools.get(teamId)[0];
    const originalCGroup = room.getPlayerDisc(7).cGroup;
    assert.equal(marker.outerRadius, 15);
    assert.equal(room.stadium.discs[marker.innerDiscId].radius, 8);

    // An 18-radius player overlaps the outer circle at 31 units, but not the inner circle.
    sandbox.setDiscProperties(7, 1, {
      x: marker.position.x + 31, y: marker.position.y, xspeed: 0, yspeed: 0,
    }, 0);
    sandbox.runSteps(1);
    system.handleGameTick();
    assert.equal(system.state.assignments.has(7), false);
    assert.ok(Math.abs(room.getPlayerDisc(7).pos.x - marker.position.x - 31) < 0.01);

    sandbox.setDiscProperties(7, 1, {
      x: marker.position.x + 25, y: marker.position.y, xspeed: 0, yspeed: 0,
    }, 0);
    sandbox.runSteps(1);
    assert.ok(room.getPlayerDisc(7).pos.x - marker.position.x >= 25.99);
    sandbox.setDiscProperties(7, 1, {
      x: marker.position.x + 31, y: marker.position.y, xspeed: 0, yspeed: 0,
    }, 0);
    system.handlePlayerInputChange(7, 16);
    assert.equal(room.getPlayerDisc(7).cGroup & API.CollisionFlags.c1, 0);

    system.handleGameTick();
    const assignment = system.state.assignments.get(7);
    assert.equal(assignment.slotKey, "st");
    assert.equal(room.getPlayerDisc(7).invMass, Math.fround(system.config.lockedInvMass));
    assert.equal(room.getPlayerDisc(7).cGroup, originalCGroup);
    assert.ok(sandbox.gameState.physicsState.discs[marker.outerDiscId].pos.x >= 10000);
    assert.ok(sandbox.gameState.physicsState.discs[marker.innerDiscId].pos.x >= 10000);
  } finally {
    system.resetAll();
    sandbox.destroy();
  }
});
}

