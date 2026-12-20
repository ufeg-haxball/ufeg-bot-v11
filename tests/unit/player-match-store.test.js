const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createPlayerMatchStore,
  PLAYER_MATCH_STAT_NAMES,
} = require("../../src/football/match/player-match.store");

test('starter eligibility excludes the bench and spectators, survives reconnect, and resets next match', () => {
  const { store, red, blue } = createFixture();
  const spectator = { id: 10, name: 'Waiting', team: 0, auth: 'waiting' };
  const bench = { id: 11, name: 'Bench', team: 1, auth: 'bench' };
  const waiting = store.upsertPlayer(spectator, { uid: 'waiting-uid' });
  const substitute = store.upsertPlayer(bench, { uid: 'bench-uid' });
  store.advanceTick({ inPlay: false });
  assert.equal(store.get(red.id).extra.startedMatch, undefined);
  store.advanceTick({ inPlay: true, excludedPlayerIds: new Set([bench.id]) });
  assert.equal(store.get(red.id).extra.startedMatch, true);
  assert.equal(store.get(blue.id).extra.startedMatch, true);
  assert.equal(waiting.extra.startedMatch, undefined);
  assert.equal(substitute.extra.startedMatch, undefined);
  store.setTeam(spectator.id, 2);
  store.advanceTick({ inPlay: true });
  assert.equal(waiting.extra.startedMatch, undefined, 'late entry cannot become a starter');
  assert.equal(substitute.extra.startedMatch, undefined, 'bench entry cannot become a starter');
  store.disconnect(red.id);
  const reconnected = store.upsertPlayer({ ...red, id: 27 }, { uid: 'red-uid' });
  assert.equal(reconnected.extra.startedMatch, true);
  const saved = store.finish('ended', 1);
  assert.equal(saved.players.find(p => p.playerId === 27).extra.startedMatch, true);
  store.begin({ phase: 'match', players: [red, blue] });
  assert.equal(store.get(red.id).extra.startedMatch, undefined);
  store.advanceTick({ inPlay: true });
  assert.equal(store.get(red.id).extra.startedMatch, true);
});

test('changing positions preserves match data and records time separately for each role', () => {
  const f = createFixture(), record = f.store.get(f.red.id);
  f.store.setRole(f.red.id, { primaryPosition: 'forward', isGoalkeeper: false });
  f.store.increment(f.red.id, 'goals', 2);
  f.store.recordCard(f.red.id, 'yellow');
  for (let i = 0; i < 8; i++) f.store.advanceTick({ inPlay: true });
  f.store.setRole(f.red.id, { primaryPosition: 'goalkeeper', isGoalkeeper: true });
  for (let i = 0; i < 3; i++) f.store.advanceTick({ inPlay: true });
  assert.equal(f.store.get(f.red.id), record);
  assert.equal(record.stats.goals, 2); assert.equal(record.cards.yellow, 1);
  assert.equal(record.time.onFieldTicks, 11); assert.equal(record.time.goalkeeperTicks, 3);
  assert.deepEqual(record.extra.positionTicks, { forward: 8, goalkeeper: 3 });
  const before = structuredClone(record.extra.positionTicks);
  f.store.advanceTick({ inPlay: true, excludedPlayerIds: new Set([f.red.id]) });
  assert.deepEqual(record.extra.positionTicks, before, 'bench time is not role time');
});

function createFixture(options = {}) {
  let time = 1000;
  const store = createPlayerMatchStore({ now: () => time, ...options });
  const red = { id: 7, name: "Demo", team: { id: 1 }, auth: "private-red-auth" };
  const blue = { id: 9, name: "Blue", team: { id: 2 }, auth: "private-blue-auth" };
  store.begin({
    phase: "match",
    players: [
      { player: red, account: { uid: "red-uid", primaryPosition: "ST" } },
      { player: blue, account: { uid: "blue-uid", primaryPosition: "GK", isGoalkeeper: true } },
    ],
  });
  return { store, red, blue, setTime: (value) => { time = value; } };
}

