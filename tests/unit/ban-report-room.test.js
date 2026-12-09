const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const FootballRoomConfig = require('../../src/room/football-room.config');
function RoomConfig() {}
const API = { RoomConfig, AllowFlags: { CreateRoom: 1, JoinRoom: 2 },
  OperationType: { SendChat: 4, KickBanPlayer: 6 } };

test('menu ban produces the target-language JSON after the one-hour ban, with real moderator and verified link snapshot', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-room-'));
  const emitted = [], persisted = [], kicks = [];
  const config = new FootballRoomConfig(API, {
    enableMatchFlow: false, enableMatchData: false, enableBallCurve: false, enableSlide: false,
    enableMatchResults: false, banReportDirectory: directory,
    onBanReportPrepared: details => emitted.push(details),
    getVerifiedDiscordAccount: ({ uid }) => uid === 'target-uid' ? { id: '123456789012345678', verified: true } : null,
    accountRepository: { async listTimedBans() { return []; }, async saveTimedBan(record) { persisted.push(record); } },
  });
  const players = [{ id: 1, name: '[1] Efehan', auth: 'staff-private-auth', isAdmin: true },
    { id: 2, name: '[2] Tork', auth: 'target-private-auth' }];
  config.room = { players, getPlayer: id => players.find(player => player.id === id),
    addAuthBan() { return [1]; }, removeBan() {}, sendAnnouncement() {},
    kickPlayer(...args) { kicks.push(args); config.playerSessions.delete(args[0]); } };
  for (const player of players) {
    const displayName = player.id === 1 ? 'Efehan' : 'Tork';
    config.playerSessions.create(player, { displayName, nameKey: displayName }, 20000);
    config.playerSessions.authenticate(player.id, { uid: player.id === 1 ? 'staff-uid' : 'target-uid',
      displayName, language: player.id === 1 ? 'tr' : 'en' });
  }
  t.after(async () => { config.finalize(); await config.banReportWriter.flush();
    await fs.rm(directory, { recursive: true, force: true }); });
  assert.equal(config.onOperationReceived(API.OperationType.KickBanPlayer,
    { byId: 1, id: 2, ban: true, reason: 'Oda seviyesi' }), false);
  await new Promise(resolve => setImmediate(resolve));
  await config.banReportWriter.flush();
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].banTime - persisted[0].createdAt, 60 * 60_000);
  assert.equal(kicks[0][1], 'Room level');
  assert.equal(emitted.length, 1);
  const job = JSON.parse(await fs.readFile(emitted[0].file, 'utf8'));
  assert.equal(job.ban.language, 'en');
  assert.equal(job.ban.moderator.name, 'Efehan');
  assert.equal(job.ban.playerName, 'Tork');
  assert.equal(job.ban.discordLinked, true);
  assert.equal(job.ban.scope, 'v11 Football #1');
  assert.equal(job.ban.reason, 'Room level');
  assert.equal(job.discord.payload.embeds[0].title, 'ROOM ENTRY BAN');
  assert.equal(JSON.stringify(job).includes('private-auth'), false);
});

for (const deadline of [false, true]) test(`the room ${deadline ? 'ignored twenty-two-second departure deadline' : 'fifth positional warning with a full return deadline'} applies a one-hour ban and produces a Turkish system report after immediate departure`, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-position-report-'));
  const prepared = [], saved = [];
  const config = new FootballRoomConfig(API, { enableMatchData: false, enableBallCurve: false,
    enableSlide: false, enableFouls: false, enableFormationPositions: false,
    enableMatchResults: false, enableCommands: false, banReportDirectory: directory,
    // A single-player fixture tests the positional ban report, not forfeiture.
    matchFlowConfig: { forfeitPlayerCount: -1 },
    inactivityConfig: { enabled: false },
    refereeConfig: { positions: { enabled: true } },
    onBanReportPrepared: details => prepared.push(details),
    accountRepository: { async listTimedBans() { return []; }, async saveTimedBan(record) { saved.push(record); } },
  });
  const player = { id: 1, name: 'Keeper', auth: 'keeper-private-auth', team: { id: 1 },
    disc: { pos: { x: 1300, y: 0 }, speed: { x: 0, y: 0 }, radius: 15, invMass: 0.5 } };
  config.room = { players: [player], gameState: { state: 1, timeElapsed: 1 }, getPlayer: () => player,
    getBall: () => ({ pos: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, radius: 8 }),
    addAuthBan() { return [1]; }, removeBan() {}, sendAnnouncement() {}, setPlayerAvatar() {},
    kickPlayer(id) { config.playerSessions.delete(id); } };
  config.currentMapType = 'match';
  config.playerSessions.create(player, { displayName: 'Keeper', nameKey: 'keeper' }, 20000);
  config.playerSessions.authenticate(1, { uid: 'keeper-uid', displayName: 'Keeper', language: 'tr' });
  const flow = config.matchFlowSystem;
  flow.state.phase = flow.PHASE.MATCH; flow.state.lockedMatchTeams = new Map([[1, 1]]);
  flow.state.lineup = { assignments: [{ playerId: 1, teamId: 1, role: 'goalkeeper', slotKey: 'gk' }] };
  t.after(async () => { config.finalize(); await config.banReportWriter.flush();
    await fs.rm(directory, { recursive: true, force: true }); });
  config.onGameStart();
  if (!deadline) {
    for (let episode = 0; episode < 4; episode++) {
      player.disc.pos.x = 1300;
      for (let tick = 0; tick < 720; tick++) config.onGameTick();
      player.disc.pos.x = -1250;
      for (let tick = 0; tick < 120; tick++) config.onGameTick();
    }
    player.disc.pos.x = 1300;
  }
  const totalTicks = 1320;
  for (let i = 0; i < totalTicks - 1; i++) config.onGameTick();
  assert.equal([...config.refereeSystem.getState().warnings.values()][0].expelled, false);
  config.onGameTick();
  await new Promise(resolve => setImmediate(resolve));
  await config.banReportWriter.flush();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].banTime - saved[0].createdAt, 60 * 60_000);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].report.ban.language, 'tr');
  assert.equal(prepared[0].report.ban.source, 'position');
  assert.equal(prepared[0].report.ban.moderator.name, 'Sistem');
  assert.equal(prepared[0].report.ban.discordLinked, false);
});

