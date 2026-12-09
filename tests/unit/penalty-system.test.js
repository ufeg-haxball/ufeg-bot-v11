const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { createPenaltySystem, getPenaltyDiscId, configurePenaltyStadium } = require('../../src/football/rules/penalty.system');
const defaults = require('../../config/rules/penalty.config');

function fixture(side = 'left', options = {}) {
  const direction = side === 'left' ? -1 : 1;
  const defending = side === 'left' ? 1 : 2;
  const stadium = loadMatchStadium(API.Utils);
  const players = [
    { id: 1, name: 'Taker', team: 3 - defending },
    { id: 2, name: 'Keeper', team: defending },
    { id: 3, name: 'Other attacker', team: 3 - defending },
    { id: 4, name: 'Other defender', team: defending },
  ].map(p => ({ ...p, disc: { pos: { x: direction * 1000, y: 100 }, speed: { x: 0, y: 0 },
    radius: 15, invMass: 0.5, cGroup: p.team === 1 ? 2 : 4 } }));
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 2, y: 1 }, gravity: { x: 0, y: 0 }, invMass: 1.5 };
  const writes = [], taken = [], cancelled = [], expired = [];
  const room = { players, stadium, gameState: { state: 1 },
    getPlayer: id => players.find(p => p.id === id), getBall: () => ball,
    setPlayerDiscProperties(id, values) { const d = this.getPlayer(id)?.disc; if (d) update(d, values); writes.push({ id, values }); },
    setDiscProperties(id, values) { update(id === 0 ? ball : stadium.discs[id], values); writes.push({ discId: id, values }); },
    sendAnnouncement() {} };
  function update(d, v) {
    if ('x' in v) d.pos.x = v.x; if ('y' in v) d.pos.y = v.y;
    if ('xspeed' in v) d.speed.x = v.xspeed; if ('yspeed' in v) d.speed.y = v.yspeed;
    if ('cGroup' in v) d.cGroup = v.cGroup; if ('radius' in v) d.radius = v.radius;
  }
  const system = createPenaltySystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    OperationType: { SendInput: 3 }, getGoalkeeper: () => 2, onTaken: e => taken.push(e), onCancelled: e => cancelled.push(e),
    onExpired: e => expired.push(e), ...options });
  const award = () => system.awardPenalty({ side, teamId: 3 - defending, victimId: 1, foulId: 7 });
  return { side, room, players, ball, writes, taken, cancelled, expired, system, award,
    advance(n) { for (let i = 0; i < n; i++) system.handleGameTick(); } };
}

test('ordinary warmup never awards a penalty', () => {
  const f = fixture('right', { getCurrentMapType: () => 'warmup' });
  assert.equal(f.award(), false);
  assert.equal(f.system.state.restart, null);
});

for (const side of ['left', 'right']) test(`${side} taker alone gains the additional barriers until first contact`, () => {
  const f = fixture(side), flag = defaults.flags[`${side}Taker`];
  const oppositeFlag = defaults.flags[`${side === 'left' ? 'right' : 'left'}Taker`];
  for (const value of defaults.sides[side].takerColors) {
    const segments = f.room.stadium.segments.filter(s => s.color === value);
    assert.ok(segments.length, `missing ${value.toString(16)} barrier`);
    assert.ok(segments.every(s => (s.cMask & flag) && !(s.cMask & oppositeFlag)));
  }
  assert.equal(f.award(), true);
  assert.ok(f.players[0].disc.cGroup & flag);
  assert.ok(f.players.slice(1).every(p => !(p.disc.cGroup & (flag | oppositeFlag))));
  f.advance(300);
  assert.ok(f.players[0].disc.cGroup & flag, 'barriers remain after waiting ends');
  f.players[0].disc.pos = { ...f.ball.pos, y: 22 };
  f.system.handleCollisionDiscVsDisc(0, null, 9, 1);
  assert.ok(f.players.every(p => !(p.disc.cGroup & (flag | oppositeFlag))));
  f.award(); f.system.resetAll();
  assert.ok(f.players.every(p => p.disc.cGroup === (p.team === 1 ? 2 : 4)));
});

test('penalty award and ready phases do not announce wait or permission messages', () => {
  const f = fixture();
  const messages = [];
  f.room.sendAnnouncement = message => messages.push(message);
  f.players[0].name = '[1] Taker';
  f.award(); f.advance(300);
  assert.deepEqual(messages, []);
});

