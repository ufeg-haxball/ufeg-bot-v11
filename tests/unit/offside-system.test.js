const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TEAM,
  createOffsideSystem,
} = require("../../src/football/rules/offside.system");

test('the passer leaving does not erase the pass-time offside snapshot', () => {
  const f = createFixture([
    createPlayer(1, 'Passer', TEAM.RED, 300),
    createPlayer(2, 'Receiver', TEAM.RED, 700),
    createPlayer(3, 'Defender', TEAM.BLUE, 450),
  ]);
  f.system.handlePlayerBallKick(1);
  const snapshot = f.system.state.pendingPass;
  f.room.players.splice(0, 1);
  f.system.handlePlayerLeave(1);
  assert.equal(f.system.state.pendingPass, snapshot);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.equal(f.system.state.active, true);
  assert.equal(f.system.state.event.passerId, 1);
});

for (const teamId of [TEAM.RED, TEAM.BLUE]) test(`team ${teamId} cannot be offside in its own half`, () => {
  const direction = teamId === TEAM.RED ? 1 : -1;
  const f = createFixture([
    createPlayer(1, 'Passer', teamId, -300 * direction),
    createPlayer(2, 'Receiver', teamId, -50 * direction),
    createPlayer(3, 'Defender', 3 - teamId, -100 * direction),
  ]);
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.equal(f.system.state.active, false);
});

for (const offendingTeam of [TEAM.RED, TEAM.BLUE]) {
  test(`team ${3 - offendingTeam} offside free kick starts an ordinary offside-eligible pass`, () => {
    const direction = offendingTeam === TEAM.RED ? 1 : -1;
    const f = createFixture([
      createPlayer(1, 'Original passer', offendingTeam, -100 * direction),
      createPlayer(2, 'Original offside receiver', offendingTeam, 600 * direction),
      createPlayer(3, 'Restart taker', 3 - offendingTeam, 400 * direction),
      createPlayer(4, 'Restart receiver', 3 - offendingTeam, -600 * direction),
    ]);
    f.system.handlePlayerBallKick(1);
    f.ball.pos.x = 600 * direction;
    f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
    assert.equal(f.system.state.active, true);
    f.room.getPlayer(3).disc.pos = { x: f.ball.pos.x + direction * 24, y: f.ball.pos.y };
    f.system.handlePlayerBallKick(3);
    assert.equal(f.system.state.active, false);
    const pass = f.system.state.pendingPass;
    assert.equal(pass.passerId, 3);
    assert.equal(pass.goalKickExempt, false);
    assert.equal(pass.penaltyExempt, false);
    assert.equal(pass.snapshot.players.get(4).position.x, -600 * direction);
    f.ball.pos.x = -600 * direction;
    f.system.handleCollisionDiscVsDisc(0, null, 8, 4);
    assert.equal(f.system.state.active, true);
    assert.equal(f.system.state.event.passerId, 3);
    assert.equal(f.system.state.event.receiverId, 4);
    assert.equal(f.system.state.event.teamId, 3 - offendingTeam);
  });
}

test('direct goal kick is exempt, but a teammate deflection creates a new offside pass', () => {
  const f = createFixture([
    createPlayer(1, 'Keeper', TEAM.RED, -1120),
    createPlayer(2, 'Relay', TEAM.RED, 600),
    createPlayer(3, 'Receiver', TEAM.RED, 700),
    createPlayer(4, 'Defender', TEAM.BLUE, 450),
  ]);
  f.system.handleGoalKickTaken(1);
  f.system.handleGameTick(); // A contact may be observed before the actual kick.
  f.system.handlePlayerBallKick(1);
  assert.equal(f.system.state.pendingPass.goalKickExempt, true);
  f.ball.pos.x = 610;
  f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.equal(f.system.state.active, false);
  assert.equal(f.system.state.pendingPass.passerId, 2);
  f.system.handleCollisionDiscVsDisc(0, null, 8, 3);
  assert.equal(f.system.state.active, true);
  assert.equal(f.system.state.event.passerId, 2);
});

