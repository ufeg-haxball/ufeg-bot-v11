const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

async function completeFormation(f, count = 14) {
  await f.boot(count);
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  for (const id of f.flow.state.assignments.keys()) await f.select(id);
  while (f.flow.state.captainStage === 'draft') {
    const candidate = f.room.players.find(p => !f.flow.state.assignments.has(p.id)
      && f.config.playerSessions.get(p.id)?.login);
    assert.ok(candidate);
    f.chat(f.flow.state.captains[f.flow.state.pickTeam], String(candidate.id));
    await f.settle();
    assert.equal(f.flow.state.formationClosing, null, 'all selected players must choose roles first');
    await f.select(candidate.id);
  }
  assert.equal(f.flow.state.phase, 'formation');
  assert.equal(f.flow.state.captainStage, 'positions');
  assert.ok(f.flow.state.formationClosing);
}

function shutterPositions(f, closing) {
  return closing.discs.map(d => f.room.getDisc(d.id).pos.y);
}

for (const count of [14, 24]) {
  test(`native formation with ${count} players closes both shutters over three seconds before match`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await completeFormation(f, count);
    const closing = f.flow.state.formationClosing;
    assert.equal(closing.durationMs, 3000);
    assert.equal(f.flow.state.assignments.size, Math.min(count, 22));
    const playerId = [...f.flow.state.assignments.keys()][0];
    const assignment = f.positions.state.assignments.get(playerId);
    const startTimer = f.flow.state.matchStartTimer;
    f.chat(playerId, '!değiş');
    await f.settle();
    assert.equal(f.positions.state.assignments.get(playerId), assignment);
    assert.equal(f.flow.state.matchStartTimer, startTimer);
    assert.equal(f.flow.state.formationClosing, closing);
    for (const player of f.room.players) {
      assert.equal(f.messages.filter(m => m.id === player.id && /takım · 4-2-3-1/.test(m.text)).length, 2);
    }
    let positionsAtMapChange;
    const stopGame = f.room.stopGame;
    f.room.stopGame = () => {
      positionsAtMapChange = shutterPositions(f, closing);
      return stopGame();
    };
    let previous = shutterPositions(f, closing);
    for (let i = 0; i < 90; i++) {
      await f.steps(1);
      const current = shutterPositions(f, closing);
      current.forEach((y, index) => {
        assert.ok(Math.abs(y) <= Math.abs(previous[index]));
        assert.ok(Math.abs(y) >= 1000000);
        assert.ok(Math.abs(y - previous[index]) < 2, 'movement must be gradual, not a teleport');
      });
      previous = current;
    }
    assert.equal(f.flow.state.phase, 'formation');
    previous.forEach(y => assert.ok(Math.abs(Math.abs(y) - 1000150) < 3));
    await f.steps(88);
    assert.equal(f.flow.state.phase, 'formation');
    await f.steps(3);
    assert.equal(f.flow.state.phase, 'match');
    assert.deepEqual(positionsAtMapChange, closing.discs.map(d => Math.sign(d.y) * 1000000));
    assert.equal(f.flow.state.formationClosing, null);
    assert.equal(f.flow.state.transitionTimer, null, 'no additional one-second map delay');
    assert.deepEqual(f.errors, []);
  });
}

test('native position change restores shutters, cancels stale start and restarts a full closing animation', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await completeFormation(f);
  const closing = f.flow.state.formationClosing;
  const staleTimer = f.flow.state.matchStartTimer;
  await f.steps(60);
  const id = [...f.flow.state.assignments.keys()][0];
  assert.equal(f.positions.changePosition(id), true);
  assert.equal(f.flow.state.matchStartTimer, null);
  assert.equal(f.flow.state.formationClosing, null);
  assert.deepEqual(shutterPositions(f, closing), closing.discs.map(d => d.y));
  staleTimer.callback();
  assert.equal(f.flow.state.phase, 'formation');
  await f.select(id);
  assert.equal(f.flow.state.formationClosing.durationMs, 3000);
  await f.advance(3001); // Even a delayed frame must reach the exact endpoints before switching.
  assert.equal(f.flow.state.phase, 'match');
  assert.deepEqual(f.errors, []);
});

test('native roster loss during closing restores shutters and invalidates the queued match start', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await completeFormation(f, 24);
  const closing = f.flow.state.formationClosing;
  const staleTimer = f.flow.state.matchStartTimer;
  await f.steps(45);
  const id = [...f.flow.state.assignments.keys()].find(id => !Object.values(f.flow.state.captains).includes(id));
  f.sandbox.playerLeave(id);
  await f.settle();
  assert.equal(f.flow.state.formationClosing, null);
  assert.equal(f.flow.state.matchStartTimer, null);
  assert.deepEqual(shutterPositions(f, closing), closing.discs.map(d => d.y));
  staleTimer.callback();
  assert.equal(f.flow.state.phase, 'formation');
  assert.deepEqual(f.errors, []);
});