test('trusted session auth keeps test identities separate despite a shared native auth', () => {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [] });
  const first = { id: 1, name: 'FirstPlayer', auth: 'same-native-auth', team: 1 };
  const second = { ...first, id: 2, name: 'SecondPlayer' };
  const a = store.upsertPlayer(first, { login: true, auth: 'test-auth-one' });
  const b = store.upsertPlayer(second, { login: true, auth: 'test-auth-two' });
  assert.notEqual(a, b);
  assert.equal(a.connected, true);
  assert.equal(b.connected, true);
  store.recordTouch(1);
  assert.equal(a.stats.touches, 1);
  assert.equal(b.stats.touches, 0);
  assert.equal(store.upsertPlayer({ ...first, id: 3 }, { login: true, auth: 'test-auth-one' }), a);
  assert.equal(store.get(2), b);
});

test('unauthenticated connections cannot steal an existing auth or UID match binding', () => {
  const { store, red } = createFixture();
  const record = store.get(red.id);
  store.recordTouch(red.id);
  for (const account of [{ login: false }, { login: false, uid: 'red-uid' }]) {
    assert.equal(store.upsertPlayer({ ...red, id: 25, team: { id: 0 } }, account), null);
    assert.equal(store.get(red.id), record);
    assert.equal(store.get(25), null);
    assert.equal(record.playerId, red.id);
    assert.equal(record.teamId, 1);
    assert.equal(record.connected, true);
    assert.equal(record.stats.touches, 1);
  }
  store.disconnect(red.id);
  assert.equal(store.upsertPlayer({ ...red, id: 25 }, { login: true, uid: 'red-uid' }), record);
  assert.equal(store.get(25), record);
  assert.equal(record.stats.touches, 1);
});

test('match start excludes explicitly unauthenticated spectators, retaining access-free compatibility', () => {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [
    { player: { id: 1, auth: 'shared', team: 1 }, account: { uid: 'u1', login: true } },
    { player: { id: 2, auth: 'shared', team: 0 }, account: { login: false } },
    { player: { id: 3, auth: 'other', team: 2 } },
  ] });
  assert.equal(store.get(1).teamId, 1);
  assert.equal(store.get(2), null);
  assert.equal(store.get(3).teamId, 2);
  assert.equal(store.list().length, 2);
});

test('match goal attribution uses account nicknames instead of ID-prefixed room names', () => {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [
    { player: { id: 7, name: '[7] Demo', team: { id: 1 } }, account: { uid: 'u7', name: 'Demo' } },
    { player: { id: 9, name: '[9] Ali', team: { id: 1 } }, account: { uid: 'u9', name: 'Ali' } },
  ] });
  store.recordTouch(9); store.recordTouch(7); store.recordGoal(1);
  assert.equal(store.getState().lastGoal.scorerName, 'Demo');
  assert.equal(store.getState().lastGoal.assistName, 'Ali');
});

test('match goal attribution strips its matching runtime ID if account name is missing', () => {
  const store = createPlayerMatchStore();
  store.begin({ phase: 'match', players: [{ id: 7, name: '[7] Demo', team: { id: 1 } }] });
  store.recordTouch(7); store.recordGoal(1);
  assert.equal(store.getState().lastGoal.scorerName, 'Demo');
});

for (const winner of [1, 2]) test(`forfeit records official team ${winner} 3-0 without synthesizing goals`, () => {
  const { store } = createFixture();
  store.recordGoal(1); store.recordGoal(2);
  const stats = store.list().map(player => ({ ...player.stats }));
  assert.equal(store.recordForfeit(winner), true);
  assert.deepEqual(store.getState().score, winner === 1 ? { red: 3, blue: 0 } : { red: 0, blue: 3 });
  assert.deepEqual(store.getState().forfeit.playedScore, { red: 1, blue: 1 });
  assert.deepEqual(store.list().map(player => player.stats), stats);
  const finished = store.finish('ended', winner);
  assert.equal(finished.winningTeamId, winner);
  assert.deepEqual(finished.forfeit.playedScore, { red: 1, blue: 1 });
  store.begin({ phase: 'match' });
  assert.equal(store.getState().forfeit, null);
  assert.deepEqual(store.getState().score, { red: 0, blue: 0 });
});

