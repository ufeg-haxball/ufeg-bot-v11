const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('V11 a formation entry setting below the minimum cannot recurse between maps', async t => {
  const f = createFullFlowRoom({ matchFlowConfig: { formationPlayerCount: 8 } });
  t.after(() => f.close());
  await f.boot(8);
  assert.equal(f.flow.state.phase, 'little_match');
  for (let id = 9; id <= 13; id++) { await f.join(id); await f.advance(1001); }
  assert.equal(f.flow.state.phase, 'formation');
  await f.draft(); await f.kickOff();
  assert.equal(f.flow.state.lockedMatchTeams.size, 13);
  assert.deepEqual(f.errors, []);
});

for (const winningTeam of [1, 2]) for (const winnerSize of [7, 8, 10, 11]) for (const remainingLosers of [5, 6]) {
  test(`native team ${winningTeam}: ${winnerSize} winners against ${remainingLosers} opponents follow the minimum roster rule`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(22); await f.draft(); await f.kickOff();
    const losingTeam = 3 - winningTeam;
    const winners = f.room.players.filter(p => p.team.id === winningTeam).map(p => p.id);
    const losers = f.room.players.filter(p => p.team.id === losingTeam).map(p => p.id);
    for (const id of winners.slice(winnerSize)) f.sandbox.playerLeave(id);
    for (const id of losers.slice(remainingLosers)) f.sandbox.playerLeave(id);
    await f.settle();
    assert.equal(f.config.isMatchFinished(), true);
    assert.equal(f.config.matchData.getState().winningTeamId, winningTeam);
    await f.advance(5001);
    if (remainingLosers < 6) {
      assert.equal(f.flow.state.phase, 'little_match');
      assert.equal(f.config.currentMapType, 'little_match');
      assert.equal(f.flow.state.matchStartTimer, null);
      assert.equal(f.flow.state.captainTimer, null);
      await f.steps(200);
      assert.equal(f.flow.state.phase, 'little_match');
      assert.deepEqual(f.errors, []);
      return;
    }
    assert.equal(f.flow.state.phase, 'formation');
    assert.equal(f.flow.state.preservedWinningTeamId, winningTeam);
    assert.equal(f.flow.state.captainStage, 'positions');
    assert.ok(winners.slice(0, winnerSize).every(id => f.flow.state.assignments.get(id) === winningTeam
      && f.positions.state.assignments.has(id)), 'the winning players keep their teams and positions');
    await f.draft();
    assert.equal(f.flow.state.matchTeamSizes.get(winningTeam), winnerSize);
    assert.equal(f.flow.state.matchTeamSizes.get(losingTeam), remainingLosers);
    assert.equal(f.room.players.filter(p => p.team.id === 0).length, 0);
    await f.kickOff(); await f.steps(10);
    assert.equal(f.config.isMatchFinished(), false);
    assert.deepEqual(f.errors, []);
  });
}

for (const depletedTeam of [1, 2]) for (const remaining of [5, 6]) test(`post-match formation team ${depletedTeam} drops to ${remaining} players`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.config.onGameEnd(1);
  await f.advance(5001);
  assert.equal(f.flow.state.preservedWinningTeamId, 1);
  const players = [...f.flow.state.assignments].filter(([, team]) => team === depletedTeam).map(([id]) => id);
  for (const id of players.slice(remaining)) f.sandbox.playerLeave(id);
  await f.settle(); await f.advance(1001);
  if (remaining < 6) {
    assert.equal(f.flow.state.phase, 'little_match');
    assert.equal(f.flow.state.matchStartTimer, null);
    await f.steps(10);
    assert.deepEqual(f.errors, []);
    return;
  }
  assert.equal(f.flow.state.phase, 'formation');
  assert.equal(f.flow.state.preservedWinningTeamId, 1);
  await f.draft();
  assert.equal(f.flow.state.matchTeamSizes.get(depletedTeam), 6);
  assert.equal(f.flow.state.matchTeamSizes.get(3 - depletedTeam), 7);
  await f.kickOff();
  assert.equal(f.config.isMatchFinished(), false);
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) for (const recruitsSeventh of [false, true]) test(`team ${teamId} starts with six: ${recruitsSeventh ? 'seventh recruit restores the normal threshold for this match' : 'losing the sixth player forfeits'}`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const members = f.room.players.filter(p => p.team.id === teamId).map(p => p.id);
  for (const id of members.slice(6)) f.sandbox.playerLeave(id);
  await f.settle(); await f.advance(5001); await f.draft(); await f.kickOff();
  assert.equal(f.flow.state.matchTeamSizes.get(teamId), 6);
  f.flow.evaluateRoster();
  f.room.setGamePaused(true); f.room.setGamePaused(false); await f.steps(190);
  assert.equal(f.config.isMatchFinished(), false, 'the original six survive tick, roster and resume checks');
  let leaving = members[0];
  if (recruitsSeventh) {
    await f.join(15);
    assert.equal(f.flow.fillManagedVacancy(15, teamId), true);
    await f.steps(1);
    f.room.setGamePaused(true); f.room.setGamePaused(false); await f.steps(190);
    assert.equal(f.flow.state.matchTeamSizes.get(teamId), 7);
    assert.equal(f.config.isMatchFinished(), false);
    leaving = 15;
  }
  f.sandbox.playerLeave(leaving); await f.settle();
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.config.matchData.getState().winningTeamId, 3 - teamId);
  assert.deepEqual(f.config.matchData.getState().score, teamId === 1 ? { red: 0, blue: 3 } : { red: 3, blue: 0 });
  assert.equal(f.flow.state.matchTeamSizes.get(teamId), recruitsSeventh ? 7 : 6,
    'departures do not lower the recorded maximum');
  if (recruitsSeventh) {
    await f.advance(5001); await f.draft(); await f.kickOff(); await f.steps(10);
    assert.equal(f.flow.state.matchTeamSizes.get(teamId), 6, 'a fresh match receives its own starting-roster exception');
    assert.equal(f.config.isMatchFinished(), false);
  }
  assert.deepEqual(f.errors, []);
});

