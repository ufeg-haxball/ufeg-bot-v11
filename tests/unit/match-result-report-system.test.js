const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatchResultReportSystem } = require('../../src/football/match/match-result-report.system');

function fixture() {
  const room = { players: Array.from({ length: 15 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`,
    team: { id: i < 7 ? 1 : i < 14 ? 2 : 0 } })) };
  const excluded = new Set();
  const system = createMatchResultReportSystem({ getRoom: () => room, now: () => 200,
    isExcluded: id => excluded.has(id) });
  system.start({ id: 'match-1', startedAt: 100 });
  return { room, excluded, system };
}

test('shootout session replacements retain roster order and team, without rewriting historical goals', () => {
  const f = fixture();
  f.system.recordGoal({ teamId: 1, scorerId: 1, scorerName: 'P1', score: { red: 1, blue: 0 } });
  f.system.captureRegulationEnd();
  f.room.players.push({ id: 25, name: 'Reconnected', team: { id: 0 } });
  f.system.replacePlayer(1, 25);
  f.room.players = f.room.players.filter(p => p.id !== 1);
  f.room.players.push({ id: 26, name: 'Reconnected again', team: { id: 0 } });
  f.system.replacePlayer(25, 26);
  f.room.players = f.room.players.filter(p => p.id !== 25);
  f.system.replacePlayer(8, 99); // Missing replacement is not a departure.
  f.system.replacePlayer(999, 15); // Unrelated spectators cannot join a saved roster.
  const result = f.system.finish({ score: { red: 1, blue: 1 }, shootoutScore: { red: 5, blue: 4 } });
  assert.equal(result.teams.red.length, 7);
  assert.deepEqual(result.teams.red[0], { playerId: 26, name: 'Reconnected again' });
  assert.equal(result.teams.blue.length, 7);
  assert.equal(result.goals[0].scorerId, 1);
  assert.equal(result.goals[0].scorerName, 'P1');
  f.system.replacePlayer(26, 15);
  assert.deepEqual(f.system.finish(), result);
});

test('final team roster excludes leavers and spectators, includes late substitutes, not all participants', () => {
  const f = fixture(); f.room.players = f.room.players.filter(p => p.id !== 1);
  f.room.players.push({ id: 16, name: 'Substitute', team: { id: 1 } });
  f.room.players = f.room.players.filter(p => p.id !== 8);
  f.system.captureRegulationEnd();
  const result = f.system.finish({ score: { red: 3, blue: 0 }, winningTeamId: 1 });
  assert.equal(result.teams.red.length, 7);
  assert.equal(result.teams.blue.length, 6);
  assert.equal(result.teams.red.some(p => p.playerId === 16), true);
  assert.equal(result.teams.red.some(p => p.playerId === 1), false);
  assert.equal(result.teams.blue.some(p => p.playerId === 15), false);
});

test('shootout two-player teams cannot replace final regulation rosters; later leavers are removed', () => {
  const f = fixture(); f.system.captureRegulationEnd();
  for (const player of f.room.players) player.team.id = player.id === 1 ? 1 : player.id === 8 ? 2 : 0;
  f.room.players = f.room.players.filter(player => player.id !== 7);
  f.excluded.add(14);
  const result = f.system.finish({ score: { red: 2, blue: 2 },
    shootoutScore: { red: 5, blue: 6 }, winningTeamId: 2 });
  assert.equal(result.teams.red.length, 6);
  assert.equal(result.teams.blue.length, 6);
  assert.equal(result.teams.red.some(player => player.playerId === 2), true);
  assert.equal(result.teams.blue.some(player => player.playerId === 9), true);
  assert.deepEqual(result.shootoutScore, { red: 5, blue: 6 });
});

test('goal details survive departures; own goals suppress assists and serial shootout scorers are ignored', () => {
  const f = fixture();
  f.room.players.find(player => player.id === 1).name = 'Left scorer';
  f.room.players.find(player => player.id === 2).name = 'Passer';
  f.room.players.find(player => player.id === 3).name = 'Own goal';
  f.system.recordGoal({ teamId: 1, seconds: 12, scorerId: 1, scorerName: 'Left scorer',
    assistId: 2, assistName: 'Passer', penalty: true, score: { red: 1, blue: 0 } });
  f.system.recordGoal({ teamId: 2, seconds: 190, scorerId: 3, scorerName: 'Own goal',
    assistId: 4, assistName: 'Not an assist', ownGoal: true, penalty: true, score: { red: 1, blue: 1 } });
  f.room.players = f.room.players.filter(player => player.id !== 1);
  f.system.captureRegulationEnd();
  f.system.recordGoal({ teamId: 1, scorerName: 'Shootout scorer', score: { red: 2, blue: 1 } });
  const result = f.system.finish({ score: { red: 1, blue: 1 }, shootoutScore: { red: 6, blue: 5 } });
  assert.equal(result.goals.length, 2);
  assert.equal(result.goals[0].scorerName, 'Left scorer');
  assert.equal(result.goals[0].assistName, 'Passer');
  assert.equal(result.goals[0].penalty, true);
  assert.equal(result.goals[1].ownGoal, true);
  assert.equal(result.goals[1].penalty, false);
  assert.equal(result.goals[1].assistName, null);
  result.goals[0].scorerName = 'mutated';
  assert.equal(f.system.finish().goals[0].scorerName, 'Left scorer');
});

test('goal display uses canonical session names and strips an already departed scorer runtime ID', () => {
  const room = { players: [{ id: 1, name: '[1] Demo', team: 1 }] };
  const system = createMatchResultReportSystem({ getRoom: () => room,
    getPlayerName: () => 'Demo' });
  system.start({ id: 'names', startedAt: 100 });
  system.recordGoal({ teamId: 1, scorerId: 1, scorerName: '[1] Demo',
    assistId: 2, assistName: '[2] Left passer', score: { red: 1, blue: 0 } });
  const result = system.finish({ score: { red: 1, blue: 0 } });
  assert.equal(result.goals[0].scorerName, 'Demo');
  assert.equal(result.goals[0].assistName, 'Left passer');
});