test('position percentage is archived and survives auth reconnect without exposing auth', () => {
  const { store, red } = createFixture();
  const target = { x: -650, y: -200 };
  store.setPositioning(red.id, { currentScore: 90, averageScore: 82.5,
    sampledTicks: 120, warnings: 1, target, role: 'defender', slotKey: 'dl' });
  target.x = 999;
  store.disconnect(red.id);
  store.upsertPlayer({ ...red, id: 20 }, { uid: 'red-uid' });
  assert.equal(store.get(20).extra.positioning.averageScore, 82.5);
  assert.equal(store.get(20).extra.positioning.target.x, -650);
  const ended = store.finish();
  assert.equal(ended.players.find(p => p.uid === 'red-uid').extra.positioning.sampledTicks, 120);
  assert.equal(JSON.stringify(ended).includes(red.auth), false);
});

test("match players start with independent runtime counters and no account credentials", () => {
  const { store } = createFixture();
  const red = store.get(7);
  const blue = store.get(9);
  assert.equal(store.getState().status, "running");
  assert.equal(store.getState().phase, "match");
  assert.equal(red.uid, "red-uid");
  assert.equal(red.primaryPosition, "ST");
  assert.equal(blue.isGoalkeeper, true);
  for (const name of PLAYER_MATCH_STAT_NAMES) assert.equal(red.stats[name], 0);
  assert.deepEqual(red.cards, { yellow: 0, red: 0, sentOff: false });
  assert.equal(red.rating, null);
  assert.deepEqual(red.extra, {});
  red.extra.note = "red-only";
  assert.deepEqual(blue.extra, {});
  assert.equal(store.get(99), null);
  const json = JSON.stringify(store.getSnapshot());
  assert.equal(json.includes("private-red-auth"), false);
  assert.equal(json.includes("private-blue-auth"), false);
});

test("touches preserve the previous other player's pass provenance and bound history", () => {
  const { store, setTime } = createFixture({ touchHistoryLimit: 3 });
  const position = { x: 4, y: 5 };
  const velocity = { x: 3, y: 4 };
  const first = store.recordTouch(7, { kind: "kick", position, ballVelocity: velocity });
  position.x = 999;
  velocity.x = 999;
  assert.deepEqual(first.position, { x: 4, y: 5 });
  assert.deepEqual(first.ballVelocity, { x: 3, y: 4 });
  assert.equal(first.teamId, 1);
  assert.equal(first.tick, 0);
  assert.equal(first.at, 1000);
  store.advanceTick({ inPlay: true });
  setTime(1017);
  store.recordTouch(7);
  assert.equal(store.getState().ball.previousTouch, null);
  store.recordTouch(9);
  const passSource = store.getState().ball.previousTouch;
  assert.equal(passSource.playerId, 7);
  store.recordTouch(9);
  store.recordTouch(9);
  assert.equal(store.getState().ball.previousTouch, passSource);
  assert.equal(store.getState().ball.touchHistory.length, 3);
  assert.equal(store.get(7).stats.touches, 2);
  assert.equal(store.get(7).stats.kicks, 1);
  assert.equal(store.get(9).stats.touches, 3);
  assert.equal(store.getState().ball.lastKick, first);
  assert.equal(store.get(9).last.touch.at, 1017);
});

test("sustained confirmed contact refreshes time without adding touch episodes", () => {
  const { store, setTime } = createFixture();
  store.recordTouch(7);
  setTime(1200);
  store.recordTouch(7, { countTouch: false });
  assert.equal(store.get(7).stats.touches, 1);
  assert.equal(store.getState().ball.lastTouch.at, 1200);
  assert.equal(store.getState().ball.touchHistory.length, 1);
  store.recordTouch(9, { countTouch: false });
  assert.equal(store.getState().ball.previousTouch.playerId, 7);
  assert.equal(store.getState().ball.lastTouch.playerId, 9);
  assert.equal(store.get(9).stats.touches, 0);
});

test("touch history can be disabled without disabling attribution", () => {
  const { store } = createFixture({ touchHistoryLimit: 0 });
  store.recordTouch(7);
  store.recordTouch(9);
  assert.deepEqual(store.getState().ball.touchHistory, []);
  assert.equal(store.getState().ball.lastTouch.playerId, 9);
  assert.equal(store.getState().ball.previousTouch.playerId, 7);
});

