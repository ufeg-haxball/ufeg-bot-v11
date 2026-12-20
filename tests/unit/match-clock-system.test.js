const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatchClockSystem } = require('../../src/football/match/match-clock.system');

function fixture({ hasAdvantage, getLanguage = () => 'tr', config = {}, onAddedTime = () => {} } = {}) {
  const messages = [], finished = [];
  const announcements = [];
  let restart = false, restartTeam = null, restartType = 'free_kick', phase = 'match';
  const ball = { pos: { x: 1000, y: 0 } };
  const room = { gameState: { state: 1, timeElapsed: 0, pauseGameTickCounter: 0 },
    players: [1, 2].map(id => ({ id, team: { id }, disc: {
      pos: id === 1 ? { x: 1000, y: 0 } : { x: -1000, y: 300 } } })),
    getBall: () => ball, getPlayer(id) { return this.players.find(p => p.id === id); },
    sendAnnouncement: (...args) => { messages.push(args[0]); announcements.push(args); } };
  const system = createMatchClockSystem({ getRoom: () => room, getCurrentMapType: () => phase,
    isRestartActive: () => restart, getRestartTeam: () => restartTeam,
    getRestartType: () => restartType,
    hasAdvantage, getLanguage, onAddedTime, config: { ticksPerSecond: 1, controlSeconds: 2, ...config },
    onFinished: event => finished.push(event) });
  system.handleGameStart();
  return { room, ball, system, messages, announcements, finished,
    restart(value, teamId = null, kind = 'free_kick') { restart = value; restartTeam = teamId; restartType = kind; },
    phase(value) { phase = value; },
    tick(time) { room.gameState.timeElapsed = time; system.handleGameTick(); } };
}

test('last attack uses the reference hourglass, white regular text and each recipient language once', () => {
  const f = fixture({ getLanguage: id => id === 1 ? 'tr' : 'en' });
  f.system.handleTouch(1); f.system.state.realTicks = 899;
  f.tick(910); f.tick(911);
  assert.deepEqual(f.announcements, [
    ['⏱ SON ATAK', 1, 0xffffff, 'normal', 1],
    ['⏱ LAST ATTACK', 2, 0xffffff, 'normal', 1],
  ]);
});

test('real time starts with native game time and excludes restarts, pauses and celebrations', () => {
  const f = fixture();
  f.tick(0);
  assert.equal(f.system.state.realTicks, 0);
  f.tick(1);
  assert.equal(f.system.state.realTicks, 1);
  f.restart(true, 1); f.tick(2);
  f.restart(false); f.system.handleGamePauseChange(true); f.tick(3);
  f.system.handleGamePauseChange(false); f.room.gameState.pauseGameTickCounter = 120; f.tick(4);
  f.room.gameState.pauseGameTickCounter = 0; f.room.gameState.state = 2; f.tick(5);
  assert.equal(f.system.state.realTicks, 1);
  f.room.gameState.state = 1; f.tick(6);
  assert.equal(f.system.state.realTicks, 2);
});

for (const [remaining, added] of [[10, 0], [29, 0], [30, 1], [31, 1], [70, 1], [89, 1], [90, 2], [121, 2]]) test(`15:00 with ${remaining} live seconds left announces 15+${added}`, () => {
  const f = fixture(); f.restart(true, 1);
  f.system.state.realTicks = 900 - remaining;
  f.tick(899.99); assert.equal(f.messages.length, 0);
  f.tick(900); assert.equal(f.system.state.addedMinutes, added);
  assert.ok(f.messages.every(message => message.includes(`15+${added}`)));
  assert.equal(f.system.state.nextAnnouncement, 960);
  f.tick(900); f.tick(901); assert.equal(f.messages.length, 2);
  assert.equal(f.system.state.realTicks, 900 - remaining);
});

test('a large initial estimate does not skip minute-by-minute reevaluation or accumulate the old estimate', () => {
  const f = fixture(); f.restart(true, 1); f.system.state.realTicks = 779;
  f.tick(900);
  assert.equal(f.system.state.addedMinutes, 2);
  assert.equal(f.system.state.nextAnnouncement, 960);
  f.system.state.realTicks = 830;
  f.tick(960);
  assert.equal(f.system.state.addedMinutes, 2, 'one elapsed minute + seventy seconds rounded to one');
  assert.equal(f.system.state.nextAnnouncement, 1020);
  assert.equal(f.messages.length, 4);
  f.tick(960); assert.equal(f.messages.length, 4);
  f.tick(1020);
  assert.equal(f.system.state.addedMinutes, 3);
  assert.equal(f.messages.length, 6);
});

