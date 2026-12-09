const assert = require('node:assert/strict');
const test = require('node:test');
const shootoutDefaults = require('../../config/rules/shootout.config');

const {
  buildShootoutOrder,
  createShootoutSystem,
  getShootoutWinner,
} = require('../../src/football/rules/shootout.system');

test('shootout preserves team-list order except for moving the goalkeeper to the end', () => {
  const players = [
    { playerId: 1, role: 'goalkeeper' },
    { playerId: 2, role: 'defender' },
    { playerId: 3, role: 'midfielder' },
    { playerId: 4, role: 'forward' },
    { playerId: 5, role: 'midfielder' },
    { playerId: 6, role: 'defender' },
  ];
  const order = buildShootoutOrder(players);
  assert.deepEqual(order.map(p => p.playerId), [2, 3, 4, 5, 6, 1]);
  assert.deepEqual(players.map(p => p.playerId), [1, 2, 3, 4, 5, 6]);
  order[0].role = 'changed';
  assert.equal(players[1].role, 'defender', 'the frozen order owns its entries');
});

test('shootout sorts by regulation rating, keeps ties stable and places unrated outfielders before all keepers', () => {
  const players = [
    { playerId: 1, role: 'goalkeeper', rating: 10 },
    { playerId: 2, role: 'defender', rating: 4 },
    { playerId: 3, role: 'midfielder', rating: 9 },
    { playerId: 4, role: 'forward', rating: 7 },
    { playerId: 5, role: 'midfielder', rating: 9 },
    { playerId: 6, role: 'defender', rating: null },
    { playerId: 7, role: 'forward', rating: NaN },
    { playerId: 8, role: 'goalkeeper', rating: 8 },
  ];
  const order = buildShootoutOrder(players);
  assert.deepEqual(order.map(p => p.playerId), [3, 5, 4, 2, 6, 7, 1, 8]);
  assert.deepEqual(players.map(p => p.playerId), [1, 2, 3, 4, 5, 6, 7, 8]);
  players[2].rating = 1;
  assert.equal(order[0].rating, 9, 'freeze the rating with the roster');
});

test('winner is decided in the first five only when unreachable, then after equal sudden-death attempts', () => {
  assert.equal(getShootoutWinner({ red: 2, blue: 0 }, { red: 3, blue: 3 }), null);
  assert.equal(getShootoutWinner({ red: 4, blue: 1 }, { red: 4, blue: 4 }), 1);
  assert.equal(getShootoutWinner({ red: 5, blue: 4 }, { red: 6, blue: 5 }), null);
  assert.equal(getShootoutWinner({ red: 5, blue: 4 }, { red: 6, blue: 6 }), 1);
});

