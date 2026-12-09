const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestartBallWarningSystem } = require('../../src/football/ball/restart-ball-warning.system');

function fixture(teamId = 1, normalColor = 0xeeddaa) {
  let ball = { color: normalColor }, restart = { teamId, remainingTicks: 301, ticksPerSecond: 60 };
  const writes = [];
  const room = { stadium: { discs: [{ color: normalColor }] }, gameState: {},
    getBall: () => ball, setDiscProperties(id, props) { writes.push({ id, ...props }); Object.assign(ball, props); } };
  const system = createRestartBallWarningSystem({ getRoom: () => room, getRestart: () => restart });
  return { room, writes, system, get ball() { return ball; }, get restart() { return restart; },
    set restart(value) { restart = value; }, set ball(value) { ball = value; },
    sync(remainingTicks) { restart.remainingTicks = remainingTicks; system.sync(); } };
}

for (const teamId of [1, 2]) test(`team ${teamId}: exact last-five-second half-second phases and immediate cleanup`, () => {
  const f = fixture(teamId), color = teamId === 1 ? 0xcc0033 : 0x3333cc;
  f.sync(301); assert.equal(f.ball.color, 0xeeddaa); assert.equal(f.writes.length, 0);
  for (let remaining = 300; remaining >= 1; remaining--) {
    f.sync(remaining);
    assert.equal(f.ball.color, Math.floor((300 - remaining) / 30) % 2 === 0 ? color : 0xeeddaa);
  }
  assert.equal(f.writes.length, 10, 'one synchronized colour update per half-second');
  f.sync(300); assert.equal(f.ball.color, color);
  f.restart = null; f.system.sync(); assert.equal(f.ball.color, 0xeeddaa);
  f.system.sync(); assert.equal(f.ball.color, 0xeeddaa);
});

test('pause and repeated callbacks cannot advance a playing-time blink', () => {
  const f = fixture(); f.sync(300); const count = f.writes.length;
  for (let i = 0; i < 1000; i++) f.system.sync();
  assert.equal(f.ball.color, 0xcc0033); assert.equal(f.writes.length, count);
  f.sync(270); assert.equal(f.ball.color, 0xeeddaa);
});

test('a replacement throw-in gets a fresh opening colour and warning', () => {
  const f = fixture(); f.sync(300);
  f.restart = { teamId: 2, remainingTicks: 1200, elapsedTicks: 0 };
  f.system.sync(); assert.equal(f.ball.color, 0x3333cc);
  f.restart.elapsedTicks = 60; f.system.sync(); assert.equal(f.ball.color, 0xeeddaa);
  f.sync(300); assert.equal(f.ball.color, 0x3333cc);
  f.sync(270); assert.equal(f.ball.color, 0xeeddaa);
  f.restart = null; f.system.sync(); assert.equal(f.ball.color, 0xeeddaa);
});

for (const teamId of [1, 2]) for (const streakTeam of [null, 1, 2]) {
  test(`opening second: team ${teamId}, streak ${streakTeam}, exact expiry and early kick`, () => {
    const f = fixture(teamId);
    const system = createRestartBallWarningSystem({ getRoom: () => f.room, getRestart: () => f.restart,
      getWinStreak: () => ({ teamId: streakTeam, count: streakTeam ? 3 : 0 }) });
    f.restart.remainingTicks = 1200; f.restart.elapsedTicks = 0;
    system.sync();
    const expected = teamId === streakTeam ? 0xe0e0e0 : teamId === 1 ? 0xcc0033 : 0x3333cc;
    assert.equal(f.ball.color, expected);
    const writes = f.writes.length;
    for (let i = 0; i < 1000; i++) system.sync();
    assert.equal(f.writes.length, writes, 'pause/repeated callbacks emit no redundant writes');
    f.restart.elapsedTicks = 59; system.sync(); assert.equal(f.ball.color, expected);
    f.restart.elapsedTicks = 60; system.sync(); assert.equal(f.ball.color, 0xeeddaa);
    f.restart.elapsedTicks = 0; system.sync(); assert.equal(f.ball.color, expected);
    f.restart = null; system.sync(); assert.equal(f.ball.color, 0xeeddaa, 'early kick restores normal immediately');
  });
}

