const test = require('node:test');
const assert = require('node:assert/strict');
const { createRefereeSystem } = require('../../src/football/rules/referee.system');
const { captureRefereeSnapshot } = require('../../src/football/rules/referee-snapshot');
const { assessPosition } = require('../../src/football/rules/referee-geometry');
const { createPlayerAvatarSystem } = require('../../src/football/players/player-avatar.system');
const defaults = require('../../config/rules/referee.config');

for (const teamId of [1, 2]) test(`team ${teamId} defenders share both sides without changing other roles`, () => {
  const f = fixture();
  f.players[0].team = teamId;
  f.ball.pos = { x: 0, y: 0 };
  const direction = teamId === 1 ? 1 : -1;
  const dl = { playerId: 1, teamId, role: 'defender', slotKey: 'dl',
    position: { x: direction * -175 - 60, y: 70 } };
  const dr = { ...dl, slotKey: 'dr', position: { x: direction * -175 + 60, y: 70 } };
  for (const y of [-600, 600]) {
    f.players[0].disc.pos = { x: -650 * direction, y };
    const state = captureRefereeSnapshot(f.room);
    const left = assessPosition(dl, state, defaults);
    const right = assessPosition(dr, state, defaults);
    assert.deepEqual(left, right);
    assert.ok(left.score >= defaults.positions.warningScore);
    assert.equal(left.target.y, 0);
    assert.notEqual(assessPosition({ ...dl, role: 'midfielder' }, state, defaults).target.y,
      assessPosition({ ...dr, role: 'midfielder' }, state, defaults).target.y);
  }
  f.players[0].disc.pos = { x: 1200 * direction, y: 0 };
  assert.ok(assessPosition(dl, captureRefereeSnapshot(f.room), defaults).score < defaults.positions.warningScore);
});

test('legacy split defender overrides merge, and one shared defender override takes priority', () => {
  const f = fixture();
  const dl = { playerId: 1, teamId: 1, role: 'defender', slotKey: 'dl', position: { x: -235, y: 70 } };
  const dr = { ...dl, slotKey: 'dr', position: { x: -115, y: 70 } };
  const regions = { dl: { minX: -1200, maxX: -200, minY: -700, maxY: 0 },
    dr: { minX: -1200, maxX: -200, minY: 0, maxY: 700 } };
  const settings = { ...defaults, positions: { ...defaults.positions, teams: { 1: regions } } };
  const state = captureRefereeSnapshot(f.room);
  assert.deepEqual(assessPosition(dl, state, settings), assessPosition(dr, state, settings));
  assert.deepEqual(assessPosition(dl, state, settings).target, { x: -700, y: 0 });
  regions.defender = { minX: -1000, maxX: -200, minY: -600, maxY: 600 };
  assert.deepEqual(assessPosition(dl, state, settings).target, { x: -600, y: 0 });
  assert.deepEqual(assessPosition(dl, state, settings), assessPosition(dr, state, settings));
});

function fixture(config = {}, hooks = {}) {
  const players = [
    { id: 1, auth: 'a', name: 'A', team: 1, headlessAvatar: 'A',
      disc: { pos: { x: 0, y: 0 }, speed: { x: 1, y: 0 }, radius: 15 } },
    { id: 2, auth: 'b', name: 'B', team: 2, headlessAvatar: 'B',
      disc: { pos: { x: 150, y: 100 }, speed: { x: 0, y: 0 }, radius: 15 } },
    { id: 3, auth: 'c', name: 'C', team: 2, headlessAvatar: 'C',
      disc: { pos: { x: 500, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
  ];
  const ball = { pos: { x: 10, y: 0 }, speed: { x: 1, y: 0 }, damping: 0.99, radius: 8 };
  const events = [], restarts = [], kicks = [], timers = new Map(), samples = [], announcements = [];
  let nextTimer = 0;
  const room = { players, gameState: { state: 1 }, getBall: () => ball,
    getPlayer: id => players.find(p => p.id === id),
    setPlayerAvatar(id, value) { const p = this.getPlayer(id); if (p) p.headlessAvatar = value; },
    sendAnnouncement: (...args) => announcements.push(args),
    kickPlayer: (...args) => kicks.push(args) };
  const avatars = createPlayerAvatarSystem({ getRoom: () => room });
  const assignments = [];
  const referee = createRefereeSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    getIdentity: id => players.find(p => p.id === id)?.auth ?? id, avatars,
    getAssignments: () => assignments, config: { ...config,
      positions: { enabled: true, outsideSeconds: 20, returnSeconds: 10, ...config.positions } },
    scheduleTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
    cancelTimeout: id => timers.delete(id),
    onDecision: e => events.push(e), onPositionSample: e => samples.push(e),
    onRestart: e => restarts.push(e), ...hooks });
  const foul = (sanction = 'warning', offenderId = 2) => ({ id: 1, offenderId,
    offenderName: room.getPlayer(offenderId).name, offenderTeamId: 2, victimId: 1,
    victimTeamId: 1, position: { x: 0, y: 0 }, decision: { sanction } });
  return { players, room, ball, referee, avatars, assignments, samples, events, restarts, kicks, announcements, foul,
    expireCards() { for (const [id, cb] of [...timers]) { timers.delete(id); cb(); } },
    advance(n) { for (let i = 0; i < n; i++) referee.handleGameTick(); } };
}

test('position changes retain accumulated scores and violations while starting a fresh return episode', () => {
  const f = fixture({ ticksPerSecond: 1, positions: { outsideSeconds: 1, returnSeconds: 10 } });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'defender', slotKey: 'dl', position: { x: -235, y: 70 } });
  f.players[0].disc.pos = { x: 1300, y: 500 };
  f.advance(2);
  const before = { ...f.referee.getState().warnings.get('a') };
  assert.ok(before.count > 0);
  f.referee.handlePositionChanged(1);
  const after = f.referee.getState().warnings.get('a');
  assert.equal(after.count, before.count); assert.equal(after.scoreTotal, before.scoreTotal);
  assert.equal(after.samples, before.samples); assert.equal(after.returnTicks, null);
  assert.equal(after.outsideTicks, 0); assert.equal(after.episodeWarned, false);
  f.assignments[0] = { ...f.assignments[0], role: 'goalkeeper', slotKey: 'gk' };
  f.players[0].disc.pos = { x: -1600, y: 0 };
  f.advance(1);
  assert.equal(f.samples.at(-1).role, 'goalkeeper');
  assert.equal(f.samples.at(-1).slotKey, 'gk');
  assert.equal(f.referee.getState().warnings.get('a').count, before.count);
});

