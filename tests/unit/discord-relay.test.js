const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDiscordRelay } = require('../../src/services/discord/discord-relay');
const { createDiscordClient } = require('../../src/services/discord/discord-client');
const { formatChatLines, batchChatLines } = require('../../src/services/discord/chat-message');
const { buildMatchResultMessage } = require('../../src/football/match/match-result-message');
const { createMatchRecordingSystem } = require('../../src/football/match/match-recording.system');
const { loadServerSettings } = require('../../config/server.config');
const { createBanReport, buildBanReportMessage } = require('../../src/room/players/ban-report');

const MATCH = '111111111111111111', CHAT = '222222222222222222';
async function fixture(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'football-discord-'));
  const calls = [], errors = [], relays = [];
  let time = Date.parse('2026-11-28T18:05:09Z');
  const create = (extra = {}) => {
    const relay = createDiscordRelay({ enabled: true, token: 'synthetic-private-bot-token',
      matchChannelId: MATCH, chatChannelId: CHAT, directory, roomName: 'Test Room',
      now: () => time, autoStart: false, onError: code => errors.push(code),
      client: { async send(channelId, message, options) { calls.push({ channelId, message, ...options }); return { id: 'sent' }; } },
      ...overrides, ...extra });
    relays.push(relay); return relay;
  };
  t.after(async () => { await Promise.allSettled(relays.map(r => r.finalize())); await fs.rm(directory, { recursive: true, force: true }); });
  return { directory, calls, errors, create, advance: ms => { time += ms; },
    chat: (relay, message = 'Selam') => relay.enqueueChat({ playerId: 7, name: 'Demo', message }),
    async details(shootout = false) {
      const file = path.join(directory, shootout ? 'shootout.hbr' : 'ordinary.hbr');
      await fs.writeFile(file, Buffer.from('HBR2-fixture'));
      const result = buildMatchResultMessage({ matchId: 'sample', startedAt: time - 600000,
        endedAt: time, winningTeamId: 1, score: { red: shootout ? 2 : 3, blue: shootout ? 2 : 0 },
        shootoutScore: shootout ? { red: 5, blue: 4 } : null,
        teams: { red: [{ name: 'Demo' }], blue: [{ name: 'Other' }] },
        goals: [{ teamId: 1, seconds: 93, scorerName: 'Demo', assistName: 'Mate' }] }, file);
      return { file, result, reason: 'ended', startedAt: time - 600000 };
    },
  };
}

test('Discord is opt-in, validates enabled credentials and does not change community URLs', () => {
  assert.equal(loadServerSettings({}).discord.enabled, false);
  const settings = loadServerSettings({ DISCORD_ENABLED: 'true', DISCORD_BOT_TOKEN: 'synthetic-token',
    DISCORD_MATCH_CHANNEL_ID: MATCH, DISCORD_CHAT_CHANNEL_ID: CHAT, DISCORD_URL: 'https://example.com/community' });
  assert.deepEqual(settings.discord, { enabled: true, token: 'synthetic-token', matchChannelId: MATCH, chatChannelId: CHAT, banChannelId: '', statsChannelId: '' });
  assert.equal(settings.discordUrl, 'https://example.com/community');
  for (const env of [{ DISCORD_ENABLED: 'bad' }, { DISCORD_ENABLED: 'true' },
    { DISCORD_ENABLED: 'true', DISCORD_BOT_TOKEN: 'token' }, { DISCORD_CHAT_CHANNEL_ID: 'not-an-id' },
    { DISCORD_ENABLED: 'true', DISCORD_BOT_TOKEN: 'token', DISCORD_MATCH_CHANNEL_ID: MATCH, REPLAY_ENABLED: 'false' }]) {
    assert.throws(() => loadServerSettings(env), error => error.code === 'invalid_server_configuration');
  }
});