for (const remaining of [10, 29, 30, 31, 70]) test(`16:00 with ${remaining} seconds left ${remaining > 30 ? 'updates' : 'silences'} the estimate`, () => {
  const f = fixture(); f.restart(true, 1); f.system.state.realTicks = 830;
  f.tick(900); assert.equal(f.system.state.addedMinutes, 1);
  f.system.state.realTicks = 900 - remaining;
  f.tick(960);
  assert.equal(f.messages.length, remaining > 30 ? 4 : 2);
  assert.equal(f.system.state.addedMinutes, remaining > 30 ? 2 : 1);
  assert.equal(f.system.state.nextAnnouncement, 1020);
  f.tick(980); assert.equal(f.messages.length, remaining > 30 ? 4 : 2);
});

test('a delayed tick reevaluates only the current minute and a fresh game clears announcement state', () => {
  const f = fixture(); f.restart(true, 1); f.system.state.realTicks = 830;
  f.tick(900); f.tick(1085);
  assert.equal(f.system.state.addedMinutes, 4);
  assert.equal(f.system.state.nextAnnouncement, 1140);
  assert.equal(f.messages.length, 4, 'missed boundaries are not replayed as chat spam');
  f.system.handleGameStop(); f.system.handleGameStart();
  f.system.state.realTicks = 890;
  f.tick(900);
  assert.equal(f.system.state.addedMinutes, 0);
  assert.equal(f.messages.length, 6);
});

test('seventy seconds remaining announces 15+1 but does not end after only sixty live seconds', () => {
  const f = fixture({ getLanguage: id => id === 1 ? 'tr' : 'en' });
  f.restart(true, 1); f.system.state.realTicks = 830;
  f.tick(901);
  assert.equal(f.system.state.addedMinutes, 1);
  assert.equal(f.announcements.length, 2);
  assert.ok(f.messages.every(message => message.includes('15+1')));
  f.restart(false);
  for (let i = 1; i <= 60; i++) f.tick(901 + i);
  assert.equal(f.system.state.realTicks, 890);
  assert.equal(f.finished.length, 0);
  for (let i = 61; i < 70; i++) f.tick(901 + i);
  assert.equal(f.finished.length, 0);
  f.tick(491);
  assert.equal(f.system.state.realTicks, 900);
  assert.equal(f.finished[0].reason, 'time');
});

test('last attack survives deflections and attacking restarts and waits for substitution selection', async () => {
  const f = fixture(); f.system.handleTouch(1); f.system.state.realTicks = 899;
  f.tick(910);
  assert.equal(f.system.state.lastAttackTeam, 1);
  assert.match(f.messages[0], /son atak/i);
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos };
  f.system.handleTouch(2);
  f.room.getPlayer(2).disc.pos.x = -1000;
  f.tick(911);
  assert.equal(f.finished.length, 0);
  f.restart(true, 1); f.system.handleStoppage(1); f.tick(432);
  assert.equal(f.finished.length, 0);
  f.system.handleGamePauseChange(true); f.system.handleStoppage(2); f.tick(433);
  await Promise.resolve();
  assert.equal(f.finished.length, 0);
  f.system.handleGamePauseChange(false);
  await Promise.resolve(); // Native paused rooms emit no game ticks.
  assert.equal(f.finished.length, 1);
  assert.equal(f.finished[0].reason, 'defending_restart');
  f.tick(434); assert.equal(f.finished.length, 1);
});

test('pending whistle runs after the restart callback without needing another physics tick', async () => {
  const f = fixture(); f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.system.handleStoppage(2);
  assert.equal(f.finished.length, 0);
  await Promise.resolve();
  assert.equal(f.finished[0].reason, 'defending_restart');
});

test('queued whistle cannot finish a subsequently restarted match', async () => {
  const f = fixture(); f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.system.handleGoal(); f.system.handleGameStop(); f.system.handleGameStart();
  await Promise.resolve();
  assert.equal(f.finished.length, 0);
});

test('controlled defending possession alone does not end the last attack', () => {
  const f = fixture(); f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos };
  f.system.handleTouch(2); f.tick(422); assert.equal(f.finished.length, 0);
  f.tick(903); f.tick(424); assert.equal(f.finished.length, 0);
  f.ball.pos.x = 700; f.tick(425);
  assert.equal(f.finished[0].reason, 'attack_ended');
});

test('a goal ends the last attack on the following tick, allowing the goal statistics to be recorded first', () => {
  const f = fixture(); f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.system.handleGoal(); assert.equal(f.finished.length, 0);
  f.room.gameState.state = 2; f.tick(422);
  assert.equal(f.finished[0].reason, 'last_attack_goal');
});

