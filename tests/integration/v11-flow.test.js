const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const formation = require('../../config/formations/4-2-3-1');
const { getJerseyNumber } = require('../../src/football/players/jersey-numbers');
const { getLittleMatchSlots } = require('../../config/formations/little-match');

test('V11 population 13 stays in little match; the 14th player opens the new formation', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(13);
  assert.equal(f.flow.state.phase, 'little_match');
  assert.deepEqual([1, 2].map(team => f.room.players.filter(p => p.team.id === team).length), [7, 6]);
  await f.join(14); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'formation');
  assert.equal(f.positions.config.defaultFormation, '4-2-3-1');
  assert.deepEqual(f.errors, []);
});

test('V11 native 11v11 draft assigns every marker and every unique shirt and kickoff position', async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close()); await f.boot(22); await f.draft();
  assert.match(f.room.stadium.name, /V11/);
  assert.equal(f.config.matchClockSystem.settings.durationSeconds, 900);
  for (const teamId of [1, 2]) {
    const assignments = f.flow.state.lineup.assignments.filter(a => a.teamId === teamId);
    assert.equal(assignments.length, 11);
    assert.equal(new Set(assignments.map(a => getJerseyNumber(a.slotKey))).size, 11);
    for (const a of assignments) {
      const expected = formation.teams[teamId].find(slot => slot.key === a.slotKey);
      assert.deepEqual(a.position, expected.position);
      assert.deepEqual(f.room.getPlayer(a.playerId).disc.pos, expected.kickoffPosition);
      assert.equal(f.config.playerSessions.get(a.playerId).originalJerseyNumber, getJerseyNumber(a.slotKey));
    }
  }
  assert.deepEqual(f.errors, []);
});

test('V11 little-match native kickoffs use the seven-player shape scaled to its own pitch', async t => {
  const f = createFullFlowRoom({ matchFlowConfig: { formationPlayerCount: 30 } });
  t.after(() => f.close()); await f.boot(14);
  f.room.stopGame(); f.room.startGame(); await f.steps(3);
  for (const teamId of [1, 2]) {
    const players = f.room.players.filter(p => p.team.id === teamId);
    const slots = getLittleMatchSlots(teamId, 7);
    assert.equal(players.length, 7);
    assert.deepEqual(players.map(p => ({ x: p.disc.pos.x, y: p.disc.pos.y })), slots.map(s => s.position));
  }
  assert.deepEqual(f.errors, []);
});

test('V11 a match starting 7v7 recruits the remaining real roles up to 11v11', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  assert.equal(f.flow.state.vacantSlots.length, 8);
  let id = 15;
  for (const teamId of [1, 2]) {
    while (f.flow.getMatchVacancies().includes(teamId)) {
      await f.join(id);
      assert.equal(f.flow.fillManagedVacancy(id, teamId), true);
      id++;
    }
  }
  assert.equal(f.flow.state.vacantSlots.length, 0);
  for (const teamId of [1, 2]) {
    const assigned = f.flow.state.lineup.assignments.filter(a => a.teamId === teamId);
    assert.equal(assigned.length, 11);
    assert.equal(new Set(assigned.map(a => a.slotKey)).size, 11);
  }
  await f.join(id);
  assert.equal(f.flow.fillManagedVacancy(id, 1), false);
  assert.equal(f.flow.fillManagedVacancy(id, 2), false);
  assert.deepEqual(f.errors, []);
});

for (const number of ['4', '5', '6', '8']) test(`V11 Premium can claim the new vacant shirt ${number}`, async t => {
  const f = createFullFlowRoom({ isPremiumAuth: () => true }); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const current = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.slotKey === 'st');
  assert.equal(f.flow.changePremiumPosition(current.playerId, number), true);
  const changed = f.flow.state.lineup.assignments.find(a => a.playerId === current.playerId);
  assert.equal(getJerseyNumber(changed.slotKey), number);
  assert.equal(f.config.playerSessions.get(current.playerId).originalJerseyNumber, number);
  assert.deepEqual(f.errors, []);
});
