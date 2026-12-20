const test = require("node:test");
const assert = require("node:assert/strict");
const FootballRoomConfig = require("../../src/room/football-room.config");

test("room command routing turns six teammate votes into a persisted native auth ban", async (t) => {
  function RoomConfig() {}
  const API = { RoomConfig, AllowFlags: { CreateRoom: 1, JoinRoom: 2 }, OperationType: { SendChat: 4 } };
  const records = [], native = new Map(), kicks = [], messages = [];
  const config = new FootballRoomConfig(API, {
    enableBanReports: false,
    enableMatchFlow: false, enableMatchData: false, commandCooldownMs: 0,
    accountRepository: {
      async listTimedBans() { return []; },
      async saveTimedBan(record) { records.push(record); },
      async clearTimedBan() {},
    },
  });
  t.after(() => config.finalize());
  const players = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1, name: `Player${i + 1}`, auth: `auth-${i + 1}`, conn: "local", team: { id: 1 },
  }));
  config.room = {
    players, getPlayer: (id) => players.find((player) => player.id === id),
    sendAnnouncement: (message) => messages.push(message),
    addAuthBan(auth) { native.set(1, auth); return [1]; },
    removeBan: (id) => native.delete(id),
    kickPlayer: (...args) => kicks.push(args),
  };
  config.currentMapType = "match";
  for (const player of players) {
    config.playerSessions.create(player, { displayName: player.name, nameKey: player.name.toLowerCase() }, 20_000);
    config.playerSessions.authenticate(player.id, { uid: `uid-${player.id}`, displayName: player.name, language: "tr" });
  }
  config.onGameStart();
  for (let id = 1; id <= 6; id++) {
    assert.equal(config.onOperationReceived(4, { byId: id, text: id % 2 ? "!v 7" : "!oyla + 7" }), false);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(records.length, 1);
  assert.equal(records[0].uid, "uid-7");
  assert.equal(native.get(1), "auth-7");
  assert.equal(kicks[0][0], 7);
  assert.equal(kicks[0][2], false);
  assert.ok(messages.some((message) => message.startsWith('🗳️')
    && message.includes('%100') && message.includes('▰'.repeat(16))));
  assert.ok(messages.some((message) => message.includes("60 dk banlandı")));
});
