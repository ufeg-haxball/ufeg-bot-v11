const assert = require("node:assert/strict");
const test = require("node:test");

const { createFoulSystem } = require("../../src/football/rules/foul.system");

const OperationType = { SendInput: 4 };

function createFixture({ decideFoul, phase = "match", onFoul, isTeamAttacking } = {}) {
  const players = [
    { id: 1, name: "Red", team: { id: 1 }, input: 24, disc: { pos: { x: 0, y: 0 }, speed: { x: 5, y: 0 } } },
    { id: 2, name: "Blue", team: { id: 2 }, input: 8, disc: { pos: { x: 10, y: 0 }, speed: { x: 2, y: 2 } } },
    { id: 3, name: "Red 2", team: { id: 1 }, input: 4, disc: { pos: { x: 20, y: 0 } } },
  ];
  const pending = [];
  const fouls = [];
  const inputs = [];
  const updates = [];
  const announcements = [];
  let currentPhase = phase;
  let system;
  const room = {
    players,
    getPlayer: (id) => players.find((player) => player.id === id) ?? null,
    getPlayerDisc: (id) => room.getPlayer(id)?.disc ?? null,
    fakeSendPlayerInput(input, id) {
      inputs.push({ id, input });
      const message = { byId: id, input };
      system.handleOperationReceived(OperationType.SendInput, message);
      const player = room.getPlayer(id);
      if (player) player.input = message.input;
    },
    setPlayerDiscProperties(id, properties) {
      updates.push({ id, ...properties });
    },
    sendAnnouncement(...args) { announcements.push(args); },
  };
  system = createFoulSystem({
    getRoom: () => room,
    getCurrentMapType: () => currentPhase,
    getSession: (id) => ({ language: id === 2 ? "en" : "tr" }),
    OperationType,
    decideFoul,
    isTeamAttacking,
    runAfterGameTick: (callback) => pending.push(callback),
    onFoul: (event) => { fouls.push(event); onFoul?.(event, system); },
  });
  return {
    room,
    system,
    fouls,
    inputs,
    updates,
    announcements,
    flush() { for (const callback of pending.splice(0)) callback(); },
    setPhase(value) { currentPhase = value; },
  };
}

function collide(fixture, victimId = 2) {
  fixture.system.handleSlidePlayerCollision({
    slidingPlayerId: 1,
    otherPlayerId: victimId,
    slidingDiscId: 1,
    otherDiscId: victimId,
  });
}

test('off-ball slide impact preserves native velocity without slowdown or a foul', () => {
  const { createRefereeSystem } = require('../../src/football/rules/referee.system');
  const referee = createRefereeSystem({ getRoom: () => null, getCurrentMapType: () => 'match' });
  const fixture = createFixture({ decideFoul: candidate => referee.decideFoul(candidate) });
  fixture.room.getBall = () => ({ pos: { x: 900, y: 500 }, speed: { x: 0, y: 0 } });
  fixture.system.handleSlideStart(1);
  // The collision solver has already imparted velocity before the callback.
  fixture.room.getPlayer(2).disc.speed = { x: 3.5, y: 1.2 };
  collide(fixture); fixture.flush();
  assert.equal(fixture.system.isPlayerLocked(2), false);
  assert.equal(fixture.updates.length, 0);
  assert.deepEqual(fixture.room.getPlayer(2).disc.speed, { x: 3.5, y: 1.2 });
  assert.equal(fixture.fouls.length, 0);
  assert.equal(fixture.announcements.length, 0);
  assert.equal(fixture.system.getState().history.length, 0);
  assert.equal(referee.getState().discipline.size, 0);
  for (let tick = 0; tick < 120; tick++) fixture.system.handleGameTick();
  assert.equal(fixture.system.isPlayerLocked(2), false);
  assert.equal(fixture.updates.length, 0, 'later ticks must not introduce a speed cap');
});

test('light off-ball contact does not apply a stumble', () => {
  const fixture = createFixture({ decideFoul: () => ({ isFoul: false, reason: 'away_from_ball' }) });
  fixture.room.getPlayer(1).disc.speed = { x: 2.1, y: 2 };
  fixture.system.handleSlideStart(1);
  collide(fixture); fixture.flush();
  assert.equal(fixture.system.isPlayerLocked(2), false);
  assert.equal(fixture.updates.length, 0);
  assert.equal(fixture.fouls.length, 0);
});

test("atakta olmayan magdurun hizini iki saniye sinirlar", () => {
  const fixture = createFixture();
  fixture.room.getPlayer(1).disc.speed.x = 5;
  fixture.system.handleSlideStart(1);
  collide(fixture);
  fixture.flush();

  assert.equal(fixture.fouls.length, 1);
  assert.equal(fixture.fouls[0].decision.sanction, "none");
  assert.equal(fixture.system.isPlayerLocked(2), true);
  assert.equal(fixture.inputs.length, 0);
  assert.ok(fixture.updates.some((entry) => (
    entry.id === 2 && Math.abs(Math.hypot(entry.xspeed, entry.yspeed) - 0.55) < 1e-9
  )));

  const heldInput = { byId: 2, input: 9 };
  fixture.system.handleOperationReceived(OperationType.SendInput, heldInput);
  assert.equal(heldInput.input, 9);
  for (let tick = 0; tick < 119; tick += 1) fixture.system.handleGameTick();
  assert.equal(fixture.system.isPlayerLocked(2), true);
  fixture.system.handleGameTick();
  assert.equal(fixture.system.isPlayerLocked(2), false);
  assert.equal(fixture.inputs.length, 0);
  assert.equal(fixture.announcements.length, fixture.room.players.length);
});

