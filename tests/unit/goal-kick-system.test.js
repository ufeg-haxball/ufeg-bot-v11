const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TEAM,
  configureGoalKickBarrierStadium,
  createGoalKickSystem,
} = require("../../src/football/rules/goal-kick.system");

function player(id, teamId, x = 0, y = 0) {
  return {
    id,
    name: `P${id}`,
    team: { id: teamId },
    disc: {
      pos: { x, y },
      speed: { x: 0, y: 0 },
      radius: 15,
      cGroup: teamId === TEAM.RED ? 2 : 4,
      cMask: 63,
    },
  };
}

function fixture() {
  const red = player(1, TEAM.RED);
  const blue = player(2, TEAM.BLUE);
  const players = [red, blue];
  const ball = {
    pos: { x: 0, y: 0 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 7.8,
    invMass: 1.5,
    cMask: 63,
    damping: 0.99,
  };
  const awarded = [];
  const taken = [];
  const room = {
    players,
    gameState: { state: 1 },
    getPlayer(id) { return players.find((item) => item.id === id) ?? null; },
    getPlayerDisc(id) { return this.getPlayer(id)?.disc ?? null; },
    getBall() { return ball; },
    getDisc(id) { return id === 0 ? ball : null; },
    setDiscProperties(id, properties) {
      if (id !== 0) return;
      if (Number.isFinite(properties.x)) ball.pos.x = properties.x;
      if (Number.isFinite(properties.y)) ball.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) ball.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) ball.speed.y = properties.yspeed;
      if (Number.isFinite(properties.xgravity)) ball.gravity.x = properties.xgravity;
      if (Number.isFinite(properties.ygravity)) ball.gravity.y = properties.ygravity;
      for (const key of ["invMass", "cMask", "damping"]) {
        if (Number.isFinite(properties[key])) ball[key] = properties[key];
      }
    },
    setPlayerDiscProperties(id, properties) {
      const disc = this.getPlayerDisc(id);
      if (!disc) return;
      if (Number.isFinite(properties.x)) disc.pos.x = properties.x;
      if (Number.isFinite(properties.y)) disc.pos.y = properties.y;
      if (Number.isFinite(properties.xspeed)) disc.speed.x = properties.xspeed;
      if (Number.isFinite(properties.yspeed)) disc.speed.y = properties.yspeed;
      if (Number.isInteger(properties.cGroup)) disc.cGroup = properties.cGroup;
    },
    sendAnnouncement() {},
  };
  const system = createGoalKickSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    getSession: () => ({ language: "tr" }),
    OperationType: { SendInput: 3 },
    onGoalKickAwarded: (event) => awarded.push(event),
    onGoalKickTaken: (event) => taken.push(event),
  });
  return { awarded, ball, blue, players, red, room, system, taken };
}

test('an attacking last toucher leaving does not prevent the defending goal kick', () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: 500 };
  f.system.handlePlayerBallKick(f.blue.id); f.system.handleGameTick();
  f.players.splice(f.players.indexOf(f.blue), 1);
  f.system.handlePlayerLeave(f.blue);
  f.ball.pos = { x: -1610, y: 500 };
  const event = f.system.handleGameTick();
  assert.equal(event.type, 'goal_kick_awarded');
  assert.equal(event.teamId, TEAM.RED);
  assert.equal(event.lastTouch.playerId, f.blue.id);
});

