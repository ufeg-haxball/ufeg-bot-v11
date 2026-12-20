const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getFreeKickDiscId } = require('../../src/football/rules/free-kick.system');

async function fixture(t, phase, teamId, wall) {
  const taken = [];
  const f = createFullFlowRoom({ hostOperations: true, enableOffside: false,
    refereeConfig: { positions: { enabled: false } },
    onFreeKickTaken: event => taken.push(event) });
  t.after(() => f.close());
  await f.boot(phase === 'match' ? 22 : 6);
  if (phase === 'match') await f.draft();
  await f.kickOff();
  for (const [index, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -500 + index * 80, y: 400, xspeed: 0, yspeed: 0 });
  }
  const victim = f.room.players.find(p => p.team.id === teamId).id;
  const direction = teamId === 1 ? 1 : -1;
  const spot = { x: wall ? direction * (phase === 'match' ? 880 : 650) : 0, y: 0 };
  const mass = f.room.getPlayerDisc(victim).invMass;
  const award = () => f.config.freeKickSystem.handleFoul({ victimId: victim, victimTeamId: teamId,
    offenderId: f.room.players.find(p => p.team.id !== teamId).id, position: spot });
  const approach = () => f.room.setPlayerDiscProperties(victim, {
    x: spot.x - direction * 25, y: spot.y, xspeed: 0, yspeed: 0 });
  return { ...f, taken, victim, direction, spot, mass, award, approach };
}

for (const phase of ['little_match', 'match']) for (const team of [1, 2]) for (const wall of [false, true]) {
  test(`${phase} team ${team}, wall=${wall}: a held kick during the victim's stumble cannot launch an active restart`, async t => {
    const f = await fixture(t, phase, team, wall);
    const originalLocked = f.config.foulSystem.isPlayerLocked;
    // The whistle can arrive after this input was already accepted by the
    // native engine. No fresh SendInput is needed for the next native kick.
    f.input(f.victim, 16);
    f.config.foulSystem.isPlayerLocked = id => id === f.victim || originalLocked(id);
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    f.approach(); f.award();
    const restart = f.config.freeKickSystem.state.restart;
    await f.steps(3); mirror.check();
    assert.equal(f.config.freeKickSystem.state.restart, restart);
    assert.deepEqual({ ...f.room.getBall().pos }, f.spot, 'invalid native impulse must be removed');
    assert.deepEqual({ ...f.room.getBall().speed }, { x: 0, y: 0 });
    assert.equal(f.taken.length, 0);
    assert.equal(f.room.getDisc(getFreeKickDiscId(f.room.stadium)).radius > 0, true);
    f.config.foulSystem.isPlayerLocked = originalLocked;
    f.input(f.victim, 0); f.approach(); f.input(f.victim, 16);
    await f.steps(3); mirror.check();
    assert.equal(f.config.freeKickSystem.isRestartActive(), false);
    assert.equal(f.taken.length, 1);
    assert.equal(f.room.getDisc(getFreeKickDiscId(f.room.stadium)).radius, 0);
    assert.equal(f.room.getPlayerDisc(f.victim).invMass, f.mass);
    assert.ok(Math.hypot(f.room.getBall().speed.x, f.room.getBall().speed.y) > 0);
    assert.deepEqual(f.errors, []);
  });

  test(`${phase} team ${team}, wall=${wall}: a legal immediate kick releases the restart without a delay`, async t => {
    const f = await fixture(t, phase, team, wall);
    const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
    f.input(f.victim, 16); f.approach(); f.award();
    await f.steps(2); mirror.check();
    assert.equal(f.config.freeKickSystem.isRestartActive(), false);
    assert.equal(f.taken.length, 1);
    assert.equal(f.room.getPlayerDisc(f.victim).invMass, f.mass);
    assert.equal(f.room.getDisc(getFreeKickDiscId(f.room.stadium)).radius, 0);
    assert.ok(Math.hypot(f.room.getBall().speed.x, f.room.getBall().speed.y) > 0);
  });
}

test('an active little-match free kick cannot be carried away by a body collision without a kick', async t => {
  const f = await fixture(t, 'little_match', 1, false);
  f.award();
  const restart = f.config.freeKickSystem.state.restart;
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  // Ordinary player contact transfers an impulse even when X is not pressed.
  f.room.setPlayerDiscProperties(f.victim, { x: -23, y: 0, xspeed: 3, yspeed: 0 });
  await f.steps(1); mirror.check();
  f.room.setPlayerDiscProperties(f.victim, { x: -100, y: 200, xspeed: 0, yspeed: 0 });
  await f.steps(3); mirror.check();
  assert.equal(f.config.freeKickSystem.state.restart, restart);
  assert.deepEqual({ ...f.room.getBall().pos }, f.spot);
  assert.deepEqual({ ...f.room.getBall().speed }, { x: 0, y: 0 });
  assert.equal(f.taken.length, 0);
});

for (const phase of ['little_match', 'match']) for (const team of [1, 2]) {
  for (const relation of ['teammate', 'opponent']) {
    test(`${phase} team ${team}: an unauthorized ${relation} kick preserves a stationary award`, async t => {
      const f = await fixture(t, phase, team, relation === 'teammate');
      const kicker = f.room.players.find(p => p.id !== f.victim
        && (relation === 'teammate' ? p.team.id === team : p.team.id !== team)).id;
      const nativeKicks = [], original = f.config.onPlayerBallKick;
      f.config.onPlayerBallKick = (...args) => { nativeKicks.push(args[0]); return original(...args); };
      const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
      f.award();
      const restart = f.config.freeKickSystem.state.restart;
      // Let defensive repositioning finish so SendInput reaches the engine;
      // otherwise that separate input lock prevents the attempted kick first.
      await f.steps(50); mirror.check();
      // Place the actor inside the exclusion area to reproduce a native kick
      // racing the whistle/projection. The normal input path is still used.
      f.room.setPlayerDiscProperties(kicker, { x: f.spot.x - f.direction * 25, y: 0, xspeed: 0, yspeed: 0 });
      f.input(kicker, 16); await f.steps(3); mirror.check();
      assert.ok(nativeKicks.includes(kicker), 'exercise an actual native kick, not just a rejected input');
      assert.equal(f.config.freeKickSystem.state.restart, restart);
      assert.deepEqual({ ...f.room.getBall().pos }, f.spot);
      assert.deepEqual({ ...f.room.getBall().speed }, { x: 0, y: 0 });
      assert.equal(f.taken.length, 0);
      assert.deepEqual(f.errors, []);
    });
  }
}
