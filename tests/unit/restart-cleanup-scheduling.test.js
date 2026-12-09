const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createCornerSystem } = require('../../src/football/rules/corner.system');
const { createGoalKickSystem } = require('../../src/football/rules/goal-kick.system');
const { createFreeKickSystem } = require('../../src/football/rules/free-kick.system');
const { createRestartPlayerInvMassSystem } = require('../../src/football/rules/restart-player-invmass.system');

for (const [kind, create] of [['corner', createCornerSystem], ['goalKick', createGoalKickSystem],
  ['freeKick', createFreeKickSystem]]) {
  test(`${kind}: deferred cleanup restores physics but never unlocks a replacement restart or map`, t => {
    const sandbox = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    sandbox.setSimulationSpeed(0);
    sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
    for (const id of [1, 2]) {
      sandbox.playerJoin(id, `Player${id}`, 'tr', null, 'local', `auth${id}`);
      sandbox.setPlayerTeam(id, id, 0);
    }
    sandbox.startGame(0); sandbox.gameState.state = 1;
    const room = { get players() { return sandbox.state.players; },
      get gameState() { return sandbox.gameState; }, get stadium() { return sandbox.state.stadium; },
      getPlayer: id => sandbox.state.getPlayer(id), getPlayerDisc: id => sandbox.state.getPlayer(id)?.disc,
      getBall: () => sandbox.gameState.physicsState.discs[0],
      getDisc: id => sandbox.gameState.physicsState.discs[id],
      setDiscProperties: (id, props) => sandbox.setDiscProperties(id, 0, props, 0),
      setPlayerDiscProperties: (id, props) => sandbox.setDiscProperties(id, 1, props, 0),
      sendAnnouncement() {} };
    const pending = [], mass = createRestartPlayerInvMassSystem({ getRoom: () => room });
    const system = create({ getRoom: () => room, getCurrentMapType: () => 'match',
      OperationType: API.OperationType, restartPlayerInvMass: mass,
      runAfterGameTick: cb => pending.push(cb) });
    t.after(() => { system.resetAll(); mass.resetAll(); sandbox.destroy(); });
    const id = kind === 'corner' ? 2 : 1, originalMass = room.getPlayerDisc(id).invMass;
    const award = () => kind === 'corner' ? system.awardCorner({ side: 'left', vertical: 'top' })
      : kind === 'goalKick' ? system.awardGoalKick({ side: 'left', vertical: 'top' })
        : system.handleFoul({ victimId: 1, victimTeamId: 1, position: { x: 0, y: 0 } });
    const take = () => {
      const { x, y } = room.getBall().pos;
      room.setPlayerDiscProperties(id, { x, y: y + 25, xspeed: 0, yspeed: 0 });
      assert.ok(system.handlePlayerBallKick(id));
      assert.equal(system.state.restart, null, 'logical restart ends immediately');
      assert.equal(room.getPlayerDisc(id).invMass, 100000, 'physics is unchanged in the kick callback');
    };
    // A physics frame flushes the whole queued batch. Free kicks may enqueue
    // preparation callbacks before the kick's cleanup callback.
    award(); take();
    for (const callback of pending.splice(0)) callback();
    assert.equal(room.getPlayerDisc(id).invMass, originalMass);
    award(); take();
    const stale = pending.splice(0);
    award(); const replacement = system.state.restart;
    for (const callback of stale) callback();
    assert.equal(system.state.restart, replacement);
    assert.equal(room.getPlayerDisc(id).invMass, 100000);
    take(); const oldMapCleanup = pending.splice(0);
    system.resetAll(); mass.resetAll();
    sandbox.stopGame(0); sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0); sandbox.startGame(0);
    room.setPlayerDiscProperties(id, { invMass: 0.75 });
    for (const callback of oldMapCleanup) callback();
    assert.equal(room.getPlayerDisc(id).invMass, 0.75, 'old map cleanup must not write to the new map');
  });
}
