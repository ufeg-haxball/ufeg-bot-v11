const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TEAM,
  configureThrowInBarrierStadium,
  createThrowInSystem,
} = require("../../src/football/rules/throw-in.system");

for (const offending of [1, 2]) test(`incorrect throw-in uses the package warning color for team ${offending}`, () => {
  const f = createFixture();
  f.system.awardThrowIn({ teamId: 3 - offending, side: 'top', x: 0, reason: 'entry_too_far' });
  assert.ok(f.announcements.every(call => call.color === 0xff4242));
});

function createPlayer(id, name, teamId, x = 0, y = 0) {
  return {
    id,
    name,
    team: { id: teamId },
    disc: {
      pos: { x, y },
      speed: { x: 0, y: 0 },
      radius: 15,
      cGroup: teamId === TEAM.RED ? 2 : teamId === TEAM.BLUE ? 4 : 0,
      cMask: 63,
    },
  };
}

function createFixture({ phase = "match", runAfterGameTick, restartPlayerInvMass } = {}) {
  const red = createPlayer(1, "Red", TEAM.RED);
  const blue = createPlayer(2, "Blue", TEAM.BLUE);
  const receiver = createPlayer(3, "Receiver", TEAM.BLUE);
  const players = [red, blue, receiver];
  const ball = {
    pos: { x: 0, y: 0 },
    speed: { x: 0, y: 0 },
    radius: 7.8,
    gravity: { x: 0, y: 0 },
    color: 0xffffff,
  };
  const announcements = [];
  const awarded = [];
  const goalLineExits = [];
  const taken = [];
  const discWrites = [];
  const playerWrites = [];
  const topBarrier = { color: "000001", cMask: 268435456, cGroup: 32 };
  const bottomBarrier = { color: "000002", cMask: 268435456, cGroup: 0 };
  const stadium = configureThrowInBarrierStadium({
    segments: [topBarrier, bottomBarrier],
  });
  const room = {
    players,
    gameState: { state: 1 },
    stadium,
    getPlayer(id) {
      return players.find((player) => player.id === id) ?? null;
    },
    getPlayerDisc(id) {
      return this.getPlayer(id)?.disc ?? null;
    },
    getBall() {
      return ball;
    },
    setDiscProperties(id, properties) {
      assert.equal(id, 0);
      discWrites.push({ id, ...properties });
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) ball.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) ball.gravity.y = properties.ygravity;
      if (Number.isFinite(properties.color)) ball.color = properties.color;
    },
    setPlayerDiscProperties(id, properties) {
      playerWrites.push({ id, ...properties });
      const disc = this.getPlayerDisc(id);
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
      if (Number.isInteger(properties.cGroup)) disc.cGroup = properties.cGroup;
      if (Number.isInteger(properties.cMask)) disc.cMask = properties.cMask;
    },
    sendAnnouncement(message, playerId, color) {
      announcements.push({ message, playerId, color });
    },
  };
  const system = createThrowInSystem({
    getRoom: () => room,
    getCurrentMapType: () => phase,
    getSession: () => ({ language: "tr" }),
    runAfterGameTick,
    restartPlayerInvMass,
    onThrowInAwarded: (event) => awarded.push(event),
    onGoalLineExit: (event) => goalLineExits.push(event),
    onThrowInTaken: (event) => taken.push(event),
  });

  function putPlayerByBall(player) {
    player.disc.pos.x = ball.pos.x;
    player.disc.pos.y = ball.pos.y + 20;
  }

  function establishLastTouch(player) {
    putPlayerByBall(player);
    system.handlePlayerBallKick(player.id);
    player.disc.pos = { x: 0, y: 0 };
    system.handleGameTick();
  }

  return {
    announcements,
    awarded,
    ball,
    blue,
    establishLastTouch,
    goalLineExits,
    players,
    putPlayerByBall,
    receiver,
    red,
    room,
    system,
    taken,
    topBarrier,
    bottomBarrier,
    discWrites,
    playerWrites,
  };
}

