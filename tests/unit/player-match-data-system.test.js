const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createPlayerMatchDataSystem,
} = require("../../src/football/match/player-match-data.system");

test('official forfeit score does not erase conceded goals for clean-sheet and rating purposes', () => {
  const f = createFixture({ roles: { 1: { isGoalkeeper: true, primaryPosition: 'goalkeeper' } } });
  f.addPlayer(1); f.addPlayer(2, { team: 2 });
  f.system.handleGameStart(); f.tick();
  f.system.handleTeamGoal(2);
  f.store.recordForfeit(1);
  const match = f.system.handleGameEnd(1);
  assert.deepEqual(match.score, { red: 3, blue: 0 });
  assert.deepEqual(match.forfeit.playedScore, { red: 0, blue: 1 });
  assert.equal(match.players.find(player => player.playerId === 1).stats.cleanSheets, 0);
});

test('waiting on the bench counts neither actual play nor on-field time', () => {
  const roles = { 1: { isWaiting: true } };
  const f = createFixture({ roles }); f.addPlayer(1);
  f.system.handleGameStart(); f.tick(60);
  assert.equal(f.store.get(1).time.inPlayTicks, 0);
  assert.equal(f.store.get(1).time.onFieldTicks, 0);
  roles[1].isWaiting = false; f.tick(60);
  assert.equal(f.store.get(1).time.inPlayTicks, 60);
  assert.equal(f.store.get(1).time.onFieldTicks, 60);
});

test('old and new native IDs contribute to one auth-owned final telemetry record', () => {
  const f = createFixture();
  f.addPlayer(1, { uid: 'shooter' }); f.addPlayer(2, { uid: 'passer' });
  f.system.handleGameStart();
  f.system.telemetry.event('ball_release', { playerId: 1, assistedById: 2,
    classification: 'shot_candidate', prediction: { onTarget: true }, expectedGoals: 0.3 });
  f.system.telemetry.event('pass_result', { playerId: 2, counted: true, completed: true, receiverId: 1 });
  f.removePlayer(1); f.removePlayer(2);
  f.addPlayer(8, { uid: 'shooter' }); f.addPlayer(9, { uid: 'passer' });
  f.system.telemetry.event('ball_release', { playerId: 8,
    classification: 'shot_candidate', prediction: { onTarget: true }, expectedGoals: 0.2 });
  const match = f.system.handleGameEnd(1);
  const shooter = match.players.find(p => p.uid === 'shooter');
  const passer = match.players.find(p => p.uid === 'passer');
  assert.equal(shooter.stats.shots, 2);
  assert.equal(shooter.stats.shotsOnTarget, 2);
  assert.equal(shooter.stats.expectedGoals, 0.5);
  assert.equal(passer.stats.expectedAssists, 0.3);
  assert.equal(passer.stats.completedPasses, 1);
});

test('rejoining as a spectator retains the played team and role for final statistics without counting spectator time', () => {
  const roles = { 1: { primaryPosition: 'forward' } };
  const f = createFixture({ roles });
  f.addPlayer(1, { uid: 'returning' }); f.system.handleGameStart(); f.tick(2);
  f.system.handleTeamGoal(1); f.removePlayer(1);
  f.addPlayer(8, { uid: 'returning', team: 0 }); f.tick(60);
  assert.equal(f.store.get(8).teamId, 0);
  assert.equal(f.store.get(8).time.onFieldTicks, 2);
  const match = f.system.handleGameEnd(1);
  const player = match.players.find(p => p.uid === 'returning');
  assert.equal(player.teamId, 1);
  assert.equal(player.primaryPosition, 'forward');
  assert.equal(player.time.onFieldTicks, 2);
});

