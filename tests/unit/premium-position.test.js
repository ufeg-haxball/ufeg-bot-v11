const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatchFlowSystem, PHASE } = require('../../src/phases/match-flow/match-flow.system');
const formation = require('../../config/formations/4-2-3-1');
const { getJerseyNumber } = require('../../src/football/players/jersey-numbers');
function fixture(options = {}) {
  const sessions = new Map(), announcements = [], events = [];
  const room = { players: [], gameState: { state: 1 },
    getPlayer(id) { return this.players.find(p => p.id === id); },
    sendAnnouncement(text, id, color) { announcements.push({ text, id, color }); },
    setPlayerTeam(id, team) { this.getPlayer(id).team = team; },
    stopGame() {}, startGame() {}, setCurrentStadium() {}, setScoreLimit() {}, setTimeLimit() {},
  };
  for (let id = 1; id <= 23; id++) {
    room.players.push({ id, name: `Player${id}`, auth: `auth-${id}`, avatar: 'X', team: id <= 11 ? 1 : id <= 22 ? 2 : 0 });
    sessions.set(id, { uid: `uid-${id}`, login: true, language: 'tr', stats: { goals: 3 }, xp: 1200 });
  }
  const flow = createMatchFlowSystem({ getRoom: () => room, sessions,
    OperationType: { SendChat: 1 }, loadStadium: () => ({}),
    config: { mapTransitionMs: 0, forfeitPlayerCount: -1 },
    isPremiumAuth: auth => auth !== 'auth-6' && auth !== 'auth-22',
    onMatchPositionChanged: event => events.push(event), ...options });
  function lineup() {
    flow.state.phase = PHASE.MATCH; flow.state.gameRunning = true;
    flow.state.lockedMatchTeams = new Map(room.players.filter(p => p.team).map(p => [p.id, p.team]));
    flow.state.matchTeamSize = 11;
    flow.state.lineup = { assignments: [1, 2].flatMap(teamId => formation.teams[teamId].map((slot, index) => ({
      playerId: (teamId - 1) * 11 + index + 1, teamId, formationId: formation.id,
      slotKey: slot.key, role: slot.role, position: { ...slot.position },
    }))) };
    flow.state.vacantSlots = [];
  }
  lineup();
  function leave(id) { room.players = room.players.filter(p => p.id !== id); flow.handlePlayerLeave({ id }); }
  return { flow, room, sessions, announcements, events, leave, lineup,
    notices: () => announcements.filter(m => m.text.startsWith('!mevki ')) };
}
test('every real vacancy announces once to same-team premium members, including repeated vacancy of a slot', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(5); // left defender: 2
  assert.deepEqual(f.notices().map(m => m.id), [1, 2, 3, 4, 7, 8, 9, 10, 11]);
  assert.ok(f.notices().every(m => m.text === '!mevki 2 yazarak boşalan mevkiye geçebilirsiniz'));
  f.flow.evaluateRoster(); f.flow.handleGameTick();
  assert.equal(f.notices().length, 9);
  assert.equal(f.flow.fillManagedVacancy(23, 1, { slotKey: 'dl' }), true);
  f.announcements.length = 0;
  f.leave(23);
  assert.equal(f.notices().length, 9, 'a filled slot becoming vacant again is a new event');
  f.announcements.length = 0; f.leave(6);
  assert.ok(f.notices().every(m => m.text.startsWith('!mevki 3 ')));
});
for (const [slotKey, role, jersey] of [['gk','goalkeeper','1'],['dl','defender','2'],['dr','defender','3'],
  ['dcl','defender','4'],['dcr','defender','5'],['dml','midfielder','6'],['dmr','midfielder','8'],
  ['ml','midfielder','7'],['mc','midfielder','10'],['mr','midfielder','11'],['st','forward','9']]) {
  test(`original jersey ${jersey} targets ${slotKey} independently of visible avatars`, t => {
    const f = fixture(); t.after(() => f.flow.finalize());
    const target = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.slotKey === slotKey);
    const mover = slotKey === 'st' ? 2 : 1;
    const before = f.flow.state.lineup.assignments.find(a => a.playerId === mover);
    const session = f.sessions.get(mover), stats = session.stats;
    session.name = 'Demo'; f.sessions.get(23).language = 'en';
    f.leave(target.playerId);
    assert.equal(f.flow.changePremiumPosition(mover, jersey), true);
    const changed = f.announcements.filter(m => m.text.startsWith('🌟 '));
    assert.deepEqual(changed.map(m => m.id), f.room.players.map(p => p.id));
    assert.ok(changed.every(m => m.color === 0x2ecc71 && m.text === (m.id === 23
      ? '🌟 @Demo used their Premium benefit to change position.'
      : '🌟 @Demo, Premium avantajını kullanarak mevkisini değiştirdi.')));
    const assignment = f.flow.state.lineup.assignments.find(a => a.playerId === mover);
    assert.equal(assignment.slotKey, slotKey); assert.equal(assignment.role, role);
    assert.equal(session.primaryPosition, role); assert.equal(session.originalJerseyNumber, jersey);
    assert.equal(session.stats, stats); assert.equal(session.xp, 1200);
    assert.ok(f.flow.state.vacantSlots.some(s => s.teamId === 1 && s.slotKey === before.slotKey));
    assert.ok(!f.flow.state.vacantSlots.some(s => s.teamId === 1 && s.slotKey === slotKey));
    assert.equal(f.room.getPlayer(mover).team, 1);
    assert.equal(f.events.length, 1);
  });
}
test('occupied, invalid and opposing vacancies fail silently and do not spend the match right', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(12); f.announcements.length = 0;
  for (const number of ['2','4','02','abc','1']) assert.equal(f.flow.changePremiumPosition(1, number), false);
  assert.equal(f.announcements.length, 0);
  f.leave(5);
  assert.equal(f.flow.changePremiumPosition(1, '2'), true);
  f.leave(3); f.announcements.length = 0;
  assert.equal(f.flow.changePremiumPosition(1, '10'), false);
  assert.equal(f.announcements.length, 0);
});
test('the first claim wins; substitute selection fills the newly released slot', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(5);
  assert.equal(f.flow.changePremiumPosition(1, '2'), true);
  assert.equal(f.flow.changePremiumPosition(2, '2'), false);
  assert.equal(f.flow.fillManagedVacancy(23, 1), true);
  assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === 23).slotKey, 'st');
  assert.equal(new Set(f.flow.state.lineup.assignments.filter(a => a.teamId === 1).map(a => a.slotKey)).size, 11);
});
test('a substitute claiming a slot first prevents a subsequent premium claim', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(5); assert.equal(f.flow.fillManagedVacancy(23, 1, { slotKey: 'dl' }), true);
  assert.equal(f.flow.changePremiumPosition(1, '2'), false);
});
test('ghost replacement reserves its slot without announcing and cannot renew the UID right', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(5); assert.equal(f.flow.changePremiumPosition(1, '2'), true);
  f.announcements.length = 0;
  const old = f.room.getPlayer(1), session = f.sessions.get(1);
  f.room.players.push({ ...old, id: 25 }); f.sessions.set(25, { ...session });
  f.flow.replacePlayer(1, 25);
  f.leave(1);
  assert.equal(f.notices().length, 0);
  assert.equal(f.flow.changePremiumPosition(2, '2'), false, 'ghost slot is still assigned');
  assert.equal(f.flow.changePremiumPosition(25, '9'), false, 'same UID already changed position');
  f.leave(25);
  f.room.players.push({ ...old, id: 26, team: 0 }); f.sessions.set(26, { ...session });
  assert.equal(f.flow.fillManagedVacancy(26, 1, { slotKey: 'st' }), true);
  assert.equal(f.flow.changePremiumPosition(26, '9'), false, 'disconnect/rejoin is not a new match');
});
for (const condition of ['notPremium','afk','notLoggedIn','missingUid','excluded','benchOrRestart','spectator','finished','wrongPhase']) {
  test(`${condition} cannot consume a premium position`, t => {
    const f = fixture({ isPlayerExcluded: id => condition === 'excluded' && id === 1,
      isPositionChangeAllowed: () => condition !== 'benchOrRestart' });
    t.after(() => f.flow.finalize()); f.leave(2);
    const session = f.sessions.get(1);
    if (condition === 'notPremium') f.room.getPlayer(1).auth = 'auth-6';
    if (condition === 'afk') session.afk = true;
    if (condition === 'notLoggedIn') session.login = false;
    if (condition === 'missingUid') session.uid = null;
    if (condition === 'spectator') f.room.getPlayer(1).team = 0;
    if (condition === 'finished') f.flow.state.gameRunning = false;
    if (condition === 'wrongPhase') f.flow.state.phase = PHASE.SHOOTOUT;
    f.announcements.length = 0;
    assert.equal(f.flow.changePremiumPosition(1, '2'), false);
    assert.equal(f.events.length, 0); assert.equal(f.announcements.length, 0);
  });
}
test('a new match resets the one-change allowance for the same UID', t => {
  const f = fixture(); t.after(() => f.flow.finalize());
  f.leave(5); assert.equal(f.flow.changePremiumPosition(1, '2'), true);
  f.flow.finalize();
  f.lineup();
  // Player 5 is gone, so remove its restored formation slot from this fresh fixture lineup.
  f.flow.state.lineup.assignments = f.flow.state.lineup.assignments.filter(a => a.playerId !== 5);
  f.flow.state.vacantSlots.push({ ...formation.teams[1].find(s => s.key === 'dl'), teamId: 1, slotKey: 'dl' });
  assert.equal(f.flow.changePremiumPosition(1, '2'), true);
});