test('without an attack the whistle is immediate and shootout maps never start this clock', () => {
  const f = fixture(); f.system.state.realTicks = 899; f.tick(901);
  assert.equal(f.finished[0].reason, 'time');
  f.phase('shootout'); f.system.handleGameStart(); f.tick(999);
  assert.equal(f.system.state.running, false);
  assert.equal(f.finished.length, 1);
});

for (const attackingTeam of [1, 2]) test(`team ${attackingTeam}: a defender's touch at full time does not erase the ongoing shot`, () => {
  const f = fixture(), direction = attackingTeam === 1 ? 1 : -1;
  f.ball.pos = { x: direction * 1200, y: 0 };
  f.ball.speed = { x: direction * 8, y: 0 };
  f.system.state.realTicks = 899;
  for (const id of [attackingTeam, 3 - attackingTeam]) {
    f.room.getPlayer(id).disc.pos = { ...f.ball.pos };
    f.system.handleTouch(id);
  }
  f.tick(901);
  assert.equal(f.system.state.lastAttackTeam, attackingTeam);
  assert.equal(f.finished.length, 0);
  f.tick(422); f.tick(903);
  assert.equal(f.finished.length, 0, 'a keeper beside a goalbound ball has not necessarily controlled it');
});

test('a defender who already controlled the ball before full time does not grant the opponent another attack', () => {
  const f = fixture();
  f.system.state.realTicks = 897; f.system.handleTouch(1);
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos };
  f.system.handleTouch(2);
  f.tick(898); f.tick(899); f.tick(900);
  assert.equal(f.system.state.lastAttackTeam, null);
  assert.equal(f.finished[0].reason, 'time');
});

test('a stale attacking touch cannot restart an attack at the deadline', () => {
  const f = fixture();
  f.system.state.realTicks = 890; f.system.handleTouch(1);
  f.system.state.realTicks = 899;
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos }; f.system.handleTouch(2);
  f.tick(900);
  assert.equal(f.finished[0].reason, 'time');
});

for (const id of [1, 2]) test(`team ${id}: a goalbound long shot is allowed to finish even from behind midfield`, () => {
  const f = fixture({ config: { ticksPerSecond: 60 } }), direction = id === 1 ? 1 : -1;
  f.ball.pos = { x: -100 * direction, y: 0 };
  f.ball.speed = { x: 16 * direction, y: 0 };
  f.room.getPlayer(id).disc.pos = { ...f.ball.pos };
  f.system.state.realTicks = 900 * 60 - 1; f.system.handleTouch(id); f.tick(901);
  for (let i = 0; i < 60; i++) f.tick(422);
  assert.equal(f.system.state.lastAttackTeam, id);
  assert.equal(f.finished.length, 0);
});

test('a passing ball near a defender is not controlled possession', () => {
  const f = fixture();
  f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.ball.pos.y = 400;
  f.ball.speed = { x: -8, y: 0 };
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos }; f.system.handleTouch(2);
  f.tick(422); f.tick(903); f.tick(424);
  assert.equal(f.system.state.controlTicks, 0);
  assert.equal(f.finished.length, 0);
  f.ball.speed.x = 0;
  f.tick(425); f.tick(426);
  assert.equal(f.finished.length, 0);
});

test('midfield deflections get a short recovery window but a sustained retreat ends the attack', () => {
  const f = fixture({ config: { ticksPerSecond: 60 } });
  f.system.state.realTicks = 900 * 60 - 1; f.system.handleTouch(1); f.tick(901);
  f.ball.pos.x = -100;
  for (let i = 0; i < 20; i++) f.tick(422);
  assert.equal(f.finished.length, 0);
  f.ball.pos.x = 820; f.tick(903);
  assert.equal(f.system.state.retreatTicks, 0);
  f.ball.pos.x = -100;
  for (let i = 0; i < 44; i++) f.tick(424);
  assert.equal(f.finished.length, 0);
  f.tick(425);
  assert.equal(f.finished[0].reason, 'attack_ended');
});

test('last attack remains alive through pauses, restarts and a long-running shot without a hard timeout', () => {
  const f = fixture();
  f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
  f.system.handleGamePauseChange(true);
  for (let i = 0; i < 20; i++) f.tick(422);
  f.system.handleGamePauseChange(false);
  f.restart(true, 1);
  for (let i = 0; i < 20; i++) f.tick(903);
  assert.equal(f.finished.length, 0);
  f.restart(false);
  f.ball.pos = { x: 1599, y: 0 }; f.ball.speed = { x: 1, y: 0 };
  for (let i = 0; i < 120; i++) f.tick(424 + i);
  assert.equal(f.finished.length, 0, 'the ongoing shot has no arbitrary finishing deadline');
});

