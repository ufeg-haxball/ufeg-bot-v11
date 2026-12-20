const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function fixture(t, count = 8) {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(count); await f.kickOff();
  const bans = [];
  f.config.timedBanSystem.banUser = record => { bans.push(record); return Promise.resolve(); };
  f.bans = bans;
  return f;
}

function sendOff(f, team = 1, sanction = 'red', offenderId) {
  const offender = offenderId == null ? f.room.players.find(p => p.team.id === team) : f.room.getPlayer(offenderId);
  const victim = f.room.players.find(p => p.team.id === 3 - team);
  f.config.refereeSystem.handleFoul({ offenderId: offender.id, offenderName: offender.name,
    offenderTeamId: team, victimId: victim.id, victimTeamId: 3 - team,
    position: { x: 0, y: 0 }, decision: { sanction } });
  return offender.id;
}

for (const team of [1, 2]) test(`little-match team ${team} red card keeps the player connected in spectators for one minute`, async t => {
  const f = await fixture(t);
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  const id = sendOff(f, team);
  f.input(id, 31);
  assert.equal(f.room.getPlayer(id).input, 0);
  await f.steps(2); mirror.check();
  assert.equal(f.room.getPlayer(id).team.id, 0);
  assert.equal(f.room.getPlayerDisc(id), null);
  assert.equal(f.config.littleMatchSuspensionSystem.isSuspended(id), true);
  assert.deepEqual(f.bans, []);
  await f.advance(59000);
  assert.equal(f.room.getPlayer(id).team.id, 0);
  await f.advance(1000);
  mirror.check();
  assert.equal(f.config.littleMatchSuspensionSystem.isSuspended(id), false);
  assert.equal(f.room.getPlayer(id).team.id, team);
  assert.equal(f.room.players.filter(p => p.team.id === 1).length, 4);
  assert.equal(f.room.players.filter(p => p.team.id === 2).length, 4);
  assert.deepEqual(f.bans, []);
  assert.deepEqual(f.errors, []);
});

test('little-match balancing and admin moves cannot return a suspended player early', async t => {
  const f = await fixture(t);
  const id = sendOff(f); await f.steps(2);
  f.room.setPlayerTeam(id, 1);
  await f.steps(1);
  assert.equal(f.room.getPlayer(id).team.id, 0);
  await f.join(9); await f.steps(1);
  f.flow.evaluateRoster();
  assert.equal(f.flow.state.phase, 'little_match');
  assert.equal(f.room.getPlayer(id).team.id, 0);
  assert.ok([1, 2].includes(f.room.getPlayer(9).team.id));
  assert.deepEqual(f.errors, []);
});

for (const team of [1, 2]) test(`team ${team} player returns to the smaller opposing team when its players have left`, async t => {
  const f = await fixture(t);
  const id = sendOff(f, team); await f.steps(2);
  for (const player of f.room.players.filter(p => p.team.id === 3 - team).slice(0, 2)) {
    f.sandbox.playerLeave(player.id); await f.settle();
  }
  await f.advance(60000);
  assert.equal(f.flow.state.phase, 'little_match');
  assert.equal(f.room.getPlayer(id).team.id, 3 - team);
  assert.equal(f.room.players.filter(p => p.team.id === 1).length, 3);
  assert.equal(f.room.players.filter(p => p.team.id === 2).length, 3);
  assert.deepEqual(f.errors, []);
});

for (const phase of ['warmup', 'formation']) test(`leaving little match for ${phase} cancels the restriction and any stale return callback`, async t => {
  const f = await fixture(t);
  const before = new Set(f.timers.keys());
  const id = sendOff(f); await f.steps(2);
  const oldTimer = [...f.timers.values()].filter(timer => !before.has(timer.id))
    .sort((a, b) => b.at - a.at)[0];
  assert.ok(oldTimer);
  if (phase === 'warmup') {
    for (const player of [...f.room.players]) {
      if (player.id !== id) { f.sandbox.playerLeave(player.id); await f.settle(); }
    }
  } else {
    for (let playerId = 9; playerId <= 23; playerId++) await f.join(playerId);
  }
  await f.advance(1001); await f.steps(1);
  assert.equal(f.flow.state.phase, phase);
  assert.equal(f.config.littleMatchSuspensionSystem.isSuspended(id), false);
  assert.equal(f.timers.has(oldTimer.id), false);
  if (phase === 'warmup') {
    for (const playerId of [20, 21, 22]) await f.join(playerId);
    await f.advance(1001);
  } else {
    for (const player of [...f.room.players]) if (player.id >= 9) { f.sandbox.playerLeave(player.id); await f.settle(); }
    f.flow.restart(); await f.advance(1001);
  }
  await f.steps(1);
  assert.ok([1, 2].includes(f.room.getPlayer(id).team.id));
  f.room.setPlayerTeam(id, 0);
  const teams = f.room.players.map(p => [p.id, p.team.id]);
  oldTimer.callback();
  assert.deepEqual(f.room.players.map(p => [p.id, p.team.id]), teams);
  assert.deepEqual(f.errors, []);
});

test('two yellows in little match apply the same temporary spectator restriction', async t => {
  const f = await fixture(t);
  const id = sendOff(f, 1, 'yellow');
  f.config.refereeSystem.handleAction('free_kick');
  await f.steps(2);
  assert.equal(f.config.littleMatchSuspensionSystem.isSuspended(id), false);
  f.config.freeKickSystem.resetAll();
  sendOff(f, 1, 'yellow', id);
  f.config.refereeSystem.handleAction('free_kick');
  await f.steps(2);
  assert.equal(f.room.getPlayer(id).team.id, 0);
  assert.equal(f.config.littleMatchSuspensionSystem.isSuspended(id), true);
  assert.deepEqual(f.bans, []);
});

test('a suspended player reconnects without being kicked and serves the remaining time', async t => {
  const f = await fixture(t);
  const id = sendOff(f); await f.steps(2);
  await f.advance(30000);
  f.sandbox.playerLeave(id); await f.settle();
  const [[visibleName]] = f.config.modifyPlayerDataBefore(id, `Player${id}`, 'tr', null, `conn-${id}`, `auth-${id}`);
  f.sandbox.playerJoin(id, visibleName, 'tr', null, `conn-${id}`, `auth-${id}`);
  await f.settle();
  f.chat(id, '!login TestPass123'); await f.settle(); await f.steps(2);
  assert.equal(f.config.playerSessions.get(id)?.login, true);
  assert.equal(f.room.getPlayer(id).team.id, 0);
  await f.advance(30000);
  assert.ok([1, 2].includes(f.room.getPlayer(id).team.id));
  assert.deepEqual(f.bans, []);
  assert.deepEqual(f.errors, []);
});