for (const teamId of [1, 2]) test(`team ${teamId}: only attacking advantage releases the stumble, including a later teammate attack`, () => {
  const f = fixture();
  const direction = teamId === 1 ? 1 : -1;
  f.players[0].team = teamId;
  for (const opponent of f.players.slice(1)) {
    opponent.team = 3 - teamId;
    opponent.disc.pos = { x: -500 * direction, y: 300 };
  }
  f.players[0].disc.speed.x = 0;
  f.ball.speed.x = 0;
  const foul = { ...f.foul(), victimTeamId: teamId, offenderTeamId: 3 - teamId };
  f.referee.handleFoul(foul);
  assert.equal(f.events.find(e => e.type === 'advantage_started').attacking, false);
  f.advance(5);
  assert.equal(f.events.some(e => e.type === 'advantage_attack_started'), false);
  f.players.push({ id: 4, team: teamId, disc: { pos: { x: 200 * direction, y: 0 },
    speed: { x: direction, y: 0 }, radius: 15 } });
  f.ball.pos.x = 210 * direction;
  f.ball.speed.x = direction;
  f.advance(1);
  const attackEvents = f.events.filter(e => e.type === 'advantage_attack_started');
  assert.equal(attackEvents.length, 1);
  assert.equal(attackEvents[0].foul, foul);
  assert.equal(attackEvents[0].attacking, true);
  f.advance(1);
  assert.equal(f.events.filter(e => e.type === 'advantage_attack_started').length, 1);
});

test('ordinary foul warning remains in discipline without a chat announcement', () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: 400 };
  f.referee.handleFoul(f.foul('warning'));
  assert.ok(f.events.some(event => event.type === 'card_awarded' && event.sanction === 'warning'));
  assert.ok(f.announcements.every(call => !/faul uyarısı|foul warning/u.test(call[0])));
});

test('card-exempt test bots keep the foul restart but receive no warning, card, discipline or avatar', () => {
  const f = fixture({}, { isCardExempt: id => id === 2 });
  f.ball.pos = { x: 0, y: 400 }; // No possession advantage; the foul awards a restart.
  f.referee.handleFoul(f.foul('red'));
  assert.equal(f.restarts.length, 1);
  assert.equal(f.events.some(event => event.type === 'card_awarded'), false);
  assert.equal(f.referee.getState().discipline.has('b'), false);
  assert.equal(f.announcements.some(([message]) => /SARI KART|KIRMIZI KART|YELLOW CARD|RED CARD/u.test(message)), false);
  assert.equal(f.players[1].headlessAvatar, 'B');
  assert.equal(f.kicks.length, 0);
  assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 2 }).sanction, 'none');
});

for (const sanction of ['yellow', 'red']) test(`${sanction} card shows a localized named card instead of an icon-only line`, () => {
  const f = fixture({}, { getLanguage: id => id === 1 ? 'tr' : 'en' });
  f.ball.pos = { x: 0, y: 400 }; // No possession advantage.
  f.referee.handleFoul(f.foul(sanction));
  const icon = sanction === 'yellow' ? '🟨' : '🟥';
  const tr = sanction === 'yellow' ? 'SARI KART' : 'KIRMIZI KART';
  assert.equal(f.announcements.find(call => call[1] === 1)[0], sanction === 'yellow' ? '🟨 @B, sarı kart.' : `${icon} ${tr} · @B`);
  assert.equal(f.announcements.find(call => call[1] === 2)[0], sanction === 'yellow' ? '🟨 @B, yellow card.' : `${icon} ${sanction.toUpperCase()} CARD · @B`);
  assert.ok(f.announcements.every(call => call[2] === (sanction === 'red' ? 0xff4242 : 0xedca2d)
    && call[3] === 'normal'));
});

test('set pieces neither accrue position violations nor lower compliance', () => {
  let restart = true;
  const f = fixture({}, { isRestartActive: () => restart });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', position: { x: -175, y: 150 } });
  f.players[0].disc.pos = { x: 1025, y: 0 };
  f.advance(3600);
  assert.equal(f.samples.length, 0);
  assert.equal(f.kicks.length, 0);
  assert.equal(f.events.some(e => e.type === 'position_expelled'), false);
  restart = false; f.advance(1200);
  assert.equal(f.referee.getState().warnings.get('a').count, 1);
});

test('a long restart freezes accumulated violation time, warning count and compliance until play resumes', () => {
  let restart = false;
  const f = fixture({ ticksPerSecond: 1 }, { isRestartActive: () => restart });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(25); // First warning, then five seconds of the return deadline.
  const record = f.referee.getState().warnings.get('a');
  assert.equal(record.count, 1);
  assert.equal(record.returnTicks, 5);
  const before = structuredClone(record);
  const samples = f.samples.length;
  restart = true;
  f.referee.handlePositionsReset();
  f.advance(200); // Longer than the entire rolling window.
  assert.deepEqual(record, before);
  assert.equal(f.samples.length, samples);
  restart = false;
  f.advance(4);
  assert.equal(f.kicks.length, 0);
  f.advance(1);
  assert.equal(record.count, 1);
  assert.equal(f.kicks.length, 1, 'five saved seconds plus five live seconds exhaust the return deadline');
});

test('collision snapshot stays detached when live ball and defenders move', () => {
  const f = fixture();
  const captured = captureRefereeSnapshot(f.room);
  const first = f.referee.decideFoul({ victimId: 1, offenderId: 2, snapshot: captured });
  f.ball.pos.x = 1300;
  f.players[2].disc.pos.x = -1000;
  assert.deepEqual(f.referee.decideFoul({ victimId: 1, offenderId: 2, snapshot: captured }), first);
  assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 2 }).isFoul, false);
});

test('additional fouls retain original restart and defer every sanction', () => {
  const f = fixture();
  const original = f.foul();
  f.referee.handleFoul(original);
  f.referee.handleFoul(f.foul('yellow', 3));
  assert.equal(f.restarts.length, 0);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 0);
  f.referee.handleAction('offside');
  assert.equal(f.restarts[0], original);
  assert.deepEqual(f.events.filter(e => e.type === 'card_awarded').map(e => e.sanction), ['warning', 'yellow']);
});

