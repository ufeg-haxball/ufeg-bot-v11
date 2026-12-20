const assert = require("node:assert/strict");
const test = require("node:test");

test('departed victim preserves a non-exclusive free kick for the original team', () => {
  const f = fixture(); f.foul(600);
  const restart = f.system.state.restart;
  f.players.splice(f.players.findIndex(p => p.id === 1), 1);
  f.system.handlePlayerLeave({ id: 1 });
  assert.equal(f.system.state.restart, restart);
  assert.equal(restart.victimId, 2);
  assert.deepEqual(f.ball.pos, { x: 600, y: 0 });
  f.room.setPlayerDiscProperties(2, { x: 576, y: 0 });
  assert.equal(f.system.handlePlayerBallKick(2).type, 'free_kick_taken');
});

test('a non-exclusive recalled foul survives an already-departed victim', () => {
  const f = fixture();
  f.players.splice(0, 2);
  const event = f.system.handleFoul({ victimId: 1, victimName: 'P1', victimTeamId: 1,
    position: { x: 600, y: 0 } });
  assert.equal(event.type, 'free_kick_awarded');
  assert.equal(f.system.state.restart.victimId, null);
  f.players.push(player(8, 1, 576, 0)); f.system.handleGameTick();
  assert.equal(f.system.state.restart.victimId, 8);
  assert.equal(f.system.handlePlayerBallKick(8).takerId, 8);
});

test('victim team change preserves a non-exclusive free kick for the original team', () => {
  const f = fixture(); f.foul(600);
  f.players[0].team = { id: 2 };
  f.system.handlePlayerTeamChange(1);
  assert.equal(f.system.state.restart.victimId, 2);
  assert.equal(f.system.state.restart.teamId, 1);
});

for (const armed of [false, true]) test(`exclusive free kick is cancelled when its owner leaves (armed=${armed})`, () => {
  const f = fixture(); f.foul(880);
  if (armed) f.system.handleOperationReceived(3, { byId: 1, input: 16 });
  f.players.splice(f.players.findIndex(p => p.id === 1), 1);
  f.system.handlePlayerLeave({ id: 1 });
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.marker.radius, 0);
  assert.deepEqual(f.ball.pos, { x: 880, y: 0 });
  assert.ok(f.players.every(p => p.disc.invMass === 0.5));
  assert.ok(f.players.every(p => !(p.disc.cGroup & 33554432)));
  assert.equal(f.taken.length, 0);
  assert.equal(f.system.handleGameTick(), null);
});

test('an exclusive recalled foul cannot silently acquire a new owner after its victim left', () => {
  const f = fixture();
  f.players.splice(0, 1);
  assert.equal(f.foul(880), null);
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.awarded.length, 0);
});

test('an exclusive owner disappearing without a leave callback cancels safely on tick', () => {
  const f = fixture(); f.foul(880);
  f.players.splice(0, 1);
  assert.equal(f.system.handleGameTick(), null);
  assert.equal(f.system.isRestartActive(), false);
});

test('a distant free kick can be taken by a different teammate after an initial kick input', () => {
  const f = fixture(); f.foul(600);
  for (const id of [1, 2]) {
    f.room.setPlayerDiscProperties(id, { x: 576, y: 0 });
    f.system.handleOperationReceived(3, { byId: id, input: 16 });
  }
  assert.equal(f.system.state.restart.exclusiveToVictim, false);
  assert.equal(f.system.state.restart.takerId, 2);
  assert.equal(f.system.handlePlayerBallKick(2).takerId, 2);
});

const {
  TEAM,
  configureFreeKickStadium,
  createFreeKickSystem,
  distanceToRectangle,
  getFreeKickDiscId,
} = require("../../src/football/rules/free-kick.system");

function player(id, teamId, x, y) {
  return {
    id,
    name: `P${id}`,
    team: { id: teamId },
    input: 0,
    disc: {
      pos: { x, y },
      speed: { x: 0, y: 0 },
      radius: 15,
      invMass: 0.5,
      damping: 0.96,
      cGroup: teamId === TEAM.RED ? 2 : 4,
    },
  };
}