for (const kind of ['contact', 'kick']) test(`direct penalty ${kind} judges both the direct receiver and the next teammate pass`, () => {
  const f = createFixture([
    createPlayer(1, 'Taker', TEAM.RED, 1120),
    createPlayer(2, 'Relay', TEAM.RED, 1000),
    createPlayer(5, 'Keeper', TEAM.BLUE, 1500),
    createPlayer(3, 'Receiver', TEAM.RED, 1300),
    createPlayer(4, 'Defender', TEAM.BLUE, 1150),
  ]);
  f.system.handlePlayerBallKick(1); // A stale pass must not survive the award.
  f.system.handlePenaltyTaken(1);
  assert.equal(f.system.state.pendingPass, null);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  if (kind === 'kick') f.system.handlePlayerBallKick(1);
  assert.equal(f.system.state.pendingPass.penaltyExempt, false);
  f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
  assert.equal(f.system.state.active, false);
  assert.equal(f.system.state.pendingPass.penaltyExempt, false);
  f.system.handleCollisionDiscVsDisc(0, null, 9, 3);
  assert.equal(f.system.state.active, true);
  assert.equal(f.system.state.event.passerId, 2);
});

for (const release of ['kick', 'automatic']) {
  test(`penalty ${release} and the taker's next ordinary pass both remain offside-eligible`, () => {
    const f = createFixture([
      createPlayer(1, 'Taker', TEAM.RED, 100),
      createPlayer(2, 'Receiver', TEAM.RED, 400),
      createPlayer(3, 'Defender', TEAM.BLUE, 200),
    ]);
    f.system.handlePenaltyTaken(1);
    f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
    assert.equal(f.system.state.pendingPass.penaltyExempt, false);
    if (release === 'kick') f.system.handlePlayerBallKick(1);
    else f.system.handlePenaltyShotReleased({ playerId: 1, automatic: true });
    assert.equal(f.system.state.pendingPass.penaltyExempt, false,
      'penalty release must never grant a blanket offside exemption');
    f.system.handlePlayerBallKick(1); // A rebound/recovered ball starts an ordinary pass.
    assert.equal(f.system.state.pendingPass.penaltyExempt, false);
    f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
    assert.equal(f.system.state.active, true);
    assert.equal(f.system.state.event.passerId, 1);
  });
}

test('joining from spectators preserves the original pass but the substitute is exempt for that pass', () => {
  const f = createFixture([
    createPlayer(1, 'Passer', TEAM.RED, -200),
    createPlayer(2, 'Receiver', TEAM.RED, 700),
    createPlayer(3, 'Defender', TEAM.BLUE, 450),
    createPlayer(4, 'Substitute', TEAM.SPECTATORS, 800),
  ]);
  f.system.handlePlayerBallKick(1);
  const pass = f.system.state.pendingPass;
  f.room.getPlayer(4).team.id = TEAM.RED;
  f.system.handlePlayerTeamChange(4);
  assert.equal(f.system.state.pendingPass, pass);
  f.system.handleCollisionDiscVsDisc(0, null, 8, 4);
  assert.equal(f.system.state.active, false);
  assert.equal(f.system.state.pendingPass.passerId, 4);
});

function createPlayer(id, name, teamId, x, y = 0) {
  return {
    id,
    name,
    team: { id: teamId },
    disc: {
      pos: { x, y },
      speed: { x: 0, y: 0 },
      radius: 15,
    },
  };
}