test("goals use the team captured at touch time and do not infer assists", () => {
  const { store } = createFixture();
  store.recordTouch(7);
  store.setTeam(7, 2);
  store.recordGoal(1);
  assert.equal(store.get(7).stats.goals, 1);
  assert.equal(store.get(7).stats.ownGoals, 0);
  assert.equal(store.get(9).stats.goalsConceded, 1);
  assert.equal(store.get(7).stats.assists, 0);
  store.clearBallTouches();
  store.recordTouch(9);
  store.recordGoal(1);
  assert.equal(store.get(9).stats.ownGoals, 1);
  assert.deepEqual(store.getState().score, { red: 2, blue: 0 });
});

test("unattributed goals and disconnected keepers do not fabricate player data", () => {
  const { store } = createFixture();
  store.disconnect(9);
  assert.equal(store.recordGoal(1), true);
  assert.equal(store.get(7).stats.goals, 0);
  assert.equal(store.get(9).stats.goalsConceded, 0);
  assert.equal(store.recordGoal(0), false);
  assert.deepEqual(store.getState().score, { red: 1, blue: 0 });
});

test("a reconnect rebinds stable identity without losing counters or goal attribution", () => {
  const { store, red } = createFixture();
  const record = store.get(7);
  store.recordSlide(7);
  store.recordTouch(7);
  store.disconnect(7);
  const rebound = store.upsertPlayer(
    { ...red, id: 15, name: "Demo-return" },
    { uid: "red-uid" },
  );
  assert.equal(rebound, record);
  assert.equal(store.get(7), null);
  assert.equal(store.get(15).stats.slides, 1);
  assert.equal(store.get(15).connected, true);
  assert.equal(store.get(15).name, "Demo-return");
  assert.equal(store.list().length, 2);
  store.recordGoal(1);
  assert.equal(store.get(15).stats.goals, 1);
});

test("reused room IDs keep old records while a different account gets fresh counters", () => {
  const { store } = createFixture();
  store.recordSlide(7);
  const previous = store.get(7);
  store.disconnect(7);
  store.upsertPlayer(
    { id: 7, name: "Other", team: 1, auth: "other-auth" },
    { uid: "other-uid" },
  );
  assert.notEqual(store.get(7), previous);
  assert.equal(store.get(7).stats.slides, 0);
  assert.equal(previous.stats.slides, 1);
  assert.equal(previous.connected, false);
  assert.equal(store.list().length, 3);
});

test("different registered accounts sharing a device auth retain separate match records", () => {
  const { store, red } = createFixture();
  store.recordSlide(7);
  const previous = store.get(7);
  store.disconnect(7);
  store.upsertPlayer({ ...red, id: 20 }, { uid: "new-account-uid" });
  assert.notEqual(store.get(20), previous);
  assert.equal(store.get(20).stats.slides, 0);
  assert.equal(previous.uid, "red-uid");
});

test("a UID retains match data after an auth change and recycled IDs cannot steal its goal", () => {
  const { store, red } = createFixture();
  store.recordSlide(7);
  store.recordTouch(7);
  const scorer = store.get(7);
  store.disconnect(7);
  store.upsertPlayer(
    { ...red, id: 18, auth: "replacement-device-auth" },
    { uid: "red-uid" },
  );
  assert.equal(store.get(18), scorer);
  assert.equal(scorer.stats.slides, 1);
  store.upsertPlayer(
    { id: 7, name: "Newcomer", team: 1, auth: "newcomer-auth" },
    { uid: "newcomer-uid" },
  );
  store.recordGoal(1);
  assert.equal(store.get(18).stats.goals, 1);
  assert.equal(store.get(7).stats.goals, 0);
});

test("auth-only and anonymous players can gain a UID without losing existing data", () => {
  const store = createPlayerMatchStore();
  const player = { id: 7, name: "Demo", team: 1, auth: "some-auth" };
  store.begin({ phase: "match", players: [player] });
  store.recordSlide(7);
  const original = store.get(7);
  store.upsertPlayer(player, { uid: "now-logged-in" });
  assert.equal(store.get(7), original);
  assert.equal(original.uid, "now-logged-in");
  assert.equal(original.stats.slides, 1);
  const anonymous = { id: 9, name: "Anon", team: 2 };
  store.upsertPlayer(anonymous);
  store.recordSlide(9);
  const anonymousRecord = store.get(9);
  store.upsertPlayer({ ...anonymous, auth: "new-auth" }, { uid: "logged-in-anon" });
  assert.equal(store.get(9), anonymousRecord);
  assert.equal(anonymousRecord.stats.slides, 1);
});