function fixture(config = {}, { decorated = false, getSession = () => null } = {}) {
  const timers = [];
  const results = [];
  const finished = [];
  const players = [
    { id: 1, name: 'RF', team: { id: 1 }, disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
    { id: 2, name: 'RGK', team: { id: 1 }, disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
    { id: 3, name: 'BF', team: { id: 2 }, disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
    { id: 4, name: 'BGK', team: { id: 2 }, disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
    { id: 5, name: 'BD', team: { id: 2 }, disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } },
  ];
  const room = {
    players,
    stadium: null,
    gameState: { state: 1, pauseGameTickCounter: 0, physicsState: { discs: [] } },
    getPlayer(id) { return this.players.find(p => p.id === id) ?? null; },
    getDisc(id) { return this.gameState.physicsState.discs[id] ?? null; },
    setCurrentStadium(stadium) {
      this.stadium = stadium;
      this.gameState.physicsState.discs = stadium.discs.map(d => ({ ...d, pos: { ...d.pos }, speed: { x: 0, y: 0 } }));
    },
    setPlayerTeam(id, teamId) { const p = this.getPlayer(id); if (p) p.team = { id: teamId }; },
    setPlayerDiscProperties(id, props) { update(this.getPlayer(id).disc, props); },
    setDiscProperties(id, props) { update(this.getDisc(id), props); },
    setScoreLimit() {}, setTimeLimit() {}, startGame() {}, stopGame() {}, pauseGame() {}, sendAnnouncement() {},
  };
  function update(disc, props) {
    Object.assign(disc, props);
    if (Number.isFinite(props.x)) disc.pos.x = props.x;
    if (Number.isFinite(props.y)) disc.pos.y = props.y;
    if (Number.isFinite(props.xspeed)) disc.speed.x = props.xspeed;
    if (Number.isFinite(props.yspeed)) disc.speed.y = props.yspeed;
  }
  const map = side => ({ side, discs: [
    { radius: 7.8, pos: { x: -1000, y: 0 } },
    { radius: 7.8, pos: { x: 140, y: 0 } },
    ...(decorated ? [{ color: 0xfffff1, radius: 7.8, cGroup: 193, pos: { x: -1400, y: 37 } },
      ...Array.from({ length: 10 }, (_, i) => ({ radius: 8, cMask: 0, cGroup: 0,
        color: i + 1, pos: { x: i * 20, y: -212 } }))] : []),
  ] });
  const system = createShootoutSystem({
    getRoom: () => room,
    getSession,
    loadStadium: type => map(type),
    config: { mapManaged: false, ballDiscId: 1, goalLineX: 428.3,
      startDelayMs: 0, betweenAttemptsMs: 1, mapTransitionMs: 0, ...config },
    scheduleTimeout(callback, delay) { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; },
    cancelTimeout() {},
    onResult: result => results.push(result),
    onFinished: result => finished.push(result),
  });
  const roster = [
    { playerId: 1, name: 'RF', teamId: 1, role: 'forward' },
    { playerId: 2, name: 'RGK', teamId: 1, role: 'goalkeeper' },
    { playerId: 3, name: 'BF', teamId: 2, role: 'forward' },
    { playerId: 4, name: 'BGK', teamId: 2, role: 'goalkeeper' },
    { playerId: 5, name: 'BD', teamId: 2, role: 'defender' },
  ];
  return { room, roster, system, timers, results, finished };
}

function extendedFixture() {
  const f = fixture();
  for (const id of [6, 7]) f.room.players.push({ id, name: `R${id}`, team: { id: 1 },
    disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } });
  f.roster.splice(1, 0, { playerId: 6, name: 'R6', teamId: 1, role: 'defender' },
    { playerId: 7, name: 'R7', teamId: 1, role: 'midfielder' });
  return f;
}

test('shootout notices remove runtime IDs and never append the in-match pen marker', () => {
  const f = fixture();
  const messages = [];
  f.room.sendAnnouncement = message => messages.push(message);
  for (const entry of f.roster) entry.name = `[${entry.playerId}] ${entry.name}`;
  f.system.start(f.roster);
  f.system.handleTeamGoal(f.system.state.current.teamId, 0, {}, 1);
  assert.ok(messages.some(message => message.includes('RF')));
  assert.ok(messages.every(message => !/\[\d+\]/u.test(message)));
  assert.ok(messages.every(message => !message.includes('(pen)')));
});

test('shootout turn permissions and final winner announcements stay silent', () => {
  const f = fixture();
  const messages = [];
  f.room.sendAnnouncement = message => messages.push(message);
  f.system.start(f.roster);
  assert.ok(messages.every(message => !/saniyen var|you have.*seconds|penalty \d|\. penaltı:/u.test(message)));
  // Make the next red goal mathematically decisive.
  f.system.state.score = { red: 3, blue: 0 };
  f.system.state.attempts = { red: 3, blue: 3 };
  f.system.handleTeamGoal(f.system.state.current.teamId, 0, {}, 1);
  f.timers.at(-1).callback();
  assert.equal(f.finished.length, 1);
  assert.ok(messages.every(message => !/Penaltı serisini|won the shootout/u.test(message)));
});

for (const teamId of [1, 2]) test(`team ${teamId} shootout goal uses the regular localized panel without a timestamp`, () => {
  const f = fixture({}, { getSession: id => ({ language: id === 1 ? 'en' : 'tr' }) });
  const messages = [];
  f.room.sendAnnouncement = (...args) => messages.push(args);
  f.system.start(f.roster);
  if (teamId === 2) scoreAndAdvance(f);
  messages.length = 0;
  const taker = f.system.state.current.taker;
  assert.equal(f.system.handleTeamGoal(teamId, 0, {}, 1), true);
  assert.equal(messages.length, f.room.players.length);
  for (const [text, id, color, style, sound] of messages) {
    assert.equal(text.split('\n').length, 1);
    assert.ok(text.startsWith(id === 1 ? '⚽ GOAL ·' : '⚽ GOL ·'));
    assert.ok(text.includes(` · ${taker.name} · 🟥 `));
    assert.ok(text.includes(teamId === 1 ? '1 – 0' : '1 – 1'));
    assert.doesNotMatch(text, /\d+:\d+|\(pen\)|\[\d+\]/u);
    assert.equal(color, teamId === 1 ? 0xff6060 : 0x609fff);
    assert.equal(style, 'bold');
    assert.equal(sound, 1);
  }
});

for (const language of ['tr', 'en']) test(`${language} missed shootout attempts update results without a chat announcement`, () => {
  const f = fixture({}, { getSession: () => ({ language }) }), messages = [];
  f.room.sendAnnouncement = text => messages.push(text);
  f.system.start(f.roster);
  messages.length = 0;
  f.system.handleTeamGoal(2, 0, {}, 1);
  assert.deepEqual(messages, []);
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].scored, false);
  assert.deepEqual(f.system.state.score, { red: 0, blue: 0 });
  assert.deepEqual(f.system.state.attempts, { red: 1, blue: 0 });
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 2);
});

