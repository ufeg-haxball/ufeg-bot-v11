const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestartPlayerInvMassSystem } = require('../../src/football/rules/restart-player-invmass.system');

function fixture() {
  const players = [{ id: 1, team: 1, disc: { invMass: 0.5 } }];
  const room = {
    players, stadium: {},
    getPlayerDisc: id => players.find(p => p.id === id)?.disc,
    setPlayerDiscProperties: (id, properties) => Object.assign(room.getPlayerDisc(id), properties),
  };
  return { room, players, system: createRestartPlayerInvMassSystem({ getRoom: () => room }) };
}
test('late team entry participates and exact original masses return after restart', () => {
  const { players, system } = fixture();
  system.begin('corner', [1]);
  players.push({ id: 2, team: 2, disc: { invMass: 0.75 } });
  system.syncPlayers();
  assert.equal(players[1].disc.invMass, 100000);
  system.end('corner');
  assert.equal(players[0].disc.invMass, 0.5);
  assert.equal(players[1].disc.invMass, 0.75);
});
test('team change restores original even after wall restores temporary mass', () => {
  const { players, system } = fixture();
  system.begin('freeKick', [1]);
  players[0].disc.invMass = 100000;
  system.forgetPlayer(1, true);
  assert.equal(players[0].disc.invMass, 0.5);
  system.syncPlayers();
  system.end('freeKick');
  assert.equal(players[0].disc.invMass, 0.5);
});
test('replacement disc never receives the previous disc mass on cleanup', () => {
  const { players, system } = fixture();
  system.begin('corner', [1]);
  players[0].disc = { invMass: 0.8 };
  system.end('corner');
  assert.equal(players[0].disc.invMass, 0.8);
});
