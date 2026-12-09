const assert = require('node:assert/strict');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');

// Real native physics and production callbacks; only persistence and time are
// replaced. Tests must use chat registration, captain picks and native kicks.
function createFullFlowRoom(options = {}) {
  let clock = Date.now(), serial = 0, sandbox;
  const timers = new Map(), errors = [], messages = [];
  const schedule = (callback, delay) => {
    const timer = { id: ++serial, at: clock + delay, callback, unref() {} };
    timers.set(timer.id, timer);
    return timer;
  };
  const timerOptions = {};
  for (const prefix of ['matchFlow', 'formation', 'referee', 'penalty', 'slide', 'shootout', 'offside', 'goalAvatar', 'centerBall']) {
    timerOptions[`${prefix}ScheduleTimeout`] = schedule;
    timerOptions[`${prefix}CancelTimeout`] = timer => timers.delete(timer?.id);
  }
  const accounts = new Set();
  const repository = {
    async listTimedBans() { return []; }, async saveTimedBan() {}, async clearTimedBan() {},
    async tryAutoLogin() { return { status: 'not_registered' }; },
    async accountExists(nameKey) { return accounts.has(nameKey); },
    async authenticateOrRegister({ displayName, nameKey, language }) {
      accounts.add(nameKey);
      return { uid: `uid-${nameKey}`, displayName, normalizedName: nameKey, language, created: true, stats: {} };
    },
  };
  const config = new FootballRoomConfig(API, {
    accountRepository: repository, enableMatchResults: false, enableBanReports: false,
    enableMatchRecording: false, commandCooldownMs: 0, matchFlowRandom: () => 0,
    enableSyncDiagnostics: false,
    shootoutRandom: () => 0, matchFlowNow: () => clock, matchDataNow: () => clock,
    slideNow: () => clock,
    ...timerOptions, ...options,
    shootoutConfig: { startDelayMs: 0, ...options.shootoutConfig },
  });
  const callbacks = {};
  for (const name of ['PlayerJoin', 'PlayerLeave', 'PlayerTeamChange', 'PlayerAdminChange',
    'PlayerInputChange', 'PlayerSyncChange', 'GameStart', 'GameStop', 'GameEnd', 'GameTick', 'KickOff',
    'PositionsReset', 'PlayerBallKick', 'TeamGoal', 'GamePauseChange', 'StadiumChange', 'TeamColorsChange',
    'CollisionDiscVsDisc', 'CollisionDiscVsSegment', 'CollisionDiscVsPlane']) {
    callbacks[`on${name}`] = (...args) => {
      try { return config[`on${name}`]?.(...args); }
      catch (error) { errors.push(error); throw error; }
    };
  }
  sandbox = API.Room.sandbox(callbacks, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  const room = {
    get players() { return sandbox.state.players; },
    get stadium() { return sandbox.state.stadium; }, get gameState() { return sandbox.gameState; },
    getPlayer: id => sandbox.state.getPlayer(id), getPlayerList: () => sandbox.state.players,
    getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: id => sandbox.gameState?.physicsState.discs[id],
    // Hosted setters pass through operationReceived BEFORE native state is
    // changed. Skipping that callback hides recursive host-write failures.
    setDiscProperties: (id, props) => {
      const operation = API.EventFactory.setDiscProperties(id, props);
      operation.byId = 0;
      if (!options.hostOperations || config.onOperationReceived(API.OperationType.SetDiscProperties, operation) !== false)
        sandbox.setDiscProperties(id, 0, props, 0);
    },
    setPlayerDiscProperties: (id, props) => {
      const operation = API.EventFactory.setPlayerDiscProperties(id, props);
      operation.byId = 0;
      if (!options.hostOperations || config.onOperationReceived(API.OperationType.SetDiscProperties, operation) !== false)
        sandbox.setDiscProperties(id, 1, props, 0);
    },
    setCurrentStadium: stadium => sandbox.setCurrentStadium(stadium, 0),
    setPlayerTeam: (id, team) => {
      const operation = { byId: 0, playerId: id, team };
      if (!options.hostOperations || config.onOperationReceived(API.OperationType.SetPlayerTeam, operation) !== false)
        sandbox.setPlayerTeam(operation.playerId, operation.team, 0);
    },
    setPlayerAdmin: (id, admin) => sandbox.setPlayerAdmin(id, admin, 0),
    setPlayerAvatar: (id, avatar, headless = false) => sandbox.setPlayerAvatar(headless, avatar, id),
    setScoreLimit: limit => sandbox.setScoreLimit(limit, 0),
    setTimeLimit: limit => sandbox.setTimeLimit(limit, 0),
    setTeamColors: (teamId, angle, ...colors) => sandbox.setTeamColors(teamId, angle, colors, 0),
    startGame: () => sandbox.startGame(0), stopGame: () => sandbox.stopGame(0),
    setGamePaused: paused => sandbox.setGamePaused(paused, 0),
    fakeSendPlayerInput: (value, id) => {
      const operation = { byId: id, input: value };
      if (!options.hostOperations || config.onOperationReceived(API.OperationType.SendInput, operation) !== false)
        sandbox.playerInput(operation.input, id);
    },
    fakePlayerJoin: (...args) => sandbox.playerJoin(...args),
    fakePlayerLeave: id => sandbox.playerLeave(id),
    updateStadiumPlayerPhysics: props => sandbox.state.updateStadiumPlayerPhysics(props),
    sendAnnouncement: (...args) => {
      const [text, id] = args;
      messages.push({ text, id });
      options.onAnnouncement?.(...args);
    },
    kickPlayer: id => sandbox.playerLeave(id), addAuthBan: () => [1], removeBan() {}, clearBans() {},
  };
  config.room = room;
  config.initialize();
  const flow = config.matchFlowSystem, positions = config.formationPositionSystem;
  async function settle() { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); }
  async function runTimers() {
    let count = 0;
    while (true) {
      const timer = [...timers.values()].filter(t => t.at <= clock).sort((a, b) => a.at - b.at)[0];
      if (!timer) return;
      assert.ok(++count < 5000, 'timer loop');
      timers.delete(timer.id); timer.callback(); await settle();
    }
  }
  async function advance(ms) { clock += ms; await runTimers(); await settle(); }
  async function steps(count) {
    for (let i = 0; i < count; i++) {
      sandbox.runSteps(1); await Promise.resolve(); await Promise.resolve();
      clock += 1000 / 60; await runTimers();
    }
    await settle();
  }
  function chat(id, text) { return config.onOperationReceived(API.OperationType.SendChat, { byId: id, text }); }
  function input(id, value) {
    const message = { byId: id, input: value };
    if (config.onOperationReceived(API.OperationType.SendInput, message) !== false) sandbox.playerInput(message.input, id);
  }
  async function join(id) {
    const name = `Player${id}`, auth = `auth-${id}`, conn = `conn-${id}`;
    const [[visibleName]] = config.modifyPlayerDataBefore(id, name, 'tr', null, conn, auth);
    sandbox.playerJoin(id, visibleName, 'tr', null, conn, auth);
    await settle(); chat(id, '!register TestPass123'); await settle();
    assert.equal(config.playerSessions.get(id)?.login, true);
  }
  async function boot(count = 14) { for (let id = 1; id <= count; id++) { await join(id); await advance(1001); } }
  async function select(id) {
    const teamId = flow.state.assignments.get(id);
    const formation = positions.config.formations[positions.state.teamFormations.get(teamId)];
    const slot = formation.teams[teamId].find(s => ![...positions.state.assignments.values()]
      .some(a => a.teamId === teamId && a.slotKey === s.key));
    assert.ok(slot);
    room.setPlayerDiscProperties(id, { ...slot.position, xspeed: 0, yspeed: 0 });
    input(id, 16); await steps(1); input(id, 0);
    assert.ok(positions.state.assignments.has(id));
  }
  async function draft() {
    if (flow.state.captainStage === 'signup') await advance(10001);
    for (const id of flow.state.assignments.keys()) if (!positions.state.assignments.has(id)) await select(id);
    let count = 0;
    while (flow.state.captainStage === 'draft') {
      assert.ok(++count < 30);
      const candidate = room.players.find(p => config.playerSessions.get(p.id)?.login
        && !flow.state.assignments.has(p.id));
      assert.ok(candidate, 'draft must not wait for nonexistent players');
      chat(flow.state.captains[flow.state.pickTeam], String(candidate.id));
      await settle(); await select(candidate.id);
    }
    await advance(5001); await advance(1001); await steps(3);
    assert.equal(flow.state.phase, 'match');
  }
  async function kickOff() {
    const id = room.players.find(p => p.team.id === 1).id;
    room.setPlayerDiscProperties(id, { x: -22, y: 0, xspeed: 0, yspeed: 0 });
    input(id, 16); await steps(2); input(id, 0);
    assert.equal(room.gameState.state, 1);
    room.setDiscProperties(0, { x: -50, y: 0, xspeed: 0, yspeed: 0 });
  }
  async function close() { config.finalize(); sandbox.destroy(); await settle(); }
  return { config, room, sandbox, flow, positions, errors, messages, timers,
    advance, steps, settle, chat, input, join, boot, select, draft, kickOff, close };
}

module.exports = { createFullFlowRoom };