for (const followup of ['none', 'same_keeper_contact', 'attacker_kick', 'keeper_kick', 'stoppage']) {
  test(`keeper save credit handles a later goal correctly (${followup})`, () => {
    const f = createFixture({ roles: { 2: { isGoalkeeper: true, primaryPosition: 'goalkeeper' } } });
    f.addPlayer(1, { x: 1076 });
    f.addPlayer(2, { team: 2, x: 1300, y: 22 });
    const attacker = f.addPlayer(3, { x: 500 });
    f.ball.pos = { x: 1100, y: 0 }; f.ball.speed = { x: 8, y: 0 };
    f.system.handleGameStart();
    f.system.handlePlayerBallKick(1); f.tick();
    f.ball.pos = { x: 1290, y: 0 }; f.system.captureBallMotion();
    f.ball.speed = { x: 7, y: 0.05 };
    f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
    if (followup === 'same_keeper_contact') f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
    if (followup === 'attacker_kick') {
      attacker.disc.pos = { x: 1266, y: 0 };
      f.system.handlePlayerBallKick(attacker.id);
    }
    if (followup === 'keeper_kick') f.system.handlePlayerBallKick(2);
    if (followup === 'stoppage') f.system.telemetry.stoppage('corner');
    else f.system.handleTeamGoal(1);
    const match = f.system.handleGameEnd(1);
    const keeper = match.players.find(p => p.playerId === 2);
    const credited = ['attacker_kick', 'keeper_kick', 'stoppage'].includes(followup);
    assert.equal(keeper.stats.saves, credited ? 1 : 0);
    assert.equal(keeper.stats.goalsConceded, followup === 'stoppage' ? 0 : 1);
    const save = match.telemetry.events.find(e => e.type === 'shot_result');
    assert.equal(save.shotOutcome, credited ? 'save_candidate' : 'goal_deflection');
  });
}

function createFixture({ phase = "match", roles = {}, onGoal = () => {} } = {}) {
  let time = 1000;
  let mapType = phase;
  const sessions = new Map();
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 1, y: 0 }, radius: 10 };
  const room = {
    players: [],
    gameState: { state: 1 },
    getPlayer(id) { return this.players.find((player) => player.id === id) ?? null; },
    getBall: () => ball,
  };
  const system = createPlayerMatchDataSystem({
    onGoal,
    getRoom: () => room,
    getCurrentMapType: () => mapType,
    getSession: (id) => sessions.get(id) ?? null,
    getPlayerRoles: (player) => roles[player.id] ?? {},
    now: () => time,
  });

  function addPlayer(id, { uid = `account-${id}`, auth = `browser-${id}`, team = 1, x = 20, y = 0 } = {}) {
    const player = {
      id, name: `Player ${id}`, auth, team: { id: team },
      disc: { pos: { x, y }, speed: { x: 0, y: 0 }, radius: 15 },
    };
    room.players.push(player);
    sessions.set(id, { uid, login: true, primaryPosition: "CM" });
    system.handlePlayerJoin(player);
    return player;
  }

  function removePlayer(id) {
    const player = room.getPlayer(id);
    system.handlePlayerLeave(player);
    room.players = room.players.filter((entry) => entry.id !== id);
    sessions.delete(id);
    return player;
  }

  function tick(count = 1) {
    for (let index = 0; index < count; index += 1) {
      time += 1000 / 60;
      system.handleGameTick();
    }
  }

  return {
    addPlayer, ball, removePlayer, room, sessions, system, tick,
    store: system.store,
    setPhase(value) { mapType = value; },
  };
}

test("warmup and formation never create match records or count match actions", () => {
  const f = createFixture({ phase: "warmup" });
  const player = f.addPlayer(1);
  for (const phase of ["warmup", "formation"]) {
    f.setPhase(phase);
    f.system.handleGameStart();
    f.tick(60);
    f.system.handlePlayerBallKick(player.id);
    f.system.handleSlideStart(player.id);
    f.system.handleTeamGoal(1);
    assert.equal(f.store.getState().status, "idle");
    assert.equal(f.store.get(player.id), null);
    assert.equal(f.sessions.get(player.id).matchData, null);
  }
});

test("little match is ignored and the full match creates the archived player records", () => {
  const f = createFixture({ phase: "little_match" });
  f.addPlayer(1);
  f.system.handleGameStart();
  assert.equal(f.store.getState().status, "idle");
  assert.equal(f.store.get(1), null);
  assert.equal(f.sessions.get(1).matchData, null);
  f.system.handleSlideStart(1);

  f.setPhase("match");
  f.system.handleGameStart();
  const second = f.store.get(1);
  assert.equal(f.store.getState().phase, "match");
  assert.equal(second.stats.slides, 0);
  assert.equal(second.cards.yellow, 0);
  assert.equal(f.sessions.get(1).matchData, second);
  assert.equal(f.store.getLastMatch(), null);
});