test('disabled relay creates no timer, network request or outbox directory', async t => {
  const f = await fixture(t); let scheduled = 0;
  const directory = path.join(f.directory, 'disabled');
  const relay = f.create({ enabled: false, autoStart: true, directory, schedule() { scheduled++; } });
  assert.equal(f.chat(relay), false);
  assert.equal(relay.enqueueMatch(await f.details()), false);
  await relay.pump(); await relay.finalize();
  assert.equal(scheduled, 0); assert.equal(f.calls.length, 0);
  await assert.rejects(fs.access(directory));
});

test('chat batches every delivered message once, escapes mentions/formatting and retains original Istanbul time', async t => {
  const f = await fixture(t), relay = f.create();
  for (let i = 0; i < 14; i++) f.chat(relay, `Line${i} @everyone **hello**`);
  relay.enqueueChat({ playerId: 8, name: 'Blue', message: 'team only', scope: 'team', teamId: 2 });
  f.advance(60000); await relay.flush();
  const stored = (await fs.readdir(path.join(f.directory, 'pending')))[0];
  const json = await fs.readFile(path.join(f.directory, 'pending', stored), 'utf8');
  assert.ok(!json.includes('synthetic-private-bot-token'));
  await relay.pump();
  const content = f.calls.map(c => c.message.content).join('\n');
  for (let i = 0; i < 14; i++) assert.equal(content.split(`Line${i} `).length - 1, 1);
  assert.match(content, /28\.11\.2026 21:05:09 TR/u);
  assert.match(content, /TAKIM \/ Mavi/u);
  assert.match(content, /\\\*\\\*hello\\\*\\\*/u);
  assert.ok(f.calls.length < 15, 'busy chat is batched, not one HTTP request per player message');
  assert.ok(f.calls.every(c => c.channelId === CHAT && c.message.content.length <= 2000));
  assert.equal((await fs.readdir(path.join(f.directory, 'pending'))).length, 0);
});

test('long emoji/multiline messages split without exceeding Discord limits or breaking Unicode', () => {
  const lines = formatChatLines({ name: '`<@123>**'.repeat(10), playerId: 1,
    message: ('⚽*<@everyone>\n').repeat(500), at: 0, roomName: '*'.repeat(80) });
  const messages = batchChatLines(lines);
  assert.ok(messages.length > 1);
  for (const { content } of messages) {
    assert.ok(content.length <= 2000);
    assert.equal(content.isWellFormed(), true);
  }
});

for (const shootout of [false, true]) test(`${shootout ? 'shootout' : 'ordinary'} match posts its saved HBR with result, roster, assist and date`, async t => {
  const f = await fixture(t), relay = f.create(), details = await f.details(shootout);
  assert.equal(relay.enqueueMatch(details), true);
  details.result.discord.messages[0].embeds[0].title = 'mutated caller';
  await relay.flush(); await relay.pump();
  assert.equal(f.calls.length, 1);
  const sent = f.calls[0];
  assert.equal(sent.channelId, MATCH); assert.equal(sent.file.path, details.file);
  assert.equal(sent.file.name, path.basename(details.file));
  assert.equal(sent.message.embeds[0].title, 'MAÇ SONUCU');
  assert.equal(sent.message.embeds[0].description.includes('PEN'), shootout);
  assert.match(sent.message.embeds[0].fields[2].value, /Demo \(Mate\)/u);
  assert.match(sent.message.embeds[0].footer.text, /Başlangıç:/u);
  assert.equal(sent.nonce.length, 24);
  // Repeat save notifications and process restarts must not repost sent matches.
  relay.enqueueMatch(details); await relay.flush(); await relay.pump();
  await relay.finalize();
  const next = f.create(); next.enqueueMatch(details); await next.flush(); await next.pump();
  assert.equal(f.calls.length, 1);
  assert.equal((await fs.readdir(path.join(f.directory, 'sent'))).length, 1);
});

