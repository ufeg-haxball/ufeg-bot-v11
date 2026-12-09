const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createSubstitutionSystem } = require('../../src/football/players/substitution.system');
const { createMatchFlowSystem } = require('../../src/phases/match-flow/match-flow.system');

test('ffff01 blocks the waiting substitute but permits ordinary players and opens at stoppage', () => {
  const sandbox = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  for (const id of [1, 2]) {
    sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth-${id}`);
    sandbox.setPlayerTeam(id, id, 0);
  }
  sandbox.startGame(0);
  sandbox.gameState.state = 1;
  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    getPlayer: id => sandbox.state.getPlayer(id),
    setPlayerDiscProperties: (id, props) => sandbox.setDiscProperties(id, 1, props, 0),
    sendAnnouncement() {},
  };
  const system = createSubstitutionSystem({ getRoom: () => room, getCurrentMapType: () => 'match' });
  try {
    system.handleSelected({ playerId: 1, teamId: 1 }); system.syncPlayers();
    room.setPlayerDiscProperties(2, { x: 700, y: 975, xspeed: 0, yspeed: 0 });
    sandbox.playerInput(1, 1); sandbox.playerInput(1, 2);
    for (let i = 0; i < 160; i++) sandbox.runSteps(1);
    assert.ok(room.getPlayer(1).disc.pos.y > 900, 'waiting red must stay behind bench barrier');
    assert.ok(room.getPlayer(2).disc.pos.y < 900, 'ordinary blue must ignore bench barrier');
    system.handleStoppage();
    for (let i = 0; i < 160; i++) sandbox.runSteps(1);
    assert.ok(room.getPlayer(1).disc.pos.y < 900, 'released red can enter the pitch');
  } finally { system.resetAll(); sandbox.destroy(); }
});

test('native live recruitment waits; stoppage recruitment spawns during pause and resumes', () => {
  const sandbox = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  const sessions = new Map();
  const pauses = [];
  const room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; },
    getPlayer: id => sandbox.state.getPlayer(id),
    setPlayerDiscProperties: (id, props) => sandbox.setDiscProperties(id, 1, props, 0),
    setPlayerTeam: (id, team) => sandbox.setPlayerTeam(id, team, 0),
    setCurrentStadium: map => sandbox.setCurrentStadium(map, 0),
    setScoreLimit: limit => sandbox.setScoreLimit(limit, 0),
    setTimeLimit: limit => sandbox.setTimeLimit(limit, 0),
    startGame: () => sandbox.startGame(0), stopGame: () => sandbox.stopGame(0),
    setGamePaused: value => { pauses.push(value); sandbox.setGamePaused(value, 0); },
    sendAnnouncement() {},
  };
  let flow;
  const subs = createSubstitutionSystem({ getRoom: () => room, getCurrentMapType: () => flow.state.phase,
    getVacancies: () => flow.getMatchVacancies() });
  flow = createMatchFlowSystem({ getRoom: () => room, sessions, OperationType: API.OperationType,
    config: { mapTransitionMs: 0, postMatchDelayMs: 0, forfeitPlayerCount: -1 },
    loadStadium: () => loadMatchStadium(API.Utils),
    onMatchPlayerSelected: e => subs.handleSelected(e), onMatchRosterChanged: () => subs.syncPlayers() });
  function join(id) {
    sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth${id}`);
    sessions.set(id, { login: true, stats: {}, language: 'tr' });
  }
  function leave(id) { sessions.delete(id); sandbox.playerLeave(id); flow.handlePlayerLeave({ id }); }
  function pick(id) { flow.handleOperationReceived(API.OperationType.SendChat, { byId: 1, text: String(id) }); }
  try {
    for (let id = 1; id <= 6; id++) join(id);
    room.setCurrentStadium(loadMatchStadium(API.Utils));
    flow.state.phase = 'match'; flow.state.matchTeamSize = 3;
    for (let id = 1; id <= 6; id++) {
      const player = room.getPlayer(id), team = id % 2 === 1 ? 1 : 2;
      flow.state.lockedMatchTeams.set(player.id, team); room.setPlayerTeam(player.id, team);
    }
    room.startGame(); flow.handleGameStart(); sandbox.gameState.state = 1;
    join(7); flow.handleAuthenticated(room.getPlayer(7)); leave(3); pick(7);
    assert.equal(subs.isWaiting(7), true);
    assert.deepEqual({ x: room.getPlayer(7).disc.pos.x, y: room.getPlayer(7).disc.pos.y }, { x: -700, y: 975 });
    subs.handleStoppage();
    assert.equal(subs.isWaiting(7), false);
    assert.equal(pauses.length, 0);
    join(8); flow.handleAuthenticated(room.getPlayer(8)); leave(5);
    subs.handleStoppage();
    assert.deepEqual(pauses, [true]);
    pick(8);
    assert.equal(subs.isWaiting(8), false);
    assert.ok(room.getPlayer(8).disc);
    assert.deepEqual(pauses, [true, false]);
    assert.deepEqual(flow.getMatchVacancies(), []);
  } finally { subs.resetAll(); flow.finalize(); sandbox.destroy(); }
});
