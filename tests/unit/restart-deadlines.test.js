const test = require('node:test');
const assert = require('node:assert/strict');
const { createThrowInSystem } = require('../../src/football/rules/throw-in.system');
const { createCornerSystem, configureCornerStadium, getCornerDiscId } = require('../../src/football/rules/corner.system');
const { createGoalKickSystem } = require('../../src/football/rules/goal-kick.system');

function fixture(kind, language = 'tr') {
  const players = [1, 2, 3, 4, 5].map(id => ({ id, name: `P${id}`,
    team: { id: id === 5 ? 0 : id % 2 ? 1 : 2 },
    disc: { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 15, invMass: 0.5,
      cGroup: id % 2 ? 2 : 4, cMask: 63 } }));
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, gravity: { x: 0, y: 0 },
    radius: 7.8, color: 0xffffff, invMass: 1.5 };
  const stadium = configureCornerStadium({ discs: [{ color: -1, radius: 0 }], segments: [] });
  const messages = [], expired = [], taken = [], released = [];
  function properties(disc, props) {
    for (const [key, value] of Object.entries(props)) {
      if (key === 'x' || key === 'y') disc.pos[key] = value;
      else if (key === 'xspeed' || key === 'yspeed') disc.speed[key[0]] = value;
      else if (key === 'xgravity' || key === 'ygravity') disc.gravity[key[0]] = value;
      else disc[key] = value;
    }
  }
  const room = { players, stadium, gameState: { state: 1, pauseGameTickCounter: 0 },
    getPlayer: id => players.find(p => p.id === id), getPlayerDisc: id => players.find(p => p.id === id)?.disc,
    getBall: () => ball, getDisc: id => id === 0 ? ball : stadium.discs[id],
    setDiscProperties: (id, props) => properties(id === 0 ? ball : stadium.discs[id], props),
    setPlayerDiscProperties: (id, props) => properties(room.getPlayerDisc(id), props),
    sendAnnouncement: (...args) => messages.push(args) };
  const common = { getRoom: () => room, getCurrentMapType: () => 'match',
    getSession: () => ({ language }), restartPlayerInvMass: { begin() {}, end: kind => released.push(kind) },
    onCornerExpired: e => expired.push(e), onGoalKickExpired: e => expired.push(e),
    onThrowInTaken: e => taken.push(e), onCornerTaken: e => taken.push(e), onGoalKickTaken: e => taken.push(e) };
  const system = kind === 'throwIn' ? createThrowInSystem(common)
    : kind === 'corner' ? createCornerSystem(common) : createGoalKickSystem(common);
  function award(teamId = 1) {
    return kind === 'throwIn' ? system.awardThrowIn({ teamId, side: 'top', x: 30, reason: 'ball_out' })
      : kind === 'corner' ? system.awardCorner({ side: teamId === 1 ? 'right' : 'left', vertical: 'top' })
        : system.awardGoalKick({ side: teamId === 1 ? 'left' : 'right', vertical: 'top' });
  }
  return { system, room, ball, players, messages, expired, taken, released, award,
    area: stadium.discs[getCornerDiscId(stadium)],
    ticks(n) { for (let i = 0; i < n; i++) system.handleGameTick(); } };
}

