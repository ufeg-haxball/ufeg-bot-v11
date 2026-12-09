const assert = require("node:assert/strict");
const test = require("node:test");
const { createAnnouncementFontSystem } = require("../../src/room/players/player-font");
const { PlayerSessionStore } = require("../../src/room/players/player-session.store");
const fontCommand = require("../../src/commands/handlers/font.commands");

function fixture() {
  const calls = [];
  const small = { id: 1, login: true, uid: "u1", auth: "a1", normalizedName: "demo", language: "tr", font: "small" };
  const normal = { id: 2, login: true, uid: "u2", font: "normal" };
  const sessions = new Map([[1, small], [2, normal]]);
  const original = (...args) => calls.push(args);
  const room = { players: [{ id: 1 }, { id: 2 }], sendAnnouncement: original };
  const fonts = createAnnouncementFontSystem({ getSession: (id) => sessions.get(id) });
  fonts.attach(room);
  return { calls, small, normal, sessions, original, room, fonts };
}

test("broadcast font size belongs to each reader and bold announcements use regular weight", () => {
  const { room, calls } = fixture();
  room.sendAnnouncement("GOAL", null, 0xff0000, "bold", 2);
  assert.deepEqual(calls, [
    ["GOAL", 1, 0xff0000, "small", 2],
    ["GOAL", 2, 0xff0000, "normal", 2],
  ]);
});

test('explicit POTM and rating highlights keep bold for both font sizes', () => {
  const { room, calls } = fixture();
  room.sendAnnouncement('POTM', null, 0xffffff, 'potm-bold', 2);
  assert.deepEqual(calls.map(call => call[3]), ['small-bold', 'bold']);
  room.sendAnnouncement('RATING', null, 0x00ff80, 'rating-bold', 1);
  assert.deepEqual(calls.slice(2).map(call => call[3]), ['small-bold', 'bold']);
});

test("private messages keep their recipient and normal selection removes small text", () => {
  const { room, calls, small } = fixture();
  room.sendAnnouncement("private", 1, 0x123456, "italic", 0);
  assert.equal(calls[0][1], 1);
  assert.equal(calls[0][3], "small-italic");
  small.font = "normal";
  room.sendAnnouncement("private", 1, 0x123456, "small-bold", 0);
  assert.equal(calls[1][1], 1);
  assert.equal(calls[1][3], "normal");
  assert.equal(calls.length, 2);
});

test("reattaching does not duplicate announcements and cleanup restores the room method", () => {
  const { room, calls, fonts, original } = fixture();
  fonts.attach(room);
  room.sendAnnouncement("test", null);
  assert.equal(calls.length, 2);
  fonts.reset();
  assert.equal(room.sendAnnouncement, original);
});

test("small preferences are restored when authenticating a new room session", () => {
  const sessions = new PlayerSessionStore();
  sessions.create({ id: 1, auth: "a" }, { displayName: "Demo", nameKey: "demo" }, 20_000);
  const session = sessions.authenticate(1, { uid: "u1", displayName: "Demo", normalizedName: "demo", font: "small" });
  assert.equal(session.font, "small");
  sessions.clear();
});

test("font commands save only their owner's preference and the reply immediately uses the new size", async () => {
  const { room, sessions, small, normal, calls } = fixture();
  const writes = [];
  const context = {
    room, sessions, session: small, player: { id: 1 }, args: ["normal"],
    accountRepository: { setFontPreference: async (request) => { writes.push(request); return { success: true }; } },
  };
  await fontCommand.execute(context);
  assert.equal(small.font, "normal");
  assert.equal(normal.font, "normal");
  assert.equal(calls.at(-1)[1], 1);
  assert.equal(calls.at(-1)[3], "normal");
  context.args = ["küçük"];
  await fontCommand.execute(context);
  const { isCurrent, ...request } = writes.at(-1);
  assert.deepEqual(request, { uid: "u1", playerAuth: "a1", nameKey: "demo", font: "small",
    playerConn: undefined, nick: undefined });
  assert.equal(isCurrent(), true);
  sessions.delete(1);
  assert.equal(isCurrent(), false, "a delayed write must not authenticate a reused player ID");
  assert.equal(small.font, "small");
  assert.equal(normal.font, "normal");
  assert.equal(calls.at(-1)[3], "small");
});

test("invalid choices and failed writes keep the existing font", async () => {
  const { room, sessions, small } = fixture();
  let writes = 0;
  const context = {
    room, sessions, session: small, player: { id: 1 }, args: ["bold"],
    accountRepository: { setFontPreference: async () => { writes += 1; return { success: false }; } },
  };
  await fontCommand.execute(context);
  assert.equal(writes, 0);
  context.args = ["normal"];
  await fontCommand.execute(context);
  assert.equal(writes, 1);
  assert.equal(small.font, "small");
});