test('admin ball placement cancels advantage recall without erasing pending cards or discipline', () => {
  const f = fixture(); f.referee.handleFoul(f.foul('yellow'));
  assert.ok(f.referee.getPendingFoul());
  const before = f.referee.getState();
  assert.equal(f.referee.cancelPendingRestart(), true);
  assert.equal(f.referee.getPendingFoul(), null);
  assert.deepEqual(f.referee.getState().discipline, before.discipline);
  assert.deepEqual(f.referee.getState().queuedCards, before.queuedCards);
  f.advance(1200); assert.equal(f.restarts.length, 0);
  f.referee.handleAction('next_stoppage');
  assert.equal(f.events.filter(e => e.type === 'card_awarded' && e.sanction === 'yellow').length, 1);
  assert.equal(f.referee.cancelPendingRestart(), false);
});

test('a stale queued ball touch cannot recall a different advantage', () => {
  const f = fixture();
  const oldFoul = f.foul();
  f.referee.handleFoul(oldFoul);
  f.referee.handleAction('out');
  const newFoul = { ...f.foul(), id: 2 };
  f.referee.handleFoul(newFoul);
  assert.equal(f.referee.handleTouch(2, oldFoul), false);
  assert.equal(f.referee.getPendingFoul(), newFoul);
});

test('beneficiary committing a foul recalls the original free kick and both cards', () => {
  const f = fixture();
  const oldFoul = f.foul();
  f.referee.handleFoul(oldFoul);
  f.referee.handleFoul({ ...f.foul('yellow'), offenderId: 1, offenderName: 'A',
    offenderTeamId: 1, victimId: 2, victimTeamId: 2 });
  assert.equal(f.restarts[0], oldFoul);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
});

test('clear goal lanes allow penalty-area advantage; stationary blocked play does not', () => {
  const f = fixture();
  f.players[0].disc.pos = { x: 1050, y: 0 };
  f.ball.pos = { x: 1070, y: 0 };
  f.players[2].disc.pos = { x: 700, y: 500 };
  f.referee.handleFoul(f.foul('yellow'));
  assert.ok(f.referee.getPendingFoul());
  f.referee.handleAction('out');
  f.players[0].disc.speed.x = 0;
  f.ball.speed.x = 0;
  f.players[2].disc.pos = { x: 1075, y: 0 };
  f.referee.handleFoul(f.foul('warning'));
  assert.equal(f.referee.getPendingFoul(), null);
});

for (const secondYellow of [false, true]) for (const shot of [false, true]) {
  test(`${secondYellow ? 'second yellow' : 'direct red'} stops play with ${shot ? 'a shot in flight' : 'clear possession'}, without starting an advantage`, () => {
    const f = fixture();
    if (secondYellow) {
      f.ball.pos.y = 400;
      f.referee.handleFoul(f.foul('yellow'));
      f.restarts.length = 0; f.events.length = 0; f.announcements.length = 0;
    }
    f.players[0].disc.pos = { x: 600, y: 0 };
    f.players[0].disc.speed = { x: 1, y: 0 };
    f.players[1].disc.pos = { x: 500, y: 150 };
    f.players[2].disc.pos = { x: 400, y: 250 };
    f.ball.pos = { x: 620, y: 0 };
    f.ball.speed = { x: shot ? 12 : 1, y: 0 };
    const foul = { ...f.foul(secondYellow ? 'yellow' : 'red'), position: { x: 600, y: 0 } };
    f.referee.handleFoul(foul);
    assert.deepEqual(f.restarts, [foul]);
    assert.equal(f.referee.getPendingFoul(), null);
    assert.ok(!f.events.some(e => e.type === 'advantage_started'));
    assert.ok(!f.announcements.some(([text]) => text.includes('avantaja')));
    const red = f.events.find(e => e.type === 'card_awarded');
    assert.equal(red.sanction, 'red');
    assert.equal(red.secondYellow, secondYellow);
    assert.equal(f.referee.getState().queuedCards.length, 0);
  });
}

for (const beneficiaryFoul of [false, true]) {
  test(`red card interrupts an existing advantage immediately (${beneficiaryFoul ? 'beneficiary commits foul' : 'new foul awards a penalty'})`, () => {
    const f = fixture();
    const original = f.foul('yellow');
    f.referee.handleFoul(original);
    assert.ok(f.referee.getPendingFoul());
    const red = { ...f.foul('red', 3), id: 2, position: { x: 1100, y: 0 } };
    if (beneficiaryFoul) Object.assign(red,
      { offenderId: 1, offenderTeamId: 1, victimId: 2, victimTeamId: 2 });
    f.referee.handleFoul(red);
    assert.equal(f.referee.getPendingFoul(), null);
    assert.deepEqual(f.restarts, [beneficiaryFoul ? original : red]);
    assert.equal(f.events.filter(e => e.type === 'advantage_started').length, 1);
    assert.equal(f.events.find(e => e.type === 'advantage_recalled').reason, 'red_card_foul');
    assert.deepEqual(f.events.filter(e => e.type === 'card_awarded').map(e => e.sanction), ['yellow', 'red']);
  });
}

test('red immediately recalls advantage and kicks after timer even while paused', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.referee.handleFoul(f.foul('red', 3));
  assert.equal(f.restarts.length, 1);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
  assert.equal(f.room.getPlayer(3).headlessAvatar, '🟥');
  f.referee.handleGamePauseChange(true);
  f.expireCards();
  assert.deepEqual(f.kicks[0], [3, 'Kırmızı kart.', false]);
});

test('red-card exit is delegated before the ban decision and not duplicated by the avatar timer', () => {
  const order = [];
  const f = fixture({}, {
    onSendOff: (id, foul, seconds) => { order.push(['bench', id, foul.offenderTeamId, seconds]); return true; },
    onDecision: event => { if (event.type === 'card_awarded') order.push(['card', event.sanction]); },
  });
  f.referee.handleFoul(f.foul('red'));
  assert.deepEqual(order, [['bench', 2, 2, 2], ['card', 'red']]);
  f.expireCards();
  assert.equal(f.kicks.length, 0);
});

test('second deferred yellow stops play immediately, flushes all sanctions, and sends off the offender', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.advance(150);
  f.referee.handleFoul(f.foul('yellow'));
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.restarts.length, 1);
  const cards = f.events.filter(e => e.type === 'card_awarded');
  assert.deepEqual(cards.map(e => e.sanction), ['yellow', 'red']);
  assert.equal(cards[1].secondYellow, true);
});