test('regulation draw does not send prematurely; one recorder/relay result follows the entire shootout', async t => {
  const f = await fixture(t), relay = f.create(), details = await f.details(true);
  let shootout = false;
  const room = { gameState: { timeElapsed: 1 }, startRecording: () => true, stopRecording: () => Uint8Array.of(1, 2) };
  const recorder = createMatchRecordingSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    isShootoutActive: () => shootout, directory: f.directory, getSummary: () => details.result.match,
    onSaved: saved => relay.enqueueMatch(saved) });
  recorder.handleGameStart(); recorder.handleGameTick(); shootout = true;
  recorder.handleRegulationEnd(0);
  for (let i = 0; i < 15; i++) { recorder.handleGameStop(); recorder.handleStadiumChange(); recorder.handleGameStart(); }
  await recorder.flush(); await relay.pump(); assert.equal(f.calls.length, 0);
  recorder.finish({ winningTeamId: 1 }); await recorder.flush();
  await relay.flush(); await relay.pump(); assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].message.embeds[0].description, /PEN 5 - 4/u);
});

test('network failure keeps disk jobs and a new process resumes delivery with the same nonce', async t => {
  const f = await fixture(t); let firstNonce;
  const first = f.create({ client: { async send(channelId, message, options) {
    firstNonce = options.nonce; throw new Error('https://secret-token@private-host');
  } } });
  f.chat(first, 'persist me'); await first.pump();
  assert.deepEqual(f.errors, ['discord_delivery_failed']);
  assert.equal((await fs.readdir(path.join(f.directory, 'pending'))).length, 1);
  await first.finalize(); const next = f.create(); await next.pump();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].nonce, firstNonce);
  assert.match(f.calls[0].message.content, /persist me/u);
});

for (const global of [false, true]) test(`429 ${global ? 'global' : 'channel'} retry delay is respected without blocking local persistence`, async t => {
  const f = await fixture(t); let attempts = 0;
  const relay = f.create({ client: { async send(channelId) {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error('discord_http_429'), { retryMs: 5000, global });
    return { id: 'sent' };
  } } });
  relay.enqueueMatch(await f.details()); f.chat(relay, 'one'); await relay.pump();
  assert.equal(attempts, global ? 1 : 2);
  f.chat(relay, 'two'); await relay.flush();
  await relay.pump(); assert.equal(attempts, global ? 1 : 3);
  f.advance(4999); await relay.pump(); assert.equal(attempts, global ? 1 : 3);
  f.advance(1); await relay.pump(); assert.ok(attempts >= 2);
  assert.equal(relay.getState().pendingMemoryJobs, 0);
});

test('successful responses with remaining=0 pause that channel; other channels still work', async t => {
  const f = await fixture(t); const calls = [];
  const relay = f.create({ client: { async send(channelId) { calls.push(channelId); return { delayMs: 4000 }; } } });
  f.chat(relay, 'first'); await relay.pump();
  f.chat(relay, 'second'); relay.enqueueMatch(await f.details()); await relay.pump();
  assert.deepEqual(calls, [CHAT, MATCH]);
  f.advance(4000); await relay.pump(); assert.deepEqual(calls, [CHAT, MATCH, CHAT]);
});

test('multi-part result resumes at saved cursor, with replay attached only to first part', async t => {
  const f = await fixture(t), details = await f.details();
  details.result.discord.messages.push({ content: 'second part' });
  let attempts = 0;
  const first = f.create({ client: { async send() {
    if (++attempts === 2) throw new Error('offline'); return {};
  } } });
  first.enqueueMatch(details); await first.pump(); await first.finalize();
  const next = f.create(); await next.pump();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].message.content, 'second part');
  assert.equal(f.calls[0].file, undefined);
});

test('a permanent rejection is quarantined and does not poison subsequent messages', async t => {
  const f = await fixture(t); let attempts = 0;
  const relay = f.create({ client: { async send() {
    if (++attempts === 1) throw Object.assign(new Error('discord_http_400'), { permanent: true }); return {};
  } } });
  f.chat(relay, 'bad'); await relay.pump(); f.advance(1);
  f.chat(relay, 'good'); await relay.pump();
  assert.equal(attempts, 2); assert.equal(relay.getState().failed, 1);
  assert.equal((await fs.readdir(path.join(f.directory, 'failed'))).length, 1);
  assert.equal((await fs.readdir(path.join(f.directory, 'pending'))).length, 0);
});