for (const side of ['left', 'right']) test(`${side} timeout requires x progress beyond thirty units`, () => {
  const f = fixture(side); f.award(); f.advance(300 + 1199);
  f.ball.pos.x += 30.01; f.ball.pos.y += 100; f.ball.speed.y = 1;
  f.advance(120);
  assert.equal(f.expired.length, 0);
  assert.equal(f.system.isRestartActive(), true);
  f.ball.pos.x = defaults.sides[side].ball.x - 30;
  f.advance(1);
  assert.equal(f.expired[0].reason, 'penalty_timeout');
});

for (const side of ['left', 'right']) test(`${side} sideways-only movement still expires at the take deadline`, () => {
  const f = fixture(side); f.award(); f.advance(300);
  f.ball.pos.y += 200; f.ball.speed.y = 1;
  f.advance(1200);
  assert.equal(f.expired[0].reason, 'penalty_timeout');
});

for (const side of ['left', 'right']) test(`${side} first native taker contact finishes the penalty without requiring a kick`, () => {
  const f = fixture(side); f.award();
  f.players[0].disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 22 };
  assert.equal(f.system.handleCollisionDiscVsDisc(0, null, 9, 1), false);
  f.advance(300);
  assert.equal(f.system.handleCollisionDiscVsDisc(0, null, 9, 2), false);
  assert.equal(f.system.handleCollisionDiscVsDisc(5, null, 9, 1), false);
  f.players[0].disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 22 };
  f.ball.speed = { x: side === 'left' ? -0.2 : 0.2, y: 0 };
  const velocity = { ...f.ball.speed };
  assert.equal(f.system.handleCollisionDiscVsDisc(9, 1, 0, null), true);
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.taken.length, 1);
  assert.equal(f.taken[0].kind, 'contact');
  assert.deepEqual(f.ball.speed, velocity);
  assert.equal(f.ball.invMass, 1.5);
  f.ball.pos.x += side === 'left' ? -15 : 15;
  f.advance(1800);
  assert.equal(f.expired.length, 0);
  assert.equal(f.system.handlePlayerBallKick(1), false);
  assert.equal(f.taken.length, 1);
  for (const p of f.players) assert.equal(p.disc.cGroup, p.team === 1 ? 2 : 4);
});

test('paused penalty dribbles do not release and a departed taker cannot leave a pending shot', () => {
  const released = [];
  const f = fixture('left', { onShotReleased: event => released.push(event) });
  const contact = () => {
    f.award(); f.advance(300);
    f.players[0].disc.pos = { ...f.ball.pos, y: 22 };
    f.system.handleCollisionDiscVsDisc(0, null, 9, 1);
    f.ball.pos.x -= 15;
  };
  contact();
  f.system.handleGamePauseChange(true); f.advance(60);
  assert.equal(released.length, 0);
  f.system.handleGamePauseChange(false); f.advance(1);
  assert.equal(released.length, 1);
  assert.equal(released[0].automatic, true);
  contact();
  f.system.handlePlayerLeave(1);
  assert.equal(f.system.isShotActiveFor(1), false);
  f.advance(60);
  assert.equal(released.length, 1);
});

for (const side of ['left', 'right']) {
  test(`${side} contact starts a short dribble and a subsequent kick gains proportional power`, () => {
    const released = [];
    const f = fixture(side, { onShotReleased: event => released.push(event) });
    f.award(); f.advance(300);
    f.players[0].disc.pos = { ...f.ball.pos, y: 22 };
    f.system.handleCollisionDiscVsDisc(0, null, 9, 1);
    assert.equal(f.system.isShotActiveFor(1), true);
    const direction = side === 'left' ? -1 : 1;
    f.ball.pos.x += 5 * direction;
    f.players[0].disc.pos = { ...f.ball.pos, y: 22 };
    f.ball.speed = { x: direction, y: 0 }; f.advance(1);
    f.ball.speed.x = direction * 7.05; // Simulate the native kick impulse.
    assert.equal(f.system.handlePlayerBallKick(1), true);
    assert.ok(Math.abs(Math.abs(f.ball.speed.x) - 7.4025) < 1e-8);
    assert.equal(released.length, 1);
    assert.equal(released[0].dribbledDistance, 5);
    assert.equal(f.taken.length, 1, 'contact and kick consume only one penalty');
    assert.equal(f.system.isShotActiveFor(1), false);
  });

  test(`${side} penalty uses exact spots, selective barriers and unchanged masses`, () => {
    const f = fixture(side);
    const layout = defaults.sides[side];
    assert.equal(f.award(), true);
    assert.deepEqual(f.ball.pos, layout.ball);
    assert.deepEqual(f.players[0].disc.pos, layout.taker);
    assert.deepEqual(f.players[1].disc.pos, layout.keeper);
    for (const p of f.players.slice(2)) {
      assert.ok(p.disc.pos.x < layout.area.minX || p.disc.pos.x > layout.area.maxX
        || p.disc.pos.y < layout.area.minY || p.disc.pos.y > layout.area.maxY);
      assert.ok(p.disc.cGroup & f.system.state.restart.areaFlag);
    }
    assert.equal(f.players[0].disc.cGroup & f.system.state.restart.areaFlag, 0);
    assert.equal(f.players[1].disc.cGroup & f.system.state.restart.areaFlag, 0);
    assert.ok(f.players[1].disc.cGroup & f.system.state.restart.keeperFlag);
    assert.equal(f.writes.some(w => 'invMass' in w.values), false);
    assert.equal(f.ball.invMass, 1.5);
  });
}