for (const attacker of [1, 2]) test(`team ${attacker}: repeated attacking corners continue beyond 45 seconds until a defensive restart`, async () => {
  const f = fixture(), direction = attacker === 1 ? 1 : -1;
  f.ball.pos.x = 1000 * direction;
  f.room.getPlayer(attacker).disc.pos = { ...f.ball.pos };
  f.system.state.realTicks = 899; f.system.handleTouch(attacker); f.tick(901);
  for (let corner = 0; corner < 6; corner++) {
    for (let i = 0; i < 20; i++) f.tick(422 + corner * 20 + i);
    f.restart(true, attacker); f.system.handleStoppage(attacker);
    f.tick(1080 + corner); await Promise.resolve();
    assert.equal(f.finished.length, 0, 'another attacking corner cannot end the last attack');
    f.restart(false);
  }
  assert.equal(f.system.state.lastAttackTeam, attacker);
  assert.equal(f.announcements.length, 2, 'last attack is announced only once per recipient');
  f.restart(true, 3 - attacker); f.system.handleStoppage(3 - attacker);
  await Promise.resolve();
  assert.equal(f.finished.length, 1);
  assert.equal(f.finished[0].reason, 'defending_restart');
});

test('a restart deep in its own half does not create a new last attack', () => {
  const f = fixture();
  f.system.state.realTicks = 900;
  f.restart(true, 2); f.tick(901);
  assert.equal(f.system.state.lastAttackTeam, null);
  assert.equal(f.finished[0].reason, 'time');
});

for (const attacker of [1, 2]) test(`team ${attacker}: retreat to the defending half midpoint ends the attack, with jitter grace`, () => {
  const f = fixture({ config: { ticksPerSecond: 60 } });
  const direction = attacker === 1 ? 1 : -1;
  f.ball.pos.x = 1000 * direction;
  f.room.getPlayer(attacker).disc.pos = { ...f.ball.pos };
  f.system.state.realTicks = 900 * 60 - 1; f.system.handleTouch(attacker); f.tick(901);
  f.ball.pos.x = 800 * direction;
  for (let i = 0; i < 44; i++) f.tick(422);
  assert.equal(f.finished.length, 0);
  f.ball.pos.x = 820 * direction; f.tick(903);
  assert.equal(f.system.state.retreatTicks, 0);
  f.ball.pos.x = 790 * direction;
  for (let i = 0; i < 45; i++) f.tick(424);
  assert.equal(f.finished[0].reason, 'attack_ended');
});

for (const kind of ['throw_in', 'corner', 'free_kick', 'penalty', 'goal_kick', 'offside']) {
  test(`last attack ${kind} uses the explicit continuation rule`, async () => {
    const f = fixture(); f.system.state.realTicks = 899; f.system.handleTouch(1); f.tick(901);
    f.restart(true, 1, kind); f.system.handleStoppage(1, kind);
    await Promise.resolve();
    assert.equal(f.finished.length, ['corner', 'free_kick', 'penalty'].includes(kind) ? 0 : 1);
  });
}

test('an attacking throw-in at the exact deadline cannot create a new last attack', () => {
  const f = fixture(); f.system.state.realTicks = 900;
  f.restart(true, 1, 'throw_in'); f.tick(901);
  assert.equal(f.finished[0].reason, 'time');
  assert.equal(f.system.state.lastAttackTeam, null);
});

test('added-time diagnostics report measured dead time rather than a fixed two-minute estimate', () => {
  const reports = [], f = fixture({ onAddedTime: report => reports.push(report) });
  for (let i = 1; i <= 880; i++) f.tick(i);
  f.restart(true, 1, 'corner');
  for (let i = 881; i <= 900; i++) f.tick(i);
  assert.equal(reports[0].activeSeconds, 880);
  assert.equal(reports[0].remainingSeconds, 20);
  assert.equal(reports[0].addedMinutes, 0);
  assert.equal(reports[0].stoppedSeconds.corner, 20);
});

test('an advantage at the deadline protects a recalled free kick only until release', () => {
  let watching = true;
  const f = fixture({ hasAdvantage: () => watching });
  f.system.state.realTicks = 899;
  f.tick(900);
  assert.equal(f.finished.length, 0);
  watching = false;
  f.restart(true, 2);
  f.tick(901);
  assert.equal(f.finished.length, 0);
  f.restart(false);
  f.tick(902);
  assert.equal(f.finished.length, 1);
  assert.equal(f.finished[0].reason, 'time');
});