for (const stage of ['playing', 'transition', 'paused']) test(`native shootout ${stage}: an empty roster ends once, falls back and can start a new match`, async t => {
  const ended = [];
  const f = createFullFlowRoom({ matchClockConfig: { durationSeconds: 1 },
    onShootoutFinished: result => ended.push(result) });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff(); await f.steps(65);
  assert.equal(f.flow.state.phase, 'shootout');
  if (stage !== 'transition') await f.advance(1001);
  assert.equal(f.config.shootoutSystem.isActive(), true);
  assert.equal(ended.length, 0);
  if (stage === 'paused') f.room.setGamePaused(true);
  const blue = [...f.flow.state.lockedMatchTeams].filter(([, team]) => team === 2).map(([id]) => id);
  f.sandbox.playerLeave(blue[4]); f.sandbox.playerLeave(blue[5]); await f.settle();
  assert.equal(f.config.shootoutSystem.isActive(), true);
  for (const id of blue.slice(0, 6)) if (f.room.getPlayer(id)) f.sandbox.playerLeave(id);
  await f.settle();
  assert.equal(f.config.shootoutSystem.isActive(), true, 'a single logical roster member can continue');
  assert.equal(ended.length, 0);
  const pendingTimers = [...f.timers.values()];
  f.sandbox.playerLeave(blue[6]); await f.settle();
  assert.equal(f.config.shootoutSystem.isActive(), false);
  assert.equal(f.config.shootoutSystem.state.status, 'finished');
  assert.equal(ended.length, 1);
  assert.equal(ended[0].reason, 'forfeit');
  assert.equal(ended[0].winningTeamId, 1);
  assert.deepEqual(ended[0].attempts, { red: 0, blue: 0 });
  assert.equal(f.config.matchData.getState().status, 'finished');
  assert.equal(f.config.matchData.getState().winningTeamId, 1);
  for (const timer of pendingTimers) timer.callback();
  await f.advance(5001);
  assert.equal(f.flow.state.phase, 'little_match', 'seven survivors cannot form two valid match teams');
  assert.equal(f.flow.state.assignments.size, 0);
  assert.equal(f.flow.state.captainStage, 'idle');
  // Previously departed accounts may join again under fresh native player IDs.
  for (const id of [21, 22, 23, 24, 25, 26, 27]) await f.join(id);
  await f.advance(1001);
  assert.equal(f.flow.state.phase, 'formation');
  await f.draft();
  assert.equal(ended.length, 1);
  assert.equal(f.room.players.filter(p => p.team.id === 1).length, 7);
  assert.equal(f.room.players.filter(p => p.team.id === 2).length, 7);
  assert.equal(f.room.players.filter(p => p.team.id === 0).length, 0);
  assert.deepEqual(f.errors, []);
});

test('V11 formation opens at fourteen, survives thirteen and returns to little at twelve', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(13);
  assert.equal(f.flow.state.phase, 'little_match');
  await f.join(14); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'formation');
  f.sandbox.playerLeave(14); await f.settle(); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'formation');
  f.sandbox.playerLeave(13); await f.settle(); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'little_match');
  assert.equal(f.flow.state.matchStartTimer, null);
  await f.join(15); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'little_match');
  await f.join(16); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'formation');
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) test('V11 full eleven-player team ' + teamId + ' survives seven and forfeits at six', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff();
  const members = [...f.flow.state.lockedMatchTeams].filter(([, team]) => team === teamId).map(([id]) => id);
  assert.equal(members.length, 11);
  for (const id of members.slice(7)) f.sandbox.playerLeave(id);
  await f.settle();
  assert.equal(f.config.isMatchFinished(), false);
  f.sandbox.playerLeave(members[6]); await f.settle();
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.config.matchData.getState().winningTeamId, 3 - teamId);
  assert.deepEqual(f.errors, []);
});

for (const recruit of [false, true]) test('V11 paused six-player roster ' + (recruit ? 'recovers with a seventh' : 'forfeits on resume'), async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(15); await f.draft(); await f.kickOff();
  f.room.setGamePaused(true);
  const blue = [...f.flow.state.lockedMatchTeams].filter(([, team]) => team === 2).map(([id]) => id);
  f.sandbox.playerLeave(blue.at(-1)); await f.settle();
  assert.equal(f.config.isMatchFinished(), false);
  if (recruit) assert.equal(f.flow.fillManagedVacancy(15, 2), true);
  f.room.setGamePaused(false); await f.steps(190);
  assert.equal(f.config.isMatchFinished(), !recruit);
  assert.deepEqual(f.errors, []);
});
