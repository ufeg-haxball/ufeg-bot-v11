const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const winner of [1, 2]) {
  test(`native winner ${winner}: full replacement side selects its own captain and starts the next match`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(33); await f.draft(); await f.kickOff();
    const loser = 3 - winner;
    const oldLosers = [...f.flow.state.lockedMatchTeams].filter(([, team]) => team === loser).map(([id]) => id);
    const waiting = f.room.players.filter(p => p.team.id === 0).map(p => p.id);
    f.config.onGameEnd(winner); f.room.stopGame(); await f.advance(5001);
    assert.equal(f.flow.state.captainStage, 'signup');
    f.chat(oldLosers[0], '+');
    assert.equal(f.flow.state.captainCandidates.has(oldLosers[0]), false);
    await f.advance(10001);
    assert.ok(waiting.includes(f.flow.state.captains[loser]));
    assert.equal(f.flow.state.assignments.size, 22);
    for (const teamId of [1, 2]) assert.equal([...f.flow.state.assignments.values()].filter(t => t === teamId).length, 11);
    await f.draft(); await f.kickOff();
    assert.equal(f.flow.state.lockedMatchTeams.size, 22);
    assert.deepEqual(f.errors, []);
  });
}

for (const attackingTeam of [1, 2]) {
  test(`native team ${attackingTeam}: red-card keeper is replaced immediately without changing the penalty`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(22); await f.draft(); await f.kickOff();
    const defendingTeam = 3 - attackingTeam;
    const lineup = f.flow.state.lineup.assignments;
    const keeper = lineup.find(a => a.teamId === defendingTeam && a.role === 'goalkeeper').playerId;
    const defenders = lineup.filter(a => a.teamId === defendingTeam && a.role === 'defender').map(a => a.playerId);
    const victim = f.room.players.find(p => p.team.id === attackingTeam).id;
    f.config.refereeSystem.handleFoul({ offenderId: keeper, offenderTeamId: defendingTeam,
      victimId: victim, victimTeamId: attackingTeam,
      position: { x: attackingTeam === 1 ? 1295 : -1295, y: 0 },
      decision: { isFoul: true, sanction: 'red' } });
    await f.settle();
    const restart = f.config.penaltySystem.state.restart;
    assert.ok(restart);
    assert.ok(defenders.includes(restart.keeperId));
    const replacement = restart.keeperId;
    assert.equal(restart.takerId, victim);
    assert.deepEqual({ x: f.room.getPlayerDisc(replacement).pos.x, y: f.room.getPlayerDisc(replacement).pos.y }, restart.layout.keeper);
    assert.equal(f.room.getPlayerDisc(replacement).cGroup & restart.areaFlag, 0);
    assert.ok(f.room.getPlayerDisc(replacement).cGroup & restart.keeperFlag);
    assert.equal(f.room.getPlayerDisc(keeper).pos.y, 975);
    const remaining = restart.remainingTicks;
    await f.advance(2001);
    assert.ok(!f.room.getPlayer(keeper));
    assert.equal(f.config.penaltySystem.state.restart, restart);
    assert.equal(restart.keeperId, replacement);
    assert.equal(restart.remainingTicks, remaining);
    assert.deepEqual({ x: f.room.getBall().pos.x, y: f.room.getBall().pos.y }, restart.layout.ball);
    // Replacement remains an outfielder in the permanent lineup.
    assert.equal(lineup.find(a => a.playerId === replacement).role, 'defender');
    await f.steps(301);
    assert.equal(restart.phase, 'ready');
    assert.equal(restart.keeperId, replacement);
    f.room.setPlayerDiscProperties(victim, { x: restart.layout.ball.x + (attackingTeam === 1 ? -24 : 24),
      y: 0, xspeed: 0, yspeed: 0 });
    f.input(victim, 16); await f.steps(2); f.input(victim, 0);
    assert.equal(f.config.penaltySystem.isRestartActive(), false);
    assert.deepEqual(f.errors, []);
  });
}

for (const recover of [true, false]) test('penalty setup retry, recover=' + recover, async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff();
  let attempts = 0;
  const penalty = f.config.penaltySystem;
  const award = penalty.awardPenalty;
  penalty.awardPenalty = event => ++attempts > 1 && recover && award(event);
  f.config.freeKickSystem.handleFoul({ victimId: f.room.players.find(p => p.team.id === 1).id,
    victimTeamId: 1, position: { x: 1295, y: 0 } });
  await f.settle();
  assert.equal(attempts, 2);
  assert.equal(penalty.isRestartActive(), recover);
  assert.equal(f.config.freeKickSystem.isRestartActive(), false);
  if (!recover) assert.ok(f.room.gameState.pauseGameTickCounter > 0);
  assert.deepEqual(f.errors, []);
});
