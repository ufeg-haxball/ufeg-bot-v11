const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const substitutionConfig = require('../../config/rules/substitution.config');
const { OperationType } = require('node-haxball')();

function fixture(options = {}) {
  const accounts = new Map();
  let pendingAutoLogin = null;
  const f = createFullFlowRoom({
    ...options,
    playerAccessConfig: { autoRegister: false, replaceDuplicateAuth: true },
    accountRepository: {
      async listTimedBans() { return []; }, async saveTimedBan() {}, async clearTimedBan() {},
      async tryAutoLogin({ nameKey, playerAuth }) {
        if (pendingAutoLogin) await pendingAutoLogin;
        const account = accounts.get(nameKey);
        return !account ? { status: 'unregistered' }
          : account.auth === playerAuth ? { status: 'authenticated', account }
            : { status: 'password_required' };
      },
      async accountExists(nameKey) { return accounts.has(nameKey); },
      async authenticateOrRegister({ nameKey, displayName, playerAuth, language }) {
        const account = accounts.get(nameKey) ?? { uid: `uid-${nameKey}`, displayName,
          normalizedName: nameKey, language, created: true, stats: {} };
        account.auth = playerAuth;
        accounts.set(nameKey, account);
        return account;
      },
    },
  });
  f.deferAutoLogin = () => {
    let release;
    pendingAutoLogin = new Promise(resolve => { release = resolve; });
    return () => { pendingAutoLogin = null; release(); };
  };
  f.transfer = async (oldId, newId = 25) => {
    const session = f.config.playerSessions.get(oldId);
    const name = session.joinedName, auth = session.auth, conn = `conn-${newId}`;
    const [[visible]] = f.config.modifyPlayerDataBefore(newId, name, 'tr', null, conn, auth);
    f.sandbox.playerJoin(newId, visible, 'tr', null, conn, auth);
    await f.settle();
    assert.equal(Boolean(f.room.getPlayer(oldId)), false, 'the old native player must leave');
    assert.equal(f.config.playerSessions.get(newId)?.login, true);
    return newId;
  };
  return f;
}

test('native pending login cannot rebind the live player match record before authentication', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  const oldId = f.flow.state.captains[1], session = f.config.playerSessions.get(oldId);
  const record = f.config.matchData.get(oldId);
  f.config.matchData.increment(oldId, 'goals');
  const release = f.deferAutoLogin();
  const [[visible]] = f.config.modifyPlayerDataBefore(25, session.name, 'tr', null, 'conn-25', session.auth);
  f.sandbox.playerJoin(25, visible, 'tr', null, 'conn-25', session.auth);
  await f.settle(); await f.steps(3);
  assert.equal(f.config.playerSessions.get(25).login, false);
  assert.equal(f.config.matchData.get(oldId), record);
  assert.equal(f.config.matchData.get(25), null);
  assert.equal(record.playerId, oldId);
  assert.equal(record.teamId, 1);
  assert.equal(record.stats.goals, 1);
  assert.equal(f.room.getPlayer(oldId).team.id, 1);
  release(); await f.settle(); await f.steps(2);
  assert.equal(f.config.playerSessions.get(25).login, true);
  assert.equal(f.config.matchData.get(25), record);
  assert.equal(f.config.matchData.get(oldId), null);
  assert.equal(record.teamId, 1);
  assert.equal(record.stats.goals, 1);
  assert.deepEqual(f.errors, []);
});

test('native reconnect restores the actual bouncing coefficient using the setter API field',async t=>{
  const f=fixture();t.after(()=>f.close());
  await f.boot(14);await f.draft();await f.kickOff();
  const oldId=f.room.players.find(p=>p.team.id===1).id;
  f.room.setPlayerDiscProperties(oldId,{bCoeff:.625});
  assert.equal(f.room.getPlayerDisc(oldId).bCoef,.625);
  const id=await f.transfer(oldId);
  assert.equal(f.room.getPlayerDisc(id).bCoef,.625);
  assert.deepEqual(f.errors,[]);
});

