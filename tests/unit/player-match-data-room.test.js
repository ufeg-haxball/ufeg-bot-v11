const assert = require("node:assert/strict");
const test = require("node:test");

const FootballRoomConfig = require("../../src/room/football-room.config");
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function RoomConfig(metadata) { this.metadata = metadata; }
const API = {
  AllowFlags: { CreateRoom: 1, JoinRoom: 2 },
  OperationType: { SendChat: 1 },
  RoomConfig,
};

function createFixture(options = {}) {
  const ball = { radius: 10, pos: { x: 0, y: 0 }, speed: { x: 1, y: 0 } };
  const room = {
    players: [],
    gameState: { state: 1 },
    getPlayer(id) { return this.players.find((player) => player.id === id) ?? null; },
    getBall: () => ball,
    setPlayerTeam(id, teamId) {
      const player = this.getPlayer(id);
      if (player) player.team = { id: teamId };
    },
    setPlayerAdmin() {},
    sendAnnouncement() {},
    kickPlayer() {},
  };
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false,
    enableBallCurve: false,
    enableSlide: false,
    matchDataNow: () => 1000,
    ...options,
  });
  config.room = room;
  config.currentMapType = "match";

  function addPlayer(id = 1) {
    const player = {
      id, name: `Player${id}`, auth: `browser-${id}`, conn: `127.0.0.${id}`, team: { id: 1 },
      disc: { radius: 15, pos: { x: 20, y: 0 }, speed: { x: 0, y: 0 } },
    };
    room.players.push(player);
    return player;
  }
  return { addPlayer, ball, config, room };
}

test('a penalty uses native kicks and never enters the charged curve handler on its release tick', t => {
  const f = createFixture({ enableBallCurve: true });
  t.after(() => f.config.finalize());
  f.addPlayer(); f.config.onGameStart();
  let active = true, chargedKicks = 0;
  f.config.penaltySystem.isRestartActive = () => active;
  f.config.penaltySystem.handlePlayerBallKick = () => { active = false; return true; };
  f.config.ballCurveSystem.handlePlayerBallKick = () => { chargedKicks++; };
  f.config.onPlayerBallKick(1);
  assert.equal(chargedKicks, 0);
  f.config.onPlayerBallKick(1);
  assert.equal(chargedKicks, 1);
});

test('V11 replay goal-kick cap 23.48 survives restart release without leaking into the next ordinary kick', t => {
  const f = createFixture({ enableBallCurve: true });
  t.after(() => f.config.finalize());
  f.addPlayer(); f.config.onGameStart();
  const contexts = [];
  f.config.goalKickSystem.state.restart = { teamId: 1, spot: { x: -1450, y: -200 } };
  f.config.goalKickSystem.handlePlayerBallKick = () => { f.config.goalKickSystem.state.restart = null; };
  f.config.ballCurveSystem.handlePlayerBallKick = (id, context) => { contexts.push(context); };
  f.config.onPlayerBallKick(1);
  assert.equal(contexts[0].isSetPiece, true);
  assert.deepEqual(contexts[0].goalKick.spot, { x: -1450, y: -200 });
  assert.equal(contexts[0].goalKick.teamId, 1);
  assert.equal(contexts[0].goalKick.power.maxBallSpeed, 23.48);
  f.config.onPlayerBallKick(1);
  assert.equal(contexts[1].isSetPiece, false);
  assert.equal(contexts[1].goalKick, null);
});

test('match archives are disabled by default while match data remains active', t => {
  const f = createFixture();
  t.after(() => f.config.finalize());
  assert.equal(f.config.matchArchiveWriter, null);
  assert.ok(f.config.matchDataSystem);
});

test('native game end uploads the detached telemetry archive once without player credentials', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'room-match-archive-test-'));
  const saved = [];
  const f = createFixture({ enableMatchArchives: true, matchArchiveDirectory: directory,
    accountRepository: { saveMatchArchive: async match => saved.push(match) } });
  t.after(async () => {
    f.config.finalize();
    await f.config.matchArchiveWriter.flush();
    await fs.rm(directory, { recursive: true, force: true });
  });
  f.addPlayer();
  f.config.onGameStart(); f.config.onGameTick(); f.config.onPlayerBallKick(1);
  f.config.onTeamGoal(1); f.config.onGameEnd(1); f.config.onGameStop();
  await f.config.matchArchiveWriter.flush();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].reason, 'ended');
  assert.equal(saved[0].players[0].stats.goals, 1);
  assert.ok(saved[0].telemetry.events.some(event => event.type === 'kick'));
  assert.ok(!JSON.stringify(saved).includes('browser-1'));
  assert.ok(!JSON.stringify(saved).includes('127.0.0.1'));
});