test('goal defers cards until positions reset without losing discipline', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.referee.handleGoal(1);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 0);
  f.referee.handlePositionsReset();
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
  assert.equal(f.referee.getState().discipline.get('b').yellows, 1);
});

test('match end records deferred cards exactly once without avatar display', () => {
  for (const goal of [false, true]) {
    const f = fixture();
    f.referee.handleFoul(f.foul('yellow'));
    if (goal) f.referee.handleGoal(1);
    f.referee.handleMatchEnd();
    f.referee.handleMatchEnd();
    assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
    assert.equal(f.room.getPlayer(2).headlessAvatar, 'B');
    assert.equal(f.referee.getState().queuedCards.length, 0);
    assert.equal(f.referee.getPendingFoul(), null);
  }
});

test('opponent deflection preserves advantage until a deliberate kick', () => {
  const f = fixture();
  const foul = f.foul();
  f.referee.handleFoul(foul);
  assert.equal(f.referee.handleTouch(2), false);
  assert.equal(f.referee.handleKick(2), true);
  assert.equal(f.restarts[0], foul);
  assert.equal(f.referee.getPendingFoul(), null);
});

test('advantage waits for the whole ball to leave all four field edges', () => {
  for (const [axis, edge, sign] of [['x', -1600, -1], ['x', 1600, 1],
    ['y', -900, -1], ['y', 900, 1]]) {
    const f = fixture();
    f.referee.handleFoul(f.foul());
    f.ball.pos = { x: 0, y: 300 };
    f.ball.speed = { x: 0, y: 0 };
    f.ball.pos[axis] = edge + sign * 7;
    f.referee.beforePhysics();
    assert.equal(f.restarts.length, 0);
    f.ball.pos[axis] = edge + sign * 9;
    f.referee.beforePhysics();
    assert.equal(f.restarts.length, 1);
  }
});

test('auth retains warnings after leaving and returning with a new id', () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) {
    const event = f.foul();
    event.decision = f.referee.decideFoul({ victimId: 1, offenderId: 2 });
    // Ordinary foul: independently exercise repeat-offence accounting.
    event.decision.sanction = 'warning';
    f.referee.handleFoul(event);
    f.referee.handleAction('out');
  }
  f.referee.handlePlayerLeave(2);
  f.players[1].id = 9;
  f.referee.handlePlayerJoin(f.players[1]);
  f.players[0].disc.speed.x = 0;
  f.ball.speed.x = 0;
  assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 9 }).sanction, 'yellow');
});

test('a reused player id does not transfer a different auth red card or warning history', () => {
  const f = fixture();
  f.referee.handlePlayerJoin(f.players[1]);
  f.referee.handleFoul(f.foul('red'));
  f.referee.handlePlayerLeave(f.players[1]);
  const replacement = { ...f.players[1], auth: 'new-auth', name: 'New player' };
  f.players[1] = replacement;
  f.referee.handlePlayerJoin(replacement);
  assert.deepEqual(f.kicks, [], 'a new identity using the old numeric id must not be kicked');
  assert.equal(f.referee.getState().discipline.get('b').sentOff, true);
  assert.deepEqual(f.referee.getState().discipline.get('new-auth'),
    { warnings: 0, yellows: 0, sentOff: false });
  f.expireCards();
  assert.deepEqual(f.kicks, [], 'the departing player card timer cannot kick the replacement');
  f.ball.pos.y = 400;
  f.referee.handleFoul(f.foul('warning'));
  assert.equal(f.referee.getState().discipline.get('new-auth').warnings, 1);
  assert.equal(f.referee.getState().discipline.get('b').warnings, 0);
});

for (const id of [2, 9]) test(`a sent-off auth remains sent off when reconnecting with id ${id}`, () => {
  const f = fixture();
  f.referee.handlePlayerJoin(f.players[1]);
  f.referee.handleFoul(f.foul('red'));
  f.referee.handlePlayerLeave(f.players[1]);
  f.players[1] = { ...f.players[1], id };
  f.referee.handlePlayerJoin(f.players[1]);
  assert.equal(f.kicks.length, 1);
  assert.equal(f.kicks[0][0], id);
  assert.equal(f.referee.getState().discipline.get('b').sentOff, true);
});

test('fleeing ball loses advantage after short grace; pause freezes grace', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul());
  f.ball.pos.y = 400; f.ball.speed = { x: 0, y: 5 };
  f.referee.handleGamePauseChange(true);
  f.advance(100);
  assert.equal(f.restarts.length, 0);
  f.referee.handleGamePauseChange(false);
  f.advance(45);
  assert.equal(f.restarts.length, 1);
});

test('safe settled possession realizes advantage early but defers its card to a stoppage', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.advance(defaults.advantageSafeControlSeconds * defaults.ticksPerSecond - 1);
  assert.ok(f.referee.getState().pending);
  f.advance(1);
  assert.equal(f.referee.getState().pending, null);
  assert.equal(f.restarts.length, 0);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 0);
  assert.equal(f.referee.handleAction('corner'), false);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
  assert.equal(f.restarts.length, 0);
});

test('advantage announcement uses the requested sentence in the recipient language', () => {
  const f = fixture({}, { getLanguage: id => id === 1 ? 'tr' : 'en' });
  f.referee.handleFoul(f.foul('yellow'));
  assert.ok(f.referee.getPendingFoul());
  assert.equal(f.announcements.find(a => a[1] === 1)[0], '▶️ Faul avantaja bırakıldı.');
  assert.equal(f.announcements.find(a => a[1] === 2)[0], '▶️ Foul: advantage played.');
});

test('controlled forward progress fulfills advantage in under two seconds, with no recall later', () => {
  for (const direction of [1, -1]) {
    const f = fixture();
    if (direction < 0) for (const player of f.players) {
      player.team = 3 - player.team;
      player.disc.pos.x *= -1;
      player.disc.speed.x *= -1;
    }
    f.ball.pos.x *= direction;
    f.ball.speed.x *= direction;
    f.referee.handleFoul({ ...f.foul('yellow'), victimTeamId: direction > 0 ? 1 : 2,
      offenderTeamId: direction > 0 ? 2 : 1 });
    f.advance(25);
    f.players[0].disc.pos.x += direction * 80;
    f.ball.pos.x += direction * 80;
    f.advance(1);
    assert.equal(f.referee.getPendingFoul(), null);
    assert.equal(f.events.find(e => e.type === 'advantage_completed').reason, 'controlled_progress');
    assert.equal(f.referee.handleTouch(2), false);
    assert.equal(f.referee.handleAction('throw_in'), false);
    assert.equal(f.restarts.length, 0);
    assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
  }
});