test('native failed login and departure cannot disconnect the original match record', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  const oldId = f.flow.state.captains[2], session = f.config.playerSessions.get(oldId);
  const record = f.config.matchData.get(oldId);
  // A different nickname with the same browser auth requires a password.
  const [[visible]] = f.config.modifyPlayerDataBefore(25, 'AnotherNickname', 'tr', null, 'conn-25', session.auth);
  f.sandbox.playerJoin(25, visible, 'tr', null, 'conn-25', session.auth);
  await f.settle(); await f.steps(3);
  assert.equal(f.config.playerSessions.get(25).login, false);
  assert.equal(f.config.matchData.get(oldId), record);
  assert.equal(f.config.matchData.get(25), null);
  f.sandbox.playerLeave(25); await f.settle(); await f.steps(2);
  assert.equal(f.config.matchData.get(oldId), record);
  assert.equal(record.connected, true);
  assert.equal(record.playerId, oldId);
  assert.equal(record.teamId, 2);
  assert.deepEqual(f.errors, []);
});

async function finishPositions(f) {
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  for (const id of f.flow.state.assignments.keys()) await f.select(id);
  while (f.flow.state.captainStage === 'draft') {
    const candidate = f.room.players.find(p => !f.flow.state.assignments.has(p.id));
    f.chat(f.flow.state.captains[f.flow.state.pickTeam], String(candidate.id));
    await f.settle(); await f.select(candidate.id);
  }
}

