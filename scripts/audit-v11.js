const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Isolated audit using the current V11 defaults, never private credentials.
const files = process.argv.slice(2);
if (!files.length) {
  for (const directory of ['tests/unit', 'tests/integration']) {
    files.push(...fs.readdirSync(directory, { recursive: true })
      .filter(file => file.endsWith('.test.js')).map(file => path.join(directory, file)));
  }
}
fs.mkdirSync('output', { recursive: true });
const log = process.env.V11_AUDIT_LOG || 'output/v11-current-audit.tap';
const fd = fs.openSync(log, 'w');
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=4', '--test-reporter=tap', ...files], {
  stdio: ['ignore', fd, fd],
  env: { ...process.env, DATABASE_PROVIDER: 'supabase', OWNER_AUTH: 'test-owner-auth',
    ADMIN_AUTHS: '', MANAGEMENT_AUTHS: '', SENIOR_ADMIN_AUTHS: '',
    HAXBALL_TOKEN: 'test-room-token', DISCORD_URL: 'https://example.com/discord', DISCORD_ENABLED: 'false',
    DISCORD_BOT_TOKEN: '', DISCORD_MATCH_CHANNEL_ID: '', DISCORD_CHAT_CHANNEL_ID: '',
    DISCORD_BAN_CHANNEL_ID: '', DISCORD_STATS_CHANNEL_ID: '', VIP_INFO_URL: 'https://example.com/vip',
    ROOM_MAX_PLAYERS: '30', VIP_RESERVED_SLOTS: '0', ADMIN_RESERVED_SLOTS: '3',
    ROOM_PUBLIC: 'false', ROOM_COUNTRY: 'tr', ROOM_LATITUDE: '41.0082', ROOM_LONGITUDE: '28.9784',
    MATCH_DURATION_MINUTES: '15', REPLAY_ENABLED: 'true' },
});
fs.closeSync(fd);
console.log(`Audit log: ${log}`);
console.log(fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(line => /^# (tests|pass|fail|cancelled|skipped|duration_ms) /.test(line)).join('\n'));
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
