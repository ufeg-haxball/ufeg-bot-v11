const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const curveConfig = require('../../config/rules/ball-curve.config');

async function simulateGoalKick(teamId, chargeRatio) {
  const decisions = [], writes = [];
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false, enableSlide: false,
    enableOffside: false, enableFouls: false, enableThrowIns: false, enableCorners: false,
    enableFreeKicks: false, enablePenalties: false, enableMatchData: false,
    refereeConfig: { enabled: false },
    handlers: { playerBallKick() { decisions.push(Math.hypot(room.getBall().speed.x, room.getBall().speed.y)); } } });
  const callbacks = {};
  for (const name of ['GameTick', 'PlayerBallKick', 'GameStart', 'GameStop', 'StadiumChange',
    'PlayerTeamChange', 'CollisionDiscVsDisc', 'CollisionDiscVsSegment', 'CollisionDiscVsPlane', 'PositionsReset']) {
    callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
  }
  const sandbox = API.Room.sandbox(callbacks, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  const room = { get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; }, get stadium() { return sandbox.state.stadium; },
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: id => sandbox.gameState?.physicsState.discs[id],
    getPlayer: id => sandbox.state.getPlayer(id),
    getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
    setDiscProperties(id, values) { if (id === 0) writes.push(values); sandbox.setDiscProperties(id, 0, values, 0); },
    setPlayerDiscProperties: (id, values) => sandbox.setDiscProperties(id, 1, values, 0),
    sendAnnouncement() {} };
  config.room = room;
  config.currentMapType = 'match';
  async function step() { sandbox.runSteps(1); await Promise.resolve(); await Promise.resolve(); }
  try {
    sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    sandbox.playerJoin(1, 'Power test', 'tr', null, 'local', 'power-test');
    sandbox.setPlayerTeam(1, teamId, 0);
    sandbox.startGame(0);
    sandbox.gameState.state = 1;
    config.goalKickSystem.awardGoalKick({ side: teamId === 1 ? 'left' : 'right', vertical: 'top' });
    const direction = teamId === 1 ? 1 : -1;
    const spot = { ...config.goalKickSystem.state.restart.spot };
    room.setPlayerDiscProperties(1, { x: spot.x - direction * 25, y: spot.y, xspeed: 0, yspeed: 0 });
    const minimum = Math.round(curveConfig.contact.minSeconds * curveConfig.ticksPerSecond);
    const maximum = Math.round(curveConfig.contact.maxSeconds * curveConfig.ticksPerSecond);
    const ticks = chargeRatio == null ? 1 : minimum + Math.round(chargeRatio * (maximum - minimum));
    for (let i = 0; i < ticks; i++) await step();
    const mass = room.getBall().invMass;
    sandbox.playerInput(16, 1); // No direction held: a set-piece bar must still work.
    await step();
    const speed = Math.hypot(room.getBall().speed.x, room.getBall().speed.y);
    assert.equal(decisions.length, 1);
    assert.equal(config.goalKickSystem.isRestartActive(), false);
    assert.equal(room.getBall().invMass, mass);
    assert.ok(writes.every(write => !Object.hasOwn(write, 'damping')));
    sandbox.playerInput(0, 1);
    room.setPlayerDiscProperties(1, { x: 0, y: 600, xspeed: 0, yspeed: 0 });
    writes.length = 0;
    for (let i = 0; i < 1100 && Math.hypot(room.getBall().speed.x, room.getBall().speed.y) > 0.02; i++) await step();
    assert.ok(writes.every(write => !Object.hasOwn(write, 'xspeed') && !Object.hasOwn(write, 'yspeed')),
      'range must come from launch power, not continuous speed corrections');
    return { speed, nativeSpeed: decisions[0], endX: room.getBall().pos.x };
  } finally { config.finalize(); sandbox.destroy(); }
}

for (const teamId of [1, 2]) {
  test(`V11 replay goal kick, team ${teamId}: cap 23.48 restores distinct half/full ranges on the 3200-unit pitch`, async t => {
    const results = [];
    for (const ratio of [null, 0.1, 0.5, 1]) results.push(await simulateGoalKick(teamId, ratio));
    const [normal, small, half, full] = results;
    t.diagnostic(JSON.stringify({ teamId, results }));
    const direction = teamId === 1 ? 1 : -1;
    assert.ok(Math.abs(normal.speed - normal.nativeSpeed * 0.99) < 1e-9);
    assert.ok(small.speed > normal.speed);
    assert.ok(half.speed > small.speed);
    assert.ok(full.speed > half.speed);
    assert.ok(small.endX * direction >= -700, 'even a small bar must reach the middle of the own half');
    // The native release adds one contact tick: half charge is 80/157.
    // At damping 0.99 its 20.949875 launch coasts to approximately x=651.
    assert.ok(Math.abs(half.speed - 20.949875159235667) < 1e-6);
    assert.ok(Math.abs(full.speed - 23.48) < 1e-6);
    assert.ok(Math.abs(half.endX - 651 * direction) < 3, `V11 half bar should coast to x=651, got ${half.endX}`);
    assert.ok(Math.abs(full.endX - 904 * direction) < 3, `V11 23.48 full-bar cap should coast to x=904, got ${full.endX}`);
  });
}