function scoreAndAdvance(f) {
  assert.equal(f.system.handleTeamGoal(f.system.state.current.teamId, 0, {}, 1), true);
  f.timers.at(-1).callback();
}

test('the first penalty waits three seconds without changing the result stadium or consuming attempt time', () => {
  assert.equal(shootoutDefaults.startDelayMs, 3000);
  const f = fixture({ startDelayMs: shootoutDefaults.startDelayMs, mapTransitionMs: 1000 });
  const regulationStadium = f.room.stadium;
  f.system.start(f.roster);
  assert.equal(f.system.state.status, 'intro');
  assert.equal(f.system.state.transitioning, true);
  assert.equal(f.room.stadium, regulationStadium);
  const timer = f.timers.at(-1);
  assert.equal(timer.delay, 3000, 'the normal map transition is not added on top');
  for (let i = 0; i < 600; i++) f.system.handleGameTick();
  assert.equal(f.system.state.current, null);
  assert.equal(f.system.handleTeamGoal(1, 0, {}, 1), false);
  assert.equal(f.system.handlePlayerBallKick(1), false);
  timer.callback();
  assert.equal(f.room.stadium.side, 'penalty_red');
  assert.equal(f.system.state.current.elapsedTicks, 0);
  assert.equal(f.system.state.status, 'playing');
  f.system.finalize();
});

for (const ending of ['cancel', 'forfeit', 'finalize']) test(`intro ${ending} cannot open a penalty from a stale timer`, () => {
  const f = fixture({ startDelayMs: 3000 });
  f.system.start(f.roster);
  const timer = f.timers.at(-1);
  if (ending === 'forfeit') f.system.forfeit(2);
  else f.system[ending]();
  timer.callback();
  assert.equal(f.room.stadium, null);
  assert.equal(f.system.isActive(), false);
  assert.equal(f.system.state.current, null);
});

test('departures during the result delay are removed from the first taker selection', () => {
  const f = fixture({ startDelayMs: 3000 }); f.system.start(f.roster);
  f.system.handlePlayerLeave(1); f.room.players.splice(0, 1);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.taker.playerId, 2);
  f.system.finalize();
});

test('frozen orders survive native player-list reordering and restart from the beginning after all takers', () => {
  const f = extendedFixture(); f.system.start(f.roster);
  const red = [], blue = [];
  for (let i = 0; i < 16; i++) {
    const a = f.system.state.current;
    (a.teamId === 1 ? red : blue).push(a.taker.playerId);
    f.room.players.reverse();
    scoreAndAdvance(f);
  }
  assert.deepEqual(red, [1, 6, 7, 2, 1, 6, 7, 2]);
  assert.deepEqual(blue, [3, 5, 4, 3, 5, 4, 3, 5]);
  assert.deepEqual(f.system.state.orders.red.map(p => p.playerId), [1, 6, 7, 2]);
});