for (const side of ['left', 'right']) {
  test(`${side} goal kick reads each opponent position only on first placement`, () => {
    const f = fixture();
    const opponent = side === 'left' ? f.blue : f.red;
    const sign = side === 'left' ? -1 : 1;
    const position = { x: sign * 1200, y: 0 };
    let reads = 0;
    Object.defineProperty(opponent.disc, 'pos', { get() { reads++; return position; } });
    f.system.awardGoalKick({ side, vertical: 'top' });
    assert.ok(reads > 0);
    assert.equal(position.x, sign * 1105, 'initially occupied area is cleared');
    reads = 0;
    for (let tick = 0; tick < 60; tick++) f.system.handleGameTick();
    assert.equal(reads, 0, 'tracked opponent positions are not polled every tick');
  });

  test(`${side} goal kick checks a late entrant and a replacement disc once`, () => {
    const f = fixture();
    const sign = side === 'left' ? -1 : 1;
    f.system.awardGoalKick({ side, vertical: 'top' });
    const entrant = player(3, side === 'left' ? TEAM.BLUE : TEAM.RED, sign * 1200, 0);
    f.players.push(entrant);
    f.system.handleGameTick();
    assert.equal(entrant.disc.pos.x, sign * 1105);
    entrant.disc.pos.x = sign * 1200;
    f.system.handleGameTick();
    assert.equal(entrant.disc.pos.x, sign * 1200, 'no repeated ejection');
    entrant.disc = player(3, entrant.team.id, sign * 1200, 0).disc;
    f.system.handleGameTick();
    assert.equal(entrant.disc.pos.x, sign * 1105, 'a new disc receives its own first placement');
  });
}

test('an armed taker leaving keeps the goal kick active for a teammate', () => {
  const f = fixture();
  const replacement = player(3, TEAM.RED);
  f.players.push(replacement);
  f.system.awardGoalKick({ side: 'left', vertical: 'top' });
  f.red.disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 20 };
  f.system.handleOperationReceived(3, { byId: f.red.id, input: 16 });
  const restart = f.system.state.restart;
  f.players.splice(f.players.indexOf(f.red), 1);
  f.system.handlePlayerLeave(f.red);
  assert.equal(f.system.state.restart, restart);
  assert.equal(restart.takerId, null);
  replacement.disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 20 };
  assert.equal(f.system.handlePlayerBallKick(replacement.id).type, 'goal_kick_taken');
});

test("yalniz c2 ceza sahasi kose vertexleri kendi kale vurusu katmanina baglanir", () => {
  const vertices = [-1120, 1120].flatMap(x => [-550, 550].flatMap(y => [
    { pos: { x, y }, cMask: 1073741824, cGroup: 32 },
    { pos: { x, y }, cMask: 0, cGroup: 32 },
  ]));
  const other = { pos: { x: -1120, y: 160 }, cMask: 1073741824, cGroup: 32 };
  vertices.push(other);
  const stadium = { segments: [], vertices };
  configureGoalKickBarrierStadium(stadium);
  configureGoalKickBarrierStadium(stadium);
  for (const vertex of vertices.slice(0, -1)) {
    if (vertex.cMask === 0) {
      assert.equal(vertex.cGroup, 32);
    } else {
      assert.equal(vertex.cMask, vertex.pos.x < 0 ? 1073741824 : -2147483648);
      assert.equal(vertex.cGroup, 38);
    }
  }
  assert.deepEqual(other, { pos: { x: -1120, y: 160 }, cMask: 1073741824, cGroup: 32 });
});

test("kale alani segmentleri renklerine gore birbirinden bagimsiz katmanlara hazirlanir", () => {
  const stadium = configureGoalKickBarrierStadium({
    segments: [
      { color: "100000", cMask: 0, cGroup: 0 },
      { color: "200000", cMask: 0, cGroup: 0 },
      { color: "300000", cMask: 0, cGroup: 0 },
      { color: "500000", cMask: 0, cGroup: 0 },
      { color: "600000", cMask: 0, cGroup: 0 },
      { color: "700000", cMask: 0, cGroup: 0 },
      { color: "ffffff", cMask: 32, cGroup: 32 },
    ],
  });

  for (const segment of stadium.segments.slice(0, 3)) {
    assert.equal(segment.cMask, 1073741824);
    assert.equal(segment.cGroup, 6);
  }
  for (const segment of stadium.segments.slice(3, 6)) {
    assert.equal(segment.cMask, -2147483648);
    assert.equal(segment.cGroup, 6);
  }
  assert.deepEqual(stadium.segments[6], { color: "ffffff", cMask: 32, cGroup: 32 });
});

