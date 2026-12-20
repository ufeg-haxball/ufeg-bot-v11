const test = require("node:test");
const assert = require("node:assert/strict");
const { createCommandSystem } = require("../../src/commands/command-system");

function fixture(language = "tr") {
  const announcements = [];
  const players = [{ id: 1, name: "[1] Demo" }, { id: 2, name: "[2] Other" }];
  const sessions = new Map([
    [1, { login: true, name: "Demo", language, afk: false }],
    [2, { login: true, afk: true }],
    [99, { login: true, afk: true }], // An offline session must not be counted.
  ]);
  const room = { players, getPlayer: (id) => players.find((player) => player.id === id),
    sendAnnouncement: (message, id) => announcements.push({ message, id }) };
  const assignments = new Map([[1, { role: "defender" }]]);
  let changes = 0;
  const formationPositions = { state: { selectionOpen: true, assignments }, changePosition(id) {
    if (!assignments.has(id)) return false;
    changes += 1;
    assignments.delete(id);
    return true;
  } };
  const matchFlow = { state: { winStreak: { teamId: null, count: 0 } } };
  const system = createCommandSystem({ getRoom: () => room, OperationType: { SendChat: 4 },
    sessions, accountRepository: {}, commandCooldownMs: 0, getCurrentMapType: () => "formation",
    formationPositions, matchFlow });
  return { sessions, announcements, matchFlow, assignments, get changes() { return changes; },
    chat(text) { return system.handleOperationReceived(4, { byId: 1, text }); } };
}

test("duration aliases answer privately in the viewer's language and AFKs count only live players", () => {
  const f = fixture();
  assert.equal(f.chat("!dk"), false);
  assert.match(f.announcements.at(-1).message, /15 dk/u);
  f.chat("!afks");
  assert.match(f.announcements.at(-1).message, /AFK oyuncu: 1/u);
  f.sessions.get(1).language = "en";
  f.chat("!time");
  assert.match(f.announcements.at(-1).message, /15 min/u);
  assert.ok(f.announcements.every((message) => message.id === 1));
});

test("streak commands show the winning side and handle an empty streak", () => {
  const f = fixture();
  f.chat("!seri");
  assert.equal(f.announcements.at(-1).message, '▸ @Demo, şu an devam eden bir seri yok.');
  f.matchFlow.state.winStreak = { teamId: 1, count: 3 };
  f.chat("!seri");
  assert.equal(f.announcements.at(-1).message, '🔥 🔴 Kırmızı takım · 3 maçlık galibiyet serisi');
  f.sessions.get(1).language = "en";
  f.chat("!streak");
  assert.equal(f.announcements.at(-1).message, '🔥 🔴 Red team · 3-match winning streak');
});

test('position change is blocked during match start and available again if start is cancelled', () => {
  const f = fixture();
  f.matchFlow.state.matchStartTimer = 0;
  f.chat('!değiş');
  assert.equal(f.changes, 0);
  assert.ok(f.assignments.has(1));
  assert.match(f.announcements.at(-1).message, /Diziliş tamamlandı/u);
  assert.equal(f.announcements.at(-1).id, 1);
  f.matchFlow.state.matchStartTimer = null;
  f.matchFlow.state.formationClosing = {};
  f.sessions.get(1).language = 'en';
  f.chat('!change');
  assert.equal(f.changes, 0);
  assert.match(f.announcements.at(-1).message, /Formation complete/u);
  f.matchFlow.state.formationClosing = null;
  f.chat('!degis');
  assert.equal(f.changes, 1);
});

test("changing a position releases only the requester and position lookup reflects the change", () => {
  const f = fixture();
  f.chat("!mevkim");
  assert.match(f.announcements.at(-1).message, /Stoper/u);
  assert.equal(f.chat("!değiş"), false);
  assert.equal(f.changes, 1);
  f.chat("!mevkim");
  assert.match(f.announcements.at(-1).message, /şu an bir mevkin yok/u);
  f.chat("!change");
  assert.equal(f.changes, 1);
});