for (const teamId of [TEAM.RED, TEAM.BLUE]) {
  test(`team ${teamId} waiting opponent does not extend the defensive offside line`, () => {
    const direction = teamId === TEAM.RED ? 1 : -1;
    const waiting = new Set([4]);
    const f = createFixture([
      createPlayer(1, 'Passer', teamId, 0),
      createPlayer(2, 'Receiver', teamId, 400 * direction),
      createPlayer(3, 'On-field defender', 3 - teamId, 200 * direction),
      createPlayer(4, 'Waiting defender', 3 - teamId, 700 * direction, 975),
      createPlayer(5, 'Keeper', 3 - teamId, 900 * direction),
    ], { isWaiting: id => waiting.has(id) });
    f.system.handlePlayerBallKick(1);
    assert.equal(f.system.state.pendingPass.snapshot.players.has(4), false);
    waiting.clear(); // A later release must not rewrite the pass-time picture.
    f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
    assert.equal(f.system.state.active, true);
    assert.equal(f.system.state.event.defenderId, 3);
    f.system.resetAll();
    // The previous offside restart moved the ball/players; restore the scene.
    f.room.getPlayer(1).disc.pos = { x: 0, y: 0 };
    f.room.getPlayer(2).disc.pos = { x: 400 * direction, y: 0 };
    f.room.getPlayer(3).disc.pos = { x: 200 * direction, y: 0 };
    f.ball.pos = { x: 10, y: 0 };
    f.system.handlePlayerBallKick(1);
    assert.equal(f.system.state.pendingPass.snapshot.players.has(4), true);
    f.system.handleCollisionDiscVsDisc(0, null, 8, 2);
    assert.equal(f.system.state.active, false, 'released defender counts for the next pass');
  });
}

test('waiting players cannot start offside passes through a kick or a passive contact', () => {
  const f = createFixture([
    createPlayer(1, 'Waiting player', TEAM.RED, -700, 975),
    createPlayer(2, 'Defender', TEAM.BLUE, 200),
  ], { isWaiting: id => id === 1 });
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 1);
  f.system.handleGameTick();
  assert.equal(f.system.state.lastTouch, null);
  assert.equal(f.system.state.pendingPass, null);
});

for (const teamId of [TEAM.RED, TEAM.BLUE]) test(`team ${teamId} offside uses only the short localized label and the package offside color`, () => {
  const direction = teamId === TEAM.RED ? 1 : -1;
  const f = createFixture([
    createPlayer(1, 'Passer', teamId, -200 * direction),
    createPlayer(2, 'Receiver', teamId, 600 * direction),
    createPlayer(3, 'Defender', 3 - teamId, 400 * direction),
  ], { getSession: id => ({ language: id === 2 ? 'en' : 'tr' }) });
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.equal(f.system.state.active, true);
  assert.equal(f.announcements.length, 4);
  for (const call of f.announcements) {
    assert.equal(call.message, call.playerId === 2 ? '🚩 Offside.' : '🚩 Ofsayt.');
    assert.equal(call.color, 0xff4242);
    assert.equal(call.style, 'normal');
  }
});