for (const side of ['left', 'right']) {
  test(`${side} penalty does not repeatedly project tracked players or stop their movement`, () => {
    const f = fixture(side);
    f.award();
    const other = f.players[2];
    // This spot is outside the straight native front segment but within the
    // conservative placement rectangle. It must remain available to move in.
    other.disc.pos = { x: (side === 'left' ? -1 : 1) * 950, y: 300 };
    other.disc.speed = { x: 1, y: -2 };
    const position = { ...other.disc.pos };
    f.writes.length = 0;
    f.advance(360);
    assert.deepEqual(other.disc.pos, position);
    assert.deepEqual(other.disc.speed, { x: 1, y: -2 });
    assert.equal(f.writes.filter(w => w.id === other.id).length, 0);
    f.system.resetAll();
  });

  test(`${side} penalty places a newly joined disc outside once and retains its segment mask`, () => {
    const f = fixture(side);
    f.award();
    const entrant = { ...f.players[3], id: 5, disc: { ...f.players[3].disc,
      pos: { ...defaults.sides[side].ball }, speed: { x: 2, y: 0 },
      cGroup: f.players[3].team === 1 ? 2 : 4 } };
    f.players.push(entrant);
    f.advance(1);
    const area = defaults.sides[side].area;
    assert.ok(entrant.disc.pos.x < area.minX || entrant.disc.pos.x > area.maxX
      || entrant.disc.pos.y < area.minY || entrant.disc.pos.y > area.maxY);
    assert.ok(entrant.disc.cGroup & f.system.state.restart.areaFlag);
    f.writes.length = 0;
    f.advance(60);
    assert.equal(f.writes.filter(w => w.id === entrant.id).length, 0);
    f.system.resetAll();
  });
}

test('circle blocks only the taker for five active seconds; pause freezes countdown', () => {
  const f = fixture(); f.award();
  const marker = f.room.stadium.discs[getPenaltyDiscId(f.room.stadium)];
  assert.equal(marker.radius, 90);
  assert.ok(f.players[0].disc.cGroup & marker.cMask);
  assert.equal(f.players[1].disc.cGroup & marker.cMask, 0);
  f.advance(299);
  assert.equal(f.system.state.restart.phase, 'waiting');
  f.system.handleGamePauseChange(true); f.advance(100);
  assert.equal(marker.radius, 90);
  f.system.handleGamePauseChange(false); f.advance(1);
  assert.equal(marker.radius, 0);
  assert.equal(f.system.state.restart.phase, 'ready');
});

test('missing goalkeeper falls back by defender, midfielder and forward role priority', () => {
  const f = fixture('left', {
    getGoalkeeper: () => null,
    getPlayerRole: id => ({ 2: 'forward', 4: 'defender' })[id] ?? null,
  });
  assert.equal(f.award(), true);
  assert.equal(f.system.state.restart.keeperId, 4);
  assert.deepEqual(f.players[3].disc.pos, defaults.sides.left.keeper);
});

