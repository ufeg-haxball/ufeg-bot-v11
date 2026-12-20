const test = require("node:test");
const assert = require("node:assert/strict");
const { createBanVoteSystem } = require("../../src/room/players/ban-vote.system");
const { createDefaultCommandRegistry } = require("../../src/commands/registry");

function fixture() {
  let time = 1_000_000;
  let phase = "match";
  const timers = new Set(), sessions = new Map(), players = [], messages = [], bans = [];
  for (let id = 1; id <= 9; id++) {
    players.push({ id, team: { id: id <= 7 ? 1 : id === 8 ? 2 : 0 }, auth: `auth-${id}` });
    sessions.set(id, { uid: `u${id}`, auth: `auth-${id}`, login: true, name: `Player${id}`, language: id === 8 ? "en" : "tr" });
  }
  const room = { players, getPlayer: (id) => players.find((player) => player.id === id),
    sendAnnouncement: (...args) => messages.push(args) };
  const timedBans = { async banUser(record) { bans.push(record); return { success: true }; } };
  const system = createBanVoteSystem({ getRoom: () => room, sessions, timedBans,
    getCurrentMapType: () => phase, now: () => time,
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.add(timer); return timer; },
    cancelTimeout: (timer) => timers.delete(timer) });
  system.handleGameStart();
  return { system, timedBans, sessions, players, messages, bans, timers,
    setTime: (value) => { time = value; }, setPhase: (value) => { phase = value; } };
}

test('vote progress matches the package orange design with dynamic target ID and duration', async () => {
  const f = fixture();
  f.players.find(player => player.id === 7).name = '[7] Player7';
  await f.system.castVote(1, 7);
  const bar = '▰'.repeat(3) + '▱'.repeat(13);
  assert.equal(f.messages.length, 9);
  for (const [message, id, color, style] of f.messages) {
    assert.equal(message, id === 8
      ? `🗳️ [7] Ban vote for Player7:    ${bar} 16%    (closes in 10 minutes 0 seconds.)`
      : `🗳️ [7] Player7 için ban oylaması:    ${bar} %16    (10 dakika 0 saniye  sonra kapanacak.)`);
    assert.equal(color, 0xcb8f51);
    assert.equal(style, 'normal');
    assert.doesNotMatch(message, /@Player7|1\/6|\{\w+\}/u);
  }
  f.messages.length = 0;
  f.setTime(1_599_000);
  await f.system.castVote(2, 7);
  assert.ok(f.messages.some(([message, id]) => id === 1
    && message.endsWith('0 dakika 1 saniye  sonra kapanacak.)')));
  f.system.finalize();
});

test("late teammates need sixty unpaused playing seconds and team changes reset eligibility", async () => {
  const f = fixture();
  f.players[0].team.id = 0;
  f.system.handleGameStart();
  assert.equal((await f.system.castVote(2, 7)).success, true);
  f.players[0].team.id = 1;
  f.system.handlePlayerTeamChange(1, 1);
  assert.equal((await f.system.castVote(1, 7)).reason, "playTimeRequired");
  f.system.handleGamePauseChange(true);
  for (let i = 0; i < 3600; i++) f.system.handleGameTick();
  f.system.handleGamePauseChange(false);
  for (let i = 0; i < 3599; i++) f.system.handleGameTick();
  assert.equal((await f.system.castVote(1, 7)).reason, "playTimeRequired");
  f.system.handleGameTick();
  assert.equal((await f.system.castVote(1, 7)).success, true);
  f.system.handlePlayerTeamChange(1, 0);
  f.system.handlePlayerTeamChange(1, 1);
  assert.equal((await f.system.castVote(1, 7)).reason, "playTimeRequired");
  f.system.finalize();
});

test("six unique teammate votes fill the bar and produce one 60-minute account ban", async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => f.system.castVote(i + 1, 7)));
  assert.ok(results.every((result) => result.success));
  assert.equal(f.bans.length, 1);
  assert.equal(f.bans[0].uid, "u7");
  assert.equal(f.bans[0].banTime, 1_000_000 + 60 * 60_000);
  assert.ok(f.messages.some(([message]) => message.includes("%100") && message.includes("▰".repeat(16))));
  assert.ok(f.messages.some(([message, id]) => id === 8 && message.includes("60 min")));
  assert.equal(f.system.getVote("u7"), null);
  assert.equal(f.timers.size, 0);
  f.system.finalize();
});