test('a controlled forward pass can realize advantage without waiting for ten seconds', () => {
  const f = fixture();
  f.players.push({ id: 4, auth: 'd', team: 1,
    disc: { pos: { x: 50, y: 80 }, speed: { x: 1, y: 0 } } });
  f.referee.handleFoul(f.foul());
  f.advance(25);
  f.referee.handleKick(1);
  f.ball.pos = { x: 60, y: 80 };
  f.referee.handleTouch(4);
  f.advance(18);
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.events.find(e => e.type === 'advantage_completed').reason, 'completed_forward_pass');
});

test('a contested stationary ball does not become advantage merely because the clock expires', () => {
  const f = fixture();
  f.ball.speed = { x: 0, y: 0 };
  f.players[0].disc.speed = { x: 0, y: 0 };
  f.players[1].disc.pos = { x: 70, y: 0 };
  f.referee.handleFoul(f.foul());
  f.advance(6 * defaults.ticksPerSecond);
  assert.ok(f.referee.getPendingFoul(), 'observation continues beyond the old five-second cap');
  assert.equal(f.restarts.length, 0);
  f.advance((defaults.advantageSeconds - 6) * defaults.ticksPerSecond);
  assert.equal(f.restarts.length, 1);
  assert.equal(f.events.find(e => e.type === 'advantage_recalled').reason, 'no_realized_advantage');
});

test('safe-possession time must be continuous, not just time elapsed since the foul', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul());
  f.advance(200);
  f.ball.pos.y = 400;
  f.advance(20);
  f.ball.pos.y = 0;
  f.advance(20);
  assert.ok(f.referee.getPendingFoul());
  f.advance(20);
  f.ball.pos.y = 400;
  f.advance(20);
  f.ball.pos.y = 0;
  f.advance(140);
  assert.equal(f.restarts.length, 1, 'the observation cap must recall an unrealized advantage');
});

test('throw-in after three seconds of safe possession still recalls the foul', () => {
  const f = fixture();
  const foul = f.foul('yellow');
  f.referee.handleFoul(foul);
  f.advance(3 * defaults.ticksPerSecond);
  assert.ok(f.referee.getPendingFoul());
  assert.equal(f.referee.handleAction('throw_in'), true);
  assert.deepEqual(f.restarts, [foul]);
});

for (const side of [-1, 1]) test(`a ball escaping touchline ${side} cannot fulfill advantage as controlled progress`, () => {
  const f = fixture();
  f.ball.pos.y = side * 890;
  f.players[0].disc.pos.y = side * 880;
  for (const opponent of f.players.slice(1)) opponent.disc.pos.y = 0;
  const foul = f.foul('yellow');
  f.referee.handleFoul(foul);
  assert.ok(f.referee.getPendingFoul());
  f.advance(25);
  f.ball.pos.x += 80;
  f.players[0].disc.pos.x += 80;
  f.ball.speed.y = side * 3;
  f.players[0].disc.speed.y = side * 3;
  f.advance(1);
  assert.ok(f.referee.getPendingFoul(), 'a nearby receiver must not turn an escaping ball into used advantage');
  f.ball.pos.y = side * 910;
  f.referee.beforePhysics();
  assert.deepEqual(f.restarts, [foul]);
  assert.equal(f.events.filter(event => event.type === 'advantage_completed').length, 0);
});

test('a usable shot fulfills advantage but a desperate long shot does not', () => {
  for (const shotX of [1000, 100]) {
    const f = fixture();
    f.players[0].disc.pos.x = shotX;
    f.ball.pos.x = shotX + 10;
    f.players[2].disc.pos = { x: -500, y: 500 };
    f.referee.handleFoul(f.foul('yellow'));
    f.ball.speed.x = 8;
    f.referee.handleKick(1);
    assert.equal(Boolean(f.referee.getPendingFoul()), shotX === 100);
    assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 0);
  }
});

test('a shot in the post margin consumes advantage', () => {
  const f = fixture();
  f.players[0].disc.pos = { x: 1000, y: 0 };
  f.players[2].disc.pos = { x: -500, y: 500 };
  f.ball.pos = { x: 1010, y: 0 };
  f.referee.handleFoul(f.foul('yellow'));
  f.ball.speed = { x: 8, y: 2.2 };
  f.referee.handleKick(1);
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.referee.handleAction('goal_kick'), false);
  assert.equal(f.restarts.length, 0);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
});

test('goal after fulfilled advantage still shows all owed cards at positions reset', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.advance(defaults.advantageSafeControlSeconds * defaults.ticksPerSecond);
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.referee.handleGoal(1), true);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 0);
  f.referee.handlePositionsReset();
  f.referee.handlePositionsReset();
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 1);
});

test('a repeated foul refreshes evaluation and rejects old collision callbacks', () => {
  const f = fixture();
  const original = f.foul('yellow');
  f.referee.handleFoul(original);
  f.advance(100);
  const second = { ...f.foul('yellow', 3), id: 2 };
  f.referee.handleFoul(second);
  assert.equal(f.referee.getState().pending.expires, defaults.advantageSeconds * defaults.ticksPerSecond);
  assert.equal(f.referee.handleTouch(2, original), false);
  f.advance(50);
  assert.ok(f.referee.getPendingFoul());
  f.referee.handleAction('throw_in');
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
});

test('a later penalty foul supersedes the midfield restart and keeps all discipline', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.players[0].disc.pos = { x: 1100, y: 0 };
  f.ball.pos = { x: 1110, y: 0 };
  f.players[2].disc.pos = { x: 700, y: 500 };
  const second = { ...f.foul('yellow', 3), id: 2, position: { x: 1100, y: 0 } };
  f.referee.handleFoul(second);
  f.referee.handleAction('out');
  assert.equal(f.restarts[0], second);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
});

