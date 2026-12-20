const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMatchResultMessage } = require('../../src/football/match/match-result-message');

function report(overrides = {}) {
  return { matchId: 'sample', startedAt: Date.parse('2026-10-26T19:51:00Z'),
    score: { red: 3, blue: 0 }, winningTeamId: 1, shootoutScore: null,
    teams: { red: [{ playerId: 1, name: 'haller' }], blue: [{ playerId: 2, name: 'kruse' }] },
    goals: [
      { teamId: 1, seconds: 93, scorerName: 'Mérlynn', assistName: 'det' },
      { teamId: 1, seconds: 352, scorerName: 'jerico', penalty: true },
      { teamId: 1, seconds: 373, scorerName: 'kruse', ownGoal: true, assistName: 'Ignore' },
    ], ...overrides };
}

test('ordinary match matches the two-column score, roster, goal and Istanbul kickoff layout', () => {
  const job = buildMatchResultMessage(report(), '/recordings/match.hbr');
  const message = job.discord.messages[0], embed = message.embeds[0];
  assert.equal(embed.title, 'MAÇ SONUCU');
  assert.equal(embed.description, '🔴 **3 - 0** 🔵');
  assert.equal(embed.color, 0xe03131);
  assert.deepEqual(embed.fields.slice(0, 2).map(field => [field.name, field.inline]),
    [['EV SAHİBİ', true], ['DEPLASMAN', true]]);
  assert.match(embed.fields[2].value, /🔴 01:33 ⚽ Mérlynn \(det\)/u);
  assert.match(embed.fields[2].value, /05:52 ⚽ jerico \(pen\)/u);
  assert.match(embed.fields[2].value, /06:13 ⚽ kruse \(kk\)/u);
  assert.equal(embed.fields[2].value.includes('Ignore'), false);
  assert.equal(embed.footer.text, 'Başlangıç: 26/10/2026 22:51');
  assert.deepEqual(message.attachments, [{ id: 0, filename: 'match.hbr' }]);
  assert.deepEqual(message.allowed_mentions, { parse: [] });
});

test('shootout adds only a separate PEN score and winner colour, never mixes it into regulation goals', () => {
  const data = report({ score: { red: 2, blue: 2 }, shootoutScore: { red: 5, blue: 6 }, winningTeamId: 2 });
  const embed = buildMatchResultMessage(data, 'match.hbr').discord.messages[0].embeds[0];
  assert.equal(embed.description, '🔴 **2 - 2** 🔵\n**( PEN 5 - 6 )**');
  assert.equal(embed.color, 0x315de0);
  assert.equal(embed.fields[2].value.split('\n').length, 5, 'three regulation goals plus code fences');
});

test('zero goals and crafted nicknames remain safe; long goal lists paginate without dropping goals', () => {
  const empty = report({ goals: [], teams: { red: [{ name: '```\n@everyone' }], blue: [] } });
  const embed = buildMatchResultMessage(empty, 'match.hbr').discord.messages[0].embeds[0];
  assert.equal((embed.fields[0].value.match(/```/g) ?? []).length, 2);
  assert.match(embed.fields[2].value, /Gol yok\./);
  const data = report({ goals: Array.from({ length: 200 }, (_, i) =>
    ({ teamId: 1, seconds: i, scorerName: `Scorer${i}-${'x'.repeat(60)}`, assistName: 'y'.repeat(60) })) });
  const job = buildMatchResultMessage(data, 'match.hbr');
  assert.ok(job.discord.messages.length > 1);
  const all = job.discord.messages.flatMap(message => message.embeds.flatMap(value => value.fields));
  assert.equal(all.filter(field => field.name.startsWith('GOLLER')).map(field => field.value).join('\n').match(/⚽/gu).length, 200);
  for (const message of job.discord.messages) for (const value of message.embeds) {
    assert.ok(value.fields.length <= 25);
    assert.ok(value.fields.every(field => field.value.length <= 1024));
    assert.ok(value.title.length + value.description.length + value.footer.text.length
      + value.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0) <= 6000);
  }
});