test('early kick does not consume penalty; taker kick restores all groups and marker', () => {
  const f = fixture(); f.award();
  const early = { byId: 1, input: 24 };
  f.system.handleOperationReceived(3, early);
  assert.equal(early.input, 8);
  assert.equal(f.system.handlePlayerBallKick(1), false);
  f.advance(300);
  const wrong = { byId: 2, input: 16 };
  f.system.handleOperationReceived(3, wrong);
  assert.equal(wrong.input, 0);
  const valid = { byId: 1, input: 24 };
  f.system.handleOperationReceived(3, valid);
  assert.equal(valid.input, 24);
  assert.equal(f.system.handlePlayerBallKick(1), false, 'kicking a different disc away from the main ball must not consume the penalty');
  f.players[0].disc.pos = { ...f.ball.pos, x: f.ball.pos.x + 24 };
  assert.equal(f.system.handlePlayerBallKick(1), true);
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.taken.length, 1);
  for (const p of f.players) assert.equal(p.disc.cGroup, p.team === 1 ? 2 : 4);
});

test('keeper departure preserves the penalty and original expiry', () => {
  const f = fixture(); f.award();
  f.system.handlePlayerLeave(2);
  assert.equal(f.system.isRestartActive(), true);
  f.advance(300);
  f.advance(1199);
  assert.equal(f.expired.length, 0);
  f.system.handleGamePauseChange(true);
  f.advance(60);
  assert.equal(f.expired.length, 0);
  f.system.handleGamePauseChange(false);
  f.advance(1);
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.expired.length, 1);
  assert.equal(f.expired[0].side, 'left');
  for (const p of f.players) assert.equal(p.disc.cGroup, p.team === 1 ? 2 : 4);
});

for (const side of ['left', 'right']) {
  for (const ready of [false, true]) {
    test(side + ' taker departure immediately releases penalty for goal kick, ready=' + ready, () => {
      const f = fixture(side); f.award();
      if (ready) f.advance(300);
      f.players.splice(0, 1);
      f.system.handlePlayerLeave({ id: 1 });
      assert.equal(f.system.isRestartActive(), false);
      assert.deepEqual(f.expired, [{ side, reason: 'penalty_taker_left' }]);
      assert.equal(f.taken.length, 0);
      for (const p of f.players) assert.equal(p.disc.cGroup, p.team === 1 ? 2 : 4);
      f.advance(2000);
      assert.equal(f.expired.length, 1);
    });
  }
}

test('keeper departure does not change remaining shot time and taker can shoot at the replacement keeper', () => {
  const f = fixture(); f.award(); f.advance(420);
  const remaining = f.system.state.restart.takeTicks;
  f.players.splice(1, 1);
  f.system.handlePlayerLeave(2);
  assert.equal(f.system.state.restart.keeperId, 4);
  assert.equal(f.system.state.restart.takeTicks, remaining);
  f.players[0].disc.pos = { ...f.ball.pos, x: f.ball.pos.x + 24 };
  assert.equal(f.system.handlePlayerBallKick(1), true);
  assert.equal(f.taken.length, 1);
  assert.equal(f.expired.length, 0);
});

for (const side of ['left', 'right']) for (const ready of [false, true]) {
  test(`${side} red-card keeper replacement preserves penalty state, ready=${ready}`, () => {
    const blocked = new Set();
    const f = fixture(side, { isPlayerBlocked: id => blocked.has(id), getPlayerRole: () => 'defender' });
    f.award(); f.advance(ready ? 420 : 120);
    const restart = f.system.state.restart;
    const before = { remainingTicks: restart.remainingTicks, takeTicks: restart.takeTicks,
      phase: restart.phase, takerId: restart.takerId, foulId: restart.foulId };
    const spot = { ...f.ball.pos };
    blocked.add(2);
    f.players[1].disc.pos = { x: 700, y: 975 };
    f.system.handlePlayerUnavailable(2);
    assert.equal(f.system.state.restart, restart);
    assert.equal(restart.keeperId, 4);
    assert.deepEqual(f.players[3].disc.pos, defaults.sides[side].keeper);
    assert.deepEqual(f.players[1].disc.pos, { x: 700, y: 975 });
    for (const [key, value] of Object.entries(before)) assert.equal(restart[key], value, key);
    assert.deepEqual(f.ball.pos, spot);
    assert.ok(f.players[3].disc.cGroup & restart.keeperFlag);
    assert.equal(f.players[3].disc.cGroup & restart.areaFlag, 0);
    f.advance(1);
    assert.equal(restart.keeperId, 4);
    assert.equal(f.expired.length, 0);
    assert.equal(f.taken.length, 0);
  });
}