function createFixture(players, { onOffside, isWaiting, getSession = () => ({ language: 'tr' }),
  config = { reviewPauseMs: 0 }, scheduleTimeout, cancelTimeout,
  mapType = 'match', getPenaltySides,
  runAfterGameTick = callback => callback(), withPause = false, pauseApi = 'explicit' } = {}) {
  // A valid offside photograph requires a second opponent.
  const team = 3 - players[0].team.id;
  if (players.filter(p=>p.team.id===team).length===1)
    players.push(createPlayer(90,'Keeper',team,team===TEAM.BLUE ? 1000 : -1000,100));
  const announcements = [];
  const lineCalls = [];
  const ball = {
    pos: { x: players[0].disc.pos.x + 10, y: players[0].disc.pos.y },
    speed: { x: 0, y: 0 },
    radius: 7.8,
  };
  const room = {
    players,
    stadium: {},
    gameState: { pauseGameTickCounter: 0 },
    getPlayer(id) {
      return this.players.find((player) => player.id === id) ?? null;
    },
    getPlayerDisc(id) {
      return this.getPlayer(id)?.disc ?? null;
    },
    getBall() {
      return ball;
    },
    setPlayerDiscProperties(id, properties) {
      const disc = this.getPlayerDisc(id);
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
    },
    setDiscProperties(id, properties) {
      assert.equal(id, 0);
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
    },
    sendAnnouncement(message, playerId, color, style) {
      announcements.push({ message, playerId, color, style });
    },
  };
  const pauseCalls = [];
  if (withPause) {
    const setPaused = paused => {
      pauseCalls.push(paused);
      room.gameState.pauseGameTickCounter = paused ? 120 : 0;
    };
    if (pauseApi === 'toggle') {
      room.isGamePaused = () => room.gameState.pauseGameTickCounter === 120;
      room.pauseGame = () => setPaused(!room.isGamePaused());
    } else room.setGamePaused = setPaused;
  }
  const lineSystem = {
    show(values) {
      lineCalls.push(["show", values]);
      return true;
    },
    hide() {
      lineCalls.push(["hide"]);
      return true;
    },
  };
  const offsideEvents = [];
  const system = createOffsideSystem({
    getRoom: () => room,
    getCurrentMapType: () => mapType,
    getPenaltySides,
    getSession,
    isWaiting,
    config,
    scheduleTimeout,
    cancelTimeout,
    OperationType: { SendInput: 3, PauseResumeGame: 9 },
    lineSystem,
    runAfterGameTick,
    onOffside: (event) => {
      offsideEvents.push(event);
      return onOffside?.(event, system);
    },
  });
  return { announcements, ball, lineCalls, offsideEvents, room, system, pauseCalls };
}

test('avantaj eski faulu geri cagirirsa ofsayt fotografi ve cizgileri uygulanmaz', () => {
  const fixture = createFixture([
    createPlayer(1, 'Passer', TEAM.RED, -200),
    createPlayer(2, 'Receiver', TEAM.RED, 600),
    createPlayer(3, 'Defender', TEAM.BLUE, 450),
  ], { onOffside: (event, system) => { system.resetAll(); return false; } });
  fixture.system.handlePlayerBallKick(1);
  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.equal(fixture.system.state.active, false);
  assert.equal(fixture.lineCalls.some(call => call[0] === 'show'), false);
  assert.equal(fixture.announcements.length, 0);
});

test("mavi alici pas aninda son kirmizi oyuncunun solundaysa ofsayt olur", () => {
  const fixture = createFixture([
    createPlayer(1, "Passer", TEAM.BLUE, 200),
    createPlayer(2, "Receiver", TEAM.BLUE, -500, 80),
    createPlayer(3, "Last red", TEAM.RED, -400, -20),
    createPlayer(4, "Other red", TEAM.RED, 100, 40),
  ]);

  fixture.system.handlePlayerBallKick(1);
  assert.equal(fixture.system.state.pendingPass.passerId, 1);
  assert.equal(fixture.system.state.lastTouch.snapshot.players.size, 4);

  for (const player of fixture.room.players) {
    player.disc.pos.x += 250;
    player.disc.pos.y += 100;
    player.disc.speed = { x: 3, y: 2 };
  }
  fixture.ball.pos = { x: -250, y: 180 };
  fixture.ball.speed = { x: 5, y: 2 };

  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 2);

  assert.equal(fixture.system.state.active, true);
  assert.equal(fixture.offsideEvents.length, 1);
  assert.equal(fixture.system.state.event.passerId, 1);
  assert.equal(fixture.system.state.event.receiverId, 2);
  assert.equal(fixture.system.state.event.defenderId, 4);
  assert.deepEqual(fixture.lineCalls.at(-1), [
    "show",
    { redX: 85, blueX: -515 },
  ]);
  assert.deepEqual(fixture.room.getPlayer(1).disc.pos, { x: 200, y: 0 });
  assert.deepEqual(fixture.room.getPlayer(2).disc.pos, { x: -500, y: 80 });
  assert.deepEqual(fixture.room.getPlayer(3).disc.pos, { x: -400, y: -20 });
  assert.deepEqual(fixture.system.state.event.touchPosition, { x: -250, y: 180 });
  assert.deepEqual(fixture.ball.pos, { x: -250, y: 180 });
  assert.deepEqual(fixture.ball.speed, { x: 0, y: 0 });
  assert.equal(fixture.announcements.length, 4);
  assert.equal(fixture.announcements[0].message, '🚩 Ofsayt.');
  assert.equal(fixture.announcements[0].color, 0xff4242);
});

