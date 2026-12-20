const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createDiscordRelay } = require('../../src/services/discord/discord-relay');
const { createDiscordClient } = require('../../src/services/discord/discord-client');
const { SECTIONS, readStatisticsLeaderboards, buildStatisticsMessage } = require('../../src/services/discord/statistics-message');
const { loadServerSettings } = require('../../config/server.config');
const CHANNEL = '444444444444444444', MESSAGE = '555555555555555555';

function boards(value = 100) {
  return Object.fromEntries(SECTIONS.map(({ stat }) => [stat, { entries: Array.from({ length: 7 }, (_, i) =>
    ({ uid: `private-uid-${i}`, displayName: `Player${i}`, value: value - i, rank: i + 1 })) }]));
}
async function fixture(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'football-discord-statistics-'));
  let timestamp = Date.parse('2026-11-28T18:19:00Z'), current = boards(), reads = 0;
  const calls = [], errors = [], relays = [];
  const create = extra => {
    const relay = createDiscordRelay({ enabled: true, token: 'synthetic-private-token', statsChannelId: CHANNEL,
      roomName: 'Football #1', directory, autoStart: false, now: () => timestamp, onError: code => errors.push(code),
      getStatistics: async () => { reads++; return current; }, client: {
        async send(channel, payload, options) { calls.push({ method: 'POST', channel, payload, ...options }); return { id: MESSAGE }; },
        async edit(channel, id, payload, options) { calls.push({ method: 'PATCH', channel, id, payload, ...options }); return { id }; },
      }, ...overrides, ...extra });
    relays.push(relay); return relay;
  };
  t.after(async () => { await Promise.allSettled(relays.map(relay => relay.finalize())); await fs.rm(directory, { recursive: true, force: true }); });
  return { directory, calls, errors, create, reads: () => reads, set: value => { current = value; },
    advance: ms => { timestamp += ms; }, state: async () => JSON.parse(await fs.readFile(path.join(directory, `statistics-${CHANNEL}.json`), 'utf8')) };
}

test('statistics-only configuration is supported and channel validation remains strict', () => {
  const config = loadServerSettings({ DISCORD_ENABLED: 'true', DISCORD_BOT_TOKEN: 'synthetic', DISCORD_STATS_CHANNEL_ID: CHANNEL, REPLAY_ENABLED: 'false' });
  assert.equal(config.discord.statsChannelId, CHANNEL);
  assert.throws(() => loadServerSettings({ DISCORD_STATS_CHANNEL_ID: 'bad' }), /DISCORD_STATS_CHANNEL_ID/u);
});

test('seven screenshot categories contain top five, medals, escaped names and original Istanbul update date', () => {
  const data = boards(12392);
  data.goals.entries[0].displayName = '`@everyone**<@123>'.repeat(50);
  data.assists.entries = [];
  const payload = buildStatisticsMessage(data, { roomName: 'My Room #1', updatedAt: Date.parse('2026-11-28T18:19:00Z') });
  const embed = payload.embeds[0];
  assert.equal(embed.title, 'MY ROOM #1 İSTATİSTİKLERİ'); assert.equal(embed.fields.length, 7);
  assert.deepEqual(embed.fields.map(f => f.name), SECTIONS.map(s => s.title));
  assert.ok(embed.fields.every(f => f.inline === false && f.value.length <= 1024));
  assert.match(embed.fields[0].value, /12\.392 puan\) 🥇/u);
  assert.match(embed.fields[0].value, /🥈/u); assert.match(embed.fields[0].value, /🥉/u);
  assert.equal(embed.fields[0].value.split('\n').length, 5);
  assert.equal(embed.fields[0].value.includes('Player5'), false);
  assert.equal(embed.fields[3].value, 'Henüz kayıt yok.');
  assert.equal(embed.footer.text, 'Son güncelleme: 28/11/2026 21:19 · Türkiye saati');
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(JSON.stringify(payload).includes('private-uid'), false);
  assert.ok(embed.fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0) + embed.title.length + embed.footer.text.length < 6000);
});