for (const scenario of [
  { side: "left", vertical: "top", x: -1610, y: -500, attacker: "blue", team: TEAM.RED, spot: [-1450, -200] },
  { side: "left", vertical: "bottom", x: -1610, y: 500, attacker: "blue", team: TEAM.RED, spot: [-1450, 200] },
  { side: "right", vertical: "top", x: 1610, y: -500, attacker: "red", team: TEAM.BLUE, spot: [1450, -200] },
  { side: "right", vertical: "bottom", x: 1610, y: 500, attacker: "red", team: TEAM.BLUE, spot: [1450, 200] },
]) {
  test(`${scenario.side}-${scenario.vertical} hucum dokunusu kale vurusu verir`, () => {
    const f = fixture();
    f.ball.pos = { x: 0, y: scenario.y };
    f.system.handlePlayerBallKick(f[scenario.attacker].id);
    f.system.handleGameTick();
    f.ball.pos = { x: scenario.x, y: scenario.y };
    const event = f.system.handleGameTick();

    assert.equal(event.type, "goal_kick_awarded");
    assert.equal(event.teamId, scenario.team);
    assert.deepEqual([f.ball.pos.x, f.ball.pos.y], scenario.spot);
    assert.equal(f.ball.invMass, 1.5);
    assert.equal(f.ball.cMask, 63);
  });
}

test("savunma son dokunduysa kale vurusu verilmez", () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: -500 };
  f.system.handlePlayerBallKick(f.red.id);
  f.system.handleGameTick();
  f.ball.pos = { x: -1610, y: -500 };
  assert.equal(f.system.handleGameTick(), null);
  assert.equal(f.system.state.restart, null);
});

test("red kale vurusunda blue oyuncu en yakin saha-ici sinirdan disari atilir", () => {
  const f = fixture();
  f.red.disc.pos = { x: -1450, y: -200 };
  f.blue.disc.pos = { x: -1200, y: 0 };
  f.system.awardGoalKick({ side: "left", vertical: "top" });

  assert.equal(f.red.disc.cGroup, 2);
  assert.equal(f.blue.disc.cGroup & 1073741824, 1073741824);
  assert.deepEqual(f.blue.disc.pos, { x: -1105, y: 0 });
  assert.equal(f.ball.invMass, 1.5);

  f.system.handleOperationReceived(3, { byId: f.red.id, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
  for (let tick = 0; tick < 10; tick += 1) f.system.handleGameTick();
  assert.equal(f.ball.invMass, 1.5);
  const event = f.system.handlePlayerBallKick(f.red.id);
  assert.equal(event.type, "goal_kick_taken");
  assert.equal(f.blue.disc.cGroup, 4);
  assert.equal(f.system.state.restart, null);
});

test("blue kale vurusunda red oyuncuya yalniz sag kale bariyeri biti eklenir", () => {
  const f = fixture();
  f.blue.disc.pos = { x: 1450, y: 200 };
  f.red.disc.pos = { x: 1400, y: 540 };
  f.system.awardGoalKick({ side: "right", vertical: "bottom" });

  assert.equal(f.blue.disc.cGroup, 4);
  assert.equal(f.red.disc.cGroup & -2147483648, -2147483648);
  assert.deepEqual(f.red.disc.pos, { x: 1400, y: 565 });
  assert.equal(f.red.disc.cGroup & 1073741824, 0);
});

test("yanlis takim ve uzaktaki oyuncu kale vurusunu kuramaz", () => {
  const f = fixture();
  f.system.awardGoalKick({ side: "left", vertical: "top" });
  f.blue.disc.pos = { ...f.ball.pos };
  f.system.handleOperationReceived(3, { byId: f.blue.id, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
  f.red.disc.pos = { x: 0, y: 0 };
  f.system.handleOperationReceived(3, { byId: f.red.id, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
});

test('a goal kick belongs to the team even after a different teammate presses kick first', () => {
  const f = fixture();
  const mate = player(3, TEAM.RED);
  f.room.players.push(mate);
  f.system.awardGoalKick({ side: 'left', vertical: 'top' });
  for (const p of [f.red, mate]) {
    p.disc.pos = { x: f.ball.pos.x + 20, y: f.ball.pos.y };
    f.system.handleOperationReceived(3, { byId: p.id, input: 16 });
  }
  assert.equal(f.system.state.restart.takerId, 3);
  assert.equal(f.system.handlePlayerBallKick(3).takerId, 3);
});