test("kirmizi alici pas aninda son mavi oyuncunun sagindaysa ofsayt olur", () => {
  const fixture = createFixture([
    createPlayer(1, "Passer", TEAM.RED, -200),
    createPlayer(2, "Receiver", TEAM.RED, 600, -60),
    createPlayer(3, "Last blue", TEAM.BLUE, 450, 20),
    createPlayer(4, "Other blue", TEAM.BLUE, -100, 0),
  ]);

  fixture.system.handlePlayerBallKick(1);
  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 2);

  assert.equal(fixture.system.state.active, true);
  assert.deepEqual(fixture.lineCalls.at(-1), [
    "show",
    { redX: 615, blueX: -85 },
  ]);
  assert.deepEqual(fixture.ball.pos, { x: 600, y: -60 });
});

test("onside takim arkadasinin vurusuyla yeni pas fotografi baslar", () => {
  const fixture = createFixture([
    createPlayer(1, "First", TEAM.BLUE, 200),
    createPlayer(2, "Second", TEAM.BLUE, -300),
    createPlayer(3, "Red", TEAM.RED, -400),
    createPlayer(4, "Keeper", TEAM.RED, -700),
  ]);

  fixture.system.handlePlayerBallKick(1);
  fixture.ball.pos = { x: -290, y: 0 };
  fixture.system.handlePlayerBallKick(2);

  assert.equal(fixture.system.state.active, false);
  assert.equal(fixture.system.state.pendingPass.passerId, 2);
  assert.equal(fixture.offsideEvents.length, 0);
});

test("uncontrolled opponent contact preserves the attacking offside pass", () => {
  const fixture = createFixture([
    createPlayer(1, "Blue", TEAM.BLUE, 200),
    createPlayer(2, "Blue receiver", TEAM.BLUE, -500),
    createPlayer(3, "Red", TEAM.RED, -400),
  ]);

  fixture.system.handlePlayerBallKick(1);
  fixture.system.handleCollisionDiscVsDisc(0, null, 8, 3);
  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 2);

  assert.equal(fixture.system.state.pendingPass, null);
  assert.equal(fixture.system.state.active, true);
  assert.equal(fixture.offsideEvents.length, 1);
});

test("ofsayta dusen takim restarti bitiremez, hak sahibi takim bitirir", () => {
  const fixture = createFixture([
    createPlayer(1, "Passer", TEAM.BLUE, 200),
    createPlayer(2, "Receiver", TEAM.BLUE, -500),
    createPlayer(3, "Red", TEAM.RED, -400),
  ]);

  fixture.system.handlePlayerBallKick(1);
  fixture.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  fixture.system.handlePlayerBallKick(2);

  assert.equal(fixture.system.state.active, true);
  assert.deepEqual(fixture.lineCalls.at(-1)[0], "show");

  fixture.system.handleGameTick();
  fixture.system.handlePlayerBallKick(2);

  assert.equal(fixture.system.state.active, true);

  fixture.ball.pos = { x: -390, y: 0 };
  fixture.system.handlePlayerBallKick(3);

  assert.equal(fixture.system.state.active, false);
  assert.deepEqual(fixture.lineCalls.at(-1), ["hide"]);
});

test("sistem yalnizca ayarlanan mac fazlarinda calisir", () => {
  const players = [
    createPlayer(1, "Blue", TEAM.BLUE, 200),
    createPlayer(2, "Blue receiver", TEAM.BLUE, -500),
    createPlayer(3, "Red", TEAM.RED, -400),
  ];
  const fixture = createFixture(players);
  const system = createOffsideSystem({
    getRoom: () => fixture.room,
    getCurrentMapType: () => "warmup",
    lineSystem: { show() {}, hide() {} },
  });

  system.handlePlayerBallKick(1);
  assert.equal(system.state.pendingPass, null);
  assert.equal(system.state.lastTouch, null);
});