for (const [departed, expected] of [[1, [6, 7, 2, 6]], [6, [7, 2, 1, 7]], [2, [6, 7, 1, 6]]]) {
  test(`removing player ${departed} preserves the next turn without skipping or repeating survivors`, () => {
    const f = extendedFixture(); f.system.start(f.roster);
    scoreAndAdvance(f); // Red 1 has kicked. Blue is using its first attempt.
    // Deliberately emit leave before getPlayer stops reporting the leaver.
    f.system.handlePlayerLeave({ id: departed });
    assert.equal(f.system.state.orders.red.some(p => p.playerId === departed), false);
    f.room.players = f.room.players.filter(p => p.id !== departed);
    const red = [];
    for (let i = 0; i < 8; i++) {
      scoreAndAdvance(f);
      if (f.system.state.current.teamId === 1) red.push(f.system.state.current.taker.playerId);
    }
    assert.deepEqual(red, expected);
  });
}

test('two survivors alternate continuously without waiting for removed players', () => {
  const f = extendedFixture(); f.system.start(f.roster);
  scoreAndAdvance(f);
  for (const id of [1, 7]) {
    f.room.players = f.room.players.filter(p => p.id !== id);
    f.system.handlePlayerLeave({ id });
  }
  const red = [];
  for (let i = 0; i < 12; i++) {
    scoreAndAdvance(f);
    if (f.system.state.current.teamId === 1) red.push(f.system.state.current.taker.playerId);
  }
  assert.deepEqual(red, [6, 2, 6, 2, 6, 2]);
  assert.deepEqual(f.results.filter(a => a.teamId === 1).map(a => a.taker.playerId), [1, 6, 2, 6, 2, 6, 2]);
});

test('departures in a queued map transition cannot leave the next selected taker stale', () => {
  const f = extendedFixture(); f.system.start(f.roster);
  f.system.settings.mapTransitionMs = 1000;
  scoreAndAdvance(f);
  assert.equal(f.system.state.status, 'transition');
  f.room.players = f.room.players.filter(p => p.id !== 3);
  f.system.handlePlayerLeave({ id: 3 });
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.taker.playerId, 5);
  assert.deepEqual(f.system.state.orders.blue.map(p => p.playerId), [5, 4]);
});

test('a departed current taker keeps only the current deadline, not future turns', () => {
  const f = extendedFixture(); f.system.start(f.roster);
  f.room.players = f.room.players.filter(p => p.id !== 1);
  f.system.handlePlayerLeave({ id: 1 });
  assert.equal(f.system.state.current.taker.playerId, 1);
  assert.deepEqual(f.system.state.orders.red.map(p => p.playerId), [6, 7, 2]);
  for (let i = 0; i < 600; i++) f.system.handleGameTick();
  assert.equal(f.results[0].reason, 'timeout');
  f.timers.at(-1).callback(); scoreAndAdvance(f);
  assert.equal(f.system.state.current.taker.playerId, 6);
});

for (const phase of ['playing', 'between', 'transition', 'retry', 'scoring_miss']) {
  test(`forfeit ends a ${phase} shootout once and cancels pending attempts without adding a shot`, () => {
    const f = fixture({ mapTransitionMs: phase === 'transition' ? 1000 : 0 });
    f.system.start(f.roster);
    if (phase === 'between') f.system.handleTeamGoal(1, 0, {}, 1);
    else if (phase === 'retry' || phase === 'scoring_miss') f.system.state.status = phase;
    if (phase === 'retry') {
      f.system.handleGamePauseChange(true);
      f.room.gameState.pauseGameTickCounter = 120;
    }
    const history = JSON.stringify(f.system.state.history);
    let stopped = 0;
    f.room.stopGame = () => { stopped++; assert.equal(f.system.isActive(), true); };
    const staleTimers = [...f.timers];
    assert.equal(f.system.forfeit(2), true);
    assert.equal(f.system.isActive(), false);
    assert.equal(f.system.state.status, 'finished');
    assert.equal(stopped, 0, 'the result display delay owns stopping the last stadium');
    assert.equal(f.finished.length, 1);
    assert.equal(f.finished[0].winningTeamId, 2);
    assert.equal(f.finished[0].reason, 'forfeit');
    assert.equal(JSON.stringify(f.system.state.history), history);
    for (const timer of staleTimers) timer.callback();
    for (let i = 0; i < 1300; i++) f.system.handleGameTick();
    assert.equal(f.system.forfeit(1), false);
    assert.equal(f.finished.length, 1);
    assert.equal(f.system.state.status, 'finished');
  });
}

