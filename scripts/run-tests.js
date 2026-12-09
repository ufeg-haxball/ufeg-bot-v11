const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

// Restrict discovery to the current source tests. Exported packages in dist/
// can contain historical test copies that must not run against this project.
const files = ['tests/unit', 'tests/integration'].flatMap(directory =>
  readdirSync(directory, { recursive: true })
    .filter(file => file.endsWith('.test.js'))
    .map(file => join(directory, file)));
// The distributed suite must work without the owner's private .env file.
// Legacy Supabase fixtures stay explicit; JSON tests use disposable paths and
// independently verify that the real application default needs no credentials.
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], {
  stdio: 'inherit', env: { ...process.env, DATABASE_PROVIDER: 'supabase', OWNER_AUTH: 'test-owner-auth', ADMIN_AUTHS: '',
    MANAGEMENT_AUTHS: '', SENIOR_ADMIN_AUTHS: '',
    HAXBALL_TOKEN: 'test-room-token', DISCORD_URL: 'https://example.com/discord', DISCORD_ENABLED: 'false',
    DISCORD_BOT_TOKEN: '', DISCORD_MATCH_CHANNEL_ID: '', DISCORD_CHAT_CHANNEL_ID: '', DISCORD_BAN_CHANNEL_ID: '',
    DISCORD_STATS_CHANNEL_ID: '',
    VIP_INFO_URL: 'https://example.com/vip', ROOM_MAX_PLAYERS: '30', VIP_RESERVED_SLOTS: '0',
    ADMIN_RESERVED_SLOTS: '3', ROOM_PUBLIC: 'false', ROOM_COUNTRY: 'tr', ROOM_LATITUDE: '41.0082',
    ROOM_LONGITUDE: '28.9784', MATCH_DURATION_MINUTES: '15', REPLAY_ENABLED: 'true' },
});
if (result.error) console.error('Test runner failed:', result.error.code || 'unknown');
process.exitCode = result.status ?? 1;
