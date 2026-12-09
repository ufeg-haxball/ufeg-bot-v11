const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');

async function shoot({ defenderTeam = 2, offset = 22.3, y = 0, direction = 1, contactX = 1250 }) {
  const collisions = [];
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false, enableBallCurve: false,
    enableSlide: false, enableOffside: false, enableFouls: false, enableThrowIns: false,
    enableCorners: false, enableGoalKicks: false, enableFreeKicks: false, enablePenalties: false,
    refereeConfig: { enabled: false },
    handlers: { collisionDiscVsDisc(d1, p1, d2, p2) {
      if ((p1 === 2 || p2 === 2) && (d1 === 0 || d2 === 0)) collisions.push({ ...room.getBall().speed });
    } } });
  const callbacks = {};
  for (const name of ['GameTick', 'PlayerBallKick', 'GameStart', 'GameStop', 'StadiumChange',
    'PlayerTeamChange', 'CollisionDiscVsDisc', 'CollisionDiscVsSegment', 'CollisionDiscVsPlane',
    'TeamGoal', 'PositionsReset']) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
  const sandbox = API.Room.sandbox(callbacks, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  const room = { get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; }, get stadium() { return sandbox.state.stadium; },
    getPlayer: id => sandbox.state.getPlayer(id), getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
    getBall: () => sandbox.gameState?.physicsState.discs[0],
    getDisc: id => sandbox.gameState?.physicsState.discs[id],
    setDiscProperties: (id, values) => sandbox.setDiscProperties(id, 0, values, 0),
    setPlayerDiscProperties: (id, values) => sandbox.setDiscProperties(id, 1, values, 0), sendAnnouncement() {} };
  config.room = room;
  config.currentMapType = 'match';
  try {
    sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    for (const id of [1, 2]) {
      sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth-${id}`);
      sandbox.setPlayerTeam(id, id === 1 ? (direction > 0 ? 1 : 2) : defenderTeam, 0);
    }
    sandbox.startGame(0);
    sandbox.gameState.state = 1;
    room.setDiscProperties(0, { x: 1100 * direction, y, xspeed: 0, yspeed: 0 });
    room.setPlayerDiscProperties(1, { x: 1075 * direction, y, xspeed: 0, yspeed: 0 });
    room.setPlayerDiscProperties(2, { x: contactX * direction, y: y + offset, xspeed: 0, yspeed: 0 });
    config.matchDataSystem.captureBallMotion();
    sandbox.playerInput(16, 1);
    for (let i = 0; i < 400 && !config.matchData.getState().lastGoal; i++) {
      sandbox.runSteps(1);
      await Promise.resolve(); await Promise.resolve();
    }
    assert.ok(collisions.length > 0, 'a genuine native player-ball collision must occur');
    const goal = config.matchData.getState().lastGoal;
    assert.ok(goal, `ball did not score: ${JSON.stringify({ ball: room.getBall().pos, collisions })}`);
    return { goal, lastTouch: config.matchData.getState().ball.lastTouch,
      players: config.matchData.getSnapshot().players, collisions };
  } finally { config.finalize(); sandbox.destroy(); }
}

test('native grazing defender collision preserves the shooter, not an own goal, in both directions', async () => {
  for (const direction of [1, -1]) {
    const result = await shoot({ direction, defenderTeam: direction > 0 ? 2 : 1 });
    assert.equal(result.lastTouch.playerId, 2);
    assert.equal(result.goal.scorerId, 1);
    assert.equal(result.goal.ownGoal, false);
    assert.equal(result.players.find(p => p.playerId === 2).stats.ownGoals, 0);
  }
});

test('native grazing teammate collision does not steal the shooter goal', async () => {
  const result = await shoot({ defenderTeam: 1 });
  assert.equal(result.lastTouch.playerId, 2);
  assert.equal(result.goal.scorerId, 1);
  assert.equal(result.goal.assistId, null);
});

test('native deliberate-size teammate deflection receives the goal and leaves a legitimate assist', async () => {
  const result = await shoot({ defenderTeam: 1, offset: 15, contactX: 1450 });
  assert.equal(result.goal.scorerId, 2);
  assert.equal(result.goal.assistId, 1);
});

test('native defender redirection of an off-target ball still counts as an own goal', async () => {
  const result = await shoot({ defenderTeam: 2, offset: 15, y: 170, contactX: 1450 });
  assert.equal(result.goal.scorerId, 2);
  assert.equal(result.goal.ownGoal, true);
  assert.equal(result.goal.assistId, null);
});