test('shootout remains inside the regulation archive and stores attempts before one final finish', () => {
  const f = createFixture({ phase: 'match' });
  f.addPlayer(1, { team: 1 });
  f.addPlayer(2, { team: 2 });
  f.system.handleGameStart();
  f.tick(10);
  assert.equal(f.system.beginShootout({ orders: { red: [{ playerId: 1 }], blue: [{ playerId: 2 }] } }), true);
  f.system.handleGameStop();
  f.system.handleGameStart();
  assert.equal(f.store.getState().status, 'running');
  f.system.handlePlayerBallKick(1);
  f.system.handleTeamGoal(1);
  f.system.handlePenaltyShotReleased({ automatic: true, ballDiscId: 0, playerId: 1 });
  f.system.recordShootoutAttempt({ teamId: 1, taker: { playerId: 1 }, scored: true,
    score: { red: 1, blue: 0 } });
  f.system.recordShootoutAttempt({ teamId: 2, taker: { playerId: 2 }, scored: false,
    score: { red: 1, blue: 0 } });
  const archived = f.system.finishShootout({ winningTeamId: 1, score: { red: 1, blue: 0 } });
  assert.equal(archived.phase, 'match');
  assert.equal(archived.winningTeamId, 1);
  assert.equal(archived.shootout.regulationScore.red, 0);
  assert.equal(archived.shootout.attempts.length, 2);
  for (const player of archived.players) {
    assert.equal(player.stats.penaltiesTaken, 0);
    assert.equal(player.stats.penaltiesScored, 0);
    assert.equal(player.stats.goals, 0);
    assert.equal(player.stats.kicks, 0);
    assert.equal(player.stats.shots, 0);
  }
});

test('regulation rating previews include telemetry without double counting or closing the match', () => {
  const f = createFixture({ phase: 'match' });
  f.addPlayer(1, { team: 1 }); f.addPlayer(2, { team: 2 }); f.addPlayer(3, { team: 1 });
  f.system.handleGameStart();
  for (const id of [1, 2]) f.store.get(id).time.inPlayTicks = 120 * 60;
  f.system.telemetry.event('ball_release', { playerId: 1, assistedById: 2,
    classification: 'shot_candidate', prediction: { onTarget: true }, expectedGoals: 0.3 });
  f.system.telemetry.event('pass_result', { playerId: 1, counted: true, completed: false });
  f.system.telemetry.event('shot_result', { receiverId: 2, shotOutcome: 'save_candidate' });
  f.system.telemetry.event('ball_release', { playerId: 2, assistedById: 1,
    classification: 'shot_candidate', prediction: { onTarget: false }, expectedGoals: 0.47 });
  const before = f.store.getSnapshot();
  const telemetry = f.system.telemetry.getSnapshot();
  const first = f.system.getRegulationRatings();
  assert.deepEqual(f.store.getSnapshot(), before, 'no live stats, ratings or POTM changes');
  assert.deepEqual(f.system.telemetry.getSnapshot(), telemetry, 'telemetry stays open');
  assert.deepEqual(f.system.getRegulationRatings(), first, 'preview must be repeatable');
  assert.ok(Number.isFinite(first.get(1)));
  assert.equal(first.get(3), null, 'short appearances remain unrated');
  assert.equal(f.store.getState().status, 'running');
  assert.equal(f.store.getLastMatch(), null);
  const match = f.system.handleGameEnd(0);
  assert.deepEqual(new Map(match.players.map(p => [p.playerId, p.rating])), first);
  assert.equal(match.players.find(p => p.playerId === 1).stats.shotsOnTarget, 1);
  assert.equal(match.players.find(p => p.playerId === 1).stats.expectedGoals, 0.3);
  assert.equal(match.players.find(p => p.playerId === 1).stats.expectedAssists, 0.47);
  assert.equal(match.players.find(p => p.playerId === 1).stats.ballLosses, 1);
  assert.equal(match.players.find(p => p.playerId === 2).stats.saves, 1);
  assert.ok(match.telemetry.events.find(event => event.type === 'pass_result').snapshot.players.length > 0);
});

