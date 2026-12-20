const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const settings = require('../../config/rules/substitution.config');
const { t: translate } = require('../../src/i18n');

const position = (f, id) => ({ ...f.room.getPlayerDisc(id).pos });
const locked = (f, id) => Boolean(f.room.getPlayerDisc(id).cGroup & settings.benchFlag);
function move(f, id, team) {
  const op = { byId: 1, playerId: id, team };
  assert.notEqual(f.config.onOperationReceived(API.OperationType.SetPlayerTeam, op), false);
  f.sandbox.setPlayerTeam(id, team, 1);
}
async function match(t) {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  f.room.setPlayerAdmin(1, true);
  await f.join(15);
  return f;
}

for (const team of [1, 2]) for (const method of ['pick', 'admin', 'managed']) {
  test(`normal live team ${team}: ${method} entrant waits at the bench until the next restart`, async t => {
    const f = await match(t);
    const mirror = mirrorRoom(f, { frameOrdered: true });
    t.after(() => mirror.close());
    if (method === 'pick') f.chat(f.flow.state.captains[team], '15');
    else if (method === 'admin') {
      move(f, 15, team); mirror.native.setPlayerTeam(15, team, 1);
    }
    else assert.equal(f.flow.fillManagedVacancy(15, team), true);
    await f.steps(1); mirror.check();
    assert.deepEqual(position(f, 15), settings.positions[team]);
    assert.equal(f.config.substitutionSystem.isWaiting(15), true);
    assert.equal(locked(f, 15), true);
    f.input(15, 1); await f.steps(140); mirror.check(); f.input(15, 0);
    assert.ok(position(f, 15).y > 900, 'bench walls prevent entry during live play');
    f.config.throwInSystem.awardThrowIn({ teamId: team, side: 'top', x: 0 });
    assert.equal(f.config.substitutionSystem.isWaiting(15), false);
    assert.equal(locked(f, 15), false);
    const assignment = f.flow.state.lineup.assignments.find(a => a.playerId === 15);
    const role = assignment.slotKey;
    const language = f.config.playerSessions.get(15).language;
    const permission = translate(language, 'gameplay.sub.enterPosition', {
      position: translate(language, `formation.role.${role}`),
    });
    assert.deepEqual(f.messages.filter(m => m.text === permission).map(m => m.id), [15],
      'the entrant receives their actual formation position privately');
    f.input(15, 1); await f.steps(140); mirror.check(); f.input(15, 0);
    assert.ok(position(f, 15).y < 900, 'the player can walk onto the pitch after a stoppage');
    assert.deepEqual(f.errors, []);
  });
}

for (const stop of ['pause', 'kickoff', 'goal', 'throwIn', 'corner', 'goalKick', 'freeKick', 'penalty']) {
  test(`normal ${stop}: a late entrant spawns at the bench already free to enter`, async t => {
    const f = await match(t);
    if (stop === 'pause') f.room.setGamePaused(true);
    else if (stop === 'kickoff') f.room.gameState.state = 0;
    else if (stop === 'goal') {
      const scorer = f.room.players.find(p => p.team.id === 1).id;
      f.room.setDiscProperties(0, { x: 1603, y: 0, xspeed: 0, yspeed: 0 });
      f.room.setPlayerDiscProperties(scorer, { x: 1578, y: 0, xspeed: 0, yspeed: 0 });
      f.input(scorer, 16); await f.steps(4); f.input(scorer, 0);
      assert.equal(f.room.gameState.state, 2);
    }
    else if (stop === 'throwIn') f.config.throwInSystem.awardThrowIn({ teamId: 2, side: 'top', x: 0 });
    else if (stop === 'corner') f.config.cornerSystem.awardCorner({ side: 'left', vertical: 'top' });
    else if (stop === 'goalKick') f.config.goalKickSystem.awardGoalKick({ side: 'left', vertical: 'top' });
    else f.config.freeKickSystem.handleFoul({ victimId: f.flow.state.captains[1], victimTeamId: 1,
      position: stop === 'penalty' ? { x: 1300, y: 0 } : { x: 700, y: 0 } });
    const mirror = mirrorRoom(f, { frameOrdered: true });
    t.after(() => mirror.close());
    move(f, 15, 1);
    mirror.native.setPlayerTeam(15, 1, 1);
    await f.steps(1); mirror.check();
    assert.deepEqual(position(f, 15), settings.positions[1]);
    assert.equal(f.config.substitutionSystem.isWaiting(15), false);
    assert.equal(locked(f, 15), false);
    assert.deepEqual(f.errors, []);
  });
}

