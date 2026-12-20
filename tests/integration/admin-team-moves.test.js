const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

function move(f, playerId, teamId, byId = 1) {
  const operation = API.EventFactory.setPlayerTeam(playerId, teamId);
  operation.byId = byId;
  const accepted = f.config.onOperationReceived(API.OperationType.SetPlayerTeam, operation) !== false;
  if (accepted) f.sandbox.setPlayerTeam(playerId, teamId, byId);
  return accepted;
}
async function match(t, options = {}) {
  const f = createFullFlowRoom(options);
  t.after(() => f.close());
  await f.boot(22); await f.draft(); await f.kickOff(); await f.join(23);
  f.room.setPlayerAdmin(1, true);
  return f;
}
const ids = (f, teamId) => f.room.players.filter(p => p.team.id === teamId).map(p => p.id);

test('native admin drag can grow a seven-player starting side using an unoccupied role', async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  f.room.setPlayerAdmin(1, true);
  await f.join(15);
  assert.equal(move(f, 15, 1), true);
  assert.equal(f.room.getPlayer(15).team.id, 1);
  assert.ok(f.flow.state.lineup.assignments.find(a => a.playerId === 15)?.slotKey);
  assert.equal(ids(f, 1).length, 8);
  assert.deepEqual(f.errors, []);
});

test('native admin drag rejects a twelfth player without touching physics, lineup or statistics', async t => {
  const f = await match(t);
  const lineup = structuredClone(f.flow.state.lineup);
  const nativeTeams = f.room.players.map(p => [p.id, p.team.id]);
  for (const team of [1, 2]) assert.equal(move(f, 23, team), false);
  assert.deepEqual(f.room.players.map(p => [p.id, p.team.id]), nativeTeams);
  assert.deepEqual(f.flow.state.lineup, lineup);
  assert.equal(f.flow.state.lockedMatchTeams.has(23), false);
  assert.match(f.messages.at(-1).text, /11/);
  assert.equal(f.messages.at(-1).id, 1);
  assert.deepEqual(f.errors, []);
});

for (const paused of [false, true]) test(`native admin bench/replacement updates roles and obeys substitution rules (paused=${paused})`, async t => {
  const f = await match(t);
  if (paused) f.room.setGamePaused(true);
  const leaving = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.role === 'goalkeeper');
  assert.equal(move(f, leaving.playerId, 0), true);
  assert.equal(f.flow.state.lockedMatchTeams.has(leaving.playerId), false);
  assert.equal(f.flow.state.lineup.assignments.some(a => a.playerId === leaving.playerId), false);
  assert.ok(f.flow.state.vacantSlots.some(a => a.slotKey === leaving.slotKey && a.teamId === 1));
  assert.ok(f.messages.some(m => m.id === 23 && /boş yer/.test(m.text)));
  assert.equal(move(f, 23, 1), true);
  const selected = f.flow.state.lineup.assignments.find(a => a.playerId === 23);
  await f.steps(1); // Bench physics is broadcast after the outer team event.
  assert.equal(selected.role, 'goalkeeper');
  assert.equal(selected.slotKey, leaving.slotKey);
  assert.equal(f.config.playerSessions.get(23).primaryPosition, 'goalkeeper');
  assert.equal(f.flow.state.lockedMatchTeams.get(23), 1);
  assert.equal(f.config.substitutionSystem.isWaiting(23), !paused);
  assert.equal(ids(f, 1).length, 11);
  assert.deepEqual(f.flow.getMatchVacancies(), []);
  if (!paused) {
    assert.equal(f.room.getPlayer(23).disc.pos.y, 975);
    f.config.substitutionSystem.handleStoppage();
    assert.equal(f.config.substitutionSystem.isWaiting(23), false);
  }
  assert.deepEqual(f.errors, []);
});

