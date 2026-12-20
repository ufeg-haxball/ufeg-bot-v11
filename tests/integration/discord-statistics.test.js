const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const FootballRoomConfig = require('../../src/room/football-room.config');
const { SECTIONS } = require('../../src/services/discord/statistics-message');
const API = { RoomConfig: function () {}, AllowFlags: { CreateRoom: 1, JoinRoom: 2 }, OperationType: { SendChat: 4 } };

test('production room refreshes Discord only after the complete match result is committed, including offline outbox recovery', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'football-statistics-commit-'));
  let offline = true, value = 1, reads = 0, writes = 0;
  const messages = [];
  const config = new FootballRoomConfig(API, {
    enablePlayerAccess: false, enableMatchFlow: false, enableMatchData: false,
    enableBallCurve: false, enableSlide: false, enableBanReports: false, enableMatchRecording: false,
    enableMatchResults: true, matchResultDirectory: path.join(directory, 'results'),
    accountRepository: {
      async recordPositionAppearances() { return []; },
      async recordMatchResults() {
        writes++; if (offline) throw new Error('offline'); value = 2;
        return [{ uid: 'player-1', stats: { goals: 2 }, statsRevision: 1 }];
      },
      async getStatLeaderboards(metrics) {
        reads++; assert.deepEqual(metrics, SECTIONS.map(s => s.stat));
        return Object.fromEntries(metrics.map(stat => [stat, { entries: [{ displayName: 'Demo', value, rank: 1 }] }]));
      },
    },
    discordConfig: { enabled: true, token: 'synthetic', statsChannelId: '444444444444444444',
      directory: path.join(directory, 'discord'), autoStart: false, roomName: 'My Room', client: {
        async send(channel, payload) { messages.push(payload); return { id: '555555555555555555' }; },
        async edit(channel, id, payload) { messages.push(payload); return { id }; },
      } },
  });
  config.room = { players: [] };
  t.after(async () => { await config.finalize(); await fs.rm(directory, { recursive: true, force: true }); });
  await config.discordRelay.pump(); assert.equal(reads, 1); assert.equal(messages.length, 1);
  await config.matchResultWriter.enqueue({ matchId: 'match-statistics-commit', reason: 'ended', winningTeamId: 1,
    players: [{ uid: 'player-1', name: 'Demo', teamId: 1, stats: { goals: 1 } }] });
  await config.discordRelay.pump();
  assert.equal(writes, 1); assert.equal(reads, 1); assert.equal(messages.length, 1, 'no refresh for failed/partial DB results');
  offline = false; await config.matchResultWriter.start();
  assert.equal(config.discordRelay.getState().statisticsPending, true);
  await config.discordRelay.pump();
  assert.equal(writes, 2); assert.equal(reads, 2); assert.equal(messages.length, 2);
  assert.match(messages[1].embeds[0].fields[2].value, /2 gol/u);
  assert.deepEqual(await fs.readdir(path.join(directory, 'results')), []);
});
