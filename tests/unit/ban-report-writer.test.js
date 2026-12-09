const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createBanReport } = require('../../src/room/players/ban-report');
const { createBanReportWriter } = require('../../src/room/players/ban-report.writer');
const { candidateNumber, reserveBanReportNumber } = require('../../src/room/players/ban-report-number');

test('ban JSON is local, immutable across retries/restarts, and contains no private account identifiers', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-report-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const notifications = [], errors = [];
  const first = createBanReportWriter({ directory, onPrepared: details => notifications.push(details), onError: error => errors.push(error) });
  const report = createBanReport({ uid: 'uid-secret', auth: 'auth-secret', name: 'Demo',
    createdAt: 1000, banTime: 3601000, explainBanKey: 'voteBan.kickReason' }, { session: { language: 'tr' } });
  await first.enqueue(report); await first.enqueue(report);
  const second = createBanReportWriter({ directory, onPrepared: details => notifications.push(details) });
  await second.enqueue(report);
  assert.equal(notifications.length, 1);
  const files = (await fs.readdir(directory)).filter(name => name.endsWith('.json'));
  assert.equal(files.length, 1);
  assert.equal(files[0], `ban-${report.operationId}.json`);
  const text = await fs.readFile(notifications[0].file, 'utf8');
  assert.equal(JSON.parse(text).ban.language, 'tr');
  assert.match(JSON.parse(text).ban.operationNumber, /^[1-9]\d{7}$/u);
  assert.equal(text.includes('uid-secret'), false); assert.equal(text.includes('auth-secret'), false);
  assert.deepEqual(errors, []);
});

test('disk errors retain the pending report for retry and invalid IDs cannot select filesystem paths', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-disk-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const directory = path.join(parent, 'reports');
  await fs.writeFile(directory, 'not a directory');
  const errors = [];
  const writer = createBanReportWriter({ directory, onError: error => errors.push(error) });
  const report = createBanReport({ name: 'Demo', createdAt: 1, banTime: 3600001 });
  await writer.enqueue(report);
  assert.equal(writer.getState().pendingCount, 1);
  await fs.unlink(directory); // This exact temporary file was created above.
  await writer.flush();
  assert.equal(writer.getState().pendingCount, 0);
  const before = (await fs.readdir(directory)).length;
  await writer.enqueue({ ...report, operationId: '../../escape' });
  assert.equal((await fs.readdir(directory)).length, before);
  assert.ok(errors.some(error => error.message === 'invalid_ban_report_id'));
});

test('eight-digit report numbers survive a restart and real numeric collisions are resolved without reusing an old number', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-numbers-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const firstId = '00112233-4455-4677-8899-aabbccddeeff';
  const hex = (BigInt(`0x${firstId.replaceAll('-', '')}`) + 90_000_000n).toString(16).padStart(32, '0');
  const secondId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  assert.equal(candidateNumber(firstId), candidateNumber(secondId), 'deliberately construct a collision');
  const first = await reserveBanReportNumber(directory, firstId);
  const second = await reserveBanReportNumber(directory, secondId);
  assert.match(first, /^[1-9]\d{7}$/u); assert.match(second, /^[1-9]\d{7}$/u);
  assert.notEqual(first, second);
  // A new call has no in-memory allocator state: the on-disk index is authority.
  assert.equal(await reserveBanReportNumber(directory, firstId), first);
  assert.equal(await reserveBanReportNumber(directory, secondId), second);
  const notifications = [];
  const writer = createBanReportWriter({ directory, onPrepared: details => notifications.push(details) });
  const record = createBanReport({ name: 'Demo', createdAt: 1000, banTime: 3601000 });
  record.operationId = secondId;
  await writer.enqueue(record); await writer.finalize();
  const job = notifications[0].report;
  assert.equal(job.ban.operationNumber, second);
  assert.equal(job.discord.payload.embeds[0].fields[0].value, `\`\`\`\n${second}\n\`\`\``);
});

test('legacy reports with UUID identities remain readable and are not rewritten or notified on restore', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-legacy-number-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const report = createBanReport({ name: 'Demo', createdAt: 1000, banTime: 3601000 });
  const file = path.join(directory, `ban-${report.operationId}.json`);
  const original = JSON.stringify({ schemaVersion: 1, ban: report, discord: { payload: { content: 'legacy' } } });
  await fs.writeFile(file, original);
  let notified = 0;
  const writer = createBanReportWriter({ directory, onPrepared: () => { notified++; } });
  await writer.enqueue(report); await writer.finalize();
  assert.equal(notified, 0); assert.equal(await fs.readFile(file, 'utf8'), original);
});