for (const after of ['direct', 'automatic', 'second_kick', 'teammate_kick', 'next_restart']) {
  test(`goal report penalty tag follows only the original attempt (${after})`, () => {
    const goals = [];
    const f = createFixture({ onGoal: event => goals.push(event) });
    f.addPlayer(1); f.addPlayer(2); f.system.handleGameStart();
    f.system.handleRestartTaken(1, 'penalty');
    if (after === 'automatic') f.system.handlePenaltyShotReleased({ automatic: true, ballDiscId: 0, playerId: 1 });
    else f.system.handlePlayerBallKick(1);
    if (after === 'second_kick') { f.tick(); f.system.handlePlayerBallKick(1); }
    if (after === 'teammate_kick') f.system.handlePlayerBallKick(2);
    if (after === 'next_restart') { f.system.handleRestartTaken(1, 'corner'); }
    f.system.handleTeamGoal(1);
    assert.equal(goals.length, 1);
    assert.equal(goals[0].penalty, ['direct', 'automatic'].includes(after));
    assert.deepEqual(goals[0].score, { red: 1, blue: 0 });
    assert.equal(f.store.getState().lastGoal.penalty, goals[0].penalty);
    f.system.beginShootout({ orders: {} });
    f.system.handleTeamGoal(1);
    assert.equal(goals.length, 1, 'shootout goals never enter the normal goal report');
  });
}

test('a verified automatic in-match penalty release is counted outside native kick range', () => {
  const f = createFixture(); const player = f.addPlayer(1, { x: -50 });
  f.system.handleGameStart();
  f.ball.speed = { x: 7.05, y: 0 };
  f.system.handlePenaltyShotReleased({ automatic: true, ballDiscId: 1, playerId: 1 });
  f.system.handlePenaltyShotReleased({ automatic: false, ballDiscId: 0, playerId: 1 });
  assert.equal(f.store.get(1).stats.kicks, 0);
  f.system.handlePenaltyShotReleased({ automatic: true, ballDiscId: 0, playerId: 1 });
  f.system.handlePenaltyShotReleased({ automatic: true, ballDiscId: 0, playerId: 1 });
  assert.equal(f.store.get(1).stats.kicks, 1);
  f.system.handleTeamGoal(1);
  assert.equal(f.store.get(player.id).stats.goals, 1);
});

test("sixty ticks of uninterrupted contact count one touch and sixty contact ticks", () => {
  const f = createFixture();
  const player = f.addPlayer(1);
  f.system.handleGameStart();
  f.tick(60);
  const record = f.store.get(1);
  assert.equal(record.stats.touches, 1);
  assert.equal(record.time.ballContactTicks, 60);
  assert.equal(f.store.getState().ball.touchHistory.length, 1);

  player.disc.pos.x = 100;
  f.tick();
  player.disc.pos.x = 20;
  f.tick();
  assert.equal(record.stats.touches, 2);
  assert.equal(record.time.ballContactTicks, 61);
});

test("native ball collisions accept either argument order and ignore every other disc", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.addPlayer(2, { team: 2, x: 100 });
  f.system.handleGameStart();
  f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  assert.equal(f.store.get(1).stats.touches, 1);
  f.system.handleCollisionDiscVsDisc(8, 2, 0, null);
  assert.equal(f.store.get(2).stats.touches, 1);
  assert.equal(f.store.getState().ball.lastTouch.playerId, 2);
  assert.equal(f.store.getState().ball.previousTouch.playerId, 1);

  f.system.handleCollisionDiscVsDisc(4, null, 7, 1);
  f.system.handleCollisionDiscVsDisc(7, 1, 4, null);
  f.system.handleCollisionDiscVsDisc(0, 1, 8, 2);
  f.system.handleCollisionDiscVsDisc(0, null, 20, null);
  assert.equal(f.store.get(1).stats.touches, 1);
  assert.equal(f.store.get(2).stats.touches, 1);
});

test("kickable map discs cannot inflate ball kicks and duplicate callbacks count once", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.addPlayer(2, { team: 2, x: 100 });
  f.addPlayer(3, { team: 0 });
  f.system.handleGameStart();
  f.system.handlePlayerBallKick(2);
  f.system.handlePlayerBallKick(3);
  f.system.handlePlayerBallKick(1);
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  assert.equal(f.store.get(1).stats.kicks, 1);
  assert.equal(f.store.get(1).stats.touches, 1);
  assert.equal(f.store.get(2).stats.kicks, 0);
  assert.equal(f.store.get(3).stats.kicks, 0);

  f.tick();
  f.system.handlePlayerBallKick(1);
  assert.equal(f.store.get(1).stats.kicks, 2);
  assert.equal(f.store.get(1).stats.touches, 1);
  assert.equal(f.store.getState().ball.lastKick.tick, 1);
});

