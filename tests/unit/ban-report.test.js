const test = require('node:test');
const assert = require('node:assert/strict');
const { createBanReport, buildBanReportMessage } = require('../../src/room/players/ban-report');

const createdAt = Date.parse('2026-10-26T19:54:00Z');
function record(key, context = {}) {
  return { uid: 'private-uid', auth: 'private-auth', name: 'Tork',
    operationId: 'red-card:private-uid:timestamp', createdAt, banTime: createdAt + 60 * 60_000,
    explainBanKey: key, explainBan: 'Stored Turkish reason', reportContext: context };
}

test('Turkish ban matches all eight screenshot fields with an opaque unique ID and Istanbul dates', () => {
  const data = createBanReport(record(null, { language: 'tr', source: 'room_level', actorType: 'player', actorName: 'Efehan' }));
  const job = buildBanReportMessage(data), embed = job.discord.payload.embeds[0];
  assert.equal(embed.title, 'ODAYA GİRİŞ YASAĞI');
  assert.equal(data.scope, 'v11 Football #1');
  assert.deepEqual(embed.fields.map(field => field.name), ['İşlem Numarası:', 'Yasağı Alan:', 'Onaylı mı?',
    'Yetkili:', 'Sebep:', 'Kapsam:', 'Tarih:', 'Açılış Tarihi:']);
  assert.match(embed.fields[3].value, /Efehan/);
  assert.match(embed.fields[4].value, /Oda seviyesi/);
  assert.match(embed.fields[6].value, /26\/10\/2026 22:54/);
  assert.match(embed.fields[7].value, /26\/10\/2026 23:54/);
  assert.match(data.operationId, /^[a-f0-9-]{36}$/);
  assert.match(job.ban.operationNumber, /^[1-9]\d{7}$/u);
  assert.equal(embed.fields[0].value, `\`\`\`\n${job.ban.operationNumber}\n\`\`\``);
  assert.equal(JSON.stringify(embed).includes(data.operationId), false);
  assert.notEqual(data.operationId, createBanReport(record(null)).operationId);
  const json = JSON.stringify(job);
  for (const secret of ['private-auth', 'private-uid']) assert.equal(json.includes(secret), false);
});

for (const key of ['redCard.banReason', 'positionViolation.banReason', 'voteBan.kickReason']) {
  test(`all system ban fields and reason are English when the target prefers English (${key})`, () => {
    const data = createBanReport(record(key), { session: { language: 'en' } });
    const embed = buildBanReportMessage(data).discord.payload.embeds[0];
    assert.equal(embed.title, 'ROOM ENTRY BAN');
    assert.equal(embed.fields[0].name, 'Operation ID:');
    assert.equal(data.moderator.name, 'System');
    assert.equal(data.reason.includes('Stored Turkish'), false);
    assert.match(data.reason, /ban|can't join the room/iu);
    assert.match(embed.fields[2].value, /No/);
    assert.deepEqual(buildBanReportMessage(data).discord.payload.allowed_mentions, { parse: [] });
  });
}

test('registration/login is not Discord verification; only an explicit verified Discord identity qualifies', () => {
  const input = record('voteBan.kickReason');
  assert.equal(createBanReport(input, { session: { uid: 'registered', login: true, language: 'tr' } }).discordLinked, false);
  for (const identity of [null, { id: '123456789012345678' }, { id: 'abc', verified: true },
    { id: 123456789012345678, verified: true }]) {
    assert.equal(createBanReport(input, { discordAccount: identity }).discordLinked, false);
  }
  const verified = createBanReport(input, { session: { language: 'en' },
    discordAccount: { id: '123456789012345678', verified: true } });
  assert.equal(verified.discordLinked, true);
  assert.equal(verified.discordUserId, '123456789012345678');
  assert.match(buildBanReportMessage(verified).discord.payload.embeds[0].fields[2].value, /Yes/);
});

test('nicknames and custom reasons cannot escape a code block or ping everyone', () => {
  const data = createBanReport({ ...record(null, { language: 'en', actorType: 'player', actorName: '```@everyone' }),
    name: '```\n@everyone', explainBan: '```\nReason' });
  const payload = buildBanReportMessage(data).discord.payload;
  assert.ok(payload.embeds[0].fields.every(field => (field.value.match(/```/g) ?? []).length === 2));
  assert.deepEqual(payload.allowed_mentions.parse, []);
  assert.ok(payload.embeds[0].fields.every(field => field.value.length <= 1024));
});

test('omitted/whitespace moderator reason is explicitly unspecified, rather than the duration explanation', () => {
  for (const input of [{ ...record(null, { language: 'tr' }), explainBan: '' },
    { ...record(null, { language: 'tr' }), explainBan: '   ' },
    record('admin.oneHourBanReason', { language: 'tr', source: 'moderation' })]) {
    const report = createBanReport(input);
    assert.equal(report.reason, 'Sebep belirtilmedi.');
    assert.equal(buildBanReportMessage(report).discord.payload.embeds[0].fields[4].value, '```\nSebep belirtilmedi.\n```');
  }
  const explicit = createBanReport({ ...record(null, { language: 'tr' }), explainBan: 'Hakaret' });
  assert.equal(explicit.reason, 'Hakaret');
});