test('opening colour host operations cannot recursively write, even with an active streak', () => {
  const f = fixture(), original = f.room.setDiscProperties;
  let writes = 0;
  const system = createRestartBallWarningSystem({ getRoom: () => f.room, getRestart: () => f.restart,
    getWinStreak: () => ({ teamId: 1, count: 2 }) });
  f.restart.elapsedTicks = 0; f.restart.remainingTicks = 1200;
  f.room.setDiscProperties = (id, props) => {
    assert.ok(++writes < 4);
    system.sync(); system.resetAll(); original(id, props);
  };
  system.sync(); assert.equal(writes, 1); assert.equal(f.ball.color, 0xe0e0e0);
  f.restart = null; system.sync(); assert.equal(writes, 2); assert.equal(f.ball.color, 0xeeddaa);
});

test('penalty preparation or retry restores normal colour and does not flash', () => {
  const f = fixture(); f.sync(300);
  f.sync(null); assert.equal(f.ball.color, 0xeeddaa);
  f.sync(1200); assert.equal(f.ball.color, 0xeeddaa);
  f.sync(0); assert.equal(f.ball.color, 0xeeddaa);
});

for (const replacement of ['stadium', 'game', 'ball']) test(`reset after ${replacement} replacement never recolours the new ball`, () => {
  const f = fixture(); f.sync(300);
  if (replacement === 'stadium') f.room.stadium = { discs: [{ color: 0xabcdef }] };
  if (replacement === 'game') f.room.gameState = {};
  if (replacement === 'ball') f.ball = { color: 0xabcdef };
  else f.ball.color = 0xabcdef;
  f.restart = null; f.system.sync(); assert.equal(f.ball.color, 0xabcdef);
});

test('normal colour comes from the stadium even when the live ball is already painted', () => {
  const f = fixture(1, 0); f.ball.color = 0x3333cc;
  f.sync(300); assert.equal(f.ball.color, 0xcc0033);
  f.sync(270); assert.equal(f.ball.color, 0);
  f.system.resetAll(); assert.equal(f.ball.color, 0);
});

test('missing room or ball can be reset without writing anything', () => {
  const f = createRestartBallWarningSystem({ getRoom: () => null, getRestart: () => null });
  assert.doesNotThrow(() => { f.sync(); f.resetAll(); });
});

for (const callback of ['sync', 'resetAll']) test(`host colour writes cannot recursively re-enter ${callback}`, () => {
  const f = fixture();
  if (callback === 'resetAll') { f.sync(300); f.restart = null; }
  const original = f.room.setDiscProperties;
  let depth = 0, writes = 0;
  f.room.setDiscProperties = (id, props) => {
    assert.ok(++depth < 8, 'host setter re-entered before its colour was applied');
    writes++;
    // The live ball still has the old colour at this point in a hosted room.
    f.system.sync();
    f.system.resetAll();
    original(id, props);
    depth--;
  };
  if (callback === 'sync') f.sync(300); else f.system.resetAll();
  assert.equal(writes, 1);
  assert.equal(f.ball.color, callback === 'sync' ? 0xcc0033 : 0xeeddaa);
  // A nested call is suppressed only during the write, never future updates.
  if (callback === 'sync') { f.sync(270); assert.equal(f.ball.color, 0xeeddaa); }
  else { f.system.sync(); assert.equal(writes, 1); }
});

test('a rejected host write releases the guard so warning updates can retry', () => {
  const f = fixture(), original = f.room.setDiscProperties;
  f.room.setDiscProperties = () => { throw new Error('host write failed'); };
  assert.throws(() => f.sync(300), /host write failed/);
  f.room.setDiscProperties = original;
  f.system.sync(); assert.equal(f.ball.color, 0xcc0033);
  f.system.resetAll(); assert.equal(f.ball.color, 0xeeddaa);
});