test('a new foul without a usable advantage recalls immediately, not after the old timeout', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.ball.pos.y = 400;
  f.referee.handleFoul(f.foul('yellow', 3));
  assert.equal(f.restarts.length, 1);
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
});

test('separate fulfilled advantages preserve both offenders until the next stoppage', () => {
  const f = fixture();
  f.referee.handleFoul(f.foul('yellow'));
  f.advance(defaults.advantageSafeControlSeconds * defaults.ticksPerSecond);
  f.referee.handleFoul(f.foul('yellow', 3));
  f.advance(defaults.advantageSafeControlSeconds * defaults.ticksPerSecond);
  assert.equal(f.restarts.length, 0);
  assert.equal(f.referee.getState().queuedCards.length, 2);
  f.referee.handleAction('goal_kick');
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
  f.referee.handleAction('goal_kick');
  assert.equal(f.events.filter(e => e.type === 'card_awarded').length, 2);
});

test('shot towards fouled team own goal recalls foul immediately', () => {
  const f = fixture();
  f.players[0].disc.pos.x = -850;
  f.ball.pos.x = -850; f.ball.speed.x = -7;
  f.referee.handleFoul(f.foul());
  assert.equal(f.restarts.length, 1);
  assert.equal(f.referee.getState().pending, null);
});

test('direct yellow and red decisions are mirrored and unrelated to impact severity', () => {
  for (const direction of [1, -1]) {
    const f = fixture();
    if (direction === -1) for (const p of f.players) {
      p.team = 3 - p.team; p.disc.pos.x *= -1; p.disc.speed.x *= -1;
    }
    f.ball.pos.x *= direction; f.ball.speed.x *= direction;
    assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 2, impactSpeed: 2 }).sanction, 'yellow');
    assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 2, impactSpeed: 20 }).sanction, 'yellow');
    f.players[0].disc.pos.x = 1100 * direction;
    f.ball.pos.x = 1120 * direction;
    assert.equal(f.referee.decideFoul({ victimId: 1, offenderId: 2 }).sanction, 'red');
  }
});

test('a foul against a defender inside their own penalty area is immediate', () => {
  const f = fixture();
  f.players[0].disc.pos.x = -1300;
  f.ball.pos.x = -1280;
  f.referee.handleFoul(f.foul());
  assert.equal(f.referee.getPendingFoul(), null);
  assert.equal(f.restarts.length, 1);
});

test('card overlay survives slide and arrow changes and reveals current underlying avatar', () => {
  const f = fixture();
  f.avatars.set(2, 'slide', '👟');
  f.referee.handleFoul(f.foul('yellow'));
  f.referee.handleAction('out');
  f.avatars.set(2, 'position', '➡️');
  f.avatars.clear(2, 'slide');
  assert.equal(f.room.getPlayer(2).headlessAvatar, '🟨');
  f.expireCards();
  assert.equal(f.room.getPlayer(2).headlessAvatar, '➡️');
  f.avatars.clear(2, 'position');
  assert.equal(f.room.getPlayer(2).headlessAvatar, 'B');
});

test('position samples continue during advantage and pauses do not count', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'defender', slotKey: 'dl', position: { x: -235, y: 70 } });
  f.referee.handleFoul(f.foul());
  f.advance(10);
  assert.equal(f.samples.length, 10);
  f.referee.handleGamePauseChange(true); f.advance(20);
  assert.equal(f.samples.length, 10);
  assert.ok(f.samples[0].currentScore >= 0 && f.samples[0].currentScore <= 100);
});

for (const [x, y, symbol] of [[200, 0, '➡️'], [200, 200, '↘️'], [0, 200, '⬇️'],
  [-200, 200, '↙️'], [-200, 0, '⬅️'], [-200, -200, '↖️'], [0, -200, '⬆️'], [200, -200, '↗️']]) {
  test(`position warning alternates warning and ${symbol} every half second until the player returns`, () => {
    const f = fixture({ positions: { teams: { 1: { gk: {
      minX: x - 10, maxX: x + 10, minY: y - 10, maxY: y + 10,
    } } } } });
    f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
    f.advance(1200);
    assert.equal(f.players[0].headlessAvatar, '⚠️');
    for (let phase = 0; phase < 10; phase++) {
      const expected = phase % 2 === 0 ? '⚠️' : symbol;
      assert.equal(f.players[0].headlessAvatar, expected);
      f.advance(29);
      assert.equal(f.players[0].headlessAvatar, expected, 'each frame lasts a full 30 ticks');
      f.advance(1);
    }
    assert.equal(f.players[0].headlessAvatar, '⚠️', 'the warning must not disappear after five seconds');
    f.players[0].disc.pos = { x, y };
    f.advance(1);
    assert.equal(f.players[0].headlessAvatar, 'A');
    assert.equal(f.referee.getState().warnings.get('a').returnTicks, null);
    assert.equal(f.announcements.filter(a => a[0].includes('Pozisyonuna')).length, 0);
    assert.equal(f.kicks.length, 0);
  });
}

test('position warning animation freezes during pauses and restarts and preserves card priority', () => {
  let restart = false;
  const f = fixture({}, { isRestartActive: () => restart });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(1200);
  assert.equal(f.players[0].headlessAvatar, '⚠️');
  f.advance(29);
  f.referee.handleGamePauseChange(true); f.advance(120);
  assert.equal(f.players[0].headlessAvatar, '⚠️');
  f.referee.handleGamePauseChange(false);
  restart = true; f.advance(120);
  assert.equal(f.players[0].headlessAvatar, '⚠️');
  restart = false;
  f.avatars.set(1, 'card', '🟨');
  f.advance(1);
  assert.equal(f.players[0].headlessAvatar, '🟨');
  f.avatars.clear(1, 'card');
  assert.equal(f.players[0].headlessAvatar, '⬅️');
  f.referee.resetAll();
  assert.equal(f.players[0].headlessAvatar, 'A');
});

test('leaving during the warning phase removes the position overlay', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(1200);
  assert.equal(f.players[0].headlessAvatar, '⚠️');
  f.referee.handlePlayerLeave(1);
  assert.equal(f.players[0].headlessAvatar, 'A');
});