for (const shutdown of [false, true]) test(`menu ban without reason ${shutdown ? 'is preserved during room shutdown' : 'is relayed to its separate Discord channel'} with the correct actor and room`, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'haxball-ban-discord-'));
  const sent = [], prepared = [], outbox = path.join(directory, 'discord');
  const config = new FootballRoomConfig(API, {
    enableMatchFlow: false, enableMatchData: false, enableBallCurve: false, enableSlide: false,
    enableMatchResults: false, banReportDirectory: path.join(directory, 'reports'), banReportScope: 'My Room #1',
    getVerifiedDiscordAccount: ({ uid }) => uid === 'target-uid' ? { id: '123456789012345678', verified: true } : null,
    onBanReportPrepared: details => prepared.push(details),
    accountRepository: { async listTimedBans() { return []; }, async saveTimedBan() {} },
    discordConfig: { enabled: true, token: 'synthetic-token', banChannelId: '333333333333333333',
      autoStart: false, directory: outbox,
      client: { async send(channelId, message) { sent.push({ channelId, message }); return {}; } } },
  });
  const players = [{ id: 1, name: '[1] Admin', auth: 'private-admin-auth', isAdmin: true },
    { id: 2, name: '[2] Demo', auth: 'private-target-auth' }];
  config.room = { players, getPlayer: id => players.find(p => p.id === id),
    addAuthBan: () => [1], removeBan() {}, sendAnnouncement() {},
    kickPlayer: id => config.playerSessions.delete(id) };
  for (const player of players) {
    const displayName = player.id === 1 ? 'Admin' : 'Demo';
    config.playerSessions.create(player, { displayName, nameKey: displayName }, 20000);
    config.playerSessions.authenticate(player.id, { uid: player.id === 1 ? 'admin-uid' : 'target-uid', displayName, language: 'tr' });
  }
  t.after(async () => { await config.finalize(); await fs.rm(directory, { recursive: true, force: true }); });
  config.onOperationReceived(API.OperationType.KickBanPlayer, { byId: 1, id: 2, ban: true, reason: '' });
  await new Promise(resolve => setImmediate(resolve));
  if (shutdown) {
    await config.finalize(); assert.equal(sent.length, 0);
    const { createDiscordRelay } = require('../../src/services/discord/discord-relay');
    const next = createDiscordRelay({ enabled: true, token: 'synthetic-token', banChannelId: '333333333333333333',
      autoStart: false, directory: outbox,
      client: { async send(channelId, message) { sent.push({ channelId, message }); return {}; } } });
    try { await next.pump(); } finally { await next.finalize(); }
  } else { await config.banReportWriter.flush(); await config.discordRelay.pump(); }
  assert.equal(sent.length, 1); assert.equal(prepared.length, 1);
  assert.equal(sent[0].channelId, '333333333333333333');
  const fields = sent[0].message.embeds[0].fields;
  assert.match(fields[1].value, /Demo/u); assert.match(fields[2].value, /Evet/u);
  assert.match(fields[3].value, /Admin/u); assert.match(fields[4].value, /Sebep belirtilmedi\./u);
  assert.match(fields[5].value, /My Room #1/u);
  assert.equal(JSON.stringify(sent).includes('private-'), false);
});