test('admin dragging into the other team takes its vacant role and releases the old role', async t => {
  const f = await match(t);
  f.room.setGamePaused(true);
  const blue = f.flow.state.lineup.assignments.find(a => a.teamId === 2 && a.role === 'defender');
  const red = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.role === 'forward');
  assert.equal(move(f, blue.playerId, 0), true);
  assert.equal(move(f, red.playerId, 2), true);
  const assignment = f.flow.state.lineup.assignments.find(a => a.playerId === red.playerId);
  assert.equal(assignment.teamId, 2);
  assert.equal(assignment.slotKey, blue.slotKey);
  assert.equal(assignment.role, 'defender');
  assert.ok(f.flow.state.vacantSlots.some(a => a.teamId === 1 && a.slotKey === red.slotKey));
  assert.equal(f.flow.state.vacantSlots.some(a => a.teamId === 2), false);
  assert.equal(ids(f, 1).length, 10);
  assert.equal(ids(f, 2).length, 11);
  assert.deepEqual(f.errors, []);
});

test('moving a waiting substitute back to spec clears the old bench lock', async t => {
  const f = await match(t);
  const outgoing = ids(f, 1).find(id => id !== 1);
  assert.equal(move(f, outgoing, 0), true);
  assert.equal(move(f, 23, 1), true);
  assert.equal(f.config.substitutionSystem.isWaiting(23), true);
  assert.equal(move(f, 23, 0), true);
  assert.equal(f.config.substitutionSystem.isWaiting(23), false);
  f.room.setGamePaused(true);
  assert.equal(move(f, 23, 1), true);
  assert.equal(f.config.substitutionSystem.isWaiting(23), false);
  assert.ok(f.room.getPlayer(23).disc);
  assert.deepEqual(f.errors, []);
});

test('admin removal creates a real substitution pause; drag-fill resumes only the bot-owned pause', async t => {
  const f = await match(t);
  assert.equal(move(f, ids(f, 1).find(id => id !== 1), 0), true);
  f.config.substitutionSystem.handleStoppage();
  assert.equal(f.config.substitutionSystem.getState().ownedPause, true);
  assert.ok(f.flow.state.pausedRecruitment);
  assert.equal(move(f, 23, 1), true);
  await f.steps(1); // Resume only after the replacement disc exists on clients.
  assert.equal(f.config.substitutionSystem.getState().ownedPause, false);
  assert.equal(f.flow.state.pausedRecruitment, null);
  assert.equal(f.config.substitutionSystem.isWaiting(23), false);
  assert.deepEqual(f.errors, []);
});

test('captain dragged to spec triggers the old team election and is not a remaining member', async t => {
  const f = await match(t);
  const captain = f.flow.state.captains[1];
  assert.equal(move(f, captain, 0), true);
  assert.ok(f.flow.state.matchCaptainElections.has(1));
  assert.equal(f.flow.canVolunteerForCaptain(captain), false);
  await f.advance(10001);
  const selected = f.flow.state.captains[1];
  assert.notEqual(selected, captain);
  assert.equal(f.flow.state.lockedMatchTeams.get(selected), 1);
  assert.deepEqual(f.errors, []);
});

test('formation admin drags replace captain draft picks, preserve selected slots and start a normal match', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(22); f.room.setPlayerAdmin(1, true);
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  const retained = [...f.flow.state.assignments.keys()][0];
  await f.select(retained);
  const oldSlot = f.positions.state.assignments.get(retained).slotKey;
  for (const p of [...f.room.players]) {
    if (f.flow.state.assignments.has(p.id)) continue;
    const team = ids(f, 1).length < 11 ? 1 : 2;
    assert.equal(move(f, p.id, team), true);
    assert.equal(f.positions.state.expectedTeams.get(p.id), team);
  }
  assert.equal(f.flow.state.captainStage, 'positions');
  assert.equal(f.positions.state.assignments.get(retained).slotKey, oldSlot);
  assert.equal(f.flow.state.assignments.size, 22);
  for (const id of f.flow.state.assignments.keys()) if (!f.positions.state.assignments.has(id)) await f.select(id);
  await f.advance(3001); await f.steps(3);
  assert.equal(f.flow.state.phase, 'match');
  assert.equal(f.flow.state.lineup.assignments.length, 22);
  assert.deepEqual(f.errors, []);
});

