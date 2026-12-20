const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createMatchResultWriter } = require('../../src/football/match/match-result.writer');

test('aggregate results survive an offline write and retry without storing full telemetry or credentials', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'result-outbox-'));
  let second;
  const first = createMatchResultWriter({ directory,
    getRepository: () => ({ recordMatchResults() { throw new Error('offline'); } }),
    scheduleTimeout: () => ({ unref() {} }), cancelTimeout() {} });
  t.after(async () => {
    await first.finalize(); await second?.finalize();
    await fs.rm(directory, { recursive: true, force: true });
  });
  await first.enqueue({ matchId: 'match-1-retry', reason: 'ended', winningTeamId: 1,
    telemetry: { secret: 'do-not-store' }, players: [{ uid: 'u1', name: 'Demo', teamId: 1,
      primaryPosition: 'forward', auth: 'private-auth', conn: 'private-ip', rating: 8,
      positionSlot: 'st',
      extra: { positionTicks: { midfielder: 80, forward: 20 }, slotTicks: { dml: 80, st: 20 }, privateData: 'private-secret' },
      stats: { goals: 1 }, time: { onFieldTicks: 100, inPlayTicks: 80 } }] });
  const saved = JSON.parse(await fs.readFile(join(directory, 'match-1-retry.json'), 'utf8'));
  assert.equal(saved.players[0].stats.goals, 1);
  assert.equal(saved.players[0].positionSlot, 'st');
  assert.deepEqual(saved.players[0].extra, { positionTicks: { midfielder: 80, forward: 20 }, slotTicks: { dml: 80, st: 20 } });
  assert.equal(saved.telemetry, undefined);
  assert.ok(!JSON.stringify(saved).includes('private-'));
  await first.finalize();
  const results = [], appearances = [];
  second = createMatchResultWriter({ directory, getRepository: () => ({
    async recordPositionAppearances(players, options) { appearances.push({ players, options }); return []; },
    async recordMatchResults(players, options) { results.push({ players, options }); return []; },
  }) });
  await second.start();
  assert.equal(results.length, 1); assert.equal(appearances.length, 1);
  assert.deepEqual(appearances[0].players[0].extra.positionTicks, { midfielder: 80, forward: 20 });
  assert.deepEqual(appearances[0].players[0].extra.slotTicks, { dml: 80, st: 20 });
  assert.equal(results[0].options.matchId, 'match-1-retry');
  assert.equal(results[0].options.winningTeamId, 1);
  assert.deepEqual(await fs.readdir(directory), []);
});
