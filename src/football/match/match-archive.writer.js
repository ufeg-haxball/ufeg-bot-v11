const fs = require('node:fs/promises');
const path = require('node:path');

// Disk outbox: failed uploads survive process restarts. Never write from a physics tick.
function createMatchArchiveWriter({ getRepository, directory = path.resolve(__dirname, '../../../data/match-outbox'),
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, retryMs = 30000,
  stopOnFailure = false } = {}) {
  let work = Promise.resolve(), timer = null, disposed = false;
  let uploadWork = Promise.resolve();
  const deliveries = new Set();
  const unwritten = new Map();
  function serialize(task) {
    const result = work.then(task);
    work = result.catch(error => console.error('[MATCH ARCHIVE]', error?.code || 'archive_failed'));
    return result;
  }
  function retry() {
    if (disposed || timer != null) return;
    timer = scheduleTimeout(() => { timer = null; void start(); }, retryMs);
    timer?.unref?.();
  }
  async function upload() {
    const files = (await fs.readdir(directory)).filter(name => /^match-[a-zA-Z0-9-]+\.json$/.test(name));
    // A long offline outbox may contain hundreds of large telemetry documents.
    // Keep only ordering metadata, not every parsed document, in memory. Retain
    // the existing completion-time ordering and replay one payload at a time.
    const entries = [];
    for (const name of files) {
      if (disposed) return;
      const file = path.join(directory, name);
      const info = await fs.stat(file);
      try {
        const match = JSON.parse(await fs.readFile(file, 'utf8'));
        const time = [match.endedAt, match.outboxQueuedAt, match.startedAt]
          .find(value => Number.isFinite(value) && value > 0);
        entries.push({ name, time: time ?? info.birthtimeMs });
      } catch (error) { entries.push({ name, error, time: info.birthtimeMs }); }
    }
    entries.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name, 'en', { numeric: true }));
    for (const { name, error: readError } of entries) {
      if (disposed) return;
      const file = path.join(directory, name);
      try {
        if (readError) throw readError;
        const match = JSON.parse(await fs.readFile(file, 'utf8'));
        await getRepository().saveMatchArchive(match);
        // Successful, complete Supabase archive is the recoverable replacement for this local copy.
        await fs.unlink(file);
      } catch (error) {
        console.error('[MATCH ARCHIVE UPLOAD]', error?.code || 'upload_failed');
        retry();
        if (stopOnFailure) break;
      }
    }
  }
  async function persistWaiting() {
    await fs.mkdir(directory, { recursive: true });
    for (const [id, json] of unwritten) {
      const destination = path.join(directory, `${id}.json`);
      await fs.writeFile(`${destination}.tmp`, json, { mode: 0o600 });
      await fs.rename(`${destination}.tmp`, destination);
      unwritten.delete(id);
    }
  }
  function deliver(persistence) {
    const result = persistence.then(() => {
      uploadWork = uploadWork.then(upload).catch(error => {
        console.error('[MATCH ARCHIVE UPLOAD]', error?.code || 'upload_failed'); retry();
      });
      return uploadWork;
    }).catch(() => { retry(); });
    deliveries.add(result);
    void result.then(() => deliveries.delete(result));
    return result;
  }
  function start() {
    // Network uploads have their own queue: a slow Supabase request must not
    // prevent the following match from reaching durable local storage.
    return deliver(serialize(persistWaiting));
  }
  return {
    start,
    async hasPending() {
      await work;
      if(unwritten.size)return true;
      try {return (await fs.readdir(directory)).some(name=>/^match-[a-zA-Z0-9-]+\.json$/.test(name));}
      catch(error){if(error.code==='ENOENT')return false;throw error;}
    },
    enqueue(match) {
      if (disposed || !match?.matchId || !/^match-[a-zA-Z0-9-]+$/.test(match.matchId)) return Promise.resolve();
      // Serialize now: next-match mutations cannot alter the saved record.
      const json = JSON.stringify({ ...match, outboxQueuedAt: Date.now() });
      unwritten.set(match.matchId, json);
      return deliver(serialize(persistWaiting));
    },
    flush: () => Promise.all([...deliveries]),
    finalize() { disposed = true; if (timer != null) cancelTimeout(timer); return Promise.all([work, ...deliveries]); },
  };
}

module.exports = { createMatchArchiveWriter };