test('statistics use one fresh batch snapshot, with compatibility for injected single-metric repositories', async () => {
  let calls = 0;
  const data = await readStatisticsLeaderboards({ async getStatLeaderboards(metrics, options) {
    calls++; assert.deepEqual(metrics, SECTIONS.map(s => s.stat)); assert.equal(options.limit, 5); return boards();
  } });
  assert.equal(calls, 1); assert.equal(Object.keys(data).length, 7);
  calls = 0;
  const fallback = await readStatisticsLeaderboards({ async getStatLeaderboard(stat) { calls++; return boards()[stat]; } });
  assert.equal(calls, 7); assert.equal(fallback.goals.entries.length, 7);
});

test('first publish creates one message, committed refresh edits it, idle pumps do not read DB or post', async t => {
  const f = await fixture(t), relay = f.create();
  await relay.pump(); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].method, 'POST');
  await relay.pump(); await relay.pump(); assert.equal(f.calls.length, 1); assert.equal(f.reads(), 1);
  const before = await fs.stat(path.join(f.directory, `statistics-${CHANNEL}.json`));
  await relay.pump();
  const after = await fs.stat(path.join(f.directory, `statistics-${CHANNEL}.json`));
  assert.equal(before.mtimeMs, after.mtimeMs, 'idle pump does not rewrite state every second');
  f.set(boards(200)); f.advance(60000); relay.requestStatisticsRefresh(); await relay.pump();
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1].method, 'PATCH'); assert.equal(f.calls[1].id, MESSAGE);
  assert.match(f.calls[1].payload.embeds[0].fields[0].value, /200 puan/u);
  const state = await f.state(); assert.equal(state.messageId, MESSAGE); assert.equal(state.pendingId, null);
  assert.equal(JSON.stringify(state).includes('synthetic-private-token'), false);
});

test('process restart reuses the existing message and refreshes standings without posting a duplicate', async t => {
  const f = await fixture(t), relay = f.create(); await relay.pump(); await relay.finalize();
  f.set(boards(300)); const next = f.create(); await next.pump();
  assert.deepEqual(f.calls.map(c => c.method), ['POST', 'PATCH']);
  assert.equal(f.calls[1].id, MESSAGE); assert.match(f.calls[1].payload.embeds[0].fields[0].value, /300 puan/u);
});

test('only Unknown Message resets its ID and permits a replacement', async t => {
  const f = await fixture(t), initial = f.create(); await initial.pump(); await initial.finalize();
  const next = f.create({ client: {
    async edit() { throw Object.assign(new Error('discord_http_404'), { status: 404, discordCode: 10008 }); },
    async send(channel, payload) { f.calls.push({ method: 'REPLACEMENT', payload }); return { id: '666666666666666666' }; },
  } });
  await next.pump(); assert.equal((await f.state()).messageId, null);
  await next.pump(); assert.equal(f.calls.length, 2); assert.equal(f.calls[1].method, 'REPLACEMENT');
  assert.equal((await f.state()).messageId, '666666666666666666');
});

for (const [status, discordCode] of [[403, 50013], [404, 10003]]) test(`${status}/${discordCode} keeps the message ID and never attempts a replacement`, async t => {
  const f = await fixture(t), initial = f.create(); await initial.pump(); await initial.finalize();
  let creates = 0;
  const next = f.create({ client: { async edit() { throw Object.assign(new Error(`discord_http_${status}`), { status, discordCode, retryMs: 300000 }); },
    async send() { creates++; } } });
  await next.pump(); await next.pump();
  assert.equal(creates, 0); assert.equal((await f.state()).messageId, MESSAGE);
  assert.equal(next.getState().statisticsPending, true);
});

test('offline requests coalesce; after restart only current standings are sent with the same persisted nonce', async t => {
  const f = await fixture(t); let nonce;
  const first = f.create({ client: { async send(channel, payload, options) { nonce = options.nonce; throw new Error('offline'); } } });
  first.requestStatisticsRefresh(); first.requestStatisticsRefresh(); first.requestStatisticsRefresh();
  await first.pump(); assert.equal(first.getState().statisticsPending, true); await first.finalize();
  f.set(boards(400)); const next = f.create(); await next.pump();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].nonce, nonce);
  assert.match(f.calls[0].payload.embeds[0].fields[0].value, /400 puan/u);
});