function fixture(options = {}) {
  const players = [
    player(1, TEAM.RED, 880, 0),
    player(2, TEAM.RED, 700, 100),
    player(3, TEAM.BLUE, 1120, -60),
    player(4, TEAM.BLUE, 1100, -20),
    player(5, TEAM.BLUE, 1100, 20),
    player(6, TEAM.BLUE, 1120, 60),
    player(7, TEAM.BLUE, 0, 0),
  ];
  const stadium = configureFreeKickStadium({
    discs: [{
      pos: { x: 0, y: -1900 },
      speed: { x: 0, y: 0 },
      gravity: { x: 0, y: 0 },
      radius: 0,
      invMass: 0,
      cMask: 0,
      cGroup: 0,
      color: -1,
    }],
  });
  const markerId = getFreeKickDiscId(stadium);
  const ball = {
    pos: { x: 0, y: 0 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 7.8,
    invMass: 1.5,
  };
  const awarded = [];
  const taken = [];
  const expired = [];
  const penalties = [];
  const fakeInputs = [];
  const announcements = [];
  const room = {
    players,
    stadium,
    gameState: { state: 1 },
    getPlayer(id) { return players.find((item) => item.id === id) ?? null; },
    getPlayerDisc(id) { return this.getPlayer(id)?.disc ?? null; },
    getBall() { return ball; },
    getDisc(id) { return id === 0 ? ball : stadium.discs[id]; },
    setDiscProperties(id, properties) {
      const disc = id === 0 ? ball : stadium.discs[id];
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) disc.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) disc.gravity.y = properties.ygravity;
      for (const key of ["radius", "invMass", "cMask", "cGroup", "color", "damping"]) {
        if (Number.isFinite(properties[key])) disc[key] = properties[key];
      }
    },
    setPlayerDiscProperties(id, properties) {
      const disc = this.getPlayerDisc(id);
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
      if (Number.isFinite(properties.invMass)) disc.invMass = properties.invMass;
      if (Number.isFinite(properties.damping)) disc.damping = properties.damping;
      if (Number.isInteger(properties.cGroup)) disc.cGroup = properties.cGroup;
    },
    fakeSendPlayerInput(input, id) { fakeInputs.push({ id, input }); },
    sendAnnouncement: (...args) => announcements.push(args),
  };
  const system = createFreeKickSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    getSession: id => ({ language: id === 1 ? 'tr' : 'en' }),
    OperationType: { SendInput: 3 },
    onFreeKickAwarded: (event) => awarded.push(event),
    onFreeKickTaken: (event) => taken.push(event),
    onFreeKickExpired: (event) => expired.push(event),
    onPenaltyCandidate: (event) => penalties.push(event),
    ...options,
  });
  const foul = (x, y = 0) => system.handleFoul({
    id: 9,
    victimId: 1,
    victimName: "P1",
    victimTeamId: TEAM.RED,
    offenderId: 3,
    offenderTeamId: TEAM.BLUE,
    position: { x, y },
  });
  return {
    awarded, ball, fakeInputs, foul, announcements, marker: stadium.discs[markerId],
    penalties, players, room, system, taken, expired,
  };
}

test('only the fouled player waits for their stumble, including a kick held before the whistle', () => {
  let stumbling = true;
  const f = fixture({ isPlayerStumbling: () => stumbling });
  f.players[0].input = 24;
  f.foul(600);
  assert.deepEqual(f.fakeInputs, [{ id: 1, input: 8 }]);
  f.room.setPlayerDiscProperties(1, { x: 576, y: 0 });
  const victimInput = { byId: 1, input: 24 };
  f.system.handleOperationReceived(3, victimInput);
  assert.equal(victimInput.input, 8);
  assert.equal(f.system.handlePlayerBallKick(1), null);
  assert.equal(f.system.state.restart.takerId, null);
  const teammateInput = { byId: 2, input: 24 };
  f.system.handleOperationReceived(3, teammateInput);
  assert.equal(teammateInput.input, 24, 'another teammate is not subject to the victim restriction');
  stumbling = false;
  const recoveredInput = { byId: 1, input: 24 };
  f.system.handleOperationReceived(3, recoveredInput);
  assert.equal(recoveredInput.input, 24);
  assert.equal(f.system.handlePlayerBallKick(1).takerId, 1);
});

test('a queued stationary-ball restore cannot stop a subsequently valid free kick', () => {
  const queued = [];
  const f = fixture({ runAfterGameTick: callback => queued.push(callback) });
  f.foul(600);
  for (const callback of queued.splice(0)) callback();
  f.ball.pos.x = 610; f.ball.speed.x = 3;
  f.system.handleGameTick();
  assert.ok(queued.length > 0);
  f.room.setPlayerDiscProperties(2, { x: 586, y: 0 });
  assert.equal(f.system.handlePlayerBallKick(2).type, 'free_kick_taken');
  f.ball.speed.x = 7;
  for (const callback of queued.splice(0)) callback();
  assert.equal(f.ball.pos.x, 610);
  assert.equal(f.ball.speed.x, 7);
  assert.equal(f.system.isRestartActive(), false);
});