function reviewFixture(options = {}) {
  let clock = 0, serial = 0;
  const timers = new Map(), cancelled = [];
  const f = createFixture([
    createPlayer(1, 'Passer', TEAM.RED, 100),
    createPlayer(2, 'Receiver', TEAM.RED, 600, 80),
    createPlayer(3, 'Defender', TEAM.BLUE, 450, -80),
    createPlayer(5, 'Keeper', TEAM.BLUE, 900, -80),
  ], {
    config: { reviewPauseMs: 3000 }, withPause: true,
    scheduleTimeout(callback, delay) {
      const id = ++serial;
      timers.set(id, { callback, at: clock + delay });
      return id;
    },
    cancelTimeout(id) { cancelled.push(id); timers.delete(id); },
    ...options,
  });
  return Object.assign(f, {
    timers, cancelled,
    advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= clock) {
        timers.delete(id); timer.callback();
      }
    },
    trigger(kind = 'kick') {
      if (kind === 'kick') f.system.handlePlayerBallKick(1);
      else f.system.handleCollisionDiscVsDisc(0, null, 5, 1);
      const snapshot = f.system.state.pendingPass.snapshot;
      for (const player of f.room.players) {
        player.disc.pos.x += 50;
        player.disc.pos.y += 30;
        player.disc.speed = { x: 2, y: 1 };
      }
      f.ball.pos = { x: 650, y: 110 };
      f.system.handleCollisionDiscVsDisc(0, null, 6, 2);
      return snapshot;
    },
  });
}

for (const pauseApi of ['explicit', 'toggle']) for (const kind of ['kick', 'contact']) test(`offside reviews the previous ${kind} snapshot for exactly three seconds with ${pauseApi} pause API before allowing the free kick`, () => {
  const f = reviewFixture({ pauseApi });
  const snapshot = f.trigger(kind);
  assert.equal(f.system.state.reviewing, true);
  assert.deepEqual(f.pauseCalls, [true]);
  for (const sample of snapshot.players.values()) {
    assert.deepEqual(f.room.getPlayerDisc(sample.id).pos, sample.position);
    assert.deepEqual(f.room.getPlayerDisc(sample.id).speed, { x: 0, y: 0 });
  }
  assert.deepEqual(f.ball.pos, snapshot.ball.position);
  assert.deepEqual(f.lineCalls.at(-1), ['show', { redX: 615, blueX: 465 }]);
  f.room.getPlayerDisc(3).pos = { ...f.ball.pos };
  f.system.handlePlayerBallKick(3);
  assert.equal(f.system.state.active, true, 'review cannot be taken as an early restart');
  const message = { byId: 3, input: 24 };
  f.system.handleOperationReceived(3, message);
  assert.equal(message.input, 8);
  assert.equal(f.system.handleOperationReceived(9, { byId: 3, paused: false }), false);
  f.advance(2999);
  assert.equal(f.system.state.reviewing, true);
  assert.deepEqual(f.pauseCalls, [true]);
  f.advance(1);
  assert.equal(f.system.state.reviewing, false);
  assert.equal(f.system.state.active, true);
  assert.deepEqual(f.pauseCalls, [true, false]);
  assert.deepEqual(f.lineCalls.at(-1), ['hide']);
  assert.deepEqual(f.system.state.event.touchPosition, { x: 650, y: 110 });
  assert.deepEqual(f.ball.pos, f.system.state.event.touchPosition);
  f.room.getPlayerDisc(3).pos = { x: f.ball.pos.x - 20, y: f.ball.pos.y };
  f.system.handlePlayerBallKick(3);
  assert.equal(f.system.state.active, false);
});