test("room callbacks feed match data and preserve external handlers, context and results", (t) => {
  const calls = [];
  const eventNames = [
    "gameStart", "gameTick", "collisionDiscVsDisc", "playerBallKick", "teamGoal",
    "positionsReset", "playerJoin", "playerTeamChange", "playerLeave",
    "gamePauseChange", "stadiumChange",
  ];
  const handlers = Object.fromEntries(eventNames.map((name) => [name, function (...args) {
    calls.push({ name, context: this, args });
    return name;
  }]));
  const f = createFixture({ handlers });
  t.after(() => f.config.finalize());
  const player = f.addPlayer();
  const marker = { eventData: true };
  assert.equal(f.config.onGameStart(0, marker), "gameStart");
  assert.equal(f.config.matchDataSystem.store, f.config.matchData);
  assert.equal(f.config.onCollisionDiscVsDisc(0, null, 7, 1, marker), "collisionDiscVsDisc");
  assert.equal(f.config.onPlayerBallKick(1, marker), "playerBallKick");
  assert.equal(f.config.matchData.get(1).stats.touches, 1);
  assert.equal(f.config.matchData.get(1).stats.kicks, 1);
  assert.equal(f.config.onGameTick(marker), "gameTick");
  assert.equal(f.config.matchData.get(1).time.onFieldTicks, 1);
  assert.equal(f.config.onTeamGoal(1, 0, {}, 0, f.ball, marker), "teamGoal");
  assert.equal(f.config.matchData.get(1).stats.goals, 1);
  assert.equal(f.config.onPositionsReset(marker), "positionsReset");
  assert.equal(f.config.matchData.getState().ball.lastTouch, null);

  const joined = f.addPlayer(2);
  assert.equal(f.config.onPlayerJoin(joined, marker), "playerJoin");
  assert.ok(f.config.matchData.get(2));
  joined.team = { id: 2 };
  assert.equal(f.config.onPlayerTeamChange(2, 2, 0, marker), "playerTeamChange");
  assert.equal(f.config.matchData.get(2).teamId, 2);
  assert.equal(f.config.onPlayerLeave(player, "left", false, 0, marker), "playerLeave");
  assert.equal(f.config.matchData.get(1).connected, false);
  assert.equal(f.config.onGamePauseChange(true, 0, marker), "gamePauseChange");
  assert.equal(f.config.onStadiumChange({ name: "next" }, 0, marker), "stadiumChange");
  assert.equal(f.config.matchData.getLastMatch().reason, "stadium_changed");
  assert.equal(calls.length, eventNames.length);
  assert.ok(calls.every((entry) => entry.context === f.config));
  assert.deepEqual(calls.find((entry) => entry.name === "collisionDiscVsDisc").args,
    [0, null, 7, 1, marker]);
  assert.deepEqual(calls.find((entry) => entry.name === "playerLeave").args,
    [player, "left", false, 0, marker]);
});

test("game end saves the completed match before a handler immediately restarts the room", (t) => {
  let starts = 0;
  const f = createFixture({
    handlers: {
      gameStart() { starts += 1; },
      gameEnd() {
        this.onGameStart();
        return "restarted";
      },
    },
  });
  t.after(() => f.config.finalize());
  f.addPlayer();
  f.config.onGameStart();
  f.config.onPlayerBallKick(1);
  f.config.onTeamGoal(1, 0, {}, 0, f.ball);
  assert.equal(f.config.onGameEnd(1), "restarted");
  assert.equal(starts, 2);
  assert.equal(f.config.matchData.get(1).stats.goals, 0);
  const previous = f.config.matchData.getLastMatch();
  assert.equal(previous.reason, "ended");
  assert.equal(previous.winningTeamId, 1);
  assert.equal(previous.players[0].stats.goals, 1);
});

test("authentication creates the player's session-linked match record only after access succeeds", async (t) => {
  const f = createFixture({
    enablePlayerAccess: true,
    enableMatchFlow: false,
    enableCommands: false,
    accountRepository: {
      async listTimedBans() { return []; },
      async tryAutoLogin() {
        return {
          status: "authenticated",
          account: {
            uid: "authenticated-account", displayName: "Player1", normalizedName: "player1",
            primaryPosition: "GK",
          },
        };
      },
    },
  });
  t.after(() => f.config.finalize());
  f.config.onGameStart();
  const player = f.addPlayer();
  f.config.onPlayerJoin(player);
  const session = f.config.playerSessions.get(1);
  assert.equal(session.login, false);
  assert.equal(f.config.matchData.get(1), null);
  assert.equal(session.matchData == null, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.login, true);
  const record = f.config.matchData.get(1);
  assert.equal(record.uid, "authenticated-account");
  assert.equal(record.primaryPosition, "GK");
  assert.equal(f.config.matchData.get(1), record);
  assert.equal(session.matchData, record);
  f.config.onPlayerLeave(player, "left", false, 0);
  assert.equal(f.config.playerSessions.get(1), null);
  assert.equal(record.connected, false);
});