for (const teamId of [1, 2]) test(`native live team ${teamId}: reconnect keeps its role but waits on the bench until a stoppage`, async t => {
  const f = fixture({ isPremiumAuth: () => true }); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  const oldId = f.flow.state.captains[teamId];
  f.config.onOperationReceived(OperationType.SetAvatar, { byId: oldId, value: 'X' });
  assert.equal(f.room.getPlayer(oldId).headlessAvatar, 'X');
  const other = f.room.players.find(p => p.team.id === teamId && p.id !== oldId).id;
  f.sandbox.playerLeave(other); await f.settle();
  assert.equal(f.config.isMatchFinished(), false);
  const assignment = { ...f.flow.state.lineup.assignments.find(a => a.playerId === oldId) };
  f.room.setPlayerDiscProperties(oldId, { x: teamId === 1 ? -300 : 300, y: 70, xspeed: 0, yspeed: 0 });
  const game = f.room.gameState, record = f.config.matchData.get(oldId);
  f.config.matchData.increment(oldId, 'goals');
  f.messages.length = 0;
  const session = f.config.playerSessions.get(oldId);
  const [[blockedName]] = f.config.modifyPlayerDataBefore(24, session.joinedName, 'tr', null, 'conn-24', 'different-auth');
  f.sandbox.playerJoin(24, blockedName, 'tr', null, 'conn-24', 'different-auth');
  await f.settle();
  assert.equal(f.room.getPlayer(24), undefined);
  assert.equal(f.config.matchData.get(oldId), record);
  assert.equal(f.config.isMatchFinished(), false);
  const newId = await f.transfer(oldId);
  assert.equal(f.room.gameState, game);
  assert.equal(f.config.isMatchFinished(), false);
  assert.equal(f.room.getPlayer(newId).team.id, teamId);
  assert.deepEqual({ ...f.room.getPlayerDisc(newId).pos }, substitutionConfig.positions[teamId]);
  assert.equal(f.config.substitutionSystem.isWaiting(newId), true);
  assert.equal(f.room.getPlayer(newId).headlessAvatar, 'X', 'premium custom avatar survives ghost replacement');
  assert.ok(f.room.getPlayerDisc(newId).cGroup & substitutionConfig.benchFlag);
  assert.equal(f.config.offsideSystem.captureSnapshot().players.has(newId), false);
  assert.equal(f.flow.state.captains[teamId], newId);
  assert.equal(f.flow.state.lockedMatchTeams.get(newId), teamId);
  assert.equal(f.flow.state.lockedMatchTeams.has(oldId), false);
  const transferred = f.flow.state.lineup.assignments.find(a => a.playerId === newId);
  assert.equal(transferred.slotKey, assignment.slotKey);
  assert.equal(transferred.role, assignment.role);
  const { getJerseyNumber } = require('../../src/football/players/jersey-numbers');
  const premiumMate = f.room.players.find(p => p.team.id === teamId && p.id !== newId).id;
  assert.equal(f.flow.changePremiumPosition(premiumMate, getJerseyNumber(assignment.slotKey)), false);
  assert.equal(f.config.matchData.get(newId), record);
  assert.equal(record.stats.goals, 1);
  assert.equal(record.connected, true);
  assert.ok(!f.messages.some(m => /eksik oynuyor|Kaptan odayı terk|Kaptan adayı|short-handed/.test(m.text)));
  assert.ok(!f.messages.some(m => m.text.startsWith('!mevki ')), 'ghost transfer never announces a vacancy');
  await f.steps(3);
  assert.equal(f.room.getPlayer(newId).team.id, teamId);
  assert.equal(f.config.substitutionSystem.isWaiting(newId), true);
  f.input(newId, 1); await f.steps(160); f.input(newId, 0);
  assert.ok(f.room.getPlayerDisc(newId).pos.y > 900, 'the bench barrier prevents an early return');
  f.config.cornerSystem.awardCorner({ side: 'right', vertical: 'top' });
  assert.equal(f.config.substitutionSystem.isWaiting(newId), false);
  assert.equal(f.room.getPlayerDisc(newId).cGroup & substitutionConfig.benchFlag, 0);
  assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === newId).slotKey, assignment.slotKey);
  assert.equal(f.config.isMatchFinished(), false);
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) test(`native formation team ${teamId}: reconnect drops captaincy, resets selection and cancels the old match-start countdown`, async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(14); await finishPositions(f);
  const oldId = f.flow.state.captains[teamId];
  const previous = f.positions.state.assignments.get(oldId);
  const origin = { ...f.positions.state.playerStates.get(oldId).originalPosition };
  const others = [...f.positions.state.assignments.keys()].filter(id => id !== oldId);
  const otherCaptain = f.flow.state.captains[3 - teamId];
  const closing = f.flow.state.formationClosing, timer = f.flow.state.matchStartTimer;
  await f.steps(40);
  const newId = await f.transfer(oldId);
  assert.ok(closing);
  assert.ok(timer);
  assert.equal(f.flow.state.formationClosing, null);
  assert.equal(f.flow.state.matchStartTimer, null);
  assert.equal(f.flow.state.formationLineup, null);
  assert.equal(f.positions.state.assignments.has(newId), false);
  assert.equal(f.positions.state.assignments.has(oldId), false);
  assert.equal(f.positions.state.expectedTeams.get(newId), teamId);
  assert.equal(f.flow.state.captains[teamId], null);
  assert.equal(f.flow.state.captainStage, 'signup');
  const captainTimer = f.flow.state.captainTimer;
  assert.ok(captainTimer);
  const captain = others.find(id => f.flow.state.assignments.get(id) === teamId);
  f.chat(captain, '+');
  assert.equal(f.flow.state.captains[teamId], null, 'volunteering waits for the signup deadline');
  assert.equal(f.flow.state.captains[3 - teamId], otherCaptain);
  assert.equal(f.flow.state.captainCandidates.has(newId), false);
  assert.equal(f.flow.state.assignments.get(newId), teamId);
  assert.deepEqual({ ...f.room.getPlayerDisc(newId).pos }, origin);
  assert.equal(f.room.getPlayerDisc(newId).invMass, previous.originalInvMass);
  assert.equal(f.room.getPlayerDisc(newId).cGroup, previous.originalCGroup);
  assert.ok(f.positions.getSelectionTarget(newId, previous.slotKey));
  assert.ok(others.every(id => f.positions.state.assignments.has(id)), 'other selections stay occupied');
  timer.callback(); // A cancelled timer might already be queued by the host.
  await f.advance(3001); await f.steps(3);
  assert.equal(f.flow.state.phase, 'formation');
  assert.equal(f.positions.state.assignments.has(newId), false);
  await f.select(newId);
  assert.equal(f.positions.state.assignments.get(newId).slotKey, previous.slotKey);
  assert.equal(f.flow.state.matchStartTimer, null, 'position selection cannot bypass captain signup');
  await f.advance(10001); await f.steps(3);
  assert.equal(f.flow.state.captains[teamId], captain);
  assert.equal(f.flow.state.captains[3 - teamId], otherCaptain);
  assert.equal(f.flow.state.captainStage, 'positions');
  assert.ok(f.flow.state.matchStartTimer);
  assert.notEqual(f.flow.state.matchStartTimer, timer);
  await f.advance(3001); await f.steps(3);
  assert.equal(f.flow.state.phase, 'match');
  assert.equal(f.flow.state.captains[teamId], captain);
  assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === newId).slotKey, previous.slotKey);
  assert.ok(f.room.getPlayerDisc(newId).invMass < 1000);
  assert.deepEqual(f.errors, []);
});