test('outbox initialization failure recovers when the disk path becomes available', async t => {
  const f = await fixture(t), blocked = path.join(f.directory, 'blocked');
  await fs.writeFile(blocked, 'a file, not a directory');
  const relay = f.create({ directory: path.join(blocked, 'outbox') });
  f.chat(relay, 'recover me'); await relay.flush();
  assert.equal(relay.getState().pendingMemoryJobs, 1);
  await fs.unlink(blocked); await relay.pump();
  assert.equal(f.calls.length, 1); assert.equal(relay.getState().pendingMemoryJobs, 0);
});

test('shutdown cancels its timer, persists buffered chat, aborts network and is idempotent', async t => {
  const f = await fixture(t); const timers = new Set(); let serial = 0;
  const relay = f.create({ autoStart: true,
    schedule(callback) { const timer = { id: ++serial, callback, unref() {} }; timers.add(timer); return timer; },
    cancel(timer) { timers.delete(timer); } });
  assert.equal(timers.size, 1); f.chat(relay, 'last message');
  const a = relay.finalize(), b = relay.finalize(); assert.equal(a, b); await a;
  assert.equal(timers.size, 0); assert.equal(f.calls.length, 0);
  assert.equal(relay.enqueueChat({ message: 'too late' }), false);
  const next = f.create(); await next.pump(); assert.equal(f.calls.length, 1);
});

test('an in-flight Discord request is aborted on close while its disk job is retained', async t => {
  const f = await fixture(t); let started;
  const start = new Promise(resolve => { started = resolve; });
  const relay = f.create({ client: { send(channel, message, { signal }) {
    started(); return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } } });
  f.chat(relay); const work = relay.pump(); await start; await relay.finalize(); await work;
  assert.equal((await fs.readdir(path.join(f.directory, 'pending'))).length, 1);
});

test('REST transport builds multipart HBR + payload and suppresses every mention', async t => {
  const f = await fixture(t), details = await f.details(); let request;
  const client = createDiscordClient({ token: 'synthetic-token', fetchImpl: async (url, options) => {
    request = { url, ...options }; return new Response(JSON.stringify({ id: 'discord-id' }), { status: 200 });
  } });
  await client.send(MATCH, { content: '@everyone', allowed_mentions: { parse: ['everyone'] },
    attachments: [{ id: 0, filename: 'ordinary.hbr' }] },
  { file: { path: details.file, name: 'ordinary.hbr' }, nonce: 'stable-nonce' });
  assert.equal(request.url, `https://discord.com/api/v10/channels/${MATCH}/messages`);
  assert.equal(request.headers.Authorization, 'Bot synthetic-token');
  assert.match(request.headers['User-Agent'], /^DiscordBot \(https:\/\/.+, [\d.]+\)/u);
  assert.ok(request.body instanceof FormData);
  const payload = JSON.parse(request.body.get('payload_json'));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.enforce_nonce, true); assert.equal(payload.nonce, 'stable-nonce');
  assert.equal(await request.body.get('files[0]').text(), 'HBR2-fixture');
});

test('REST transport interprets Discord rate headers and errors without leaking response contents', async () => {
  const client = response => createDiscordClient({ token: 'secret', fetchImpl: async () => response });
  const result = await client(new Response('{}', { status: 200,
    headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '2.5' } })).send(CHAT, { content: 'hi' });
  assert.equal(result.delayMs, 2500);
  await assert.rejects(client(new Response(JSON.stringify({ global: true, retry_after: 3.75, message: 'secret response' }),
    { status: 429 })).send(CHAT, { content: 'hi' }), error =>
    error.message === 'discord_http_429' && error.retryMs === 3750 && error.global);
  for (const [status, permanent, retryMs] of [[400, true, 5000], [403, false, 300000], [503, false, 5000]]) {
    await assert.rejects(client(new Response('{}', { status })).send(CHAT, { content: 'hi' }), error =>
      error.permanent === permanent && error.retryMs === retryMs);
  }
});

