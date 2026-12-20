const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('a drawn match sends the highest-rated outfielders to the first penalties and freezes both team orders', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const expected = new Map();
  for (const teamId of [1, 2]) {
    const roster = f.flow.getShootoutRoster().filter(p => p.teamId === teamId);
    const outfield = roster.filter(p => p.role !== 'goalkeeper');
    const keeper = roster.find(p => p.role === 'goalkeeper');
    for (const player of roster) {
      const record = f.config.matchData.get(player.playerId);
      record.time.inPlayTicks = 7 * 60 * 60;
      record.time.onFieldTicks = 7 * 60 * 60;
      record.stats.goals = 0;
    }
    f.config.matchData.get(outfield[1].playerId).stats.goals = 3;
    f.config.matchData.get(outfield[2].playerId).stats.goals = 2;
    f.config.matchData.get(outfield[0].playerId).stats.goals = 1;
    f.config.matchData.get(keeper.playerId).stats.goals = 8;
    expected.set(teamId, [outfield[1], outfield[2], outfield[0], ...outfield.slice(3), keeper]
      .map(p => p.playerId));
  }
  // Defensive clean sheets and positioning can distinguish the remaining
  // zero-goal players; use their regulation ratings rather than assuming ties.
  const ratings = f.config.matchDataSystem.getRegulationRatings();
  for (const teamId of [1, 2]) {
    const order = expected.get(teamId);
    const middle = order.slice(3, -1).sort((a, b) => ratings.get(b) - ratings.get(a));
    expected.set(teamId, [...order.slice(0, 3), ...middle, order.at(-1)]);
  }
  const matchId = f.config.matchData.getState().matchId;
  f.config.matchClockSystem.finish('time'); await f.advance(1001);
  const series = f.config.shootoutSystem;
  assert.equal(f.config.matchData.getState().matchId, matchId);
  assert.equal(f.config.matchData.getState().status, 'running');
  assert.deepEqual(series.state.orders.red.map(p => p.playerId), expected.get(1));
  assert.deepEqual(series.state.orders.blue.map(p => p.playerId), expected.get(2));
  assert.equal(series.state.current.taker.playerId, expected.get(1)[0]);
  for (const record of f.config.matchData.list()) record.stats.goals = 50 - record.playerId;
  f.sandbox.reorderPlayers([...f.room.players].reverse().map(p => p.id), true, 0);
  series.handleTeamGoal(1, 0, {}, 1);
  await f.advance(2001); await f.advance(1001);
  assert.equal(series.state.current.taker.playerId, expected.get(2)[0]);
  assert.deepEqual(series.state.orders.red.map(p => p.playerId), expected.get(1));
  assert.deepEqual(series.state.orders.blue.map(p => p.playerId), expected.get(2));
  assert.deepEqual(f.errors, []);
});