test('formation drag releases an occupied marker and cancels a pending map closing', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); f.room.setPlayerAdmin(1, true);
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(f.room.getPlayer(1).isAdmin, true, 'join-ready timer preserves an explicit grant');
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  while (f.flow.state.captainStage === 'draft') {
    const p = f.room.players.find(p => !f.flow.state.assignments.has(p.id));
    f.chat(f.flow.state.captains[f.flow.state.pickTeam], String(p.id));
  }
  for (const id of f.flow.state.assignments.keys()) await f.select(id);
  const timer = f.flow.state.matchStartTimer;
  assert.ok(timer);
  const removed = [...f.positions.state.assignments.values()].find(a => a.playerId !== f.flow.state.captains[a.teamId]);
  assert.equal(move(f, removed.playerId, 0), true);
  assert.equal(f.flow.state.matchStartTimer, null);
  assert.equal(f.positions.state.assignments.has(removed.playerId), false);
  assert.equal(f.positions.state.expectedTeams.has(removed.playerId), false);
  assert.equal(move(f, removed.playerId, removed.teamId), true);
  await f.select(removed.playerId);
  assert.ok(f.flow.state.matchStartTimer);
  await f.advance(3001); await f.steps(3);
  assert.equal(f.flow.state.phase, 'match');
  assert.deepEqual(f.errors, []);
});

test('non-admins, AFK and unauthenticated targets cannot bypass the managed roster', async t => {
  const f = await match(t);
  assert.equal(move(f, ids(f, 1)[1], 0, 23), false);
  assert.equal(move(f, 23, 1, 23), false);
  assert.equal(move(f, ids(f, 1).find(id => id !== 1), 0), true);
  const session = f.config.playerSessions.get(23);
  session.afk = true;
  assert.equal(move(f, 23, 1), false);
  session.afk = false; session.login = false;
  assert.equal(move(f, 23, 1), false);
  assert.equal(f.flow.state.lockedMatchTeams.has(23), false);
  assert.deepEqual(f.errors, []);
});

test('native manual team operations cannot corrupt shootout taker/keeper or the logical roster', async t => {
  const f = await match(t, { matchClockConfig: { durationSeconds: 1 } });
  await f.steps(65); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'shootout');
  const roster = [...f.flow.state.lockedMatchTeams];
  const native = f.room.players.map(p => [p.id, p.team.id]);
  for (const p of f.room.players) for (const team of [0, 1, 2]) assert.equal(move(f, p.id, team), false);
  assert.deepEqual([...f.flow.state.lockedMatchTeams], roster);
  assert.deepEqual(f.room.players.map(p => [p.id, p.team.id]), native);
  assert.deepEqual(f.errors, []);
});

for (const paused of [false, true]) test(`admin removals obey the live forfeit rule, not during a substitution pause (paused=${paused})`, async t => {
  const f = await match(t);
  if (paused) f.room.setGamePaused(true);
  const removed = ids(f, 1).filter(id => id !== 1).slice(0, 5);
  for (const id of removed) assert.equal(move(f, id, 0), true);
  assert.equal(f.config.isMatchFinished(), !paused);
  if (paused) {
    assert.equal(move(f, 23, 1), true);
    f.room.setGamePaused(false);
    assert.equal(f.config.isMatchFinished(), false, 'recovering to seven prevents forfeiture');
  } else {
    assert.equal(f.config.matchData.getState().winningTeamId, 2);
    assert.deepEqual(f.config.matchData.getState().score, { red: 0, blue: 3 });
  }
  assert.deepEqual(f.errors, []);
});

test('dragging a recruit during an existing free kick releases them at that stoppage', async t => {
  const f = await match(t);
  const original = ids(f, 1).find(id => id !== 1);
  assert.equal(move(f, original, 0), true);
  f.config.freeKickSystem.handleFoul({ offenderTeamId: 2, victimTeamId: 1,
    victimId: 1, position: { x: 700, y: 100 } });
  assert.equal(f.config.freeKickSystem.isRestartActive(), true);
  assert.equal(move(f, 23, 1), true);
  assert.equal(f.config.substitutionSystem.isWaiting(23), false);
  assert.deepEqual(f.errors, []);
});

