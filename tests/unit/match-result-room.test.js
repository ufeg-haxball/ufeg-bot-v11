const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const FootballRoomConfig = require('../../src/room/football-room.config');
function RoomConfig() {}
const API = { RoomConfig, AllowFlags: { CreateRoom: 1, JoinRoom: 2 }, OperationType: { SendChat: 2 } };

for (const language of ['tr', 'en']) {
  test(`${language} match rewards persist and update the session without XP/SP chat announcements`, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-silent-rewards-'));
    const messages = [], writes = [];
    const stats = { rankPoints: 130, goals: 1 };
    const config = new FootballRoomConfig(API, {
      enableCommands: false, enableMatchFlow: false, enableMatchResults: true,
      enableMatchRecording: false, enableBanReports: false, matchResultDirectory: directory,
      accountRepository: {
        async recordMatchResults(players, options) {
          writes.push({ players, options });
          return [{ uid: 'uid-demo', xp: 1505, stats, statsRevision: 1,
            rewards: { xpGained: 505, rankDelta: 30 } }];
        },
      },
    });
    t.after(async () => {
      config.finalize(); await config.matchResultWriter.finalize();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const player = { id: 1, name: 'Demo', auth: 'auth', conn: 'conn', team: 1 };
    config.room = { players: [player], getPlayer: id => id === 1 ? player : null,
      sendAnnouncement: (...args) => messages.push(args) };
    const session = config.playerSessions.create(player, { displayName: 'Demo', nameKey: 'demo' }, 20_000);
    config.playerSessions.authenticate(1, { uid: 'uid-demo', displayName: 'Demo', language,
      xp: 1000, stats: { rankPoints: 100 } });
    await config.matchResultWriter.enqueue({ matchId: 'match-silent-rewards', reason: 'ended',
      winningTeamId: 1, players: [{ uid: 'uid-demo', name: 'Demo', teamId: 1,
        rating: 7.5, stats: { goals: 1 }, time: { inPlayTicks: 420 * 60 } }] });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].options.winningTeamId, 1);
    assert.equal(session.xp, 1505);
    assert.deepEqual(session.stats, stats);
    assert.equal(session.statsRevision, 1);
    assert.deepEqual(messages, []);
  });
}