test('a later same-player contact replaces the older kick snapshot', () => {
  const f = reviewFixture();
  f.system.handlePlayerBallKick(1);
  const old = f.system.state.pendingPass.snapshot;
  f.ball.pos = { x: -100, y: -100 };
  f.system.handleGameTick(); // Contact ended, allowing a distinct later touch.
  f.room.getPlayerDisc(2).pos = { x: 700, y: 100 };
  f.ball.pos = { x: 105, y: 0 };
  f.system.handleCollisionDiscVsDisc(0, null, 5, 1);
  const latest = f.system.state.pendingPass.snapshot;
  assert.notEqual(old, latest);
  f.room.getPlayerDisc(2).pos.x = 800;
  f.system.handleCollisionDiscVsDisc(0, null, 6, 2);
  assert.equal(f.system.state.event.snapshot, latest);
  assert.deepEqual(f.room.getPlayerDisc(2).pos, { x: 700, y: 100 });
});

for (const kind of ['kick', 'contact']) test(`review restores every player at the immediately preceding teammate ${kind}, not an older pass`, () => {
  const f = reviewFixture();
  f.room.players.push(createPlayer(4, 'Intermediate passer', TEAM.RED, 200, -100));
  f.system.handlePlayerBallKick(1);
  const older = f.system.state.pendingPass.snapshot;

  // An onside teammate receives the first pass and plays the final ball.
  f.ball.pos = { x: 210, y: -100 };
  f.room.getPlayerDisc(1).pos = { x: -200, y: 150 };
  f.room.getPlayerDisc(2).pos = { x: 700, y: 100 };
  if (kind === 'kick') f.system.handlePlayerBallKick(4);
  else f.system.handleCollisionDiscVsDisc(0, null, 8, 4);
  const latest = f.system.state.pendingPass.snapshot;
  assert.notEqual(latest, older);
  assert.equal(f.system.state.pendingPass.passerId, 4);
  assert.equal(f.system.state.active, false);

  for (const player of f.room.players) {
    player.disc.pos.x += 60;
    player.disc.pos.y += 25;
    player.disc.speed = { x: 1, y: 2 };
  }
  f.ball.pos = { x: 760, y: 125 };
  f.system.handleCollisionDiscVsDisc(0, null, 6, 2);
  assert.equal(f.system.state.event.passerId, 4);
  assert.equal(f.system.state.event.snapshot, latest);
  assert.deepEqual(f.pauseCalls, [true]);
  for (const sample of latest.players.values()) {
    assert.deepEqual(f.room.getPlayerDisc(sample.id).pos, sample.position);
    assert.deepEqual(f.room.getPlayerDisc(sample.id).speed, { x: 0, y: 0 });
  }
  assert.deepEqual(f.ball.pos, latest.ball.position);
  f.advance(2999);
  assert.equal(f.system.state.reviewing, true);
  f.advance(1);
  assert.equal(f.system.state.reviewing, false);
  assert.deepEqual(f.pauseCalls, [true, false]);
  assert.equal(f.system.state.active, true, 'the defending team still has its free kick');
});

for (const pauseApi of ['explicit', 'toggle']) for (const manualPause of ['already paused', 'admin pauses during review']) test(`review preserves a manual pause via ${pauseApi}: ${manualPause}`, () => {
  const f = reviewFixture({ pauseApi });
  if (manualPause === 'already paused') {
    if (pauseApi === 'toggle') f.room.pauseGame();
    else f.room.setGamePaused(true);
  }
  f.trigger();
  if (manualPause === 'admin pauses during review') f.system.handleGamePauseChange(true, 3);
  f.advance(3000);
  assert.equal(f.system.state.reviewing, false);
  assert.equal(f.room.gameState.pauseGameTickCounter, 120);
  assert.ok(f.pauseCalls.every(value => value === true));
});