test('formation admin can move a selected captain to the other team without losing unrelated selections', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); f.room.setPlayerAdmin(1, true);
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  const redCaptain = f.flow.state.captains[1], blueCaptain = f.flow.state.captains[2];
  await f.select(redCaptain); await f.select(blueCaptain);
  assert.equal(move(f, redCaptain, 2), true);
  assert.equal(f.flow.state.assignments.get(redCaptain), 2);
  assert.equal(f.positions.state.expectedTeams.get(redCaptain), 2);
  assert.equal(f.positions.state.assignments.has(redCaptain), false);
  assert.ok(f.positions.state.assignments.has(blueCaptain));
  assert.equal(f.flow.state.captainStage, 'signup');
  await f.advance(10001);
  const newRed = f.flow.state.captains[1];
  assert.notEqual(newRed, redCaptain);
  assert.equal(f.flow.state.assignments.get(newRed), 1);
  assert.deepEqual(f.errors, []);
});

test('unselected formation player switched directly between teams receives a fresh warning and expiry', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); f.room.setPlayerAdmin(1, true);
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  const target = f.room.players.find(p => !f.flow.state.assignments.has(p.id)).id;
  assert.equal(move(f, target, 1), true);
  await f.advance(4000);
  assert.equal(move(f, target, 2), true);
  while (f.flow.state.captainStage === 'draft') {
    const candidate = f.room.players.find(p => !f.flow.state.assignments.has(p.id));
    f.chat(f.flow.state.captains[f.flow.state.pickTeam], String(candidate.id));
  }
  for (const id of f.flow.state.assignments.keys()) if (id !== target) await f.select(id);
  f.messages.length = 0;
  await f.advance(5001);
  assert.ok(f.messages.some(m => m.id === target && /10 sn içinde mevki/.test(m.text)));
  await f.advance(6000);
  assert.ok(f.room.getPlayer(target), 'old team deadline must not kick before the new 15 seconds');
  await f.advance(4000);
  assert.equal(f.room.getPlayer(target), undefined);
  assert.equal(f.positions.state.expectedTeams.has(target), false);
  assert.deepEqual(f.errors, []);
});

for (const kind of ['closeFreeKick', 'penalty']) for (const paused of [false, true]) {
  test(`${kind} owner cannot be dragged to spectators or opponents (paused=${paused})`, async t => {
    const f = await match(t);
    const owner = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.role === 'forward').playerId;
    const system = kind === 'penalty' ? f.config.penaltySystem : f.config.freeKickSystem;
    if (kind === 'penalty') system.awardPenalty({ teamId: 1, victimId: owner });
    else system.handleFoul({ victimTeamId: 1, victimId: owner, position: { x: 880, y: 0 } });
    const restart = system.state.restart;
    assert.ok(restart);
    if (paused) f.room.setGamePaused(true);
    const lineup = structuredClone(f.flow.state.lineup);
    assert.equal(move(f, owner, 0), false);
    assert.equal(move(f, owner, 2), false);
    assert.match(f.messages.at(-1).text, /vuruş bitmeden taşınamaz/);
    assert.equal(f.room.getPlayer(owner).team.id, 1);
    assert.equal(system.state.restart, restart);
    assert.deepEqual(f.flow.state.lineup, lineup);
    const other = ids(f, 2).find(id => id !== restart.keeperId);
    assert.equal(move(f, other, 0), true, 'other players are not personally locked');
    assert.equal(move(f, 23, 2), true, 'another player can still fill the vacant opposing slot');
    assert.equal(system.state.restart, restart);
    assert.deepEqual(f.errors, []);
  });
}

for (const kind of ['closeFreeKick', 'penalty']) test(`${kind} owner really leaving cancels the personal restart immediately`, async t => {
  const f = await match(t);
  const owner = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.role === 'forward').playerId;
  const system = kind === 'penalty' ? f.config.penaltySystem : f.config.freeKickSystem;
  if (kind === 'penalty') system.awardPenalty({ teamId: 1, victimId: owner });
  else system.handleFoul({ victimTeamId: 1, victimId: owner, position: { x: 880, y: 0 } });
  const wallIds = system.state.restart.wallPlayerIds ?? [];
  f.sandbox.playerLeave(owner); await f.settle();
  assert.equal(system.isRestartActive(), false);
  if (kind === 'penalty') {
    assert.equal(f.config.goalKickSystem.state.restart.teamId, 2);
    assert.equal(f.config.goalKickSystem.state.restart.reason, 'penalty_taker_left');
  } else {
    assert.ok(wallIds.every(id => f.room.getPlayer(id).disc.invMass < 1000000000));
    assert.ok(f.room.players.every(p => !p.disc || !(p.disc.cGroup & 33554432)));
    assert.equal(f.config.goalKickSystem.isRestartActive(), false);
  }
  assert.deepEqual(f.errors, []);
});

