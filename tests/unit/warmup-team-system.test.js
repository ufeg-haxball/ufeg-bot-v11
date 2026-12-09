const assert = require("node:assert/strict");
const test = require("node:test");

const {
  TEAM,
  createWarmupTeamSystem,
} = require("../../src/phases/warmup/warmup-team.system");

function createFixture(mapType = "warmup") {
  const teamChanges = [];
  const sessionMap = new Map();
  const room = {
    players: [],
    setPlayerTeam(playerId, teamId) {
      const player = this.players.find((current) => current.id === playerId);
      if (player) player.team = { id: teamId };
      teamChanges.push({ playerId, teamId });
    },
  };
  const system = createWarmupTeamSystem({
    getRoom: () => room,
    getCurrentMapType: () => mapType,
    sessions: { get: (playerId) => sessionMap.get(playerId) ?? null },
  });

  function addPlayer(id, login = true) {
    const player = { id, team: { id: TEAM.SPECTATORS } };
    room.players.push(player);
    sessionMap.set(id, { login, afk: false });
    return player;
  }

  return { addPlayer, room, system, teamChanges };
}

test("isinmada oyuncular once kirmizi sonra mavi olacak sekilde dengelenir", () => {
  const fixture = createFixture();
  const first = fixture.addPlayer(1);
  const second = fixture.addPlayer(2);
  const third = fixture.addPlayer(3);

  assert.equal(fixture.system.assignPlayer(first), TEAM.RED);
  assert.equal(fixture.system.assignPlayer(second), TEAM.BLUE);
  assert.equal(fixture.system.assignPlayer(third), TEAM.RED);
  assert.deepEqual(fixture.teamChanges, [
    { playerId: 1, teamId: TEAM.RED },
    { playerId: 2, teamId: TEAM.BLUE },
    { playerId: 3, teamId: TEAM.RED },
  ]);
});

test("giris yapmamis oyuncu isinma takimlarina alinmaz", () => {
  const fixture = createFixture();
  const player = fixture.addPlayer(1, false);

  assert.equal(fixture.system.assignPlayer(player), false);
  assert.deepEqual(fixture.teamChanges, []);
});

test("isinma disindaki haritalarda otomatik takim dagitimi yapilmaz", () => {
  const fixture = createFixture("match");
  const player = fixture.addPlayer(1);

  assert.equal(fixture.system.assignPlayer(player), false);
  assert.deepEqual(fixture.teamChanges, []);
});