test('an older queued ball restore cannot modify a newer free-kick award', () => {
  const queued = [];
  const f = fixture({ runAfterGameTick: callback => queued.push(callback) });
  f.foul(600);
  for (const callback of queued.splice(0)) callback();
  f.ball.pos.x = 610; f.ball.speed.x = 3;
  f.system.handleGameTick();
  const older = f.system.state.restart;
  f.system.resetAll();
  f.foul(880);
  const newer = f.system.state.restart;
  f.ball.speed.x = 2;
  for (const callback of queued.splice(0)) callback();
  assert.notEqual(newer, older);
  assert.equal(f.system.state.restart, newer);
  assert.equal(f.ball.pos.x, 880);
  assert.equal(f.ball.speed.x, 2);
});

for (const teamId of [TEAM.RED, TEAM.BLUE]) for (const [x, y, metres] of [
  [1020, 0, 19], [800, 600, 33], [720, 0, 29],
]) test(`team ${teamId} exclusive free kick at (${x}, ${y}) announces ${metres} metres to the opposing goal centre`, () => {
  const f = fixture();
  if (teamId === TEAM.BLUE) for (const p of f.players) p.team.id = 3 - p.team.id;
  const event = f.system.handleFoul({ victimTeamId: teamId, victimId: 1,
    position: { x: teamId === TEAM.RED ? x : -x, y } });
  assert.equal(event.exclusiveToVictim, true);
  assert.ok(f.marker.radius > 0);
  for (const [id, expected] of [[1, `🥅 Kaleye ${metres} m`],
    [2, `🥅 ${metres} m to goal`]]) {
    const calls = f.announcements.filter(call => call[1] === id);
    assert.equal(calls.length, 2);
    assert.ok(calls[0][0].includes(id === 1 ? 'serbest vuruş' : 'free kick'));
    assert.equal(calls[1][0], expected);
    assert.equal(calls[1][3], 'normal'); assert.equal(calls[1][4], 0);
  }
});

test('non-exclusive free kicks do not announce distance just because an exclusion disc exists', () => {
  const f = fixture();
  const event = f.foul(719.99);
  assert.equal(event.exclusiveToVictim, false);
  assert.ok(f.marker.radius > 0);
  assert.equal(f.announcements.length, f.players.length);
  assert.ok(f.announcements.every(call => !call[0].startsWith('🥅')));
});

test("dikdortgene olan dis mesafe ve ic alan dogru hesaplanir", () => {
  const area = require('../../config/rules/pitch.config').penaltyAreas.right;
  assert.equal(distanceToRectangle({ x: 1020, y: 0 }, area), 100);
  assert.equal(distanceToRectangle({ x: 1120, y: 0 }, area), 0);
  assert.equal(distanceToRectangle({ x: 1020, y: -650 }, area), Math.hypot(100, 100));
});

test("penalti hazir degilken ceza sahasi faulu serbest vurusla baslar", () => {
  const f = fixture();
  const event = f.foul(1200);
  assert.equal(event.type, "free_kick_awarded");
  assert.equal(f.penalties.length, 1);
  assert.equal(f.system.isRestartActive(), true);
  assert.equal(event.wallCount, 0);
  assert.deepEqual(f.ball.pos, { x: 1200, y: 0 });
});

for (const scenario of [
  { x: 1020, count: 5 },
  { x: 920, count: 4 },
  { x: 770, count: 3 },
  { x: 719, count: 0 },
]) {
  test(`ceza sahasina ${1120 - scenario.x} birimde ${scenario.count} kisilik baraj kurulur`, () => {
    const f = fixture();
    f.players[0].disc.pos = { x: scenario.x, y: 0 };
    const event = f.foul(scenario.x);
    assert.equal(event.type, "free_kick_awarded");
    assert.equal(event.wallCount, scenario.count);
    assert.equal(f.marker.radius, 275);
    assert.deepEqual(f.ball.pos, { x: scenario.x, y: 0 });
    assert.equal(f.ball.invMass, 1.5);
    const wall = event.wallPlayerIds.map((id) => f.room.getPlayerDisc(id));
    assert.ok(wall.every((disc) => disc.pos.x === wall[0]?.pos.x));
    assert.ok(wall.every((disc) => disc.invMass === 0.00000001));
  });
}