test("same uid rejoins under a new native id without losing match counters", () => {
  const f = createFixture();
  f.addPlayer(1, { uid: "returning-account" });
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  const before = f.store.get(1);
  f.removePlayer(1);
  assert.equal(before.connected, false);
  f.addPlayer(8, { uid: "returning-account", auth: "new-browser" });
  const after = f.store.get(8);
  assert.equal(after, before);
  assert.equal(after.stats.slides, 1);
  assert.equal(after.connected, true);
  assert.equal(after.playerId, 8);
  assert.equal(f.store.get(1), null);
  assert.equal(f.store.list().length, 1);
  assert.equal(f.sessions.get(8).matchData, after);
});

test("recycled native id with another account starts a separate record", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  const departed = f.store.get(1);
  f.removePlayer(1);
  f.addPlayer(1, { uid: "another-account", auth: "another-browser" });
  const newcomer = f.store.get(1);
  assert.notEqual(newcomer, departed);
  assert.equal(newcomer.stats.slides, 0);
  assert.equal(departed.stats.slides, 1);
  assert.equal(departed.connected, false);
  assert.equal(f.store.list().length, 2);
});

test("a late authenticated uid attaches to the existing live player record", () => {
  const f = createFixture();
  const player = f.addPlayer(1, { uid: null });
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  const record = f.store.get(1);
  f.sessions.get(1).uid = "authenticated-later";
  f.system.handleAuthenticated(player);
  assert.equal(f.store.get(1), record);
  assert.equal(record.uid, "authenticated-later");
  assert.equal(record.stats.slides, 1);
});

test("goal celebrations, completed games and pauses do not register ball contacts", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();
  for (const state of [2, 3]) {
    f.room.gameState.state = state;
    f.tick();
    f.system.handlePlayerBallKick(1);
    f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  }
  f.room.gameState.state = 1;
  f.system.handleGamePauseChange(true);
  const tickBeforePause = f.store.getState().tick;
  f.tick(60);
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  assert.equal(f.store.getState().tick, tickBeforePause);
  assert.equal(f.store.get(1).stats.touches, 0);
  assert.equal(f.store.get(1).stats.kicks, 0);

  f.system.handleGamePauseChange(false);
  f.tick();
  assert.equal(f.store.get(1).stats.touches, 1);
});

test("time and distance track native ticks while kickoff teleports add no running distance", () => {
  const f = createFixture({ roles: { 1: { isGoalkeeper: true } } });
  const player = f.addPlayer(1, { x: 100 });
  f.addPlayer(2, { team: 0, x: 100 });
  f.system.handleGameStart();
  f.tick();
  player.disc.pos = { x: 103, y: 4 };
  player.disc.speed = { x: 3, y: 4 };
  f.tick();
  const record = f.store.get(1);
  assert.equal(record.movement.distance, 5);
  assert.equal(record.movement.speed, 5);
  player.disc.pos = { x: 1000, y: 1000 };
  f.tick();
  assert.equal(record.movement.distance, 5);
  f.system.handlePositionsReset();
  player.disc.pos = { x: -500, y: 0 };
  f.room.gameState.state = 0;
  f.tick();
  assert.equal(record.movement.distance, 5);
  f.room.gameState.state = 1;
  player.disc.pos = { x: -497, y: 4 };
  f.tick();
  assert.equal(record.movement.distance, 10);
  assert.equal(record.time.onFieldTicks, 5);
  assert.equal(record.time.inPlayTicks, 4);
  assert.equal(record.time.goalkeeperTicks, 5);
  assert.equal(record.time.goalkeeperInPlayTicks, 4);
  assert.equal(f.store.get(2).time.onFieldTicks, 0);
  assert.equal(f.system.getSeconds(60), 1);
});

test("goal and positions reset keep match totals but clear ball ownership for kickoff", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  f.system.handlePlayerBallKick(1);
  f.system.handleTeamGoal(1);
  assert.equal(f.store.get(1).stats.goals, 1);
  assert.equal(f.store.getState().score.red, 1);
  f.system.handlePositionsReset();
  assert.equal(f.store.getState().ball.lastTouch, null);
  assert.equal(f.store.getState().ball.lastKick, null);
  assert.deepEqual(f.store.getState().ball.touchHistory, []);
  assert.equal(f.store.get(1).stats.goals, 1);
  assert.equal(f.store.get(1).stats.slides, 1);
  assert.equal(f.store.get(1).stats.kicks, 1);
  f.system.handleTeamGoal(2, null, null, 4);
  assert.equal(f.store.getState().score.blue, 0);
});