test('a sole survivor alternates between goalkeeper and every future taker turn', () => {
  const f = fixture(); f.system.start(f.roster);
  f.room.players = f.room.players.filter(p => [2, 4].includes(p.id));
  for (const id of [1, 3, 5]) f.system.handlePlayerLeave({ id });
  // The already departed current taker retains only this attempt's deadline.
  assert.equal(f.system.state.current.taker.playerId, 1);
  for (let i = 0; i < 600; i++) f.system.handleGameTick();
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.taker.playerId, 4);
  assert.equal(f.system.state.current.keeper.playerId, 2);
  f.system.handleTeamGoal(2, 0, {}, 1); f.timers.at(-1).callback();
  assert.equal(f.system.state.current.taker.playerId, 2);
  assert.equal(f.system.state.current.keeper.playerId, 4);
});

test('an already decided shootout winner is preserved if that winner later loses every player', () => {
  const f = fixture(); f.system.start(f.roster);
  for (let i = 0; i < 6; i++) {
    f.system.handleTeamGoal(1, 0, {}, 1); // Red scores; blue misses into its own goal.
    if (i < 5) f.timers.at(-1).callback();
  }
  assert.deepEqual(f.system.state.score, { red: 3, blue: 0 });
  assert.deepEqual(f.system.state.attempts, { red: 3, blue: 3 });
  const pending = f.timers.at(-1);
  assert.equal(f.system.forfeit(2), true);
  assert.equal(f.finished[0].winningTeamId, 1);
  assert.equal(f.finished[0].reason, undefined);
  pending.callback();
  assert.equal(f.finished.length, 1);
});

for (const manual of [false, true]) test(`shootout first contact permits a short dribble before ${manual ? 'boosted kick' : 'automatic pass'}`, () => {
  const f = fixture(); f.system.start(f.roster);
  const ball = f.room.getDisc(1), taker = f.room.getPlayer(1);
  taker.disc.pos = { x: 118, y: 0 };
  f.system.handleCollisionDiscVsDisc(1, null, 20, 1);
  for (let i = 0; i < 10; i++) f.system.handleGameTick();
  assert.equal(f.system.state.current.touched, true);
  assert.equal(f.system.state.current.kicked, false);
  assert.equal(f.results.length, 0, 'stationary first contact is not a miss');
  ball.pos.x = manual ? 150 : 158; ball.speed = { x: 1, y: 0 };
  taker.disc.pos.x = ball.pos.x - 22;
  if (manual) {
    ball.speed.x = 7.05;
    assert.equal(f.system.handlePlayerBallKick(1), true);
    assert.ok(Math.abs(ball.speed.x - 7.755) < 1e-8);
  } else {
    f.system.handleGameTick();
    assert.equal(ball.pos.x, 150);
    assert.ok(Math.abs(ball.speed.x - 7.05) < 1e-8);
  }
  assert.equal(f.system.state.current.kicked, true);
  assert.equal(f.results.length, 0);
});

test('a last-second shot away from the original spot remains valid past ten seconds', () => {
  const f = fixture(); f.system.start(f.roster);
  for (let i = 0; i < 599; i++) f.system.handleGameTick();
  const ball = f.room.getDisc(1), taker = f.room.getPlayer(1);
  taker.disc.pos = { ...ball.pos };
  assert.equal(f.system.handlePlayerBallKick(1), true);
  ball.pos.x += 8; ball.speed.x = 8;
  for (let i = 0; i < 60; i++) f.system.handleGameTick();
  assert.equal(f.results.length, 0);
  assert.equal(f.system.handleTeamGoal(1, 0, {}, 1), true);
  assert.equal(f.results[0].scored, true);
});

test('a ball progressing beyond thirty x units is not timed out, but a stopped shot resolves', () => {
  const f = fixture(); f.system.start(f.roster);
  const ball = f.room.getDisc(1);
  ball.pos.x += 31; ball.pos.y += 20; ball.speed.y = 2;
  for (let i = 0; i < 601; i++) f.system.handleGameTick();
  assert.equal(f.results.length, 0);
  ball.speed = { x: 0, y: 0 }; f.system.handleGameTick();
  assert.equal(f.results[0].reason, 'stopped');
});

for (const dx of [-30, -0.037, 0, 30]) test(`an unreleased shootout dribble at x offset ${dx} expires after ten seconds`, () => {
  const f = fixture(); f.system.start(f.roster);
  const ball = f.room.getDisc(1), taker = f.room.getPlayer(1);
  taker.disc.pos = { x: 118, y: 0 };
  f.system.handleCollisionDiscVsDisc(1, null, 20, 1);
  // Hold the controller below its minimum travel; the take deadline still wins.
  if (Math.abs(dx) < 0.05) ball.pos.x += dx;
  else { f.system.handlePlayerLeave(1); ball.pos.x += dx; ball.speed.x = 1; }
  for (let i = 0; i < 600; i++) f.system.handleGameTick();
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].reason, 'timeout');
  assert.equal(f.results[0].scored, false);
});

