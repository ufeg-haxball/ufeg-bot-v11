const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TEAM,
  configureCornerStadium,
  createCornerSystem,
  getCornerDiscId,
} = require("../../src/football/rules/corner.system");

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
  const stadium = configureCornerStadium({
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
  const areaId = getCornerDiscId(stadium);
  const ball = {
    pos: { x: 0, y: 0 },
    speed: { x: 0, y: 0 },
    gravity: { x: 0, y: 0 },
    radius: 7.8,
    invMass: 1.5,
    cMask: 63,
    damping: 0.99,
  };
  const writes = [];
  const playerWrites = [];
  const awarded = [];
  const taken = [];
  const room = {
    players,
    stadium,
    gameState: { state: 1 },
    getPlayer(id) { return players.find((item) => item.id === id) ?? null; },
    getPlayerDisc(id) { return this.getPlayer(id)?.disc ?? null; },
    getBall() { return ball; },
    getDisc(id) { return id === 0 ? ball : stadium.discs[id]; },
    setDiscProperties(id, properties) {
      writes.push({ id, ...properties });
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
      playerWrites.push({ id, ...properties });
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
  const system = createCornerSystem({
    getRoom: () => room,
    getCurrentMapType: () => "match",
    getSession: () => ({ language: "tr" }),
    OperationType: { SendInput: 3 },
    onCornerAwarded: (event) => awarded.push(event),
    onCornerTaken: (event) => taken.push(event),
  });
  return {
    area: stadium.discs[areaId], areaId, awarded, ball, blue, playerWrites,
    red, room, system, taken, writes,
  };
}

test('departing last toucher does not turn an attacking shot out into a corner', () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: 500 };
  f.system.handlePlayerBallKick(f.red.id); f.system.handleGameTick();
  f.room.players.splice(f.room.players.indexOf(f.red), 1);
  f.system.handlePlayerLeave(f.red);
  f.ball.pos = { x: 1610, y: 500 };
  assert.equal(f.system.handleGameTick(), null);
  assert.equal(f.system.state.restart, null);
  assert.equal(f.system.state.lastTouch.teamId, TEAM.RED);
});

test('an armed taker leaving preserves the corner and allows a teammate to take it', () => {
  const f = fixture();
  const replacement = player(3, TEAM.BLUE);
  f.room.players.push(replacement);
  f.system.awardCorner({ side: 'left', vertical: 'top' });
  f.blue.disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 20 };
  f.system.handleOperationReceived(3, { byId: f.blue.id, input: 16 });
  const restart = f.system.state.restart;
  f.room.players.splice(f.room.players.indexOf(f.blue), 1);
  f.system.handlePlayerLeave(f.blue);
  assert.equal(f.system.state.restart, restart);
  assert.equal(restart.takerId, null);
  assert.equal(f.area.radius, 450);
  replacement.disc.pos = { ...f.ball.pos, y: f.ball.pos.y + 20 };
  assert.equal(f.system.handlePlayerBallKick(replacement.id).type, 'corner_taken');
});

test('an armed corner player moving to spectators preserves the restart for another teammate', () => {
  const f = fixture();
  const teammate = player(3, TEAM.BLUE);
  f.room.players.push(teammate);
  f.system.awardCorner({ side: 'left', vertical: 'top' });
  const restart = f.system.state.restart;
  f.blue.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };
  f.system.handleOperationReceived(3, { byId: 2, input: 16 });
  f.blue.team = { id: 0 };
  f.system.handlePlayerTeamChange(2);
  assert.equal(f.system.state.restart, restart);
  assert.equal(restart.takerId, null);
  assert.equal(restart.kickArmedAtTick, null);
  assert.ok(f.room.stadium.discs[f.areaId].radius > 0);
  teammate.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };
  assert.equal(f.system.handlePlayerBallKick(3).takerId, 3);
});

test('the first corner kick input never gives exclusive ownership', () => {
  const f = fixture();
  const teammate = player(3, TEAM.BLUE);
  f.room.players.push(teammate);
  f.system.awardCorner({ side: 'left', vertical: 'top' });
  for (const p of [f.blue, teammate]) {
    p.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };
    f.system.handleOperationReceived(3, { byId: p.id, input: 16 });
  }
  assert.equal(f.system.state.restart.takerId, 3);
  assert.equal(f.system.handlePlayerBallKick(3).takerId, 3);
});

for (const scenario of [
  { x: -1610, y: -500, spot: [-1581, -875], team: TEAM.BLUE, side: "left", vertical: "top" },
  { x: -1610, y: 500, spot: [-1581, 875], team: TEAM.BLUE, side: "left", vertical: "bottom" },
  { x: 1610, y: -500, spot: [1581, -875], team: TEAM.RED, side: "right", vertical: "top" },
  { x: 1610, y: 500, spot: [1581, 875], team: TEAM.RED, side: "right", vertical: "bottom" },
]) {
  test(`${scenario.side}-${scenario.vertical} cikisi dogru korner noktasina gider`, () => {
    const f = fixture();
    f.ball.pos = { x: 0, y: scenario.y };
    f.system.handlePlayerBallKick(scenario.side === 'left' ? f.red.id : f.blue.id);
    f.system.handleGameTick();
    f.ball.pos = { x: scenario.x, y: scenario.y };
    const event = f.system.handleGameTick();
    assert.equal(event.type, "corner_awarded");
    assert.equal(event.teamId, scenario.team);
    assert.deepEqual([f.ball.pos.x, f.ball.pos.y], scenario.spot);
    assert.equal(f.ball.invMass, 1.5);
    assert.equal(f.ball.cMask, 63);
    assert.equal(f.ball.damping, 0.99);
  });
}