test('attacking victim stumbles for exactly one second without an advantage release', () => {
  const fixture = createFixture({ isTeamAttacking: () => true });
  fixture.system.handleSlideStart(1);
  collide(fixture); fixture.flush();
  assert.equal(fixture.system.getState().locks.get(2).remainingTicks, 60);
  for (let tick = 0; tick < 59; tick++) fixture.system.handleGameTick();
  assert.equal(fixture.system.isPlayerLocked(2), true);
  fixture.system.handleGameTick();
  assert.equal(fixture.system.isPlayerLocked(2), false);
});

test('advantage releases the victim synchronously without applying even an initial speed cap', () => {
  const fixture = createFixture({ onFoul: (event, system) => system.releaseVictim(event.victimId) });
  fixture.system.handleSlideStart(1);
  collide(fixture); fixture.flush();
  assert.equal(fixture.fouls.length, 1);
  assert.equal(fixture.system.isPlayerLocked(2), false);
  assert.equal(fixture.updates.filter(entry => entry.id === 2).length, 0);
  for (let tick = 0; tick < 120; tick++) fixture.system.handleGameTick();
  assert.equal(fixture.updates.filter(entry => entry.id === 2).length, 0);
  assert.equal(fixture.system.releaseVictim(2), false, 'repeated release is harmless');
});

test("ayni karedeki top mudahalesi faul adayini iptal eder", () => {
  const fixture = createFixture();
  fixture.system.handleSlideStart(1);
  collide(fixture);
  fixture.system.handleSlideBallContact({ slidingPlayerId: 1 });
  fixture.flush();

  assert.equal(fixture.fouls.length, 0);
  assert.equal(fixture.system.isPlayerLocked(2), false);
});

test("takim arkadasina temas faul sayilmaz", () => {
  const fixture = createFixture();
  fixture.system.handleSlideStart(1);
  collide(fixture, 3);
  fixture.flush();

  assert.equal(fixture.fouls.length, 0);
});

test("karar callbacki gelecekte uyari, sari ve kirmizi kart altyapisini besler", () => {
  let candidate;
  const fixture = createFixture({
    decideFoul: (value) => {
      candidate = value;
      return { isFoul: true, sanction: "yellow", reason: "late_tackle" };
    },
  });
  fixture.system.handleSlideStart(1);
  collide(fixture);
  fixture.flush();

  assert.deepEqual(fixture.fouls[0].decision, {
    isFoul: true,
    sanction: "yellow",
    reason: "late_tackle",
  });
  assert.deepEqual(candidate.contactPosition, { x: 5, y: 0 });
  assert.equal(candidate.offenderTeamId, 1);
  assert.equal(candidate.victimTeamId, 2);
  assert.equal(candidate.relativeSpeed, Math.hypot(3, -2));
});

test("mac disinda faul uretilmez ve reset bekleyen karari gecersiz kilar", () => {
  const warmup = createFixture({ phase: "warmup" });
  warmup.system.handleSlideStart(1);
  collide(warmup);
  warmup.flush();
  assert.equal(warmup.fouls.length, 0);

  const reset = createFixture();
  reset.system.handleSlideStart(1);
  collide(reset);
  reset.system.resetAll();
  reset.flush();
  assert.equal(reset.fouls.length, 0);
});

for (const direction of [1, -1]) for (const ballFirst of [true, false]) {
  test(`swept contacts direction=${direction} ball callback first=${ballFirst}`, () => {
    for (const [x, expected] of [[24, 0], [24.5, 0], [26, 1]]) {
      const f = createFixture();
      f.room.getPlayer(1).disc.speed.x = 4 * direction;
      f.room.getPlayer(2).disc = { pos: { x: 31.5 * direction, y: 0 }, speed: { x: 0, y: 0 } };
      f.room.getBall = () => ({ radius: 8, pos: { x: x * direction, y: 0 }, speed: { x: 0, y: 0 } });
      f.system.handleSlideStart(1);
      const ballContact = () => f.system.handleSlideBallContact({ slidingPlayerId: 1 });
      if (ballFirst) ballContact();
      collide(f);
      collide(f);
      if (!ballFirst) ballContact();
      f.flush();
      assert.equal(f.fouls.length, expected, 'ball x=' + x);
      if (expected) assert.equal(f.fouls[0].position.x, 16.5 * direction);
    }
  });
}

test('a simultaneous legal goal keeps the foul for discipline and consumes the callback once', () => {
  const f = createFixture();
  f.system.handleSlideStart(1);
  collide(f);
  assert.equal(f.system.hasPendingContact(2, 1), true);
  assert.equal(f.system.resolveForGoal(2), true);
  f.flush();
  assert.equal(f.fouls.length, 1);
  assert.equal(f.fouls[0].goalAdvantage, true);
  assert.equal(f.system.isPlayerLocked(2), false);
  assert.equal(f.announcements.length, 0);
});