test("400 birime kadar yalnizca faul yapilan oyuncu alana ve vurusa yetkilidir", () => {
  const f = fixture();
  const event = f.foul(880);
  const teammate = f.room.getPlayer(2);
  assert.equal(event.exclusiveToVictim, true);
  assert.equal(teammate.disc.cGroup & 33554432, 33554432);
  assert.equal(f.room.getPlayer(1).disc.cGroup & 33554432, 0);

  teammate.disc.pos = { ...f.ball.pos };
  f.system.handleOperationReceived(3, { byId: teammate.id, input: 16 });
  assert.equal(f.ball.invMass, 1.5);

  f.room.getPlayer(1).disc.pos = { ...f.ball.pos };
  f.system.handleOperationReceived(3, { byId: 1, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
  f.system.handlePlayerBallKick(1);
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.marker.radius, 0);
  assert.equal(teammate.disc.cGroup, 2);
  assert.ok(event.wallPlayerIds.every((id) => f.room.getPlayerDisc(id).invMass === 0.5));
  assert.equal(f.taken.length, 1);
});

test("400 birimden uzakta tum takim arkadaslari kullanabilir ve baraj kurulmaz", () => {
  const f = fixture();
  f.players[0].disc.pos = { x: 600, y: 0 };
  const event = f.foul(600);
  assert.equal(event.exclusiveToVictim, false);
  assert.equal(event.wallCount, 0);
  assert.equal(f.room.getPlayer(2).disc.cGroup & 33554432, 0);
  assert.equal(f.room.getPlayer(3).disc.cGroup & 33554432, 33554432);
  f.room.getPlayer(2).disc.pos = { ...f.ball.pos };
  f.system.handleOperationReceived(3, { byId: 2, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
});

test("baraj oyuncusu hareket edemez; vurus sonrasi kutle ve input serbest kalir", () => {
  const f = fixture();
  for (const p of f.players) p.disc.damping = 0.87;
  const event = f.foul(880);
  const wallId = event.wallPlayerIds[0];
  const operation = { byId: wallId, input: 9 };
  f.system.handleOperationReceived(3, operation);
  assert.equal(operation.input, 0);
  assert.equal(f.room.getPlayerDisc(wallId).invMass, 0.00000001);
  assert.equal(f.room.getPlayerDisc(wallId).damping, 0);
  assert.deepEqual(f.room.getPlayerDisc(wallId).speed, { x: 0, y: 0 });
  const kick = { byId: wallId, input: 31 };
  f.system.handleOperationReceived(3, kick);
  assert.equal(kick.input, 16);
  f.room.getPlayer(1).disc.pos = { ...f.ball.pos };
  f.system.handleOperationReceived(3, { byId: 1, input: 16 });
  f.system.handlePlayerBallKick(1);
  assert.equal(f.room.getPlayerDisc(wallId).invMass, 0.5);
  assert.equal(f.room.getPlayerDisc(wallId).damping, 0.87);
  assert.equal(f.fakeInputs.length, event.wallPlayerIds.length);
  const released = { byId: wallId, input: 31 };
  f.system.handleOperationReceived(3, released);
  assert.equal(released.input, 31);
});

for (const phase of ['match', 'little_match']) for (const wall of [true, false]) {
  test(`${phase}: ${wall ? 'walled' : 'unwalled'} free kick expires at 20 seconds without moving the ball`, () => {
    const { createRestartPlayerInvMassSystem } = require('../../src/football/rules/restart-player-invmass.system');
    let f;
    const mass = createRestartPlayerInvMassSystem({ getRoom: () => f.room });
    f = fixture({ restartPlayerInvMass: mass, getCurrentMapType: () => phase,
      config: phase === 'little_match' ? require('../../config/rules/little-match.config').freeKick : {} });
    const originals = f.players.map(p => ({ id: p.id, invMass: p.disc.invMass, cGroup: p.disc.cGroup }));
    const award = f.foul(wall ? (phase === 'match' ? 880 : 650) : 0);
    assert.equal(award.wallCount > 0, wall);
    for (let tick = 0; tick < 1199; tick++) f.system.handleGameTick();
    assert.equal(f.system.isRestartActive(), true);
    const beforeExpiryAnnouncements = structuredClone(f.announcements);
    // Expiry must preserve the current position, rather than the awarded spot.
    f.ball.pos = { x: 120, y: 80 }; f.ball.speed = { x: 0.2, y: -0.1 };
    const before = structuredClone(f.ball);
    f.system.handleGameTick();
    assert.equal(f.system.isRestartActive(), false);
    assert.deepEqual(f.ball, before);
    assert.equal(f.marker.radius, 0);
    for (const original of originals) {
      assert.equal(f.room.getPlayerDisc(original.id).invMass, original.invMass);
      assert.equal(f.room.getPlayerDisc(original.id).cGroup, original.cGroup);
    }
    assert.equal(f.taken.length, 0);
    assert.equal(f.expired.length, 1);
    assert.equal(f.system.state.lastEvent.type, 'free_kick_expired');
    const input = { byId: 3, input: 31 };
    f.system.handleOperationReceived(3, input);
    assert.equal(input.input, 31);
    for (let tick = 0; tick < 60; tick++) f.system.handleGameTick();
    assert.equal(f.expired.length, 1);
    assert.deepEqual(f.announcements, beforeExpiryAnnouncements);
  });
}

for (const teamId of [TEAM.RED, TEAM.BLUE]) for (const language of ['tr', 'en']) {
  test(`team ${teamId}: five-second warning is private, once per award and localized (${language})`, () => {
    const f = fixture({ getSession: () => ({ language }) });
    f.players.push(player(8, TEAM.SPECTATORS, 0, 500));
    const foul = () => f.system.handleFoul({ victimId: teamId === TEAM.RED ? 1 : 3,
      victimTeamId: teamId, position: { x: 0, y: 0 } });
    foul();
    f.announcements.length = 0;
    for (let tick = 0; tick < 899; tick++) f.system.handleGameTick();
    assert.deepEqual(f.announcements, []);
    f.system.handleGamePauseChange(true);
    for (let tick = 0; tick < 600; tick++) f.system.handleGameTick();
    f.system.handleGamePauseChange(false);
    f.room.gameState.pauseGameTickCounter = 1;
    for (let tick = 0; tick < 600; tick++) f.system.handleGameTick();
    assert.deepEqual(f.announcements, []);
    f.room.gameState.pauseGameTickCounter = 0;
    f.system.handleGameTick();
    const team = language === 'tr'
      ? (teamId === TEAM.RED ? 'Kırmızı' : 'Mavi')
      : (teamId === TEAM.RED ? 'Red' : 'Blue');
    const message = language === 'tr'
      ? `${team} takım 5 saniye içinde serbest vuruşu kullanmalı`
      : `${team} team must take the free kick within 5 seconds`;
    const expected = f.players.filter(p => p.team.id === teamId)
      .map(p => [message, p.id]);
    assert.deepEqual(f.announcements.map(a => a.slice(0, 2)), expected);
    for (let tick = 0; tick < 300; tick++) f.system.handleGameTick();
    assert.equal(f.system.isRestartActive(), false);
    assert.deepEqual(f.announcements.map(a => a.slice(0, 2)), expected);
    foul();
    f.announcements.length = 0;
    for (let tick = 0; tick < 900; tick++) f.system.handleGameTick();
    assert.deepEqual(f.announcements.map(a => a.slice(0, 2)), expected);
  });
}

test('a free kick taken before the warning never sends a late reminder', () => {
  const f = fixture(); f.foul(0);
  f.room.getPlayerDisc(1).pos = { ...f.ball.pos };
  assert.equal(f.system.handlePlayerBallKick(1).type, 'free_kick_taken');
  f.announcements.length = 0;
  for (let tick = 0; tick < 1200; tick++) f.system.handleGameTick();
  assert.deepEqual(f.announcements, []);
});

test('free-kick expiry counts only unpaused playing ticks', () => {
  const f = fixture(); f.foul(880);
  for (let tick = 0; tick < 1199; tick++) f.system.handleGameTick();
  f.system.handleGamePauseChange(true);
  for (let tick = 0; tick < 3600; tick++) f.system.handleGameTick();
  f.system.handleGamePauseChange(false);
  f.room.gameState.pauseGameTickCounter = 1;
  for (let tick = 0; tick < 3600; tick++) f.system.handleGameTick();
  assert.equal(f.system.isRestartActive(), true);
  f.room.gameState.pauseGameTickCounter = 0;
  f.system.handleGameTick();
  assert.equal(f.system.isRestartActive(), false);
  assert.equal(f.expired.length, 1);
});

test('a taken free kick cannot expire later and each new award gets its own twenty seconds', () => {
  const f = fixture(); f.foul(0);
  for (let tick = 0; tick < 1199; tick++) f.system.handleGameTick();
  f.room.getPlayerDisc(1).pos = { ...f.ball.pos };
  assert.equal(f.system.handlePlayerBallKick(1).type, 'free_kick_taken');
  for (let tick = 0; tick < 1200; tick++) f.system.handleGameTick();
  assert.equal(f.expired.length, 0);
  f.foul(0);
  for (let tick = 0; tick < 1199; tick++) f.system.handleGameTick();
  assert.equal(f.system.isRestartActive(), true);
  f.system.handleGameTick();
  assert.equal(f.expired.length, 1);
  assert.equal(f.taken.length, 1);
});