for (const paused of [false, true]) test(`little match: new and rebalanced players use the little bench without waiting (paused=${paused})`, async t => {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(6); await f.kickOff();
  if (paused) f.room.setGamePaused(true);
  await f.join(7); await f.steps(1);
  const team = f.room.getPlayer(7).team.id;
  assert.deepEqual(position(f, 7), settings.littleMatchPositions[team]);
  assert.equal(f.config.substitutionSystem.isWaiting(7), false);
  assert.equal(locked(f, 7), false);
  await f.join(8); await f.steps(1);
  const otherTeam = f.room.getPlayer(8).team.id;
  assert.notEqual(otherTeam, team);
  assert.deepEqual(position(f, 8), settings.littleMatchPositions[otherTeam]);
  assert.equal(f.config.substitutionSystem.isWaiting(8), false);
  assert.equal(locked(f, 8), false);
  const mirror = mirrorRoom(f, { frameOrdered: true });
  t.after(() => mirror.close());
  if (paused) { f.room.setGamePaused(false); await f.steps(190); mirror.check(); }
  f.input(7, 1); await f.steps(160); mirror.check(); f.input(7, 0);
  assert.ok(position(f, 7).y < 540, 'little-match entrant can immediately walk from the bench to the pitch');
  assert.deepEqual(f.errors, []);
});

test('pausing normal live play also releases a waiting entrant', async t => {
  const f = await match(t);
  f.chat(f.flow.state.captains[1], '15'); await f.steps(1);
  assert.equal(locked(f, 15), true);
  f.room.setGamePaused(true);
  assert.equal(f.config.substitutionSystem.isWaiting(15), false);
  assert.equal(locked(f, 15), false);
});

test('little-match admin moves and automatic rebalancing place players at their final team bench once', async t => {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(6); await f.kickOff(); await f.join(7); await f.steps(1);
  f.room.setPlayerAdmin(1, true);
  const previousTeam = f.room.getPlayer(7).team.id;
  move(f, 7, 3 - previousTeam); await f.steps(1);
  let team = f.room.getPlayer(7).team.id;
  assert.deepEqual(position(f, 7), settings.littleMatchPositions[team]);
  assert.equal(locked(f, 7), false);
  f.input(7, 1); await f.steps(10); f.input(7, 0);
  assert.ok(position(f, 7).y < settings.littleMatchPositions[team].y);
  // Move another red player to blue: the newest member is returned to red.
  const red = f.room.players.find(p => p.team.id === 1 && p.id !== 7);
  move(f, red.id, 2); await f.steps(1);
  team = f.room.getPlayer(7).team.id;
  assert.deepEqual(position(f, 7), settings.littleMatchPositions[team]);
  assert.equal(locked(f, 7), false);
  assert.deepEqual(f.errors, []);
});

test('a player waiting for permission to enter cannot be kicked for on-field inactivity', async t => {
  const f = await match(t);
  f.chat(f.flow.state.captains[1], '15'); await f.steps(1);
  for (let second = 0; second < 31; second++) {
    for (const p of f.room.players) if (p.id !== 15 && p.disc) f.input(p.id, second % 2 ? 1 : 2);
    f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
    await f.steps(60);
  }
  assert.ok(f.room.getPlayer(15));
  assert.equal(f.config.substitutionSystem.isWaiting(15), true);
  assert.ok(position(f, 15).y > 900);
  assert.equal(f.config.isMatchFinished(), false);
  assert.deepEqual(f.errors, []);
});