test('last toucher leaving cannot erase the opposing throw-in award', () => {
  const f = createFixture();
  f.establishLastTouch(f.red);
  f.players.splice(f.players.indexOf(f.red), 1);
  f.system.handlePlayerLeave(f.red);
  f.ball.pos = { x: 100, y: 910 };
  const event = f.system.handleGameTick();
  assert.equal(event.type, 'throw_in_awarded');
  assert.equal(event.teamId, TEAM.BLUE);
  assert.equal(event.lastTouch.playerId, f.red.id);
});

test('departed thrower does not teleport or cancel an already entering ball', () => {
  const f = createFixture();
  f.system.awardThrowIn({ teamId: TEAM.BLUE, side: 'top', x: 100 });
  f.putPlayerByBall(f.blue); f.system.handlePlayerBallKick(f.blue.id);
  const restart = f.system.state.restart;
  f.ball.pos.y += 1;
  const releasedPosition = { ...f.ball.pos };
  f.players.splice(f.players.indexOf(f.blue), 1);
  f.system.handlePlayerLeave(f.blue);
  assert.equal(f.system.state.restart, restart);
  assert.deepEqual(f.ball.pos, releasedPosition);
  f.ball.pos.y = -890;
  assert.equal(f.system.handleGameTick().type, 'throw_in_taken');
  assert.equal(f.taken[0].throwerId, f.blue.id);
});

test('another teammate can continue a departed thrower\'s stationary outside ball', () => {
  const f = createFixture();
  f.system.awardThrowIn({ teamId: TEAM.BLUE, side: 'bottom', x: 100 });
  f.putPlayerByBall(f.blue); f.system.handlePlayerBallKick(f.blue.id);
  const restart = f.system.state.restart;
  f.players.splice(f.players.indexOf(f.blue), 1);
  f.system.handlePlayerLeave(f.blue);
  f.putPlayerByBall(f.receiver); f.system.handlePlayerBallKick(f.receiver.id);
  assert.equal(f.system.state.restart, restart);
  assert.equal(restart.throwerId, f.receiver.id);
  f.ball.pos.y = 890;
  assert.equal(f.system.handleGameTick().type, 'throw_in_taken');
  assert.equal(f.taken[0].throwerId, f.receiver.id);
});

for (const scenario of [
  { name: "sol ust", side: "top", x: -1601, y: -899, goalSide: "left" },
  { name: "sag ust", side: "top", x: 1601, y: -899, goalSide: "right" },
  { name: "sol alt", side: "bottom", x: -1601, y: 899, goalSide: "left" },
  { name: "sag alt", side: "bottom", x: 1601, y: 899, goalSide: "right" },
]) {
  test(`${scenario.name} kosesine giden tac kale vurusuna devredilir`, () => {
    const f = createFixture();
    f.system.awardThrowIn({
      teamId: TEAM.BLUE,
      side: scenario.side,
      x: scenario.x < 0 ? -1600 : 1600,
      reason: "test",
    });
    f.putPlayerByBall(f.blue);
    f.system.handlePlayerBallKick(f.blue.id);
    f.ball.pos = { x: scenario.x, y: scenario.y };

    const event = f.system.handleGameTick();

    assert.equal(event.type, "throw_in_goal_line_exit");
    assert.equal(event.side, scenario.goalSide);
    assert.equal(event.vertical, scenario.side);
    assert.equal(f.system.state.restart, null);
    assert.equal(f.goalLineExits.length, 1);
    assert.equal(f.goalLineExits[0].throwerId, f.blue.id);
    assert.equal(f.ball.color, 0xffffff);
    assert.equal(f.red.disc.cGroup, 2);
  });
}

