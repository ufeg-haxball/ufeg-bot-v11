const test = require('node:test');
const assert = require('node:assert/strict');
const { createOffsideSystem } = require('../../src/football/rules/offside.system');

function fixture(teamId = 1) {
  const direction = teamId === 1 ? 1 : -1;
  const make = (id, team, x, y = 0) => ({ id, name: `Player${id}`, team: { id: team },
    disc: { pos: { x: x * direction, y }, speed: { x: 0, y: 0 }, radius: 15 } });
  const players = [make(1, teamId, 0), make(2, teamId, 600),
    make(3, 3 - teamId, 400), make(4, 3 - teamId, 1500), make(5, teamId, 800)];
  const ball = { pos: { x: 10 * direction, y: 0 }, speed: { x: 0, y: 0 }, radius: 7.8 };
  const room = { players, stadium: {}, gameState: {}, getBall: () => ball,
    getPlayer: id => players.find(p => p.id === id),
    setPlayerDiscProperties(id, p) { Object.assign(this.getPlayer(id).disc.pos,
      Number.isFinite(p.x) ? { x: p.x, y: p.y } : {}); },
    setDiscProperties(_id, p) { if (Number.isFinite(p.x)) ball.pos = { x: p.x, y: p.y }; },
    sendAnnouncement() {},
  };
  const system = createOffsideSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    lineSystem: { show() {}, hide() {} }, config: { reviewPauseMs: 0, restartArea: { enabled: false } } });
  const kick = id => {
    ball.pos = { x: room.getPlayer(id).disc.pos.x + 10 * direction, y: room.getPlayer(id).disc.pos.y };
    return system.handlePlayerBallKick(id);
  };
  const touch = id => system.handleCollisionDiscVsDisc(0, null, 100 + id, id);
  return { room, system, players, ball, kick, touch, direction };
}

for (const team of [1, 2]) {
  test(`V11 team ${team}: second-last opponent counts even with a keeper behind the receiver`, () => {
    const f = fixture(team); f.kick(1);
    assert.equal(f.system.state.active, false, 'being in an offside position alone is not an offence');
    f.touch(2);
    assert.equal(f.system.state.event.defenderId, 3);
    assert.equal(f.system.state.event.receiverId, 2);
  });

  test(`V11 team ${team}: level with the second-last opponent is onside`, () => {
    const f = fixture(team); f.players[1].disc.pos.x = 400 * f.direction;
    f.kick(1); f.touch(2); assert.equal(f.system.state.active, false);
  });

  test(`V11 team ${team}: freeze positions at the teammate's touch, not reception`, () => {
    const f = fixture(team); f.players[1].disc.pos.x = 300 * f.direction;
    f.kick(1); f.players[1].disc.pos.x = 700 * f.direction;
    f.touch(2); assert.equal(f.system.state.active, false);
  });

  test(`V11 team ${team}: restart is at involvement after returning to own half`, () => {
    const f = fixture(team); f.kick(1);
    f.players[1].disc.pos = { x: -100 * f.direction, y: 70 };
    f.touch(2);
    assert.deepEqual(f.system.state.event.receiverPositionAtPass, { x: 600 * f.direction, y: 0 });
    assert.deepEqual(f.system.state.event.restartPosition, { x: -100 * f.direction, y: 70 });
  });

  test(`V11 team ${team}: own half and a receiver behind the ball are onside`, () => {
    for (const [passer, receiver] of [[-300, -50], [800, 600]]) {
      const f = fixture(team);
      f.players[0].disc.pos.x = passer * f.direction;
      f.players[1].disc.pos.x = receiver * f.direction;
      f.kick(1); f.touch(2); assert.equal(f.system.state.active, false);
    }
  });
}

for (const [position, expected] of [
  [{ x: 1480, y: 220 }, { x: 1295, y: 220 }],
  [{ x: -1500, y: -180 }, { x: -1295, y: -180 }],
  [{ x: 600, y: 950 }, { x: 600, y: 900 }],
  [{ x: 600, y: -950 }, { x: 600, y: -900 }],
  [{ x: 1295, y: 900 }, { x: 1295, y: 900 }],
  [{ x: -1295, y: -900 }, { x: -1295, y: -900 }],
  [{ x: 600, y: 300 }, { x: 600, y: 300 }],
]) {
  test(`V11 custom offside restart clamps (${position.x}, ${position.y}) to penalty-spot X and field Y bounds`, () => {
    const f = fixture(); f.kick(1);
    f.players[1].disc.pos = { ...position };
    f.touch(2);
    assert.deepEqual(f.system.state.event.touchPosition, position);
    assert.deepEqual(f.system.state.event.restartPosition, expected);
    assert.deepEqual(f.ball.pos, expected);
  });
}

for (const restart of ['goal_kick', 'throw_in', 'corner']) {
  test(`V11 direct ${restart} is exempt; a teammate's next pass is evaluated normally`, () => {
    const f = fixture(); f.system.handleRestartTaken(1, restart); f.kick(1);
    f.touch(2); assert.equal(f.system.state.active, false);
    f.touch(5); assert.equal(f.system.state.event.receiverId, 5);
  });
}

test('V11 a defender ricochet preserves the original offside evidence', () => {
  const f = fixture(); f.kick(1);
  const pass = f.system.state.pendingPass;
  f.touch(3); assert.equal(f.system.state.pendingPass, pass);
  f.touch(2); assert.equal(f.system.state.active, true);
});

test('V11 a deliberate defender kick starts a new phase of play', () => {
  const f = fixture(); f.kick(1); f.kick(3); f.touch(2);
  assert.equal(f.system.state.active, false);
  assert.equal(f.system.state.pendingPass.passerId, 3);
});

test('V11 a penalty has no blanket offside exemption', () => {
  const f = fixture(); f.system.handlePenaltyTaken(1); f.kick(1); f.touch(2);
  assert.equal(f.system.state.active, true);
});

test('V11 fewer than two opponents cannot keep an attacker onside behind the lone defender', () => {
  const f = fixture(); f.players.splice(2, 1); f.kick(1); f.touch(2);
  assert.equal(f.system.state.active, true);
});

test('V11 a deliberate save preserves offside even when the defender uses kick', () => {
  const f = fixture(); f.kick(1); const pass = f.system.state.pendingPass;
  f.players[2].disc.pos.x = 1300;
  f.ball.speed = { x: 5, y: 0 }; f.kick(3);
  assert.equal(f.system.state.pendingPass, pass);
  f.touch(2); assert.equal(f.system.state.active, true);
});

test('V11 sustained controlled defender possession resets a deflected attacking pass', () => {
  const f = fixture(); f.kick(1);
  f.ball.pos = { x: 422.8, y: 0 };
  f.system.handleGameTick();
  assert.equal(f.system.state.pendingPass.passerId, 1);
  for (let i = 0; i < 16; i++) f.system.handleGameTick();
  assert.equal(f.system.state.pendingPass.passerId, 3);
  f.touch(2); assert.equal(f.system.state.active, false);
});

test('V11 challenging an opponent for the ball is active involvement without an attacker ball touch', () => {
  const f = fixture(); f.kick(1);
  f.ball.pos = { x: 620, y: 0 };
  f.players[2].disc.pos = { x: 630, y: 0 };
  f.system.handleCollisionDiscVsDisc(102, 2, 103, 3);
  assert.equal(f.system.state.event.receiverId, 2);
});

test('V11 a passive offside player colliding away from the ball does not stop play', () => {
  const f = fixture(); f.kick(1);
  f.system.handleCollisionDiscVsDisc(102, 2, 103, 3);
  assert.equal(f.system.state.active, false);
});
