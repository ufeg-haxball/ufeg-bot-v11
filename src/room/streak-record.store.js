const fs = require('node:fs/promises');
const path = require('node:path');

function createStreakRecordStore(directory = path.resolve(__dirname, '../../data/room-state')) {
  const file = path.join(directory, 'streak-record.json');
  let record = null, loading = null, queue = Promise.resolve();
  async function load() {
    if (!loading) loading = fs.readFile(file, 'utf8').then(text => {
      const value = JSON.parse(text);
      if (!Number.isSafeInteger(value.count) || value.count < 1 || !Array.isArray(value.players)
        || !value.players.every(name => typeof name === 'string')) throw new Error('invalid_streak_record');
      record = value;
    }).catch(error => {
      if (error.code !== 'ENOENT') { loading = null; throw error; }
    });
    await loading;
  }
  return {
    async get() { await queue; await load(); return structuredClone(record); },
    save(candidate) {
      const snapshot = structuredClone(candidate);
      const operation = queue.then(async () => {
        await load();
        if ((record?.count ?? 0) > snapshot.count) return;
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(`${file}.tmp`, JSON.stringify(snapshot), { mode: 0o600 });
        await fs.rename(`${file}.tmp`, file);
        record = snapshot;
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}

module.exports = { createStreakRecordStore };