test('ignoring the first warning expels exactly ten active seconds later, only once', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(1200);
  assert.equal(f.referee.getState().warnings.get('a').count, 1);
  f.advance(599);
  assert.equal(f.kicks.length, 0);
  assert.equal(f.players[0].headlessAvatar, '⬅️');
  f.advance(1);
  assert.equal(f.kicks.length, 1);
  assert.equal(f.players[0].headlessAvatar, 'A');
  assert.equal(f.events.filter(e => e.type === 'position_expelled').length, 1);
  assert.equal(f.referee.getState().warnings.get('a').count, 1);
  f.advance(1800);
  assert.equal(f.kicks.length, 1);
});

test('position-exempt test bots keep receiving warnings but are never expelled for positional violations', () => {
  const f = fixture({ positions: { outsideSeconds: 0.1, returnSeconds: 0.1 } },
    { isPositionExempt: id => id === 1 });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(6);
  const record = f.referee.getState().warnings.get('a');
  assert.equal(record.count, 1);
  assert.equal(f.players[0].headlessAvatar, '⚠️');

  f.advance(1200); // Past the configured return window and many more violation periods.
  assert.equal(f.kicks.length, 0);
  assert.equal(f.events.some(event => event.type === 'position_expelled'), false);

  for (let count = 1; count < 5; count++) {
    f.players[0].disc.pos.x = -1250;
    f.advance(1);
    assert.equal(f.players[0].headlessAvatar, 'A');
    f.players[0].disc.pos.x = 1300;
    f.advance(6);
    assert.equal(record.count, count + 1);
  }
  assert.equal(f.kicks.length, 0);
  assert.equal(f.events.some(event => event.type === 'position_expelled'), false);
  assert.equal(f.players[0].headlessAvatar, '⚠️');
});

test('each warning gets a fresh return deadline; compliance clears the icon but even a fifth warning gets a full return deadline', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(1200);
  const record = f.referee.getState().warnings.get('a');
  for (const count of [1, 2, 3, 4]) {
    assert.equal(record.count, count);
    assert.equal(record.returnTicks, 0);
    f.advance(599);
    assert.equal(f.kicks.length, 0);
    f.players[0].disc.pos.x = -1250;
    f.advance(1); // Returning at the deadline cancels it instead of expelling.
    assert.equal(record.returnTicks, null);
    assert.equal(f.players[0].headlessAvatar, 'A');
    f.advance(600);
    assert.equal(f.kicks.length, 0);
    f.players[0].disc.pos.x = 1300;
    for (let tick = 0; tick < 1200 && record.count === count; tick++) f.advance(1);
  }
  assert.equal(record.count, 5);
  assert.equal(f.kicks.length, 0);
  f.advance(600);
  assert.equal(f.kicks.length, 1);
  assert.equal(f.players[0].headlessAvatar, 'A');
});

test('reconnecting cannot reset an active ten-second positional deadline', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(1200 + 599);
  f.referee.handlePlayerLeave(1);
  f.players[0].id = 11;
  f.referee.handlePlayerJoin(f.players[0]);
  f.advance(1);
  assert.equal(f.kicks.length, 1);
  assert.equal(f.kicks[0][0], 11);
});

test('one continuous violation counts once and expels after the return deadline, only during live play', () => {
  const f = fixture({ positions: { outsideSeconds: 0.1 } });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.room.gameState.state = 0;
  f.advance(18);
  assert.equal(f.samples.length, 0);
  assert.equal(f.kicks.length, 0);
  f.room.gameState.state = 1;
  f.advance(18);
  assert.equal(f.announcements.filter(a => a[0].includes('Pozisyonuna')).length, 0);
  assert.equal(f.kicks.length, 0);
  f.advance(600);
  assert.equal(f.events.filter(event => event.type === 'position_expelled').length, 1);
  assert.equal(f.events.find(event => event.type === 'position_expelled').playerId, 1);
  assert.equal(f.kicks.length, 1);
  assert.equal(f.kicks[0][2], false);
  assert.equal(f.samples.at(-1).averageScore, 0);
});

test('short separate departures do not combine into a counted warning', () => {
  const f = fixture({ ticksPerSecond: 1 });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(15);
  f.players[0].disc.pos.x = -1250;
  f.advance(10);
  f.players[0].disc.pos.x = 1300;
  f.advance(5);
  assert.equal(f.announcements.filter(a => a[0].includes('Pozisyonuna')).length, 0);
  assert.equal(f.kicks.length, 0);
  assert.ok(f.samples.at(-1).averageScore > 0);
});

test('outside periods older than a minute expire without erasing position average', () => {
  const f = fixture({ ticksPerSecond: 1 });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  f.advance(15);
  f.players[0].disc.pos.x = -1250;
  f.advance(61);
  f.players[0].disc.pos.x = 1300;
  f.advance(5);
  assert.equal(f.announcements.filter(a => a[0].includes('Pozisyonuna')).length, 0);
  assert.equal(f.samples.at(-1).sampledTicks, 81);
});

test('auth positioning average survives reconnect and rebinds the selected slot', () => {
  const f = fixture();
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.advance(10);
  f.referee.handlePlayerLeave(1);
  f.players[0].id = 11;
  f.referee.handlePlayerJoin(f.players[0]);
  f.advance(5);
  assert.equal(f.samples.at(-1).playerId, 11);
  assert.equal(f.samples.at(-1).sampledTicks, 15);
});

test('position score is smooth, responds to ball, and mirrors both teams', () => {
  const f = fixture();
  const assignment = { playerId: 1, teamId: 1, role: 'defender', position: { x: -235, y: 70 } };
  f.players[0].disc.pos = { x: -600, y: -250 };
  const state = captureRefereeSnapshot(f.room);
  const a = assessPosition(assignment, state, defaults);
  state.ball.pos.x += 300;
  assert.notEqual(assessPosition(assignment, state, defaults).target.x, a.target.x);
  for (const p of state.players) { p.teamId = 3 - p.teamId; p.pos.x *= -1; }
  state.ball.pos.x *= -1;
  const mirrored = assessPosition({ ...assignment, teamId: 2, position: { x: 115, y: 70 } }, state, defaults);
  state.ball.pos.x *= -1;
  for (const p of state.players) { p.teamId = 3 - p.teamId; p.pos.x *= -1; }
  const original = assessPosition(assignment, state, defaults);
  assert.ok(Math.abs(mirrored.score - original.score) < 1e-9);
});

