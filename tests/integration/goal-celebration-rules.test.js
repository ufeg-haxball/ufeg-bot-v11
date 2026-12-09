const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const phase of ['match', 'little_match']) for (const team of [1, 2]) {
  test(`${phase}, team ${team}: native goal celebration cannot open an offside, foul or restart`, async t => {
    const f = createFullFlowRoom({ hostOperations: true });
    t.after(() => f.close());
    await f.boot(phase === 'match' ? 22 : 8);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    const steps = async n => {
      for (let i = 0; i < n; i++) { await f.steps(1); mirror.check(); }
    };
    const direction = team === 1 ? 1 : -1;
    for (const [index, p] of f.room.players.entries()) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -700 + index * 100, y: 450, xspeed: 0, yspeed: 0 });
    }
    const scorer = f.room.players.find(p => p.team.id === team);
    const x = (phase === 'match' ? 1603 : 1043) * direction;
    f.room.setDiscProperties(0, { x, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer.id, { x: x - direction * 25, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer.id, 16);
    for (let i = 0; i < 20 && f.room.gameState.state !== 2; i++) await steps(1);
    f.input(scorer.id, 0);
    assert.equal(f.room.gameState.state, 2);
    const score = [f.room.gameState.redScore, f.room.gameState.blueScore];
    const calls = [];
    for (const name of ['offsideSystem', 'refereeSystem', 'foulSystem', 'throwInSystem',
      'cornerSystem', 'goalKickSystem', 'freeKickSystem', 'penaltySystem', 'matchDataSystem']) {
      const system = f.config[name];
      for (const method of ['handleGameTick', 'handlePlayerBallKick', 'handleCollisionDiscVsDisc', 'handleTouch']) {
        if (typeof system?.[method] !== 'function') continue;
        const original = system[method];
        system[method] = function (...args) {
          calls.push(`${name}.${method}`);
          return original.apply(this, args);
        };
      }
    }
    // Legal native input/contact continues visually; it must not create a new decision.
    f.room.setDiscProperties(0, { x: 600 * direction, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer.id, { x: 575 * direction, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer.id, 16); await steps(4); f.input(scorer.id, 0);
    // Both touchline and goal-line exits used to reach the restart callbacks.
    f.room.setDiscProperties(0, { x: 0, y: phase === 'match' ? 680 : 550, xspeed: 0, yspeed: 2 });
    await steps(4);
    f.room.setDiscProperties(0, { x: x + direction * 10, y: 400, xspeed: direction * 2, yspeed: 0 });
    await steps(4);
    assert.deepEqual(calls, []);
    assert.equal(f.config.offsideSystem.state.active, false);
    for (const name of ['throwInSystem', 'cornerSystem', 'goalKickSystem', 'freeKickSystem', 'penaltySystem']) {
      assert.equal(f.config[name].isRestartActive(), false, name);
    }
    assert.deepEqual([f.room.gameState.redScore, f.room.gameState.blueScore], score);
    await steps(f.room.gameState.goalTickCounter);
    assert.equal(f.room.gameState.state, 0);
    calls.length = 0;
    await steps(2);
    assert.ok(calls.includes('offsideSystem.handleGameTick') || phase === 'little_match');
    assert.ok(calls.includes('foulSystem.handleGameTick'), 'rules resume after the native kickoff reset');
    assert.deepEqual(f.errors, []);
  });
}

test('formation auto picks at twenty seconds per turn through the native team pipeline', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.advance(10001);
  assert.equal(f.flow.state.captainStage, 'draft');
  for (const id of Object.values(f.flow.state.captains)) await f.select(id);
  const first = f.room.players.find(p => p.team.id === 0);
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  await f.advance(19900); mirror.check();
  assert.equal(first.team.id, 0);
  await f.advance(101); mirror.check();
  assert.equal(f.flow.state.assignments.has(first.id), true);
  assert.notEqual(first.team.id, 0);
  await f.select(first.id); mirror.check();
  const next = f.room.players.find(p => p.team.id === 0);
  await f.advance(19900); mirror.check();
  assert.equal(next.team.id, 0);
  await f.advance(101); mirror.check();
  assert.equal(f.flow.state.assignments.has(next.id), true);
  assert.notEqual(next.team.id, first.team.id);
});

test('paused normal match auto recruits from the bench and cancels the next pick on resume', async t => {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff();
  await f.join(23); await f.join(24);
  f.room.setGamePaused(true);
  const leaving = f.room.players.filter(p => p.team.id === 1).slice(1, 3);
  for (const p of leaving) f.room.fakePlayerLeave(p.id);
  await f.settle();
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  await f.advance(19999); mirror.check();
  assert.equal(f.room.getPlayer(23).team.id, 0);
  await f.advance(2); mirror.check();
  assert.equal(f.room.getPlayer(23).team.id, 1);
  const disc = f.room.getPlayerDisc(23);
  assert.ok(Math.abs(disc.pos.x + 700) < 0.01 && Math.abs(disc.pos.y - 975) < 0.01,
    'replacement starts at the normal red bench');
  assert.equal(f.config.substitutionSystem.isWaiting(23), false, 'the existing pause permits entry');
  f.room.setGamePaused(false);
  await f.advance(20001); mirror.check();
  assert.equal(f.room.getPlayer(24).team.id, 0);
  assert.deepEqual(f.errors, []);
});
