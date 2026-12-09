const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createBanJournal } = require('../../src/room/players/ban-journal');

test('ban journal survives restart and recovers a fully written newer temporary file', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'ban-journal-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const journal = createBanJournal(directory);
  assert.deepEqual(await journal.load(), { bans: [], clears: [] });
  await journal.save({ bans: [{ auth: 'a1', banTime: 5000 }], clears: [] });
  const state = await createBanJournal(directory).load();
  assert.equal(state.bans[0].auth, 'a1');
  await fs.writeFile(join(directory, 'journal.json.tmp'), JSON.stringify({ schemaVersion: 1,
    revision: state.revision + 1, bans: [], clears: [{ auth: 'a1', uid: 'u1', banTime: 5000 }] }));
  const recovered = await createBanJournal(directory).load();
  assert.equal(recovered.bans.length, 0);
  assert.equal(recovered.clears[0].auth, 'a1');
});
test('a corrupt journal cannot silently turn into an empty ban list', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'ban-journal-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(join(directory, 'journal.json'), 'invalid-json');
  await assert.rejects(createBanJournal(directory).load(), /invalid_ban_journal/);
});
