const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');

for (const side of ['left', 'right']) for (const release of ['kick', 'contact']) {
  test(`${side} native penalty restores ordinary play after first ${release}`, async () => {
    const direction = side === 'left' ? -1 : 1;
    const defending = side === 'left' ? 1 : 2;
    const config = new FootballRoomConfig(API, { enablePlayerAccess: false,
      enableSlide: false, enableBallCurve: false, enableFormationPositions: false,
      enableMatchData: false });
    const callbacks = {};
    for (const name of ['GameTick', 'PlayerBallKick', 'GameStart', 'GameStop', 'GameEnd',
      'TeamGoal', 'PositionsReset', 'StadiumChange', 'PlayerTeamChange', 'PlayerLeave',
      'CollisionDiscVsDisc', 'GamePauseChange']) callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
    const sandbox = API.Room.sandbox(callbacks, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    sandbox.setSimulationSpeed(0);
    config.room = {
      get players() { return sandbox.state.players; },
      get gameState() { return sandbox.gameState; },
      get stadium() { return sandbox.state.stadium; },
      getPlayer: id => sandbox.state.getPlayer(id),
      getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
      getBall: () => sandbox.gameState?.physicsState.discs[0],
      getDisc: id => sandbox.gameState?.physicsState.discs[id],
      setPlayerDiscProperties: (id, props) => sandbox.setDiscProperties(id, 1, props, 0),
      setDiscProperties: (id, props) => sandbox.setDiscProperties(id, 0, props, 0),
      sendAnnouncement() {},
    };
    config.currentMapType = 'match';
    sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    for (const id of [1, 2, 3, 4]) {
      sandbox.playerJoin(id, `P${id}`, 'tr', null, 'local', `auth${id}`);
      sandbox.setPlayerTeam(id, id % 2 === 0 ? defending : 3 - defending, 0);
    }
    sandbox.startGame(0);
    sandbox.gameState.state = 1;
    const room = config.room;
    for (const id of [1, 2, 3, 4]) room.setPlayerDiscProperties(id, { x: direction * 1300, y: 100 });
    const masses = room.players.map(p => p.disc.invMass);
    async function step(n) { for (let i = 0; i < n; i++) { sandbox.runSteps(1); await Promise.resolve(); } }
    try {
      const result = config.freeKickSystem.handleFoul({ id: 1, position: { x: direction * 1300, y: 0 },
        victimId: 1, victimName: 'P1', victimTeamId: 3 - defending, offenderId: 4, offenderTeamId: defending });
      assert.equal(result.type, 'penalty_candidate');
      assert.equal(config.freeKickSystem.isRestartActive(), false);
      assert.equal(config.penaltySystem.isRestartActive(), true);
      const restart = config.penaltySystem.state.restart;
      const marker = room.getDisc(restart.waitDiscId);
      assert.equal(marker.radius, 90);
      assert.equal(restart.keeperId, 2);
      sandbox.playerInput(side === 'left' ? 8 : 4, 2);
      await step(299);
      assert.equal(config.penaltySystem.state.restart.phase, 'waiting');
      assert.ok(Math.abs(room.getBall().pos.x - direction * 1295) < 0.01);
      assert.ok(Math.abs(room.getPlayerDisc(2).pos.x) >= 1583,
        'goalkeeper cannot cross the dedicated goal-line barrier');
      assert.ok(Math.abs(room.getPlayerDisc(1).pos.x) <= 1190.1,
        'waiting circle naturally pushes overlapping taker outside');
      await step(1);
      assert.equal(config.penaltySystem.state.restart.phase, 'ready');
      assert.equal(marker.radius, 0);
      room.setPlayerDiscProperties(1, { x: direction * (release === 'contact' ? 1273 : 1271),
        y: 0, xspeed: release === 'contact' ? direction * 0.2 : 0, yspeed: 0 });
      if (release === 'kick') {
        const input = { byId: 1, input: 16 | (side === 'left' ? 4 : 8) };
        config.onOperationReceived(API.OperationType.SendInput, input, 0, 0);
        sandbox.playerInput(input.input, 1);
      }
      await step(1);
      assert.equal(config.penaltySystem.isRestartActive(), false);
      assert.equal(config.offsideSystem.state.pendingPass.penaltyExempt, true,
        'both kick and contact start an offside-exempt direct penalty pass');
      assert.ok(Math.hypot(room.getBall().speed.x, room.getBall().speed.y) > 0);
      assert.equal(room.getBall().invMass, 1.7);
      assert.deepEqual(room.players.map(p => p.disc.invMass), masses);
      for (const p of room.players) assert.equal(p.disc.cGroup & (restart.areaFlag | restart.keeperFlag), 0);
      if (release === 'contact') {
        // Complete the allowed short dribble before checking ordinary play.
        room.setDiscProperties(0, { x: direction * 1311, y: 0, xspeed: direction * 0.2, yspeed: 0 });
        room.setPlayerDiscProperties(1, { x: direction * 1287, y: 0, xspeed: 0, yspeed: 0 });
        await step(1);
        assert.equal(config.penaltySystem.isShotActiveFor(1), false);
        assert.ok(Math.abs(room.getBall().speed.x) > 6);
        // A subsequent miss is an ordinary goal kick, not an expired penalty.
        room.setDiscProperties(0, { x: direction * 1610, y: 500, xspeed: 0, yspeed: 0 });
        await step(1);
        assert.equal(config.goalKickSystem.state.restart.teamId, defending);
        assert.equal(config.goalKickSystem.state.restart.reason, 'ball_out');
      }
    } finally { config.finalize(); sandbox.destroy(); }
  });
}
