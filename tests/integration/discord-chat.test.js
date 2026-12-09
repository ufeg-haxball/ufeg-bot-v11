const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('native room relays public/team chat once without login commands, slow-mode echoes or muted messages', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'football-discord-chat-'));
  let now = 0;
  const sent = [], deliveryErrors = [];
  const f = createFullFlowRoom({ chatNow: () => now,
    discordConfig: { enabled: true, token: 'synthetic-token', chatChannelId: '222222222222222222',
      autoStart: false, directory, onError: code => deliveryErrors.push(code),
      client: { async send(channelId, message) { sent.push({ channelId, message }); return {}; } } },
  });
  t.after(async () => { await f.config.finalize(); await f.close(); await fs.rm(directory, { recursive: true, force: true }); });
  await f.boot(3);
  // Registration has already passed through the production SendChat path.
  await f.config.discordRelay.pump(); assert.equal(sent.length, 0);
  f.room.setPlayerTeam(1, 1); f.room.setPlayerTeam(2, 1); f.room.setPlayerTeam(3, 2);
  f.config.playerSessions.get(1).name = 'Demo';
  f.chat(1, 'public-visible');
  now = 100; f.chat(1, 'slow-mode-private-echo');
  const session = f.config.playerSessions.get(1);
  session.mutedUntil = Date.now() + 60000;
  now = 2000; f.chat(1, 'muted-not-visible');
  session.mutedUntil = 0;
  f.chat(1, '!t red-team-chat');
  f.chat(3, 't blue-team-chat');
  f.chat(1, '!login NeverLogThisPassword');
  f.chat(1, '!password NeverLogThisPassword');
  f.chat(1, '!register NeverLogThisPassword');
  f.chat(1, '!komutlar'); f.chat(1, '1');
  await f.settle(); await f.config.discordRelay.pump();
  const content = sent.map(entry => entry.message.content).join('\n');
  for (const text of ['public-visible', 'red-team-chat', 'blue-team-chat']) {
    assert.equal(content.split(text).length - 1, 1, text);
  }
  assert.match(content, /TAKIM \/ Kırmızı/u); assert.match(content, /TAKIM \/ Mavi/u);
  assert.doesNotMatch(content, /slow-mode-private-echo|muted-not-visible|NeverLogThisPassword|TestPass123|!komutlar/u);
  assert.deepEqual(deliveryErrors, []); assert.deepEqual(f.errors, []);
});

test('team chat during shootouts retains its locked match team even for a native spectator', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'football-discord-shootout-chat-'));
  const sent = [];
  const f = createFullFlowRoom({ discordConfig: { enabled: true, token: 'synthetic-token',
    chatChannelId: '222222222222222222', autoStart: false, directory,
    client: { async send(channel, message) { sent.push(message); return {}; } } } });
  t.after(async () => { await f.config.finalize(); await f.close(); await fs.rm(directory, { recursive: true, force: true }); });
  await f.boot(2);
  f.flow.state.phase = 'shootout';
  f.flow.state.lockedMatchTeams.set(1, 2); f.flow.state.lockedMatchTeams.set(2, 2);
  f.room.setPlayerTeam(1, 0); f.room.setPlayerTeam(2, 0);
  f.chat(1, '!t blue-bench-message'); await f.config.discordRelay.pump();
  assert.equal(sent.length, 1); assert.match(sent[0].content, /TAKIM \/ Mavi/u);
  assert.match(sent[0].content, /blue-bench-message/u);
});
