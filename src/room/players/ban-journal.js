const fs = require('node:fs/promises');
const path = require('node:path');

function createBanJournal(directory = path.resolve(__dirname, '../../../data/ban-state')) {
  const file = path.join(directory, 'journal.json');
  let revision = 0;
  return {
    async load() {
      const candidates = [];
      let invalid = false;
      for (const filename of [file, `${file}.tmp`]) {
        try {
          const value = JSON.parse(await fs.readFile(filename, 'utf8'));
          if (value.schemaVersion !== 1 || !Array.isArray(value.bans) || !Array.isArray(value.clears)) throw new Error('invalid_ban_journal');
          candidates.push({ filename, value });
        } catch (error) { if (error.code !== 'ENOENT') invalid = true; }
      }
      candidates.sort((a, b) => (b.value.revision || 0) - (a.value.revision || 0));
      if (!candidates.length) {
        if (invalid) throw new Error('invalid_ban_journal');
        return { bans: [], clears: [] };
      }
      const selected = candidates[0]; revision = selected.value.revision || 0;
      if (selected.filename !== file) await fs.rename(selected.filename, file);
      return selected.value;
    },
    async save(value) {
      await fs.mkdir(directory, { recursive: true });
      const handle = await fs.open(`${file}.tmp`, 'w', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ ...value, schemaVersion: 1, revision: ++revision }));
        await handle.sync();
      } finally { await handle.close(); }
      await fs.rename(`${file}.tmp`, file);
    },
  };
}

module.exports = { createBanJournal };