for (const action of ['resetAll', 'clearActive', 'new game', 'new stadium']) test(`a stale review timer cannot reposition or resume a ${action} state`, () => {
  const f = reviewFixture();
  f.trigger();
  const staleCallback = [...f.timers.values()][0].callback;
  if (action === 'new game') f.room.gameState = { pauseGameTickCounter: 120 };
  if (action === 'new stadium') f.room.stadium = {};
  f.system[action === 'clearActive' ? action : 'resetAll']();
  f.ball.pos = { x: 123, y: 456 };
  const calls = [...f.pauseCalls];
  staleCallback(); f.advance(4000);
  assert.equal(f.system.state.active, false);
  assert.equal(f.system.state.reviewing, false);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.ball.pos, { x: 123, y: 456 });
  assert.deepEqual(f.pauseCalls, calls);
  if (action.startsWith('new')) assert.deepEqual(calls, [true]);
});

test('a cancelled queued review neither rewinds nor pauses the room', () => {
  const queued = [];
  const f = reviewFixture({ runAfterGameTick: callback => queued.push(callback) });
  f.trigger();
  f.system.resetAll();
  const position = { ...f.ball.pos };
  while (queued.length) queued.shift()();
  assert.deepEqual(f.ball.pos, position);
  assert.deepEqual(f.pauseCalls, []);
  assert.equal(f.timers.size, 0);
});

for (const [mapType, limit, examples] of [
  ['match', 1295, [[-1393, 261], [1512, -113], [-950, 200], [1000, -80]]],
  ['little_match', 1040, [[-960, 210], [1010, -150], [-700, 120], [750, -90]]],
]) {
  for (const [x, y] of [...examples, [-limit, -50], [limit, 50]]) {
    for (const delay of [0, 3000]) {
      test(`${mapType} offside at ${x},${y} clamps only restart x (review ${delay}ms)`, () => {
        const team = x > 0 ? TEAM.RED : TEAM.BLUE;
        const direction = x > 0 ? 1 : -1;
        let ready;
        const f = createFixture([
          createPlayer(1, 'Passer', team, 0),
          createPlayer(2, 'Receiver', team, x, y),
          createPlayer(3, 'Defender', 3 - team, 200 * direction),
        ], { mapType, config: { trackedPhases: ['match', 'little_match'], reviewPauseMs: delay },
          withPause: true, scheduleTimeout: callback => { ready = callback; return 1; }, cancelTimeout() {} });
        f.system.handlePlayerBallKick(1);
        const snapshot = f.system.state.pendingPass.snapshot;
        f.room.getPlayerDisc(2).pos = { x: x - 50 * direction, y: y + 30 };
        f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
        const event = f.system.state.event;
        const involved = { x: x - 50 * direction, y: y + 30 };
        const expected = { x: Math.max(-limit, Math.min(limit, involved.x)), y: involved.y };
        assert.deepEqual(event.offsidePosition, { x, y }, 'preserve the original offside evidence');
        assert.deepEqual(event.receiverPositionAtPass, { x, y });
        assert.deepEqual(event.restartPosition, expected);
        assert.equal(event.snapshot, snapshot);
        if (delay) {
          assert.deepEqual(f.ball.pos, snapshot.ball.position, 'review still shows the original pass');
          assert.deepEqual(f.room.getPlayerDisc(2).pos, { x, y });
          ready();
        }
        assert.deepEqual(f.ball.pos, expected);
        assert.deepEqual(f.ball.speed, { x: 0, y: 0 });
        assert.equal(f.system.state.reviewing, false);
        f.system.resetAll();
      });
    }
  }
}

test('offside restart uses the configured penalty spots rather than hardcoded x limits', () => {
  const f = createFixture([
    createPlayer(1, 'Passer', TEAM.RED, 0),
    createPlayer(2, 'Receiver', TEAM.RED, 1300, 123),
    createPlayer(3, 'Defender', TEAM.BLUE, 500),
  ], { getPenaltySides: () => ({ left: { ball: { x: -1000 } }, right: { ball: { x: 1050 } } }) });
  f.system.handlePlayerBallKick(1);
  f.system.handleCollisionDiscVsDisc(0, null, 7, 2);
  assert.deepEqual(f.ball.pos, { x: 1050, y: 123 });
});