test('finished match copies geometric xG and pass-created xA into player statistics', () => {
  const f = createFixture({ roles: { 3: { isGoalkeeper: true } } });
  const passer = f.addPlayer(1, { team: 1, x: 0, y: 0 });
  const shooter = f.addPlayer(2, { team: 1, x: 200, y: 0 });
  f.addPlayer(3, { team: 2, x: 1380, y: 0 });
  f.system.handleGameStart();
  f.ball.pos = { x: 0, y: 0 };
  f.ball.speed = { x: 3, y: 0 };
  f.system.handlePlayerBallKick(passer.id);
  f.tick();
  for (let index = 0; index < 10; index += 1) {
    f.ball.pos.x += 20;
    f.tick();
  }
  f.system.handleCollisionDiscVsDisc(0, null, 7, shooter.id);
  shooter.disc.pos = { x: 1240, y: 0 };
  f.ball.pos = { x: 1250, y: 0 };
  f.ball.speed = { x: 5, y: 0 };
  f.system.handlePlayerBallKick(shooter.id);
  f.tick();
  const match = f.system.handleGameEnd(1);
  const passerRecord = match.players.find(player => player.playerId === passer.id);
  const shooterRecord = match.players.find(player => player.playerId === shooter.id);
  assert.ok(shooterRecord.stats.expectedGoals > 0);
  assert.equal(passerRecord.stats.expectedAssists, shooterRecord.stats.expectedGoals);
  assert.equal(shooterRecord.stats.expectedAssists, 0);
});

test("slide hooks track slide starts and player contacts without declaring a foul", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.addPlayer(2, { team: 2, x: 100 });
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  f.system.handleSlidePlayerCollision({ slidingPlayerId: 1, otherPlayerId: 2 });
  assert.equal(f.store.get(1).stats.slides, 1);
  assert.equal(f.store.get(1).stats.slidePlayerContacts, 1);
  assert.equal(f.store.get(1).stats.foulsCommitted, 0);
  assert.equal(f.store.get(2).stats.foulsSuffered, 0);
  assert.equal(f.store.get(1).last.slidePlayerContact.otherPlayerId, 2);
});

test("accepted foul decisions update foul and card match data", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.addPlayer(2, { team: 2, x: 100 });
  f.system.handleGameStart();
  assert.equal(f.system.handleFoul({
    offenderId: 1,
    victimId: 2,
    decision: { sanction: "yellow" },
  }), true);
  assert.equal(f.store.get(1).stats.foulsCommitted, 1);
  assert.equal(f.store.get(2).stats.foulsSuffered, 1);
  assert.equal(f.store.get(1).cards.yellow, 1);
  assert.equal(f.store.get(1).cards.red, 0);
});

test("gecerli tac kullanimi oyuncunun mac istatistigine eklenir", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();

  assert.equal(f.system.handleThrowInTaken({ throwerId: 1 }), true);
  assert.equal(f.store.get(1).stats.throwInsTaken, 1);
  assert.equal(f.system.handleThrowInTaken({ throwerId: 999 }), false);
});

test("gecerli korner kullanimi oyuncunun mac istatistigine eklenir", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();

  assert.equal(f.system.handleCornerTaken({ takerId: 1 }), true);
  assert.equal(f.store.get(1).stats.cornersTaken, 1);
  assert.equal(f.system.handleCornerTaken({ takerId: 999 }), false);
});

test("gecerli kale vurusu oyuncunun mac istatistigine eklenir", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();

  assert.equal(f.system.handleGoalKickTaken({ takerId: 1 }), true);
  assert.equal(f.store.get(1).stats.goalKicksTaken, 1);
  assert.equal(f.system.handleGoalKickTaken({ takerId: 999 }), false);
});

test("gecerli serbest vurus oyuncunun mac istatistigine eklenir", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();

  assert.equal(f.system.handleFreeKickTaken({ takerId: 1 }), true);
  assert.equal(f.store.get(1).stats.freeKicksTaken, 1);
  assert.equal(f.system.handleFreeKickTaken({ takerId: 999 }), false);
});