test("ust tacta 000001 bariyeri c0 ile yalnizca mavi savunmacilari tutar", () => {
  const f = createFixture();
  f.blue.disc.pos.y = -700;
  f.blue.disc.speed.y = -2;
  f.receiver.disc.pos.y = -690;
  f.red.disc.pos.y = -700;

  f.system.awardThrowIn({
    teamId: TEAM.RED,
    side: "top",
    x: 0,
    reason: "test",
  });

  assert.equal(f.topBarrier.cGroup, 32 | 2 | 4);
  assert.equal(f.bottomBarrier.cGroup, 2 | 4);
  assert.equal(f.topBarrier.cMask, 268435456);
  assert.equal(f.bottomBarrier.cMask, 268435456);
  assert.equal(f.blue.disc.cGroup, 4 | 268435456);
  assert.equal(f.receiver.disc.cGroup, 4 | 268435456);
  assert.equal(f.red.disc.cGroup, 2);
  assert.equal(f.blue.disc.pos.y, -685);
  assert.equal(f.blue.disc.speed.y, 0);
  assert.equal(f.receiver.disc.pos.y, -685);
  assert.equal(f.red.disc.pos.y, -700);

  f.putPlayerByBall(f.red);
  f.system.handlePlayerBallKick(f.red.id);
  f.ball.pos = { x: 100, y: -890 };
  f.system.handleGameTick();

  assert.equal(f.topBarrier.cGroup, 32 | 2 | 4);
  assert.equal(f.blue.disc.cGroup, 4);
  assert.equal(f.receiver.disc.cGroup, 4);
  assert.equal(f.blue.disc.cMask, 63);
  assert.equal(f.receiver.disc.cMask, 63);
});

test("alt tacta 000002 bariyeri c0 ile yalnizca kirmizi savunmacilari tutar", () => {
  const f = createFixture();
  f.red.disc.pos.y = 700;
  f.blue.disc.pos.y = 700;

  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "bottom",
    x: 30,
    reason: "test",
  });

  assert.equal(f.bottomBarrier.cGroup, 2 | 4);
  assert.equal(f.topBarrier.cGroup, 32 | 2 | 4);
  assert.equal(f.red.disc.cGroup, 2 | 268435456);
  assert.equal(f.blue.disc.cGroup, 4);
  assert.equal(f.red.disc.pos.y, 685);
  assert.equal(f.blue.disc.pos.y, 700);
});

test("tac el degistirince c0 eski savunmadan silinip yeni savunmaya eklenir", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });
  const barrierGroup = f.topBarrier.cGroup;
  assert.equal(barrierGroup, 32 | 2 | 4);
  assert.equal(f.red.disc.cGroup, 2 | 268435456);

  f.ball.pos = { x: 401, y: -938 };
  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.topBarrier.cGroup, barrierGroup);
  assert.equal(f.red.disc.cGroup, 2);
  assert.equal(f.blue.disc.cGroup, 4 | 268435456);
  assert.equal(f.receiver.disc.cGroup, 4 | 268435456);
});

test("tac normal temasla baslar ve top suruklenerek sahaya sokulabilir", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);

  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);

  assert.equal(f.system.state.restart.stage, "entering");
  assert.equal(f.system.state.restart.throwerId, f.blue.id);
  assert.equal(f.system.state.lastTouch.kind, "throw_in");

  // Oyuncu topu ayagindan ayirmadan saha icine surukler.
  f.ball.pos = { x: 100, y: -890 };
  f.blue.disc.pos = { x: 100, y: -870 };
  f.system.handleGameTick();

  assert.equal(f.system.state.restart, null);
  assert.equal(f.system.state.doubleTouch.awaitingThrowerRelease, true);
  assert.equal(f.taken.length, 1);

  // Devam eden ayni fizik temasi ikinci dokunus sayilmaz.
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  assert.equal(f.system.state.restart, null);

  // Top ayaktan ayrildiktan sonraki yeni temas ise ikinci dokunustur.
  f.blue.disc.pos = { x: 0, y: 0 };
  f.system.handleGameTick();
  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  f.system.handleGameTick();
  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.reason, "double_touch");
});

test('first throw-in contact defers mass release and cannot release a replacement restart', () => {
  const pending = [], releases = [];
  const f = createFixture({ runAfterGameTick: cb => pending.push(cb),
    restartPlayerInvMass: { begin() {}, end: owner => releases.push(owner) } });
  f.system.awardThrowIn({ teamId: TEAM.BLUE, side: 'top', x: 0 });
  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  assert.deepEqual(releases, [], 'no mass write within a collision callback');
  assert.equal(pending.length, 1);
  const releaseOld = pending.shift();
  f.system.awardThrowIn({ teamId: TEAM.RED, side: 'top', x: 0 });
  releaseOld();
  assert.deepEqual(releases, [], 'a stale callback must not unlock the new throw-in');
  f.putPlayerByBall(f.red);
  f.system.handlePlayerBallKick(f.red.id);
  pending.shift()();
  assert.deepEqual(releases, ['throwIn']);
});

