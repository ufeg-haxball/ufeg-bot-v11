const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createCornerSystem } = require('../../src/football/rules/corner.system');
const { createGoalKickSystem } = require('../../src/football/rules/goal-kick.system');
const { createFreeKickSystem } = require('../../src/football/rules/free-kick.system');
const { createRestartPlayerInvMassSystem } = require('../../src/football/rules/restart-player-invmass.system');

for (const kind of ['corner', 'goalKick', 'freeKick']) {
  test(kind + ': held kick closes restart even without input near the ball', () => {
    let system;
    const s = API.Room.sandbox({ onPlayerBallKick(id) { system?.handlePlayerBallKick(id); } },
      { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    s.setSimulationSpeed(0);
    s.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    for (let id = 1; id <= 3; id++) {
      s.playerJoin(id, 'P' + id, 'tr', null, 'local', 'auth' + id);
      s.setPlayerTeam(id, id === 1 ? 1 : 2, 0);
    }
    s.startGame(0); s.gameState.state = 1;
    const room = { get players() { return s.state.players; }, get stadium() { return s.state.stadium; },
      get gameState() { return s.gameState; }, getPlayer: id => s.state.getPlayer(id),
      getPlayerDisc: id => s.state.getPlayer(id)?.disc,
      getBall: () => s.gameState.physicsState.discs[0],
      getDisc: id => s.gameState.physicsState.discs[id],
      setDiscProperties: (id, v) => s.setDiscProperties(id, 0, v, 0),
      setPlayerDiscProperties: (id, v) => s.setDiscProperties(id, 1, v, 0),
      sendAnnouncement() {} };
    const mass = createRestartPlayerInvMassSystem({ getRoom: () => room });
    const create = { corner: createCornerSystem, goalKick: createGoalKickSystem, freeKick: createFreeKickSystem }[kind];
    system = create({ getRoom: () => room, getCurrentMapType: () => 'match',
      OperationType: API.OperationType, restartPlayerInvMass: mass });
    const id = kind === 'corner' ? 2 : 1;
    const nativeMass = room.getPlayerDisc(id).invMass;
    try {
      if (kind === 'corner') system.awardCorner({ side: 'left', vertical: 'top' });
      else if (kind === 'goalKick') system.awardGoalKick({ side: 'left', vertical: 'top' });
      else system.handleFoul({ id: 1, victimId: 1, offenderId: 2,
        victimTeamId: 1, offenderTeamId: 2, position: { x: 600, y: 0 } });
      const ball = room.getBall();
      const spot = { ...ball.pos };
      room.setPlayerDiscProperties(id, { x: 0, y: 600 });
      system.handleOperationReceived(API.OperationType.SendInput, { byId: id, input: 16 });
      s.playerInput(16, id);
      assert.equal(system.state.restart.kickArmedAtTick, null);
      assert.equal(system.isRestartActive(), true);
      // Another callback while the main ball is far away cannot consume the award.
      system.handlePlayerBallKick(id);
      assert.equal(system.isRestartActive(), true);
      room.setPlayerDiscProperties(id, { x: spot.x, y: spot.y + 25, xspeed: 0, yspeed: 0 });
      s.runSteps(2);
      assert.equal(system.isRestartActive(), false);
      assert.equal(room.getPlayerDisc(id).invMass, nativeMass);
      assert.ok(Math.hypot(ball.speed.x, ball.speed.y) > 0);
    } finally { system.resetAll(); mass.resetAll(); s.destroy(); }
  });
}