test('a refresh arriving during DB read prevents publishing the stale snapshot', async t => {
  const f = await fixture(t); let release;
  const relay = f.create({ getStatistics: () => new Promise(resolve => { release = resolve; }) });
  const work = relay.pump(); while (!release) await new Promise(resolve => setImmediate(resolve));
  relay.requestStatisticsRefresh(); release(boards(100)); await work;
  assert.equal(f.calls.length, 0); assert.equal(relay.getState().statisticsPending, true);
});

test('a refresh arriving during HTTP post preserves the new pending request but reuses the returned message', async t => {
  const f = await fixture(t); let release;
  const relay = f.create({ client: {
    send: () => new Promise(resolve => { release = resolve; }),
    async edit(channel, id, payload) { f.calls.push({ method: 'PATCH', id, payload }); return { id }; },
  } });
  const work = relay.pump(); while (!release) await new Promise(resolve => setImmediate(resolve));
  f.set(boards(500)); relay.requestStatisticsRefresh(); release({ id: MESSAGE }); await work;
  assert.equal((await f.state()).messageId, MESSAGE); assert.equal(relay.getState().statisticsPending, true);
  await relay.pump(); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].id, MESSAGE);
  assert.match(f.calls[0].payload.embeds[0].fields[0].value, /500 puan/u);
});

test('failed database reads retain the current Discord table and retry later without leaking errors', async t => {
  const f = await fixture(t), first = f.create(); await first.pump(); await first.finalize();
  let reads = 0;
  const relay = f.create({ getStatistics: async () => { reads++; throw new Error('postgres://private-password'); } });
  await relay.pump(); await relay.pump();
  assert.equal(reads, 1); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.errors, ['discord_statistics_read_failed']);
  f.advance(30000); await relay.pump(); assert.equal(reads, 2);
});

test('a globally rate-limited stats message delays all network deliveries and respects Retry-After', async t => {
  const f = await fixture(t); let attempts = 0;
  const relay = f.create({ client: { async send() { if (++attempts === 1) throw Object.assign(new Error('discord_http_429'), { global: true, retryMs: 4000 }); return { id: MESSAGE }; } } });
  await relay.pump(); await relay.pump(); assert.equal(attempts, 1);
  f.advance(3999); await relay.pump(); assert.equal(attempts, 1);
  f.advance(1); await relay.pump(); assert.equal(attempts, 2); assert.equal(relay.getState().statisticsPending, false);
});

test('closing during a stuck statistics DB read cancels the worker and preserves the request locally', async t => {
  const f = await fixture(t); let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const relay = f.create({ getStatistics: () => { entered(); return new Promise(() => {}); } });
  const work = relay.pump(); await started; await relay.finalize(); await work;
  assert.equal(f.calls.length, 0); assert.ok((await f.state()).pendingId);
  const next = f.create(); await next.pump(); assert.equal(f.calls.length, 1);
});

test('REST edit uses PATCH, drops create-only nonce fields and exposes Unknown Message code safely', async () => {
  let captured;
  const client = createDiscordClient({ token: 'synthetic', fetchImpl: async (url, options) => {
    captured = { url, ...options }; return new Response(JSON.stringify({ id: MESSAGE }), { status: 200 });
  } });
  await client.edit(CHANNEL, MESSAGE, { content: '@everyone' });
  assert.equal(captured.url, `https://discord.com/api/v10/channels/${CHANNEL}/messages/${MESSAGE}`);
  assert.equal(captured.method, 'PATCH');
  const payload = JSON.parse(captured.body); assert.equal(payload.enforce_nonce, undefined);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  const missing = createDiscordClient({ token: 'synthetic', fetchImpl: async () => new Response(JSON.stringify({ code: 10008 }), { status: 404 }) });
  await assert.rejects(missing.edit(CHANNEL, MESSAGE, {}), error => error.status === 404 && error.discordCode === 10008);
});