test("kale agzi ve saha disindaki y degerleri korner sayilmaz", () => {
  for (const y of [0, -950, 950]) {
    const f = fixture();
    f.ball.pos = { x: 0, y };
    f.system.handleGameTick();
    f.ball.pos = { x: 1610, y };
    assert.equal(f.system.handleGameTick(), null);
    assert.equal(f.system.state.restart, null);
  }
});

test("hucum takimi son dokunduysa ayni son-cizgi cikisi korner olmaz", () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: -500 };
  f.system.handlePlayerBallKick(f.blue.id);
  f.system.handleGameTick();
  f.ball.pos = { x: -1610, y: -500 };
  assert.equal(f.system.handleGameTick(), null);
  assert.equal(f.system.state.restart, null);
});

test('unknown last touch does not invent a defending-team touch and award a corner', () => {
  const f = fixture();
  f.ball.pos = { x: 0, y: -500 };
  f.system.handleGameTick();
  f.ball.pos = { x: -1610, y: -500 };
  assert.equal(f.system.handleGameTick(), null);
  assert.equal(f.system.state.restart, null);
});

test("450 birimlik gorunmez alan yalnizca savunan takimi disarida tutar", () => {
  const f = fixture();
  f.red.disc.pos = { x: -1581, y: -875 };
  f.blue.disc.pos = { x: -1581, y: -875 };
  f.system.awardCorner({ side: "left", vertical: "top" });

  assert.equal(f.area.radius, 450);
  assert.equal(f.area.color, -1);
  assert.deepEqual(f.area.pos, { x: -1581, y: -875 });
  assert.equal(f.red.disc.cGroup & 67108864, 67108864);
  assert.equal(f.blue.disc.cGroup & 67108864, 0);
  assert.ok(Math.hypot(
    f.red.disc.pos.x + 1581,
    f.red.disc.pos.y + 875,
  ) >= 465);
  assert.deepEqual(f.blue.disc.pos, { x: -1581, y: -875 });
});

test("normal temas korneri baslatmaz; dogru takimin inputu vurusu kurar", () => {
  const f = fixture();
  f.system.awardCorner({ side: "left", vertical: "top" });
  f.blue.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };

  f.system.handleCollisionDiscVsDisc(0, null, 2, 2);
  assert.ok(f.system.state.restart);
  assert.equal(f.ball.invMass, 1.5);
  assert.equal(f.ball.cMask, 63);
  assert.equal(f.ball.damping, 0.99);

  f.system.handleOperationReceived(3, { byId: 2, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
  assert.equal(f.ball.cMask, 63);
  assert.equal(f.ball.damping, 0.99);
  const event = f.system.handlePlayerBallKick(2);
  assert.equal(event.type, "corner_taken");
  assert.equal(f.system.state.restart, null);
  assert.equal(f.area.radius, 0);
  assert.equal(f.area.color, 3);
  assert.equal(f.ball.cMask, 63);
  assert.equal(f.ball.damping, 0.99);
  assert.equal(f.red.disc.cGroup, 2);
  assert.equal(f.taken.length, 1);
});

test("yanlis takim kicki korneri bitiremez; ilk gecerli kick vurusu kurar", () => {
  const f = fixture();
  f.system.awardCorner({ side: "left", vertical: "bottom" });
  f.red.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };
  assert.equal(f.system.handlePlayerBallKick(1), null);
  assert.ok(f.system.state.restart);

  f.blue.disc.pos = { x: f.ball.pos.x, y: f.ball.pos.y + 20 };
  f.system.handleOperationReceived(3, { byId: 2, input: 16 });
  assert.equal(f.ball.invMass, 1.5);
  assert.equal(f.ball.cMask, 63);
  assert.equal(f.ball.damping, 0.99);
  f.system.handleGameTick();
  f.system.handleGameTick();
  f.system.handleGameTick();
  assert.equal(f.ball.invMass, 1.5);
  assert.equal(f.ball.cMask, 63);
  assert.equal(f.ball.damping, 0.99);
  assert.equal(f.system.state.restart.takerId, 2);
});

test("korner diski harita basina bir kez ayrilir", () => {
  const f = fixture();
  const count = f.room.stadium.discs.length;
  configureCornerStadium(f.room.stadium);
  assert.equal(f.room.stadium.discs.length, count);
  assert.equal(getCornerDiscId(f.room.stadium), f.areaId);
});