test('missing/oversized replays fail locally without a Discord request', async t => {
  const f = await fixture(t); let requests = 0;
  const client = createDiscordClient({ token: 'synthetic-token', fetchImpl: async () => { requests++; } });
  await assert.rejects(client.send(MATCH, {}, { file: { path: path.join(f.directory, 'missing.hbr'), name: 'missing.hbr' } }),
    error => error.message === 'discord_replay_unavailable' && error.permanent === true);
  const large = path.join(f.directory, 'large.hbr');
  const handle = await fs.open(large, 'w'); await handle.truncate(26 * 1024 * 1024); await handle.close();
  await assert.rejects(client.send(MATCH, {}, { file: { path: large, name: 'large.hbr' } }),
    error => error.message === 'discord_file_too_large' && error.permanent === true);
  assert.equal(requests, 0);
});

test('bounded chat buffering reports overflow and ordinary shutdown still preserves accepted messages', async t => {
  const f = await fixture(t), relay = f.create();
  let accepted = 0;
  for (let i = 0; i < 100; i++) {
    if (f.chat(relay, `message-${i}:` + 'x'.repeat(10000))) accepted++;
  }
  assert.ok(accepted > 0 && accepted < 100);
  assert.equal(relay.getState().rejected, 100 - accepted);
  assert.deepEqual(f.errors, ['discord_chat_buffer_limit'], 'repeated overflow does not flood logs');
  await relay.finalize();
  const next = f.create(); await next.pump();
  const content = f.calls.map(entry => entry.message.content).join('\n');
  for (let i = 0; i < accepted; i++) assert.match(content, new RegExp(`message-${i}:`));
});

test('ban-only configuration sends the screenshot payload, persists receipt and avoids replaying a restored ban', async t => {
  const BAN = '333333333333333333';
  const settings = loadServerSettings({ DISCORD_ENABLED: 'true', DISCORD_BOT_TOKEN: 'synthetic-token', DISCORD_BAN_CHANNEL_ID: BAN });
  assert.equal(settings.discord.banChannelId, BAN);
  assert.throws(() => loadServerSettings({ DISCORD_BAN_CHANNEL_ID: 'invalid-channel' }), /DISCORD_BAN_CHANNEL_ID/u);
  const f = await fixture(t, { matchChannelId: '', chatChannelId: '', banChannelId: BAN });
  const relay = f.create();
  const report = buildBanReportMessage(createBanReport({ name: 'Demo', createdAt: 1795876200000,
    banTime: 1795879800000, explainBan: '', reportContext: { language: 'tr', actorType: 'player', actorName: 'Admin' } },
  { scope: 'My Football Room', discordAccount: { id: '123456789012345678', verified: true } }));
  const details = { report };
  assert.equal(relay.enqueueBan(details), true);
  await relay.pump(); assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].channelId, BAN); assert.equal(f.calls[0].file, undefined);
  const embed = f.calls[0].message.embeds[0];
  assert.equal(embed.title, 'ODAYA GİRİŞ YASAĞI'); assert.equal(embed.fields.length, 8);
  assert.match(embed.fields[2].value, /Evet/u);
  assert.match(embed.fields[3].value, /Admin/u);
  assert.match(embed.fields[4].value, /Sebep belirtilmedi\./u);
  assert.match(embed.fields[5].value, /My Football Room/u);
  await relay.finalize(); const next = f.create();
  next.enqueueBan(details); await next.pump(); assert.equal(f.calls.length, 1);
  assert.equal((await fs.readdir(path.join(f.directory, 'sent'))).length, 1);
});

test('shutdown stops networking but accepts late saved bans and replays until the local queue closes', async t => {
  const f = await fixture(t, { banChannelId: '333333333333333333' }), relay = f.create();
  relay.stopSending();
  const report = buildBanReportMessage(createBanReport({ name: 'Demo', createdAt: 1000, banTime: 3601000 }, { session: { language: 'tr' } }));
  assert.equal(relay.enqueueBan({ report }), true);
  assert.equal(relay.enqueueMatch(await f.details()), true);
  await relay.pump(); assert.equal(f.calls.length, 0);
  await relay.finalize(); const next = f.create(); await next.pump();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(new Set(f.calls.map(c => c.channelId)), new Set([MATCH, '333333333333333333']));
});