test('replacement excludes sent-off and benched keepers and follows defender, midfield, forward priority', () => {
  const blocked = new Set([2]);
  const roles = { 2: 'goalkeeper', 4: 'forward', 5: 'midfielder', 6: 'defender', 7: 'goalkeeper' };
  const f = fixture('left', { isPlayerBlocked: id => blocked.has(id), getPlayerRole: id => roles[id] });
  for (const id of [5, 6, 7]) f.players.push({ ...f.players[3], id,
    disc: { ...f.players[3].disc, pos: { x: -900, y: 100 } } });
  blocked.add(7); // Waiting on the substitution bench.
  f.award();
  assert.equal(f.system.state.restart.keeperId, 6);
  blocked.add(6); f.system.handlePlayerUnavailable(6);
  assert.equal(f.system.state.restart.keeperId, 5);
  blocked.add(5); f.system.handlePlayerUnavailable(5);
  assert.equal(f.system.state.restart.keeperId, 4);
  f.system.handlePlayerLeave(4);
  assert.equal(f.system.state.restart.keeperId, null);
  assert.equal(f.system.isRestartActive(), true);
});

test('stadium configuration is idempotent and keeps goal-kick collision masks', () => {
  const s = loadMatchStadium(API.Utils);
  const count = s.discs.length;
  configurePenaltyStadium(s);
  assert.equal(s.discs.length, count);
  for (const segment of s.segments.filter(p => p.color === 0x100000)) {
    assert.ok(segment.cMask & 1073741824);
    assert.ok(segment.cMask & defaults.flags.leftArea);
  }
});

test('both penalty arcs and their endpoints use only the penalty layer', () => {
  const stadium = loadMatchStadium(API.Utils);
  configurePenaltyStadium(stadium);
  for (const [value, flag] of [[0x400000, defaults.flags.leftArea],
    [0x800000, defaults.flags.rightArea]]) {
    const arcs = stadium.segments.filter(segment => segment.color === value);
    assert.ok(arcs.length > 0);
    for (const arc of arcs) {
      assert.equal(arc.cMask, flag);
      for (const vertex of [arc.v0, arc.v1]) {
        assert.equal(vertex.cMask, flag);
        assert.equal(vertex.cGroup & 6, 6);
      }
    }
  }
});

for (const preservePause of [false, true]) test(`penalty cancellation preserves owned retry pause only when requested (${preservePause})`, () => {
  let retry;
  const f = fixture('left', { scheduleTimeout(fn) { retry = fn; return 1; }, cancelTimeout() {} });
  const pauses = [];
  f.room.setGamePaused = value => { pauses.push(value); f.system.handleGamePauseChange(value); };
  f.award(); f.advance(300);
  f.players[0].disc.pos = { x: f.ball.pos.x + 60, y: 0 };
  f.players[0].disc.speed = { x: -2, y: 0 }; f.advance(2);
  f.players[0].disc.speed = { x: -.5, y: 0 }; f.advance(6);
  assert.equal(f.system.state.restart.phase, 'retry');
  f.system.resetAll({ preservePause });
  assert.deepEqual(pauses, preservePause ? [true] : [true, false]);
  assert.equal(f.system.state.restart, null);
  const before = structuredClone(f.ball.pos); retry();
  assert.deepEqual(f.ball.pos, before); assert.equal(f.system.state.restart, null);
});

test('clear close-range slowdown pauses two seconds, retries once, then forfeits', () => {
  let retry, delay;
  const f = fixture('left', {
    scheduleTimeout(fn, ms) { retry = fn; delay = ms; return 1; },
    cancelTimeout() { retry = null; },
  });
  const pauses = [];
  f.room.setGamePaused = value => { pauses.push(value); f.system.handleGamePauseChange(value); };
  f.award(); f.advance(300);
  const approach = () => {
    f.players[0].disc.pos = { x: f.ball.pos.x + 60, y: 0 };
    f.players[0].disc.speed = { x: -2, y: 0 };
    f.advance(2);
    f.players[0].disc.speed = { x: -0.5, y: 0 };
    f.advance(6);
  };
  approach();
  assert.equal(f.system.state.restart.phase, 'retry');
  assert.deepEqual(pauses, [true]);
  assert.equal(delay, 2000);
  retry();
  assert.deepEqual(pauses, [true, false]);
  assert.equal(f.system.state.restart.phase, 'waiting');
  assert.equal(f.system.state.restart.runupWarnings, 1);
  assert.deepEqual(f.ball.pos, defaults.sides.left.ball);
  f.advance(300);
  approach();
  assert.equal(f.system.isRestartActive(), false);
  assert.deepEqual(f.expired, [{ side: 'left', reason: 'penalty_runup_repeat' }]);
  assert.deepEqual(pauses, [true, false]);
});
