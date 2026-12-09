const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createShootoutSystem } = require('../../src/football/rules/shootout.system');
const { loadPenaltyStadium } = require('../../src/room/maps/stadium-loader');

function fixture(t, teamId = 1) {
  let system;
  const goals = [], results = [], writes = [], timers = [];
  const sandbox = API.Room.sandbox({
    onGameTick() { system?.handleGameTick(); },
    onTeamGoal(...args) { goals.push(args); system.handleTeamGoal(...args); },
    onCollisionDiscVsDisc(...args) { system?.handleCollisionDiscVsDisc(...args); },
    onPlayerBallKick(id) { system?.handlePlayerBallKick(id); },
    onPositionsReset() { system?.handlePositionsReset(); },
  }, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  for (const id of [1, 2]) sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth-${id}`);
  const room = {
    get players() { return sandbox.state.players; },
    get stadium() { return sandbox.state.stadium; },
    get gameState() { return sandbox.gameState; },
    getPlayer: id => sandbox.state.getPlayer(id),
    getDisc: id => sandbox.gameState?.physicsState.discs[id],
    setDiscProperties(id, properties) { writes.push({ id, properties }); sandbox.setDiscProperties(id, 0, properties, 0); },
    setPlayerDiscProperties: (id, properties) => sandbox.setDiscProperties(id, 1, properties, 0),
    setPlayerTeam: (id, team) => sandbox.setPlayerTeam(id, team, 0),
    setCurrentStadium: stadium => sandbox.setCurrentStadium(stadium, 0),
    startGame: () => sandbox.startGame(0), stopGame: () => sandbox.stopGame(0),
    setScoreLimit: n => sandbox.setScoreLimit(n, 0), setTimeLimit: n => sandbox.setTimeLimit(n, 0),
    sendAnnouncement() {},
  };
  system = createShootoutSystem({ getRoom: () => room,
    loadStadium: type => loadPenaltyStadium(API.Utils, type === 'penalty_red' ? 'red' : 'blue'),
    config: { startDelayMs: 0, mapTransitionMs: 0, betweenAttemptsMs: 2000 },
    runupConfig: { radius: 0 },
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout() {}, onResult: result => results.push(result),
  });
  system.start([{ playerId: 1, teamId: 1, role: 'forward' }, { playerId: 2, teamId: 2, role: 'goalkeeper' }]);
  if (teamId === 2) {
    system.handleTeamGoal(2, 0, {}, 0);
    timers.at(-1).callback(); goals.length = 0; results.length = 0;
  }
  t.after(() => { system.finalize(); sandbox.destroy(); });
  async function steps(n) { for (let tick = 0; tick < n; tick++) { sandbox.runSteps(1); await Promise.resolve(); await Promise.resolve(); } }
  const placeBall = properties => sandbox.setDiscProperties(0, 0, properties, 0);
  return { room, sandbox, system, goals, results, writes, timers, steps, placeBall };
}

for (const teamId of [1, 2]) {
  test(`native ${teamId} map uses its own ball, spawn positions and marker colors`, async t => {
    const f = fixture(t, teamId);
    assert.equal(f.system.getBallDiscId(), 0);
    assert.equal(f.system.getBall(), f.room.getDisc(0));
    assert.equal(f.room.getPlayer(teamId).disc.pos.x, -90);
    assert.equal(f.room.getPlayer(3 - teamId).disc.pos.x, 455);
    assert.equal(f.system.state.current.keeperSpawn.x, 455);
    for (let color = 1; color <= 10; color++) {
      assert.equal(f.room.stadium.discs.filter(d => d.color === color).length, 1);
    }
    await f.steps(1);
    assert.ok(f.writes.every(write => Object.keys(write.properties).every(key => key === 'color')));
  });

  for (const scored of [true, false]) test(`native ${teamId} map goal decides ${scored ? 'success' : 'miss'} exactly once`, async t => {
    const f = fixture(t, teamId);
    f.room.setPlayerDiscProperties(3 - teamId, { x: 455, y: 300 });
    if (scored) f.placeBall({ x: 445, y: 0, xspeed: 7, yspeed: 0 });
    else {
      // Cross the upper diagonal miss goal using ordinary native physics.
      f.placeBall({ x: 330, y: -70, xspeed: 0, yspeed: -5 });
    }
    for (let tick = 0; tick < 20 && !f.results.length; tick++) await f.steps(1);
    assert.equal(f.results.length, 1, JSON.stringify(f.goals));
    assert.equal(f.results[0].scored, scored);
    assert.equal(f.goals[0][0], scored ? teamId : 3 - teamId);
    assert.equal(f.system.handleTeamGoal(teamId, 0, {}, 0), false);
    assert.equal(f.results.length, 1);
    const marker = f.room.stadium.discs.findIndex(d => d.color === (teamId === 1 ? 1 : 6));
    assert.equal(f.room.getDisc(marker).color, scored ? 0x00ff00 : 0xff0000);
    await f.steps(180);
    assert.equal(f.room.getDisc(marker).color, scored ? 0x00ff00 : 0xff0000,
      'full native kickoff reset must preserve the recorded result marker');
  });

  test(`native ${teamId} physical countdown awards a miss without scripted ball writes`, async t => {
    const f = fixture(t, teamId);
    for (let tick = 0; tick < 900 && !f.results.length; tick++) await f.steps(1);
    assert.equal(f.results.length, 1);
    assert.equal(f.results[0].scored, false);
    assert.equal(f.goals[0][0], 3 - teamId);
    assert.ok(f.writes.every(write => Object.keys(write.properties).every(key => key === 'color')));
  });

  test(`native ${teamId} light contact and kick do not add scripted dribble or velocity`, async t => {
    const f = fixture(t, teamId);
    f.system.handleCollisionDiscVsDisc(0, null, 24, teamId);
    assert.equal(f.system.state.current.touched, true);
    f.system.handlePlayerBallKick(teamId);
    await f.steps(20);
    assert.ok(f.writes.every(write => Object.keys(write.properties).every(key => key === 'color')));
    assert.equal(f.results.length, 0);
  });

  test(`native ${teamId} shot and clock physics match an engine without the shootout controller`, async t => {
    const f = fixture(t, teamId);
    f.room.setPlayerDiscProperties(teamId, { x: 132, y: 0, xspeed: 0.1, yspeed: 0 });
    f.room.setPlayerDiscProperties(3 - teamId, { x: 455, y: 300 });
    const mirror = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    mirror.setSimulationSpeed(0);
    t.after(() => mirror.destroy());
    mirror.useSnapshot(f.sandbox.takeSnapshot());
    f.sandbox.playerInput(16, teamId); mirror.playerInput(16, teamId);
    for (let tick = 0; tick < 30; tick++) {
      await f.steps(1); mirror.runSteps(1);
      for (const id of [0, 5, 6, 7, 8, 9]) {
        const host = f.room.getDisc(id), other = mirror.gameState.physicsState.discs[id];
        assert.deepEqual({ ...host.pos }, { ...other.pos }, `tick ${tick}, disc ${id} position`);
        assert.deepEqual({ ...host.speed }, { ...other.speed }, `tick ${tick}, disc ${id} speed`);
      }
    }
    assert.equal(f.system.state.current.kicked, true);
  });
}

test('a decided native series keeps its marker results through the final kickoff reset', async t => {
  const f = fixture(t);
  f.system.settings.initialAttempts = 1;
  f.room.setPlayerDiscProperties(2, { x: 455, y: 300 });
  f.placeBall({ x: 445, y: 0, xspeed: 7, yspeed: 0 });
  await f.steps(10);
  assert.equal(f.results.length, 1);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 2);
  f.placeBall({ x: 330, y: -70, xspeed: 0, yspeed: -5 });
  await f.steps(10);
  assert.equal(f.results.length, 2);
  f.timers.at(-1).callback();
  assert.equal(f.system.isActive(), false);
  assert.equal(f.system.state.status, 'finished');
  await f.steps(180);
  for (const [color, expected] of [[1, 0x00ff00], [6, 0xff0000]]) {
    const id = f.room.stadium.discs.findIndex(d => d.color === color);
    assert.equal(f.room.getDisc(id).color, expected);
  }
  assert.deepEqual(f.system.state.score, { red: 1, blue: 0 });
  assert.equal(f.results.length, 2);
});