for (const kind of ['throwIn', 'corner', 'goalKick']) {
  for (const teamId of [1, 2]) for (const language of ['tr', 'en']) {
    test(`${kind} team ${teamId} ${language}: twenty playing seconds, one private warning at five remaining`, () => {
      const f = fixture(kind, language); f.award(teamId); f.messages.length = 0;
      f.ticks(899); assert.equal(f.messages.length, 0);
      f.system.handleGamePauseChange(true); f.ticks(1500); f.system.handleGamePauseChange(false);
      f.room.gameState.pauseGameTickCounter = 1; f.ticks(1500);
      assert.equal(f.messages.length, 0); assert.equal(f.system.state.restart.elapsedTicks, 899);
      f.room.gameState.pauseGameTickCounter = 0; f.ticks(1);
      const expectedIds = f.players.filter(p => p.team.id === teamId).map(p => p.id);
      assert.deepEqual(f.messages.map(m => m[1]), expectedIds);
      const names = language === 'tr' ? { throwIn: 'taç atışını', corner: 'köşe vuruşunu', goalKick: 'kale vuruşunu' }
        : { throwIn: 'throw-in', corner: 'corner kick', goalKick: 'goal kick' };
      const team = language === 'tr' ? teamId === 1 ? 'Kırmızı' : 'Mavi' : teamId === 1 ? 'Red' : 'Blue';
      const message = language === 'tr' ? `${team} takım 5 saniye içinde ${names[kind]} kullanmalı`
        : `${team} team must take the ${names[kind]} within 5 seconds`;
      assert.ok(f.messages.every(m => m[0] === message));
      f.ticks(299); assert.equal(f.system.state.restart.elapsedTicks, 1199);
      const id = f.system.state.restart.id; f.ticks(1);
      if (kind === 'throwIn') {
        assert.equal(f.system.state.restart.teamId, 3 - teamId);
        assert.notEqual(f.system.state.restart.id, id);
        assert.equal(f.system.state.restart.elapsedTicks, 0);
      } else {
        assert.equal(f.system.isRestartActive(), false);
        assert.equal(f.expired.length, 1);
        assert.equal(f.expired[0].teamId, teamId);
      }
      assert.equal(f.taken.length, 0, 'expiry is not a taken restart');
    });
  }

  test(`${kind}: reset or taker departure does not produce a stale expiry or renew the deadline`, () => {
    const f = fixture(kind); f.award(); f.ticks(1000);
    const restart = f.system.state.restart;
    if (kind === 'throwIn') { restart.throwerId = 1; restart.stage = 'entering'; }
    else restart.takerId = 1;
    f.system.handlePlayerLeave(f.players[0]);
    assert.equal(f.system.state.restart, restart); assert.equal(restart.elapsedTicks, 1000);
    f.system.resetAll(); f.ticks(1500);
    assert.equal(f.expired.length, 0); assert.equal(f.system.isRestartActive(), false);
    f.award(2); f.ticks(1199); assert.equal(f.system.isRestartActive(), true);
    f.ticks(1);
    assert.equal(kind === 'throwIn' ? f.system.state.restart.teamId : f.expired[0].teamId,
      kind === 'throwIn' ? 1 : 2);
  });

  if (kind !== 'throwIn') test(`${kind}: an actual kick cancels the deadline without a later warning or expiry`, () => {
    const f = fixture(kind); f.award();
    f.players[0].disc.pos = { ...f.ball.pos };
    assert.ok(f.system.handlePlayerBallKick(1));
    f.messages.length = 0; f.ticks(1500);
    assert.equal(f.expired.length, 0); assert.equal(f.taken.length, 1);
    assert.equal(f.messages.length, 0);
  });
}

test('throw-in timeout alternates indefinitely at the same spot and restores the current team barrier', () => {
  const f = fixture('throwIn'); f.award();
  const spot = { ...f.system.state.restart.spot };
  for (const teamId of [2, 1, 2, 1]) {
    f.ticks(1200);
    assert.equal(f.system.state.restart.teamId, teamId);
    assert.deepEqual(f.ball.pos, spot);
    for (const p of f.players.filter(p => p.team.id > 0)) {
      assert.equal(Boolean(p.disc.cGroup & f.system.settings.defenderBarrier.c0Flag), p.team.id !== teamId);
    }
  }
  assert.equal(f.taken.length, 0);
});

test('goal-kick expiry preserves live ball and releases defenders without recording a kick', () => {
  const f = fixture('goalKick'); f.award(); f.ticks(1199);
  assert.ok(f.players[1].disc.cGroup & f.system.settings.defenderBarrier.redGoalDefenderFlag);
  f.ball.pos = { x: -1220, y: 150 }; f.ball.speed = { x: 0.25, y: -0.5 };
  const before = structuredClone(f.ball); f.ticks(1);
  assert.deepEqual(f.ball, before);
  assert.equal(f.system.state.lastTouch, null);
  assert.equal(f.players[1].disc.cGroup, 4);
  assert.ok(f.released.includes('goalKick'));
  f.ticks(1500); assert.equal(f.expired.length, 1); assert.equal(f.taken.length, 0);
});

test('corner expiry removes the exclusion disc and defender flag before handing control back', () => {
  const f = fixture('corner'); f.award();
  assert.ok(f.area.radius > 0);
  f.ticks(1200);
  assert.equal(f.area.radius, 0); assert.equal(f.players[1].disc.cGroup, 4);
  assert.ok(f.released.includes('corner'));
});