test("rule events record cards, fouls, slides and saves without enforcing game rules", () => {
  const { store } = createFixture();
  store.recordSlide(7);
  store.recordSlidePlayerContact(7, 9);
  assert.equal(store.get(7).stats.foulsCommitted, 0);
  store.recordFoul(7, 9);
  store.recordCard(7);
  store.recordCard(7);
  assert.equal(store.get(7).cards.sentOff, false);
  store.recordCard(7, "red");
  store.recordTackle(7);
  store.recordSave(9);
  assert.equal(store.get(7).stats.slides, 1);
  assert.equal(store.get(7).stats.slidePlayerContacts, 1);
  assert.equal(store.get(7).stats.foulsCommitted, 1);
  assert.equal(store.get(9).stats.foulsSuffered, 1);
  assert.deepEqual(store.get(7).cards, { yellow: 2, red: 1, sentOff: true });
  assert.equal(store.get(7).last.foulCommitted.otherPlayerId, 9);
  assert.equal(store.get(9).last.foulSuffered.otherPlayerId, 7);
  assert.equal(store.get(7).last.slidePlayerContact.otherPlayerId, 9);
  assert.equal(store.get(7).stats.tackles, 1);
  assert.equal(store.get(9).stats.saves, 1);
  assert.equal(store.get(7).teamId, 1);
  assert.equal(store.get(7).connected, true);
});

test("time tracks on-field, ball-in-play, keeper and contact ticks separately", () => {
  const { store } = createFixture();
  store.upsertPlayer({ id: 11, name: "Spec", team: 0 });
  store.advanceTick();
  store.advanceTick({ inPlay: true });
  store.addContactTick(7);
  store.disconnect(7);
  store.advanceTick({ inPlay: true });
  assert.equal(store.getState().tick, 3);
  assert.deepEqual(store.get(7).time, {
    onFieldTicks: 2, inPlayTicks: 1, goalkeeperTicks: 0,
    goalkeeperInPlayTicks: 0, ballContactTicks: 1,
  });
  assert.deepEqual(store.get(9).time, {
    onFieldTicks: 3, inPlayTicks: 2, goalkeeperTicks: 3,
    goalkeeperInPlayTicks: 2, ballContactTicks: 0,
  });
  assert.equal(store.get(11).time.onFieldTicks, 0);
});

test("movement is detached from physics vectors and distance accumulates without teleport resets", () => {
  const { store } = createFixture();
  const position = { x: 1, y: 2 };
  const velocity = { x: 3, y: 4 };
  assert.equal(store.setMovement(7, { position, velocity, distance: 0.5 }), true);
  position.x = 99;
  velocity.y = 99;
  store.setMovement(7, { distance: 1.25 });
  assert.deepEqual(store.get(7).movement, {
    position: { x: 1, y: 2 }, velocity: { x: 3, y: 4 }, speed: 5, distance: 1.75,
  });
  store.setTeam(7, 0);
  assert.deepEqual(store.get(7).movement, {
    position: null, velocity: null, speed: 0, distance: 1.75,
  });
  assert.equal(store.setMovement(7, { position: { x: NaN, y: 0 }, distance: 5 }), false);
  assert.equal(store.get(7).movement.distance, 1.75);
});