test("self votes, opponents, spectators and non-match phases cannot add votes", async () => {
  const f = fixture();
  assert.equal((await f.system.castVote(7, 7)).reason, "self");
  assert.equal((await f.system.castVote(8, 7)).reason, "ownTeamOnly");
  assert.equal((await f.system.castVote(9, 7)).reason, "ownTeamOnly");
  for (const phase of ["warmup", "formation", "little_match", "penalty"]) {
    f.setPhase(phase);
    assert.equal((await f.system.castVote(1, 7)).reason, "matchOnly");
  }
  assert.equal(f.system.getVote("u7"), null);
  f.system.finalize();
});

test("votes last ten minutes without being extended and duplicate accounts/auths cannot vote twice", async () => {
  const f = fixture();
  await f.system.castVote(1, 7);
  const expiresAt = f.system.getVote("u7").expiresAt;
  f.players.push({ id: 10, team: { id: 1 }, auth: "changed-auth" });
  f.sessions.set(10, { ...f.sessions.get(1), auth: "changed-auth" });
  f.system.handlePlayerTeamChange(10, 1);
  for (let i = 0; i < 3600; i++) f.system.handleGameTick();
  assert.equal((await f.system.castVote(10, 7)).reason, "alreadyVoted");
  f.sessions.set(10, { ...f.sessions.get(1), uid: "new-account" });
  assert.equal((await f.system.castVote(10, 7)).reason, "alreadyVoted");
  f.setTime(1_100_000);
  await f.system.castVote(2, 7);
  assert.equal(f.system.getVote("u7").expiresAt, expiresAt);
  assert.equal(f.system.getVote("u7").count, 2);
  const timer = [...f.timers][0];
  assert.equal(timer.delay, 10 * 60_000);
  f.setTime(expiresAt);
  timer.callback();
  assert.equal(f.system.getVote("u7"), null);
  assert.equal(f.bans.length, 0);
  f.system.finalize();
});

test("rejoining with a new player ID resumes the same target poll", async () => {
  const f = fixture();
  await f.system.castVote(1, 7);
  const expiresAt = f.system.getVote("u7").expiresAt;
  f.players.find((player) => player.id === 7).id = 70;
  f.sessions.set(70, f.sessions.get(7));
  f.sessions.delete(7);
  await f.system.castVote(2, 70);
  assert.deepEqual(f.system.getVote("u7"), { count: 2, expiresAt, status: "active" });
  f.system.finalize();
});

test("a failed ban is retried without resetting the ban duration or double counting votes", async () => {
  const f = fixture();
  let attempts = 0;
  f.timedBans.banUser = async (record) => {
    attempts += 1;
    f.bans.push(record);
    if (attempts === 1) throw new Error("offline");
    return { success: true };
  };
  for (let id = 1; id <= 6; id++) await f.system.castVote(id, 7);
  assert.equal(f.system.getVote("u7").status, "resolving");
  const retry = [...f.timers].find((timer) => timer.delay === 5000);
  f.setTime(1_005_000);
  retry.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(f.bans[0].banTime, f.bans[1].banTime);
  assert.equal(f.bans[0].operationId, f.bans[1].operationId);
  assert.equal(f.system.getVote("u7"), null);
  f.system.finalize();
});

test('the final whistle closes polls and rejects votes while the match map is still visible', async () => {
  const f = fixture();
  await f.system.castVote(1, 7);
  assert.ok(f.system.getVote('u7'));
  const oldTimer = [...f.timers][0];
  f.system.handleGameStop();
  assert.equal(f.system.getVote('u7'), null);
  assert.equal(f.timers.size, 0);
  assert.equal((await f.system.castVote(2, 7)).reason, 'matchOnly');
  const before = f.messages.length;
  oldTimer.callback();
  assert.equal(f.messages.length, before);
  f.system.handleGameStart();
  assert.equal((await f.system.castVote(2, 7)).success, true);
  f.system.finalize();
});

test('a vote queued in the previous match cannot leak into the next match', async () => {
  const f = fixture();
  const pending = f.system.castVote(1, 7);
  f.system.handleGameStop(); f.system.handleGameStart();
  assert.equal((await pending).reason, 'matchOnly');
  assert.equal(f.system.getVote('u7'), null);
  f.system.finalize();
});

test("vote command aliases accept ID and optional plus without exposing the command in chat", async () => {
  const registry = createDefaultCommandRegistry();
  assert.equal(registry.find("v"), registry.find("oyla"));
  assert.equal(registry.find("vote"), registry.find("oyla"));
  const session = { language: "tr" }, votes = [];
  const command = registry.find("v");
  await command.execute({ args: ["+", "7"], player: { id: 1 }, session, sessions: new Map([[1, session]]),
    banVotes: { castVote: async (...args) => { votes.push(args); return { success: true }; } } });
  assert.deepEqual(votes, [[1, 7]]);
});
