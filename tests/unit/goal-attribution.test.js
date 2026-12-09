const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerMatchDataSystem } = require('../../src/football/match/player-match-data.system');

function fixture() {
  const players = [1, 2, 3, 4].map(id => ({ id, name: `P${id}`, auth: `auth-${id}`,
    team: id === 2 ? 2 : 1,
    disc: { pos: { x: -1300, y: 600 }, speed: { x: 0, y: 0 }, radius: 15 } }));
  const ball = { pos: { x: 1000, y: 0 }, speed: { x: 8, y: 0 },
    gravity: { x: 0, y: 0 }, damping: 0.99, radius: 8 };
  const room = { players, gameState: { state: 1 },
    getPlayer: id => players.find(p => p.id === id), getBall: () => ball };
  const system = createPlayerMatchDataSystem({ getRoom: () => room, getCurrentMapType: () => 'match' });
  system.handleGameStart();
  const away = id => { room.getPlayer(id).disc.pos = { x: -1300, y: 600 }; };
  return { players, ball, room, system, store: system.store, away,
    kick(id, speed = { x: 8, y: 0 }) {
      room.getPlayer(id).disc.pos = { x: ball.pos.x - 25, y: ball.pos.y };
      ball.speed = { ...speed };
      system.handlePlayerBallKick(id);
      away(id);
      system.captureBallMotion();
    },
    collide(id, after, reverse = false) {
      ball.speed = { ...after };
      if (reverse) system.handleCollisionDiscVsDisc(10, id, 0, null);
      else system.handleCollisionDiscVsDisc(0, null, 10, id);
    },
    advance(n) { for (let i = 0; i < n; i++) system.handleGameTick(); },
    goal(team = 1) { system.handleTeamGoal(team); return system.store.getState().lastGoal; } };
}

test('a glancing opponent deflection keeps the shooter and original assist, but raw last touch is still the defender', () => {
  const f = fixture();
  f.kick(4); f.kick(1);
  f.collide(2, { x: 7.85, y: 0.05 });
  assert.equal(f.store.getState().ball.lastTouch.playerId, 2);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 1);
  const goal = f.goal();
  assert.equal(goal.scorerId, 1);
  assert.equal(goal.assistId, 4);
  assert.equal(goal.ownGoal, false);
  assert.equal(f.store.get(1).stats.goals, 1);
  assert.equal(f.store.get(2).stats.ownGoals, 0);
  assert.equal(f.store.get(4).stats.assists, 1);
});

test('light teammate contact does not steal a goal or create a false assist', () => {
  const f = fixture();
  f.kick(1);
  f.collide(3, { x: 7.9, y: 0.1 }, true);
  const goal = f.goal();
  assert.equal(goal.scorerId, 1);
  assert.equal(goal.assistId, null);
  assert.equal(f.store.get(3).stats.goals, 0);
  assert.equal(f.store.get(3).stats.assists, 0);
});

test('a meaningful teammate body redirection earns the goal without needing the kick button', () => {
  const f = fixture();
  f.ball.pos.x = 1200;
  f.kick(1);
  f.collide(3, { x: 5, y: 2 });
  const goal = f.goal();
  assert.equal(goal.scorerId, 3);
  assert.equal(goal.assistId, 1);
  assert.equal(f.store.get(3).stats.kicks, 0);
});

test('even a tiny defender touch is an own goal if it turns an off-target ball into a goal', () => {
  const f = fixture();
  f.ball.pos.y = 161;
  f.kick(1);
  f.collide(2, { x: 8, y: -0.05 });
  const goal = f.goal();
  assert.equal(goal.scorerId, 2);
  assert.equal(goal.ownGoal, true);
  assert.equal(goal.assistId, null);
});

test('a substantial save that deflects an on-target shot in is not charged as an own goal', () => {
  const f = fixture();
  f.kick(1);
  f.collide(2, { x: 4, y: 1 });
  const goal = f.goal();
  assert.equal(goal.scorerId, 1);
  assert.equal(goal.ownGoal, false);
});