test('only disc one can score and a departed goalkeeper is replaced by a defender', async () => {
  const f = fixture();
  assert.equal(f.system.start(f.roster), true);
  assert.equal(f.system.state.current.taker.playerId, 1);
  assert.equal(f.system.state.current.keeper.playerId, 4);
  assert.equal(f.system.handleTeamGoal(1, 0, {}, 0), false);
  assert.equal(f.results.length, 0);

  f.room.players = f.room.players.filter(p => p.id !== 4);
  f.system.handlePlayerLeave({ id: 4 });
  assert.equal(f.system.state.current.keeper.playerId, 5);
  await Promise.resolve();
  assert.equal(f.room.getPlayer(5).team.id, 2);

  assert.equal(f.system.handleTeamGoal(1, 0, {}, 1), true);
  assert.equal(f.results[0].scored, true);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 2);
  assert.equal(f.system.state.current.taker.playerId, 3);
});

test('a leaving goalkeeper is excluded even if the room still reports them during the callback', () => {
  const f = fixture();
  f.system.start(f.roster);
  assert.equal(f.system.state.current.keeper.playerId, 4);
  f.system.handlePlayerLeave({ id: 4 });
  assert.equal(f.system.state.current.keeper.playerId, 5);
});

for (const boundary of ['cancel', 'game', 'stadium', 'attempt']) {
  test(`deferred keeper replacement cannot write after ${boundary} changes`, async () => {
    const f = fixture(); f.system.start(f.roster);
    f.room.players = f.room.players.filter(p => p.id !== 4);
    f.system.handlePlayerLeave({ id: 4 });
    let writes = 0;
    f.room.setPlayerTeam = () => { writes++; };
    f.room.setPlayerDiscProperties = () => { writes++; };
    if (boundary === 'cancel') f.system.cancel();
    if (boundary === 'game') f.room.gameState = {};
    if (boundary === 'stadium') f.room.stadium = {};
    if (boundary === 'attempt') f.system.state.current = { ...f.system.state.current };
    await Promise.resolve();
    assert.equal(writes, 0);
  });
}

test('a departed current taker is not replaced and the attempt expires on its own clock', () => {
  const f = fixture();
  f.system.start(f.roster);
  f.room.players = f.room.players.filter(p => p.id !== 1);
  f.system.handlePlayerLeave({ id: 1 });
  assert.equal(f.system.state.current.taker.playerId, 1);
  for (let i = 0; i < 600; i++) f.system.handleGameTick();
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].reason, 'timeout');
  assert.equal(f.results[0].scored, false);
});

test('shootout stadium changes wait one second without consuming the taker clock', () => {
  const f = fixture({ mapTransitionMs: 1000 });
  f.system.start(f.roster);
  assert.equal(f.system.state.current, null);
  assert.equal(f.timers.at(-1).delay, 1000);
  for (let i = 0; i < 120; i++) f.system.handleGameTick();
  assert.equal(f.system.state.tick, 0);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 1);
  assert.equal(f.system.state.current.elapsedTicks, 0);
  f.system.handleTeamGoal(1, 0, {}, 1);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.status, 'transition');
  assert.equal(f.timers.at(-1).delay, 1000);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 2);
  f.system.finalize();
});

