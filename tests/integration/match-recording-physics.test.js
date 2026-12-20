const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const API = require('node-haxball')();
const FootballRoomConfig = require('../../src/room/football-room.config');
const { createMatchRecordingSystem } = require('../../src/football/match/match-recording.system');
const { loadMatchStadium, loadPenaltyStadium } = require('../../src/room/maps/stadium-loader');

test('a normal match writes a decodable native replay from gameTime until its winner, excluding later frames', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-native-replay-'));
  const saved = [], errors = [];
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false, enableMatchData: false, enableBallCurve: false,
    enableSlide: false, enableFormationPositions: false,
    matchRecordingDirectory: directory, onMatchRecordingSaved: entry => saved.push(entry),
    onMatchRecordingError: error => errors.push(error),
  });
  const callbacks = {};
  for (const name of ['GameStart', 'GameStop', 'GameEnd', 'GameTick', 'StadiumChange']) {
    callbacks[`on${name}`] = (...args) => config[`on${name}`](...args);
  }
  const sandbox = API.Room.sandbox(callbacks, {
    requestAnimationFrame: callback => setTimeout(callback, 2), cancelAnimationFrame: clearTimeout,
  });
  sandbox.setSimulationSpeed(0);
  config.room = {
    get players() { return sandbox.state.players; },
    get gameState() { return sandbox.gameState; }, get stadium() { return sandbox.state.stadium; },
    getPlayer: id => sandbox.state.getPlayer(id), getBall: () => sandbox.gameState?.physicsState.discs[0],
    startRecording: () => sandbox.startRecording(), stopRecording: () => sandbox.stopRecording(),
    setDiscProperties: (id, values) => sandbox.setDiscProperties(id, 0, values, 0),
    sendAnnouncement() {},
  };
  t.after(async () => {
    config.finalize(); await config.matchRecordingSystem.flush(); sandbox.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  });
  config.currentMapType = 'match';
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0);
  sandbox.startGame(0);
  for (let i = 0; i < 10; i++) sandbox.runSteps(1);
  assert.equal(sandbox.gameState.timeElapsed, 0);
  assert.equal(sandbox.isRecording(), false);
  sandbox.gameState.state = 1;
  sandbox.setSimulationSpeed(1);
  const deadline = Date.now() + 5000;
  while (!sandbox.isRecording() && Date.now() < deadline) await delay(10);
  assert.equal(sandbox.isRecording(), true);
  await delay(100);
  const endFrame = sandbox.currentFrameNo;
  config.onGameEnd(2);
  assert.equal(sandbox.isRecording(), false);
  await delay(60);
  await config.matchRecordingSystem.flush();
  assert.equal(saved.length, 1);
  assert.deepEqual(errors, []);
  // The native decoder needs a standalone buffer starting at byteOffset 0.
  // Node Buffers can be views into a larger allocation even when bytes are valid.
  const replay = API.Replay.readAll(Uint8Array.from(await fs.readFile(saved[0].file)));
  assert.equal(replay.version, 3);
  assert.ok(replay.roomData.gameState.timeElapsed > 0);
  assert.ok(replay.totalFrames > 0 && replay.totalFrames <= endFrame);
  assert.ok(sandbox.currentFrameNo > endFrame, 'later room frames are excluded');
  assert.equal(saved[0].winningTeamId, 2);
  assert.equal(saved[0].reason, 'ended');
  const result = JSON.parse(await fs.readFile(saved[0].resultFile, 'utf8'));
  assert.equal(result.replayFile, path.basename(saved[0].file));
  assert.equal(result.match.winningTeamId, 2);
  assert.equal(result.discord.messages[0].embeds[0].title, 'MAÇ SONUCU');
  assert.equal((await fs.readdir(directory)).length, 2);
});

test('native recording remains decodable across red and blue shootout map changes', async t => {
  let shootout = false, phase = 'match', data = null;
  const sandbox = API.Room.sandbox({}, {
    requestAnimationFrame: callback => setTimeout(callback, 2), cancelAnimationFrame: clearTimeout,
  });
  sandbox.setSimulationSpeed(0);
  const room = { get gameState() { return sandbox.gameState; },
    startRecording: () => sandbox.startRecording(), stopRecording: () => sandbox.stopRecording() };
  const system = createMatchRecordingSystem({ getRoom: () => room, getCurrentMapType: () => phase,
    isShootoutActive: () => shootout, saveReplay: async (_file, bytes) => { data = bytes; } });
  t.after(async () => { await system.finalize(); sandbox.destroy(); });
  sandbox.setCurrentStadium(loadMatchStadium(API.Utils), 0); sandbox.startGame(0);
  sandbox.gameState.state = 1; sandbox.runSteps(1);
  system.handleGameStart(); system.handleGameTick();
  sandbox.setSimulationSpeed(1); await delay(60);
  shootout = true; phase = 'shootout'; system.handleRegulationEnd(0);
  for (const side of ['red', 'blue']) {
    system.handleGameStop(); sandbox.stopGame(0);
    system.handleStadiumChange(); sandbox.setCurrentStadium(loadPenaltyStadium(API.Utils, side), 0);
    system.handleGameStart(); sandbox.startGame(0); await delay(60);
    assert.equal(sandbox.isRecording(), true);
  }
  system.finish({ winningTeamId: 1 }); await system.flush();
  const replay = API.Replay.readAll(Uint8Array.from(data));
  assert.equal(replay.version, 3);
  assert.ok(replay.totalFrames > 0);
  assert.equal(replay.events.filter(event => event.eventType === API.OperationType.SetStadium).length, 2);
});
