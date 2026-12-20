const test = require('node:test');
const assert = require('node:assert/strict');
const { assessPosition } = require('../../src/football/rules/referee-geometry');
const settings = require('../../config/rules/referee.config');
const formation = require('../../config/formations/4-2-3-1');
const { getJerseyNumber, canUseAvatar } = require('../../src/football/players/jersey-numbers');
const { loadServerSettings } = require('../../config/server.config');
const { createMatchClockSystem } = require('../../src/football/match/match-clock.system');

for (const teamId of [1, 2]) {
  const assignments = formation.teams[teamId].map((slot, index) => ({
    ...slot, slotKey: slot.key, teamId, playerId: index + 1, formationId: formation.id,
  }));
  const snapshot = {
    assignments, ball: { pos: { x: 0, y: 0 } },
    players: assignments.map(a => ({ id: a.playerId, teamId, pos: { ...a.kickoffPosition } })),
    formations: { [teamId]: formation.teams[teamId] },
  };
  test(`V11 team ${teamId}: every role's real kickoff is inside its permitted region`, () => {
    for (const a of assignments) {
      assert.ok(assessPosition(a, snapshot, settings).score >= settings.positions.warningScore, a.slotKey);
    }
  });
  test(`V11 team ${teamId}: fullbacks retain their flank, centre-backs share the defensive width`, () => {
    const direction = teamId === 1 ? 1 : -1;
    const at = (key, x, y) => {
      const a = assignments.find(a => a.slotKey === key);
      const changed = { ...snapshot, players: snapshot.players.map(p => p.id === a.playerId
        ? { ...p, pos: { x: x * direction, y: y * direction } } : p) };
      return assessPosition(a, changed, settings);
    };
    assert.ok(at('dl', -700, -650).score > 90);
    assert.ok(at('dl', -700, 850).score < settings.positions.warningScore);
    assert.ok(at('dcl', -1100, 700).score > 90);
    assert.ok(at('dcr', -1100, -700).score > 90);
    assert.ok(at('dcl', 1450, 0).score < settings.positions.warningScore);
    assert.ok(at('st', -1450, 0).score < settings.positions.warningScore);
  });
}

test('V11 defaults support fifteen-minute matches and 22 ordinary on-field players', () => {
  const server = loadServerSettings({});
  assert.equal(server.matchDurationMinutes, 15);
  assert.ok(server.room.maxPlayerCount - server.room.premiumReservedSlots >= 22);
  const clock = createMatchClockSystem({ getRoom: () => ({}), getCurrentMapType: () => 'match' });
  assert.equal(clock.settings.durationSeconds, 900);
});

test('V11 all eleven unique shirt numbers remain reserved against avatar impersonation', () => {
  const numbers = formation.teams[1].map(s => getJerseyNumber(s.key));
  assert.deepEqual([...numbers].map(Number).sort((a, b) => a - b), [1,2,3,4,5,6,7,8,9,10,11]);
  for (const number of numbers) {
    assert.equal(canUseAvatar(number, number), true);
    assert.equal(canUseAvatar(number, number === '1' ? '2' : '1'), false);
  }
});