test('marker IDs remain stable while colors change, survive every map, then reset at sudden death', () => {
  const f = fixture({}, { decorated: true }); f.system.start(f.roster);
  const originalColors = () => Array.from({ length: 10 }, (_, i) => i + 1);
  const colors = () => f.room.gameState.physicsState.discs.slice(3, 13).map(d => d.color);
  assert.deepEqual(colors(), originalColors());
  const outcomes = [true, false, true, false, true];
  for (let i = 0; i < 5; i++) {
    for (const team of [1, 2]) {
      assert.equal(f.system.state.current.teamId, team);
      f.system.handleTeamGoal(outcomes[i] ? team : 3 - team, 0, {}, 1);
      const index = (team === 1 ? 0 : 5) + i;
      assert.equal(colors()[index], outcomes[i] ? 0x00ff00 : 0xff0000);
      // Each repaint must use the cached disc IDs, never search their already
      // changed live colors. All preceding results remain visible.
      for (let j = 0; j <= i; j++) assert.equal(colors()[j], outcomes[j] ? 0x00ff00 : 0xff0000);
      if (i === 4 && team === 2) assert.equal(f.system.state.history.length, 10);
      f.timers.at(-1).callback();
      if (i < 4 || team === 1) assert.equal(colors()[index], outcomes[i] ? 0x00ff00 : 0xff0000);
    }
  }
  assert.equal(f.system.state.markerStart, 5);
  assert.deepEqual(colors(), originalColors());
  assert.deepEqual(f.system.state.score, { red: 3, blue: 3 });
  assert.equal(f.system.state.history.length, 10);
  f.system.handleTeamGoal(2, 0, {}, 1); // First sudden-death red kick misses.
  assert.equal(colors()[0], 0xff0000);
  assert.equal(f.system.state.status, 'between');
  f.timers.at(-1).callback();
  assert.equal(colors()[0], 0xff0000);
  f.system.handleTeamGoal(2, 0, {}, 1);
  assert.equal(colors()[5], 0x00ff00);
  assert.equal(f.system.state.history.length, 12);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.active, false);
});

test('a missing native helper goal has a bounded fallback and cannot count a miss twice', () => {
  const f = fixture({ attemptSeconds: 1, missScoreTimeoutSeconds: 1 }, { decorated: true });
  f.system.start(f.roster);
  for (let i = 0; i < 60; i++) f.system.handleGameTick();
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].reason, 'timeout');
  assert.equal(f.system.state.status, 'scoring_miss');
  assert.equal(f.room.getDisc(2).xspeed, 2);
  assert.equal(f.system.handleTeamGoal(1, 0, {}, 1), false, 'late main-ball goal is ignored');
  assert.equal(f.system.handleTeamGoal(2, 0, {}, 0), false, 'unrelated helper cannot finish the miss');
  for (let i = 0; i < 60; i++) f.system.handleGameTick();
  assert.equal(f.system.state.status, 'between');
  assert.equal(f.results.length, 1);
  f.timers.at(-1).callback();
  assert.equal(f.system.state.current.teamId, 2);
  f.system.finalize();
});

test('an unarmed miss helper cannot score a penalty or finish a pending turn', () => {
  const f = fixture({}, { decorated: true }); f.system.start(f.roster);
  assert.equal(f.system.handleTeamGoal(2, 0, {}, 2), false);
  assert.equal(f.results.length, 0);
  assert.equal(f.system.state.status, 'playing');
  f.system.finalize();
});

for (const teamId of [1, 2]) for (const scored of [true, false]) {
  test(`team ${teamId} ${scored ? 'goal' : 'miss'} holds the map two seconds after the native score`, () => {
    assert.equal(shootoutDefaults.betweenAttemptsMs, 2000);
    const f = fixture({ betweenAttemptsMs: shootoutDefaults.betweenAttemptsMs, attemptSeconds: 1 },
      { decorated: true });
    f.system.start(f.roster);
    if (teamId === 2) {
      f.system.handleTeamGoal(1, 0, {}, 1);
      f.timers.at(-1).callback();
    }
    const previousTimerCount = f.timers.length;
    const currentMap = f.room.stadium;
    if (scored) f.system.handleTeamGoal(teamId, 0, {}, 1);
    else {
      for (let i = 0; i < 60; i++) f.system.handleGameTick();
      assert.equal(f.system.state.status, 'scoring_miss');
      assert.equal(f.timers.length, previousTimerCount, 'no countdown before the helper goal');
      f.system.handleTeamGoal(3 - teamId, 0, {}, 2);
    }
    const wait = f.timers.at(-1);
    assert.equal(wait.delay, 2000);
    assert.equal(f.room.stadium, currentMap);
    assert.equal(f.system.state.current.teamId, teamId);
    for (let i = 0; i < 60; i++) f.system.handleGameTick();
    assert.equal(f.room.stadium, currentMap, 'physics ticks do not bypass the result timer');
    wait.callback();
    assert.notEqual(f.room.stadium, currentMap);
    assert.equal(f.system.state.current.teamId, 3 - teamId);
    f.system.finalize();
  });
}