test('an already detected throw-in violation survives the offender leaving', () => {
  const f = createFixture();
  f.system.awardThrowIn({ teamId: TEAM.BLUE, side: 'top', x: 0 });
  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  f.ball.pos = { x: 100, y: -890 }; f.blue.disc.pos = { x: 100, y: -870 };
  f.system.handleGameTick();
  f.blue.disc.pos = { x: 0, y: 0 }; f.system.handleGameTick();
  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  assert.equal(f.system.state.pendingTransfer.reason, 'double_touch');
  f.players.splice(f.players.indexOf(f.blue), 1);
  f.system.handlePlayerLeave(f.blue);
  f.system.handleGameTick();
  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.reason, 'double_touch');
});

test("surukleme collision callbacki fizik yazmaz; tac gameTick icinde biter", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  f.system.handleGameTick();

  f.discWrites.length = 0;
  f.playerWrites.length = 0;
  f.ball.pos = { x: 100, y: -890 };
  f.blue.disc.pos = { x: 100, y: -870 };

  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);

  assert.notEqual(f.system.state.restart, null);
  assert.equal(f.discWrites.length, 0);
  assert.equal(f.playerWrites.length, 0);

  f.system.handleGameTick();

  assert.equal(f.system.state.restart, null);
  assert.equal(f.taken.length, 1);
  assert.equal(f.discWrites.length, 1);
  assert.equal(f.discWrites[0].color, 0xffffff);
});

test("topun tamami ust cizgiyi gecince rakibe tac verir ve topu y=-938'ye koyar", () => {
  const f = createFixture();
  f.establishLastTouch(f.red);
  f.ball.pos = { x: 240, y: -910 };

  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.BLUE);
  assert.equal(f.system.state.restart.side, "top");
  assert.equal(f.ball.pos.y, -938);
  assert.ok(f.ball.pos.x > 230 && f.ball.pos.x < 241);
  assert.equal(f.ball.speed.x, 0);
  assert.equal(f.ball.speed.y, 0);
  assert.equal(f.awarded.length, 1);
  assert.equal(f.ball.color, 0x3333cc);
  assert.match(f.announcements[0].message, /🔵 Taç atışı./u);
});

test("alt cizgiden cikista topu y=938'ye koyar", () => {
  const f = createFixture();
  f.establishLastTouch(f.blue);
  f.ball.pos = { x: -300, y: 910 };

  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.side, "bottom");
  assert.equal(f.ball.pos.y, 938);
  assert.ok(f.ball.pos.x < -290 && f.ball.pos.x > -301);
});

test("dikey son cizgiden cikan topu tac saymaz", () => {
  const f = createFixture();
  f.establishLastTouch(f.red);
  f.ball.pos = { x: 1610, y: 0 };
  f.system.handleGameTick();
  f.ball.pos = { x: 1650, y: -950 };
  f.system.handleGameTick();

  assert.equal(f.system.state.restart, null);
  assert.equal(f.awarded.length, 0);
});

test("tac topu 400 piksel disindan sahaya girerse hak rakibe gecer", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);
  f.system.handlePlayerBallKick(f.blue.id);
  f.blue.disc.pos = { x: 0, y: 0 };
  f.ball.pos = { x: 500, y: -890 };

  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.stage, "waiting_for_taker");
  assert.deepEqual(f.ball.pos, { x: 0, y: -938 });
  assert.equal(f.awarded.at(-1).reason, "entry_too_far");
  assert.equal(f.announcements.at(-3).color, 0xff4242);
  assert.match(f.announcements.at(-3).message, /🚫 Hatalı taç kullanımı./u);
});