test('close free kick owner becomes movable again after the actual native kick', async t => {
  const f = await match(t);
  const owner = ids(f, 1)[0];
  const system = f.config.freeKickSystem;
  system.handleFoul({ victimTeamId: 1, victimId: owner, position: { x: 880, y: 0 } });
  assert.equal(move(f, owner, 0), false);
  f.room.setPlayerDiscProperties(owner, { x: 858, y: 0, xspeed: 0, yspeed: 0 });
  f.input(owner, 16); await f.steps(3); f.input(owner, 0);
  assert.equal(system.isRestartActive(), false);
  assert.equal(move(f, owner, 0), true);
  assert.deepEqual(f.errors, []);
});

test('normal penalty owner is protected during the ready phase and the short controlled dribble', async t => {
  const f = await match(t);
  const owner = ids(f, 1)[0];
  const system = f.config.penaltySystem;
  system.awardPenalty({ teamId: 1, victimId: owner });
  await f.steps(301);
  assert.equal(system.state.restart.phase, 'ready');
  assert.equal(move(f, owner, 0), false);
  const origin = { ...f.room.getBall().pos };
  f.room.setPlayerDiscProperties(owner, { x: origin.x - 22, y: origin.y, xspeed: 0, yspeed: 0 });
  system.handleCollisionDiscVsDisc(0, null, 0, owner);
  assert.equal(system.isShotActiveFor(owner), true);
  assert.equal(move(f, owner, 0), false);
  f.room.setDiscProperties(0, { x: origin.x + 11, y: origin.y, xspeed: 0.1, yspeed: 0 });
  await f.steps(3);
  assert.equal(system.isShotActiveFor(owner), false);
  assert.equal(move(f, owner, 0), true);
  assert.deepEqual(f.errors, []);
});

for (const kind of ['corner', 'goalKick', 'farFreeKick', 'throwIn']) {
  test(`${kind} is owned by the team: an armed player can be moved and the same restart survives`, async t => {
    const f = await match(t);
    const system = kind === 'farFreeKick' ? f.config.freeKickSystem : f.config[`${kind}System`];
    if (kind === 'corner') system.awardCorner({ side: 'right', vertical: 'top' });
    else if (kind === 'goalKick') system.awardGoalKick({ side: 'left', vertical: 'top' });
    else if (kind === 'throwIn') system.awardThrowIn({ teamId: 1, side: 'top', x: 0 });
    else system.handleFoul({ victimTeamId: 1, victimId: ids(f, 1)[0], position: { x: 0, y: 0 } });
    const restart = system.state.restart;
    assert.equal(restart.teamId, 1);
    const owner = ids(f, 1)[0], spot = { ...f.room.getBall().pos };
    f.room.setPlayerDiscProperties(owner, { x: spot.x - 22, y: spot.y, xspeed: 0, yspeed: 0 });
    f.input(owner, 16);
    if (kind === 'throwIn') system.handleCollisionDiscVsDisc(0, null, 0, owner);
    assert.equal(restart.takerId ?? restart.throwerId, owner);
    assert.equal(move(f, owner, 0), true);
    assert.equal(system.state.restart, restart);
    assert.equal(restart.teamId, 1);
    // The manual removal opens the ordinary substitution pause. Fill it and
    // let the native resume countdown finish before attempting the next kick.
    assert.equal(move(f, 23, 1), true);
    await f.steps(121);
    const replacement = ids(f, 1)[0];
    f.room.setPlayerDiscProperties(replacement, { x: spot.x - 22, y: spot.y, xspeed: 0, yspeed: 0 });
    if (kind === 'throwIn') {
      system.handleCollisionDiscVsDisc(0, null, 0, replacement);
      assert.equal(restart.throwerId, replacement);
    } else {
      f.input(replacement, 16); await f.steps(3); f.input(replacement, 0);
      assert.equal(system.isRestartActive(), false);
    }
    assert.deepEqual(f.errors, []);
  });
}