async function fixture(t, series) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-result-room-'));
  const prepared = [], timers = [];
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: series, enableCommands: false, enableMatchResults: false,
    enableBallCurve: false, enableSlide: false, enableFouls: false, enableFormationPositions: false,
    matchRecordingDirectory: directory, onMatchResultPrepared: details => prepared.push(details),
    accountRepository: { async listTimedBans() { return []; } },
    matchFlowConfig: { mapTransitionMs: 0, postMatchDelayMs: 5000 },
    shootoutConfig: { startDelayMs: 0 },
    shootoutScheduleTimeout(callback) { const timer = { callback, unref() {} }; timers.push(timer); return timer; },
    shootoutCancelTimeout() {},
    stadiums: Object.fromEntries(['penalty_red', 'penalty_blue'].map(key => [key,
      { name: key, discs: [{ pos: { x: -1000, y: 0 }, speed: { x: 0, y: 0 } },
        { pos: { x: 140, y: 0 }, speed: { x: 0, y: 0 } }], segments: [] }])),
  });
  const ball = { pos: { x: 0, y: 0 }, speed: { x: 1, y: 0 }, radius: 8 };
  const room = { players: Array.from({ length: 23 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`,
    auth: `auth-${i + 1}`, team: { id: i < 11 ? 1 : i < 22 ? 2 : 0 },
    disc: { pos: { x: 20, y: 0 }, speed: { x: 0, y: 0 }, radius: 15, invMass: 0.5, cGroup: 6 } })),
    gameState: { state: 1, timeElapsed: 0, redScore: 0, blueScore: 0 },
    getPlayer(id) { return this.players.find(player => player.id === id); }, getBall: () => ball,
    getDisc(id) { return id === 0 ? ball : this.stadium?.discs[id]; },
    startRecording() { return true; }, stopRecording() { return Uint8Array.from([1, 2, 3]); },
    sendAnnouncement() {}, setPlayerAvatar() {},
    setPlayerTeam(id, teamId) { const p = this.getPlayer(id); if (p) p.team = { id: teamId }; },
    setPlayerDiscProperties(id, values) { const d = this.getPlayer(id)?.disc;
      if (d && Number.isFinite(values.x)) d.pos = { x: values.x, y: values.y }; },
    setDiscProperties(id, values) { const d = this.getDisc(id); if (!d) return;
      if (Number.isFinite(values.x)) d.pos = { x: values.x, y: values.y }; },
    setScoreLimit() {}, setTimeLimit() {},
    startGame() { config.onGameStart(); }, stopGame() { config.onGameStop(); },
    setCurrentStadium(stadium) { this.stadium = stadium; config.onStadiumChange(stadium); },
  };
  config.room = room; config.currentMapType = 'match';
  if (series) {
    for (const player of room.players) {
      config.playerSessions.create(player, { displayName: player.name, nameKey: player.name }, 20000);
      config.playerSessions.authenticate(player.id, { uid: `uid-${player.id}`, displayName: player.name, language: 'tr' });
    }
    const flow = config.matchFlowSystem;
    flow.state.phase = flow.PHASE.MATCH;
    flow.state.lockedMatchTeams = new Map(room.players.filter(p => p.team.id).map(p => [p.id, p.team.id]));
    flow.state.lineup = { assignments: room.players.filter(p => p.team.id).map(p => ({ playerId: p.id,
      teamId: p.team.id, role: [11, 22].includes(p.id) ? 'goalkeeper' : 'forward' })) };
  }
  t.after(async () => { config.finalize(); await config.matchRecordingSystem.flush();
    await fs.rm(directory, { recursive: true, force: true }); });
  config.onGameStart(); room.gameState.timeElapsed = 0.1; config.onGameTick();
  function goal(playerId, teamId, seconds, penalty = false) {
    config.matchDataSystem.handleRestartTaken(playerId, penalty ? 'penalty' : 'free_kick');
    room.gameState.timeElapsed = seconds; config.onGameTick();
    config.onPlayerBallKick(playerId); config.onTeamGoal(teamId, 0, {}, 0); config.onPositionsReset();
  }
  function leave(id) { const player = room.getPlayer(id); room.players = room.players.filter(p => p.id !== id);
    config.onPlayerLeave(player); }
  return { config, room, prepared, timers, goal, leave };
}

test('normal match prepares a local replay/result pair with final ten-player roster and departed penalty scorer', async t => {
  const f = await fixture(t, false);
  f.goal(1, 1, 93, true); f.leave(1);
  f.config.onGameEnd(1); await f.config.matchRecordingSystem.flush();
  assert.equal(f.prepared.length, 1);
  const result = JSON.parse(await fs.readFile(f.prepared[0].resultFile, 'utf8'));
  assert.equal(result.match.teams.red.length, 10);
  assert.equal(result.match.teams.blue.length, 11);
  assert.equal(result.match.goals[0].scorerName, 'P1');
  assert.equal(result.match.goals[0].penalty, true);
  assert.deepEqual(result.match.score, { red: 1, blue: 0 });
  assert.equal(result.match.shootoutScore, null);
  assert.match(result.discord.messages[0].embeds[0].fields[2].value, /01:33 ⚽ P1 \(pen\)/u);
});

test('real room shootout lifecycle keeps final regulation teams and only the separate 5-6 shootout score', async t => {
  const f = await fixture(t, true);
  f.goal(1, 1, 12); f.goal(12, 2, 190); f.leave(1);
  f.config.onGameEnd(0);
  const series = f.config.shootoutSystem;
  assert.equal(series.isActive(), true);
  assert.equal(f.prepared.length, 0);
  f.leave(2);
  for (let i = 0; i < 12; i++) {
    const teamId = series.state.current.teamId;
    series.handleTeamGoal(i === 10 ? 3 - teamId : teamId, 0, {}, 1);
    f.timers.shift().callback();
  }
  assert.equal(series.isActive(), false);
  await f.config.matchRecordingSystem.flush();
  assert.equal(f.prepared.length, 1);
  const result = f.prepared[0].result.match;
  assert.equal(result.teams.red.length, 9);
  assert.equal(result.teams.blue.length, 11);
  assert.equal(result.goals.length, 2);
  assert.deepEqual(result.score, { red: 1, blue: 1 });
  assert.deepEqual(result.shootoutScore, { red: 5, blue: 6 });
  assert.equal(result.winningTeamId, 2);
});