test('new intentional kicks replace shot ownership, including a defender kicking into their own net', () => {
  for (const id of [2, 3]) {
    const f = fixture();
    f.kick(1); f.kick(id);
    const goal = f.goal();
    assert.equal(goal.scorerId, id);
    assert.equal(goal.ownGoal, id === 2);
  }
});

test('a defender establishing control breaks the old shot and assist chain', () => {
  const f = fixture();
  f.kick(4); f.kick(1);
  f.ball.speed = { x: 0.5, y: 0 };
  f.players[1].disc.pos = { x: f.ball.pos.x + 23, y: 0 };
  f.collide(2, f.ball.speed);
  f.advance(14);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 1);
  f.advance(1);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 2);
  const goal = f.goal();
  assert.equal(goal.ownGoal, true);
  assert.equal(goal.assistId, null);
});

test('contested slow contact cannot establish control simply by player-array order', () => {
  const f = fixture();
  f.kick(1);
  f.ball.speed = { x: 0, y: 0 };
  f.players[1].disc.pos = { x: f.ball.pos.x + 23, y: 0 };
  f.players[2].disc.pos = { x: f.ball.pos.x - 23, y: 0 };
  f.collide(2, f.ball.speed);
  f.advance(30);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 1);
});

test('multiple same-tick slight deflections do not change the goal owner', () => {
  const f = fixture();
  f.kick(1);
  f.collide(3, { x: 7.95, y: 0.04 });
  f.collide(2, { x: 7.9, y: 0.05 });
  f.collide(3, { x: 7.8, y: 0.03 });
  assert.equal(f.store.getState().ball.lastTouch.playerId, 3);
  assert.equal(f.goal().scorerId, 1);
});

test('restart, new match and position reset cannot inherit pre-restart goal ownership or assists', () => {
  for (const reset of ['positions', 'restart', 'newMatch']) {
    const f = fixture();
    f.kick(4); f.kick(1); f.collide(2, { x: 7.9, y: 0 });
    if (reset === 'positions') f.system.handlePositionsReset();
    else if (reset === 'restart') f.system.handleRestartTaken(3, 'corner');
    else f.system.handleGameStart();
    f.kick(3);
    const goal = f.goal();
    assert.equal(goal.scorerId, 3);
    assert.equal(goal.assistId, null);
  }
});

test('unmeasured contacts preserve attribution, and a disconnected scorer still receives their goal', () => {
  const f = fixture();
  f.kick(1);
  f.ball.pos.x = 1350; // A scripted jump invalidates the pre-contact sample.
  f.collide(2, { x: 5, y: 0 });
  f.system.handlePlayerLeave(f.players[0]);
  f.room.players.splice(0, 1);
  assert.equal(f.goal().scorerName, 'P1');
  assert.equal(f.store.getHistorical(1).stats.goals, 1);
});

test('control grace pauses with the match', () => {
  const f = fixture();
  f.kick(1);
  f.ball.speed = { x: 0.5, y: 0 };
  f.players[1].disc.pos = { x: f.ball.pos.x + 23, y: 0 };
  f.collide(2, f.ball.speed);
  f.advance(10);
  f.system.handleGamePauseChange(true);
  f.advance(60);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 1);
  f.system.handleGamePauseChange(false);
  f.advance(5);
  assert.equal(f.store.getState().ball.goalTouch.playerId, 2);
});

test('goal-mouth prediction reads the actual stadium geometry rather than a generic goal width', () => {
  const f = fixture();
  f.room.stadium = { goals: [{ team: { id: 2 }, p0: { x: 1300, y: -40 }, p1: { x: 1300, y: 40 } }] };
  f.ball.pos.y = 50;
  f.kick(1);
  f.collide(2, { x: 8, y: -0.4 });
  assert.equal(f.goal().ownGoal, true);
});

test('mirrored left-goal shots preserve their shooter through slight deflections too', () => {
  const f = fixture();
  for (const p of f.players) p.team = 3 - p.team;
  f.ball.pos.x = -1000;
  f.system.handleGameStart();
  f.kick(1, { x: -8, y: 0 });
  f.collide(2, { x: -7.9, y: 0.05 });
  const goal = f.goal(2);
  assert.equal(goal.scorerId, 1);
  assert.equal(goal.ownGoal, false);
});
