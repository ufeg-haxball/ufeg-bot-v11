const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createStreakRecordStore } = require('../../src/room/streak-record.store');

test('room record survives restart, keeps the last record roster and cannot be overwritten by shorter streaks', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-streak-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createStreakRecordStore(directory);
  assert.equal(await store.get(), null);
  await Promise.all([store.save({ teamId: 1, count: 52, players: ['Old team'] }),
    store.save({ teamId: 1, count: 53, players: ['ester', 'Dassack'] }),
    store.save({ teamId: 2, count: 5, players: ['Other team'] })]);
  assert.deepEqual(await store.get(), { teamId: 1, count: 53, players: ['ester', 'Dassack'] });
  const restarted = createStreakRecordStore(directory);
  assert.deepEqual(await restarted.get(), await store.get());
  await restarted.save({ teamId: 2, count: 53, players: ['Most recent tied team'] });
  assert.deepEqual((await restarted.get()).players, ['Most recent tied team']);
});