test('production grace warns privately three times, freezes during pause, and expels after 22 live seconds', () => {
  assert.equal(defaults.positions.outsideSeconds, 12);
  assert.equal(defaults.positions.returnSeconds, 10);
  const f = fixture({ positions: { ...defaults.positions } });
  f.assignments.push({ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' });
  f.players[0].disc.pos.x = 1300;
  const warnings = () => f.announcements.filter(([text]) => text === '@A, mevkine uymazsa atılacaksın!');
  f.advance(719); assert.equal(warnings().length, 0);
  f.advance(1); assert.equal(warnings().length, 1);
  f.referee.handleGamePauseChange(true); f.advance(1800);
  assert.equal(warnings().length, 1); assert.equal(f.kicks.length, 0);
  f.referee.handleGamePauseChange(false);
  f.advance(200); assert.equal(warnings().length, 2);
  f.advance(200); assert.equal(warnings().length, 3);
  assert.ok(warnings().every(([, id]) => id === 1));
  f.advance(199); assert.equal(f.kicks.length, 0);
  f.advance(1); assert.equal(f.kicks.length, 1); assert.equal(warnings().length, 3);
});

for (const teamId of [1, 2]) test(`team ${teamId}: positional grace accepts the soft boundary but not the opposite end`, () => {
  const d = teamId === 1 ? 1 : -1;
  const assignment = { playerId: 1, teamId, role: 'midfielder', slotKey: 'cm' };
  const state = { ball: { pos: { x: 0, y: 0 } }, assignments: [assignment],
    players: [{ id: 1, teamId, pos: { x: 840 * d, y: 0 } }] };
  const strict = { ...defaults, positions: { ...defaults.positions, areaPadding: 0 } };
  assert.ok(assessPosition(assignment, state, strict).score < defaults.positions.warningScore);
  assert.ok(assessPosition(assignment, state, defaults).score >= defaults.positions.warningScore);
  state.players[0].pos.x = 1350 * d;
  assert.ok(assessPosition(assignment, state, defaults).score < defaults.positions.warningScore);
});

for (const teamId of [1, 2]) test(`team ${teamId}: keeper can stay in the goal area or behind an advanced team`, () => {
  const d = teamId === 1 ? 1 : -1;
  const assignment = { playerId: 1, teamId, role: 'goalkeeper', slotKey: 'gk' };
  const state = { ball: { pos: { x: 1000 * d, y: 450 } }, assignments: [assignment,
    { playerId: 2, teamId, role: 'defender' }, { playerId: 3, teamId, role: 'forward' }],
    players: [{ id: 1, teamId, pos: { x: 0, y: 100 } },
      { id: 2, teamId, pos: { x: 500 * d, y: -300 } },
      { id: 3, teamId, pos: { x: 1100 * d, y: 300 } }] };
  assert.ok(assessPosition(assignment, state, defaults).score >= 90);
  state.players[0].pos = { x: -1250 * d, y: 400 };
  assert.ok(assessPosition(assignment, state, defaults).score >= 90);
  state.players[0].pos = { x: 1200 * d, y: 0 };
  assert.ok(assessPosition(assignment, state, defaults).score < defaults.positions.warningScore);
});

test('opposing body control needs nine consecutive live frames', () => {
  const f = fixture();
  const foul = f.foul();
  f.referee.handleFoul(foul);
  f.players[1].disc.pos = { ...f.ball.pos };
  f.referee.handleTouch(2);
  f.advance(8);
  assert.equal(f.restarts.length, 0);
  f.advance(1);
  assert.deepEqual(f.restarts, [foul]);
});

test('a repeated slide cannot create a second card or change the better restart', () => {
  const f = fixture();
  const foul = { ...f.foul('yellow'), source: 'slide', slideId: 22, position: { x: 780, y: 0 } };
  f.referee.handleFoul(foul);
  f.referee.handleFoul({ ...foul });
  assert.equal(f.restarts.length, 0);
  f.referee.handleFoul({ ...f.foul('yellow'), source: 'slide', slideId: 23, id: 2 });
  assert.deepEqual(f.restarts, [foul]);
});

for (const team of [1,2]) test('curved shot forecast, known and unknown spin, team ' + team, () => {
  const { forecast } = require('../../src/football/rules/referee-geometry');
  const direction = team === 1 ? 1 : -1;
  const ball = { pos: { x: 1400*direction, y: 200 }, speed: { x: 10*direction, y: 0 },
    radius: 8, damping: 1, gravity: { x: 0, y: -0.5 }, spinTicks: 20 };
  const copy = structuredClone(ball);
  const state = { ball, players: [] };
  assert.equal(forecast(state, defaults).flight, team);
  assert.deepEqual(ball, copy);
  state.players.push({ teamId: 3-team, pos: { x: 1500*direction, y: 177 }, radius: 15 });
  assert.equal(forecast(state, defaults).flight, undefined);
  state.players.length = 0;
  delete ball.spinTicks;
  assert.equal(forecast(state, defaults).flight, undefined);
  ball.pos.y = 100;
  ball.spinTicks = 20;
  ball.gravity.y = 0.5;
  assert.equal(forecast(state, defaults).near, undefined);
});

for (const team of [1, 2]) test('penalty protection ends at 90 live frames, team ' + team, () => {
  const f = fixture();
  const sign = team === 1 ? 1 : -1;
  f.players[0].team = team;
  f.players[1].team = f.players[2].team = 3-team;
  f.ball.pos = { x: 1300*sign, y: 0 };
  f.ball.speed.x = 10*sign;
  const foul = { ...f.foul(), victimTeamId: team, offenderTeamId: 3-team, position: { ...f.ball.pos } };
  f.referee.handleFoul(foul);
  f.advance(89);
  assert.ok(f.referee.getPendingFoul());
  f.referee.handleGamePauseChange(true);
  f.advance(60);
  f.referee.handleGamePauseChange(false);
  assert.equal(f.restarts.length, 0);
  f.advance(1);
  assert.deepEqual(f.restarts, [foul]);
});

test('advantage diagnostics keep only the most recent 128 decisions without account data', () => {
  const f = fixture({ diagnostics: true });
  f.ball.pos.y = 800;
  for (let id=1; id<=130; id++) f.referee.handleFoul({ ...f.foul('none'), id });
  const entries = f.referee.getDecisions();
  assert.equal(entries.length, 128);
  assert.equal(entries[0].event, 3);
  assert.equal(entries.at(-1).event, 130);
  assert.doesNotMatch(JSON.stringify(entries), /auth|token|password|connection/i);
});
