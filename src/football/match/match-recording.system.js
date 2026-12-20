const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { buildMatchResultMessage } = require('./match-result-message');

async function writeReplay(file, data, details) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, data, { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
  if (details?.resultFile && details.result) {
    await fs.writeFile(`${details.resultFile}.tmp`, JSON.stringify(details.result, null, 2), { mode: 0o600 });
    await fs.rename(`${details.resultFile}.tmp`, details.resultFile);
  }
}

function createMatchRecordingSystem({ getRoom, getCurrentMapType,
  isShootoutActive = () => false, enabled = true, includeShootout = true,
  directory = path.resolve(__dirname, '../../../recordings/matches'),
  now = Date.now, createId = randomUUID, saveReplay = writeReplay,
  onStarted = () => {}, getSummary = () => null,
  onSaved = () => {}, onError = error => console.error('[MATCH RECORDING]', error?.code || error?.message),
} = {}) {
  let armed = false, recording = null, disposed = false, work = Promise.resolve();
  const pending = new Map();
  const report = error => { try { onError(error); } catch {} };
  function flush() {
    work = work.then(async () => {
      for (const [file, entry] of pending) {
        try {
          await saveReplay(file, entry.data, entry.details);
          pending.delete(file);
          // Future delivery hooks may be async; they must not block local
          // recordings or turn a rejected delivery into an unhandled promise.
          try { void Promise.resolve(onSaved(entry.details)).catch(report); } catch (error) { report(error); }
        } catch (error) { report(error); }
      }
    });
    return work;
  }
  function finish({ reason = 'ended', winningTeamId = null } = {}) {
    armed = false;
    if (!recording) return false;
    const current = recording;
    recording = null;
    try {
      const bytes = current.room.stopRecording();
      if (!bytes?.byteLength) throw new Error('empty_match_recording');
      const suffix = reason === 'ended' ? '' : '-interrupted';
      const file = path.join(directory, `match-${new Date(current.startedAt).toISOString().replace(/[:.]/g, '-')}-${current.id}${suffix}.hbr`);
      const details = { file, reason, winningTeamId, startedAt: current.startedAt, endedAt: now() };
      try {
        const summary = reason === 'ended' ? getSummary(details) : null;
        if (summary) {
          details.resultFile = file.replace(/\.hbr$/u, '.json');
          details.result = buildMatchResultMessage(summary, file);
        }
      } catch (error) { report(error); } // A report failure must not discard the replay.
      pending.set(file, { data: Buffer.from(bytes), details });
      void flush();
      return true;
    } catch (error) { report(error); return false; }
  }
  function interrupted(reason) {
    if (includeShootout && isShootoutActive()) return;
    finish({ reason });
  }
  return {
    handleGameStart() {
      if (disposed) return;
      if (includeShootout && isShootoutActive()) return;
      if (recording) finish({ reason: 'restarted' });
      const room = getRoom();
      armed = enabled && getCurrentMapType() === 'match'
        && typeof room?.startRecording === 'function' && typeof room?.stopRecording === 'function';
    },
    handleGameTick() {
      if (disposed || !armed || recording || getCurrentMapType() !== 'match'
        || !(Number(getRoom()?.gameState?.timeElapsed) > 0)) return;
      armed = false;
      const room = getRoom();
      try {
        if (room.startRecording() !== true) throw new Error('match_recording_start_failed');
        recording = { room, startedAt: now(), id: createId() };
        onStarted({ id: recording.id, startedAt: recording.startedAt });
      } catch (error) { report(error); }
    },
    handleRegulationEnd(winner) {
      if (includeShootout && isShootoutActive()) return;
      finish({ winningTeamId: typeof winner === 'number' ? winner : winner?.id });
    },
    handleGameStop: () => interrupted('stopped'),
    handleStadiumChange: () => interrupted('stadium_changed'),
    finish, flush,
    finalize() { disposed = true; finish({ reason: 'room_closed' }); return flush(); },
    getState: () => ({ armed, active: Boolean(recording), pendingFiles: [...pending.keys()] }),
  };
}

module.exports = { createMatchRecordingSystem };