for (const role of ['taker', 'keeper']) test(`native shootout transfers the current ${role} without changing order, score or deadline`, async t => {
  const f = fixture({ matchClockConfig: { durationSeconds: 1 } }); t.after(() => f.close());
  await f.boot(14); await f.draft();
  f.config.matchResultReportSystem.start({ id: 'transfer-report', startedAt: 100 });
  await f.kickOff(); await f.steps(65); await f.advance(1001);
  assert.equal(f.flow.state.phase, 'shootout');
  await f.steps(15);
  const shootout = f.config.shootoutSystem, current = shootout.state.current;
  const oldId = current[role].playerId;
  const orders = Object.fromEntries(Object.entries(shootout.state.orders).map(([side, list]) => [side, list.map(p => p.playerId)]));
  const elapsed = current.elapsedTicks, score = { ...shootout.state.score }, attempts = { ...shootout.state.attempts };
  const position = { ...f.room.getPlayerDisc(oldId).pos }, game = f.room.gameState;
  const newId = await f.transfer(oldId);
  assert.equal(f.room.gameState, game);
  assert.equal(shootout.state.current, current);
  assert.equal(current[role].playerId, newId);
  assert.equal(current.elapsedTicks, elapsed);
  assert.deepEqual({ ...f.room.getPlayerDisc(newId).pos }, position);
  assert.deepEqual(shootout.state.score, score);
  assert.deepEqual(shootout.state.attempts, attempts);
  for (const side of ['red', 'blue']) assert.deepEqual(shootout.state.orders[side].map(p => p.playerId),
    orders[side].map(id => id === oldId ? newId : id));
  await f.steps(2);
  assert.equal(current[role].playerId, newId);
  const report = f.config.matchResultReportSystem.finish({ score: { red: 0, blue: 0 },
    shootoutScore: { red: 5, blue: 4 } });
  assert.equal(report.teams.red.length, 7);
  assert.equal(report.teams.blue.length, 7);
  assert.ok([...report.teams.red, ...report.teams.blue].some(p => p.playerId === newId));
  assert.ok(![...report.teams.red, ...report.teams.blue].some(p => p.playerId === oldId));
  assert.deepEqual(f.errors, []);
});

for (const role of ['takerId', 'keeperId']) test(`native in-match penalty transfers ${role} without cancelling the awarded penalty`, async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  const victim = f.room.players.find(p => p.team.id === 1).id;
  f.config.freeKickSystem.handleFoul({ position: { x: 1300, y: 0 }, victimId: victim, victimTeamId: 1 });
  const restart = f.config.penaltySystem.state.restart;
  assert.ok(restart);
  await f.steps(60);
  const oldId = restart[role], tick = f.config.penaltySystem.state.tick;
  const newId = await f.transfer(oldId);
  assert.equal(f.config.penaltySystem.state.restart, restart);
  assert.equal(restart[role], newId);
  assert.equal(f.config.penaltySystem.state.tick, tick);
  await f.steps(242);
  assert.equal(f.config.penaltySystem.state.restart, restart);
  assert.equal(restart.phase, 'ready');
  assert.equal(f.room.getPlayer(newId).team.id, role === 'takerId' ? 1 : 2);
  assert.deepEqual(f.errors, []);
});

test('a waiting substitute transfers the bench restriction instead of entering live play early', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  await f.join(17);
  const captain = f.flow.state.captains[2];
  const leaving = f.room.players.find(p => p.team.id === 2 && p.id !== captain).id;
  f.sandbox.playerLeave(leaving); await f.settle();
  f.chat(captain, '17'); await f.steps(3);
  assert.equal(f.config.substitutionSystem.isWaiting(17), true);
  const newId = await f.transfer(17);
  assert.equal(f.config.substitutionSystem.isWaiting(17), false);
  assert.equal(f.config.substitutionSystem.isWaiting(newId), true);
  assert.equal(f.config.offsideSystem.captureSnapshot().players.has(newId), false);
  await f.steps(3);
  assert.equal(f.config.substitutionSystem.isWaiting(newId), true);
  assert.deepEqual(f.errors, []);
});

test('a pass-time offside snapshot follows the transferred player, rather than granting a new-player exemption', async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  const oldId = f.room.players.find(p => p.team.id === 1).id;
  const offside = f.config.offsideSystem;
  f.room.setDiscProperties(0, { x: -400, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(oldId, { x: -424, y: 0, xspeed: 0, yspeed: 0 });
  offside.handlePlayerBallKick(oldId);
  const pass = offside.state.pendingPass;
  assert.ok(pass);
  const sample = pass.snapshot.players.get(oldId);
  const newId = await f.transfer(oldId);
  assert.equal(offside.state.pendingPass, pass);
  assert.equal(pass.passerId, newId);
  assert.equal(pass.snapshot.players.get(newId), sample);
  assert.equal(pass.snapshot.players.has(oldId), false);
  assert.deepEqual(f.errors, []);
});