test("team changes reset positional samples without discarding a player's match totals", () => {
  const f = createFixture();
  const player = f.addPlayer(1, { x: 100 });
  f.system.handleGameStart();
  f.system.handleSlideStart(1);
  f.tick();
  player.team = { id: 2 };
  player.disc.pos.x = -100;
  f.system.handlePlayerTeamChange(1, 2);
  f.tick();
  const record = f.store.get(1);
  assert.equal(record.teamId, 2);
  assert.equal(record.stats.slides, 1);
  assert.equal(record.movement.distance, 0);
});

test("finished snapshot survives an immediate next match and is detached from callers", () => {
  const f = createFixture();
  f.addPlayer(1);
  f.system.handleGameStart();
  f.system.handlePlayerBallKick(1);
  f.system.handleTeamGoal(1);
  f.system.handleGameEnd(1);
  const finished = f.store.getLastMatch();
  assert.equal(finished.status, "finished");
  assert.equal(finished.reason, "ended");
  assert.equal(finished.winningTeamId, 1);
  assert.equal(finished.players[0].stats.goals, 1);

  f.system.handleGameStart();
  assert.notEqual(f.store.getState().matchId, finished.matchId);
  assert.equal(f.store.get(1).stats.goals, 0);
  assert.equal(f.store.getLastMatch().players[0].stats.goals, 1);
  finished.players[0].stats.goals = 999;
  assert.equal(f.store.getLastMatch().players[0].stats.goals, 1);
});

test("stop, stadium change and finalize close tracking without accepting late actions", () => {
  const f = createFixture();
  f.addPlayer(1);
  for (const [handler, reason] of [
    ["handleGameStop", "stopped"],
    ["handleStadiumChange", "stadium_changed"],
  ]) {
    f.system.handleGameStart();
    f.system.handleSlideStart(1);
    f.system[handler]();
    f.system.handleSlideStart(1);
    f.system.handlePlayerBallKick(1);
    assert.equal(f.store.getLastMatch().reason, reason);
    assert.equal(f.store.getLastMatch().players[0].stats.slides, 1);
    assert.equal(f.store.get(1).stats.kicks, 0);
  }
  f.system.handleGameStart();
  f.system.finalize();
  assert.equal(f.store.getState().status, "idle");
  assert.equal(f.store.get(1), null);
});

test('finish callbacks archive once and a fresh match cannot inherit previous telemetry', () => {
  const archives = [];
  const room = { players: [], gameState: { state: 1 }, getBall: () => null };
  const system = createPlayerMatchDataSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    onFinished: match => archives.push(match) });
  system.handleGameStart();
  system.handleGameEnd(1);
  system.handleGameStop();
  assert.equal(archives.length, 1);
  assert.equal(archives[0].telemetry.events.at(-1).type, 'match_end');
  system.handleGameStart();
  assert.equal(system.store.getState().telemetry, null);
  system.handleGameStop();
  assert.equal(archives.length, 2);
  assert.notEqual(archives[0].matchId, archives[1].matchId);
  assert.equal(archives[1].reason, 'stopped');
});

for (const kind of ['throw_in', 'corner', 'goal_kick', 'free_kick', 'offside', 'penalty']) {
  test(`a direct ${kind} goal has no pre-restart assist`, () => {
    const f = createFixture(); f.addPlayer(1); f.addPlayer(2); f.system.handleGameStart();
    f.system.handlePlayerBallKick(1);
    f.system.handleRestartTaken(2, kind);
    f.system.handlePlayerBallKick(2); f.system.handleTeamGoal(1);
    assert.equal(f.store.get(1).stats.assists, 0);
    assert.equal(f.store.getState().lastGoal.assistId, null);
    assert.equal(f.store.get(2).stats.goals, 1);
    f.system.finalize();
  });
}
test('a restart passed to a teammate can still produce a legitimate assist', () => {
  const f = createFixture(); f.addPlayer(1); f.addPlayer(2); f.system.handleGameStart();
  f.system.handleRestartTaken(1, 'corner');
  f.system.handlePlayerBallKick(1); f.system.handlePlayerBallKick(2); f.system.handleTeamGoal(1);
  assert.equal(f.store.get(1).stats.assists, 1);
  assert.equal(f.store.getState().lastGoal.assistId, 1);
  f.system.finalize();
});