test("snapshots are detached JSON records and finished matches survive immediate restarts", () => {
  const { store, setTime } = createFixture();
  store.recordTouch(7);
  store.recordSlide(7);
  const snapshot = store.getSnapshot();
  snapshot.players[0].stats.slides = 99;
  snapshot.ball.lastTouch.position = { x: 999, y: 999 };
  assert.equal(store.get(7).stats.slides, 1);
  assert.equal(store.getState().ball.lastTouch.position, null);
  setTime(3000);
  store.finish("score_limit", 1);
  assert.equal(store.getState().status, "finished");
  const completed = store.getLastMatch();
  assert.equal(completed.startedAt, 1000);
  assert.equal(completed.endedAt, 3000);
  assert.equal(completed.reason, "score_limit");
  assert.equal(completed.winningTeamId, 1);
  store.finish("different", 2);
  assert.equal(store.getLastMatch().reason, "score_limit");
  store.begin({ phase: "little_match", players: [{ id: 7, name: "Demo", team: 1 }] });
  assert.notEqual(store.getState().matchId, completed.matchId);
  assert.equal(store.get(7).stats.slides, 0);
  assert.equal(store.getLastMatch().players[0].stats.slides, 1);
  completed.players[0].stats.slides = 99;
  assert.equal(store.getLastMatch().players[0].stats.slides, 1);
  assert.doesNotThrow(() => JSON.stringify(store.getSnapshot()));
});

test("resetting ball provenance preserves player counters and disciplinary data", () => {
  const { store } = createFixture();
  store.recordTouch(7, { kind: "kick" });
  store.recordTouch(9);
  store.recordSlide(7);
  store.recordCard(7);
  store.clearBallTouches();
  assert.deepEqual(store.getState().ball, {
    lastTouch: null, previousTouch: null, lastKick: null, touchHistory: [],
    goalTouch: null, goalPreviousTouch: null,
  });
  assert.equal(store.get(7).stats.kicks, 1);
  assert.equal(store.get(7).stats.slides, 1);
  assert.equal(store.get(7).cards.yellow, 1);
});

test('finished telemetry and report copies retain all details without sharing mutable data', () => {
  const { store } = createFixture();
  const telemetry = { events: [{ type: 'kick', snapshot: { players: [{ id: 7, position: { x: 10, y: 20 } }] } }],
    frames: [{ tick: 15, ball: { position: { x: 30, y: 40 } } }], playerMetrics: { 7: { counters: { passes: 2 } } } };
  store.getState().telemetry = telemetry;
  const report = store.finish('ended', 1);
  assert.deepEqual(report.telemetry, telemetry);
  const original = JSON.parse(JSON.stringify(report));
  report.telemetry.events[0].snapshot.players[0].position.x = 999;
  report.players[0].stats.goals = 99;
  telemetry.frames[0].ball.position.x = 888;
  assert.deepEqual(store.getLastMatch(), original);
  const nextRead = store.getLastMatch();
  nextRead.telemetry.playerMetrics[7].counters.passes = 777;
  store.begin({ phase: 'match', players: [] });
  assert.deepEqual(store.getLastMatch(), original);
});

test("invalid or unsafe mutations fail without creating arbitrary statistics", () => {
  const { store } = createFixture();
  for (const name of ["__proto__", "constructor", "unknown", "rating"]) {
    assert.equal(store.increment(7, name), false);
  }
  for (const amount of [-1, 0.25, NaN, Infinity, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(store.increment(7, "slides", amount), false);
  }
  assert.equal(store.increment(7, "slides", Number.MAX_SAFE_INTEGER), true);
  assert.equal(store.increment(7, "slides"), false);
  assert.equal(store.get(7).stats.slides, Number.MAX_SAFE_INTEGER);
  assert.equal(store.recordTouch(99), null);
  assert.equal(store.recordTouch(7, { kind: "unknown" }), null);
  assert.equal(store.recordFoul(7, 99), false);
  assert.equal(store.recordFoul(7, 7), false);
  assert.equal(store.get(7).stats.foulsCommitted, 0);
  assert.equal(store.recordCard(7, "blue"), false);
  assert.equal(store.setTeam(7, 3), false);
  assert.equal(store.recordSlidePlayerContact(7, 7), false);
  assert.equal(store.upsertPlayer({ id: -1, name: "bad" }), null);
  store.finish();
  assert.equal(store.recordSlide(7), false);
  assert.equal(store.recordCard(7), false);
  assert.equal(store.advanceTick(), false);
});

test("finalize releases current references while retaining the last completed match", () => {
  const { store } = createFixture();
  store.recordSlide(7);
  store.finalize();
  assert.equal(store.getState().status, "idle");
  assert.equal(store.get(7), null);
  assert.deepEqual(store.list(), []);
  assert.equal(store.getLastMatch().players[0].stats.slides, 1);
  assert.equal(store.getLastMatch().reason, "finalized");
});
