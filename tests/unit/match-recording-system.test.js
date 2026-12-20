const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createMatchRecordingSystem } = require('../../src/football/match/match-recording.system');

function fixture(options = {}) {
  let phase = 'match', shootout = false, id = 0;
  const calls = [], saved = [], errors = [], writes = [];
  const room = { gameState: { timeElapsed: 0 },
    startRecording() { calls.push('start'); return true; },
    stopRecording() { calls.push('stop'); return Uint8Array.from([72, 66, 82, 50, 1, 2]); } };
  const system = createMatchRecordingSystem({
    getRoom: () => room, getCurrentMapType: () => phase, isShootoutActive: () => shootout,
    createId: () => `id-${++id}`, now: () => 1793000000000,
    saveReplay: async (file, data) => { writes.push({ file, data }); },
    onSaved: entry => saved.push(entry), onError: error => errors.push(error), ...options,
  });
  return { system, room, calls, saved, errors, writes,
    setPhase(value) { phase = value; }, setShootout(value) { shootout = value; },
    begin() { system.handleGameStart(); room.gameState.timeElapsed = 0.016; system.handleGameTick(); } };
}

test('recording starts exactly once when native gameTime first advances, never during kickoff setup', async () => {
  const f = fixture();
  f.system.handleGameStart();
  for (let i = 0; i < 60; i++) f.system.handleGameTick();
  assert.deepEqual(f.calls, []);
  f.room.gameState.timeElapsed = 0.016;
  f.system.handleGameTick(); f.system.handleGameTick();
  assert.deepEqual(f.calls, ['start']);
  f.room.gameState.pauseGameTickCounter = 120;
  f.system.handleGameTick();
  assert.equal(f.system.getState().active, true, 'pauses/stoppages do not end the recording');
  f.system.finish({ winningTeamId: 2 }); f.system.finish();
  await f.system.flush();
  assert.deepEqual(f.calls, ['start', 'stop']);
  assert.equal(f.writes.length, 1);
  assert.deepEqual([...f.writes[0].data], [72, 66, 82, 50, 1, 2]);
  assert.equal(f.saved[0].winningTeamId, 2);
  assert.equal(f.saved[0].reason, 'ended');
  assert.ok(f.saved[0].file.endsWith('.hbr'));
});

test('warmup, little match and formation do not record; disabling also excludes normal matches', () => {
  const f = fixture();
  for (const phase of ['warmup', 'little_match', 'formation', 'penalty_red', 'penalty_blue']) {
    f.setPhase(phase); f.begin();
  }
  assert.deepEqual(f.calls, []);
  const disabled = fixture({ enabled: false }); disabled.begin();
  assert.deepEqual(disabled.calls, []);
});

test('one recording spans regulation and every shootout map until the final winner', async () => {
  const f = fixture(); f.begin();
  f.setShootout(true); f.setPhase('shootout');
  f.system.handleGameStop(); f.system.handleStadiumChange();
  f.system.handleGameStart(); f.system.handleRegulationEnd(0);
  for (let i = 0; i < 12; i++) {
    f.system.handleGameStop(); f.system.handleStadiumChange(); f.system.handleGameStart();
  }
  assert.deepEqual(f.calls, ['start']);
  f.system.finish({ winningTeamId: 1 }); await f.system.flush();
  assert.deepEqual(f.calls, ['start', 'stop']);
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].winningTeamId, 1);
});

test('regulation-only recording ends at the draw rather than recording shootouts', async () => {
  const f = fixture({ includeShootout: false }); f.begin();
  f.system.handleRegulationEnd(0); f.setShootout(true); f.setPhase('shootout');
  f.system.handleGameStop(); f.system.handleStadiumChange(); f.system.handleGameStart();
  await f.system.flush();
  assert.deepEqual(f.calls, ['start', 'stop']);
  assert.equal(f.saved[0].reason, 'ended');
});

test('unexpected stop saves an interrupted recording, next match gets a distinct file', async () => {
  const f = fixture(); f.begin(); f.system.handleGameStop();
  f.begin(); f.system.finish(); await f.system.flush();
  assert.equal(f.saved.length, 2);
  assert.notEqual(f.saved[0].file, f.saved[1].file);
  assert.match(f.saved[0].file, /-interrupted\.hbr$/);
});

test('a failed start never stops someone else\'s recording, and a failed save can be retried', async () => {
  const blocked = fixture(); blocked.room.startRecording = () => false;
  blocked.begin(); blocked.system.finish();
  assert.equal(blocked.errors.length, 1);
  assert.deepEqual(blocked.calls, []);
  let fail = true;
  const f = fixture({ async saveReplay() { if (fail) throw Object.assign(new Error('disk'), { code: 'ENOSPC' }); } });
  f.begin(); f.system.finish(); await f.system.flush();
  assert.equal(f.system.getState().pendingFiles.length, 1);
  fail = false; await f.system.flush();
  assert.equal(f.system.getState().pendingFiles.length, 0);
  assert.equal(f.saved.length, 1);
});

test('finalize saves the active recording and prevents any later restart', async () => {
  const f = fixture(); f.begin(); await f.system.finalize();
  f.system.handleGameStart(); f.system.handleGameTick();
  assert.deepEqual(f.calls, ['start', 'stop']);
  assert.equal(f.saved[0].reason, 'room_closed');
});

test('native bytes are saved in one transaction to the configured local replay directory', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-recording-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const f = fixture({ directory, saveReplay: undefined }); f.begin(); f.system.finish();
  await f.system.flush();
  const files = await fs.readdir(directory);
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith('.hbr'));
  assert.deepEqual([...await fs.readFile(path.join(directory, files[0]))], [72, 66, 82, 50, 1, 2]);
});

test('the result manifest and replay are paired and snapshotted before any asynchronous write', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-result-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const summary = { startedAt: 1793000000000, score: { red: 2, blue: 2 },
    teams: { red: [{ playerId: 1, name: 'Final player' }], blue: [] },
    shootoutScore: { red: 5, blue: 6 }, winningTeamId: 2, goals: [] };
  const f = fixture({ directory, saveReplay: undefined, getSummary: () => JSON.parse(JSON.stringify(summary)) });
  f.begin(); f.system.finish({ winningTeamId: 2 });
  summary.teams.red = []; summary.score.red = 99;
  await f.system.flush();
  assert.equal(f.saved.length, 1);
  const manifest = JSON.parse(await fs.readFile(f.saved[0].resultFile, 'utf8'));
  assert.equal(manifest.replayFile, path.basename(f.saved[0].file));
  assert.deepEqual(manifest.match.score, { red: 2, blue: 2 });
  assert.equal(manifest.match.teams.red[0].name, 'Final player');
  assert.deepEqual(manifest.match.shootoutScore, { red: 5, blue: 6 });
  assert.equal((await fs.readdir(directory)).length, 2);
});

test('failure to build a result message never discards the native recording', async () => {
  const f = fixture({ getSummary() { throw new Error('report_failed'); } });
  f.begin(); f.system.finish(); await f.system.flush();
  assert.equal(f.writes.length, 1);
  assert.equal(f.errors[0].message, 'report_failed');
});

test('an asynchronous future delivery failure is reported without blocking local replay persistence', async () => {
  const f = fixture({ async onSaved() { throw new Error('future_delivery_failed'); } });
  f.begin(); f.system.finish(); await f.system.flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.writes.length, 1);
  assert.equal(f.system.getState().pendingFiles.length, 0);
  assert.equal(f.errors[0].message, 'future_delivery_failed');
});