test("400 piksel icinden giren tac gecerli olur", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 100,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);
  f.system.handlePlayerBallKick(f.blue.id);
  f.blue.disc.pos = { x: 0, y: 0 };
  f.ball.pos = { x: 499, y: -890 };

  f.system.handleGameTick();

  assert.equal(f.system.state.restart, null);
  assert.equal(f.system.state.doubleTouch.throwerId, f.blue.id);
  assert.equal(f.ball.color, 0xffffff);
  assert.equal(f.taken.length, 1);
  assert.ok(f.taken[0].entryX <= 500);
});

test("taci kullanan oyuncu ilk dokunursa tac rakibe gecer", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);
  f.system.handlePlayerBallKick(f.blue.id);
  f.blue.disc.pos = { x: 0, y: 0 };
  f.ball.pos = { x: 100, y: -890 };
  f.system.handleGameTick();

  f.putPlayerByBall(f.blue);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.blue.id);
  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.reason, "double_touch");
  assert.deepEqual(f.ball.pos, { x: 0, y: -938 });
  assert.equal(f.ball.color, 0xcc0033);
  assert.match(f.announcements.at(-3).message, /🚫 Hatalı taç kullanımı./u);
});

test("baska oyuncu ilk dokunursa oyun devam eder", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "bottom",
    x: -200,
    reason: "test",
  });
  f.putPlayerByBall(f.blue);
  f.system.handlePlayerBallKick(f.blue.id);
  f.blue.disc.pos = { x: 0, y: 0 };
  f.ball.pos = { x: -100, y: 890 };
  f.system.handleGameTick();

  f.putPlayerByBall(f.receiver);
  f.system.handleCollisionDiscVsDisc(0, null, 7, f.receiver.id);

  assert.equal(f.system.state.restart, null);
  assert.equal(f.system.state.doubleTouch, null);
  assert.equal(f.system.state.lastTouch.playerId, f.receiver.id);
});

test("yanlis takim taci baslatamaz fakat serbest top geri isinlanmaz", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 50,
    reason: "test",
  });
  f.ball.pos = { x: 80, y: -936 };
  f.putPlayerByBall(f.red);
  f.system.handlePlayerBallKick(f.red.id);

  assert.equal(f.system.state.restart.stage, "waiting_for_taker");
  assert.deepEqual(f.ball.pos, { x: 80, y: -936 });
  assert.match(f.announcements.at(-3).message, /Taç sırası Mavi takımda/u);
});

test("top serbesttir fakat tac sirasinda ilk cikis x degerinden 400 birimi asamaz", () => {
  const f = createFixture();
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "top",
    x: 0,
    reason: "test",
  });

  // Top kullanilmadan once saha disinda serbestce 350 birim tasinabilir.
  f.ball.pos = { x: 350, y: -936 };
  f.system.handleGameTick();
  assert.deepEqual(f.ball.pos, { x: 350, y: -936 });

  // Saha disindayken 400 siniri gecildigi anda, giris beklenmeden tac devredilir.
  f.ball.pos = { x: 401, y: -936 };
  f.system.handleGameTick();

  assert.equal(f.system.state.restart.teamId, TEAM.RED);
  assert.equal(f.system.state.restart.reason, "entry_too_far");
  assert.deepEqual(f.ball.pos, { x: 0, y: -938 });
  assert.equal(f.ball.color, 0xcc0033);
});

test("sistem sifirlaninca tac oncesindeki top rengi geri gelir", () => {
  const f = createFixture();
  f.ball.color = 0xabcdef;
  f.system.awardThrowIn({
    teamId: TEAM.BLUE,
    side: "bottom",
    x: 20,
    reason: "test",
  });
  assert.equal(f.ball.color, 0x3333cc);

  f.system.resetAll();

  assert.equal(f.ball.color, 0xabcdef);
});

test("verilen sinirlar little_match fazinda yanlislikla calismaz", () => {
  const f = createFixture({ phase: "little_match" });
  f.putPlayerByBall(f.red);
  f.system.handlePlayerBallKick(f.red.id);
  f.system.handleGameTick();
  f.ball.pos = { x: 0, y: -950 };
  f.system.handleGameTick();

  assert.equal(f.system.state.restart, null);
  assert.equal(f.awarded.length, 0);
});
