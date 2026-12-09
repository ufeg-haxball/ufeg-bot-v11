const path = require('node:path');

// Every entry point reads the same private file, including PM2 and CLI tools.
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });

function configError(key, reason) {
  // Supplied values, passwords and URLs must never appear in errors.
  throw Object.assign(new Error(`${key}: ${reason}`), { code: 'invalid_server_configuration' });
}
function text(env, key, fallback = '') { return String(env[key] ?? fallback).trim(); }
function authList(env, key) {
  const auths = [...new Set(text(env, key).split(',').map(value => value.trim()).filter(Boolean))];
  if (auths.some(auth => /\s|["']/u.test(auth))) {
    configError(key, 'Auth değerlerini boşluksuz, virgülle ayırarak yazın.');
  }
  return Object.freeze(auths);
}
function boolean(env, key, fallback) {
  const value = text(env, key);
  if (!value) return fallback;
  if (['true', '1', 'yes', 'on'].includes(value.toLowerCase())) return true;
  if (['false', '0', 'no', 'off'].includes(value.toLowerCase())) return false;
  return configError(key, 'true veya false olmalı.');
}
function number(env, key, fallback, min, max, integer = false) {
  const raw = text(env, key);
  const value = raw ? Number(raw) : fallback;
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    configError(key, `${min}–${max} aralığında ${integer ? 'tam ' : ''}sayı olmalı.`);
  }
  return value;
}
function url(env, key, fallback = '') {
  const value = text(env, key) || fallback;
  if (!value) return '';
  try {
    const parsed = new URL(value.includes('://') ? value : `https://${value}`);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) throw new Error();
    return parsed.href.replace(/\/$/u, '');
  } catch { return configError(key, 'Geçerli bir HTTPS adresi olmalı.'); }
}
function loadServerSettings(env = process.env, { requirePrivate = false } = {}) {
  const {databaseProvider,loadDatabaseSettings}=require('./database.config');
  const provider=databaseProvider(env);
  const ownerAuth = text(env, 'OWNER_AUTH');
  if (/[\s,"']/u.test(ownerAuth)) configError('OWNER_AUTH', 'Yalnızca bir auth değeri yazın.');
  const managementAuths = authList(env, 'MANAGEMENT_AUTHS');
  const seniorAdminAuths = authList(env, 'SENIOR_ADMIN_AUTHS');
  const regularAdminAuths = authList(env, 'ADMIN_AUTHS');
  const adminAuths = [...new Set([ownerAuth, ...managementAuths, ...seniorAdminAuths, ...regularAdminAuths].filter(Boolean))];
  const maxPlayerCount = number(env, 'ROOM_MAX_PLAYERS', 30, 2, 30, true);
  const premiumReservedSlots = number(env, 'VIP_RESERVED_SLOTS', 0, 0, 29, true);
  const adminReservedSlots = number(env, 'ADMIN_RESERVED_SLOTS', 3, 0, 28, true);
  if (premiumReservedSlots >= maxPlayerCount) configError('VIP_RESERVED_SLOTS', 'Oda kapasitesinden küçük olmalı.');
  if (maxPlayerCount + adminReservedSlots > 33) configError('ADMIN_RESERVED_SLOTS', 'Oda kapasitesi ile toplamı 33’ü aşamaz.');
  const flag = text(env, 'ROOM_COUNTRY', 'tr').toLowerCase();
  if (!/^[a-z]{2}$/u.test(flag)) configError('ROOM_COUNTRY', 'İki harfli ülke kodu olmalı.');
  const discordUrl = url(env, 'DISCORD_URL');
  const vipInfoUrl = url(env, 'VIP_INFO_URL', discordUrl);
  const discordEnabled = boolean(env, 'DISCORD_ENABLED', false);
  const discordToken = text(env, 'DISCORD_BOT_TOKEN');
  const discordChannels = Object.fromEntries(['MATCH', 'CHAT', 'BAN', 'STATS'].map(kind => {
    const key = `DISCORD_${kind}_CHANNEL_ID`, value = text(env, key);
    if (value && !/^\d{17,20}$/u.test(value)) configError(key, '17–20 haneli kanal kimliği olmalı.');
    return [kind, value];
  }));
  if (discordEnabled) {
    if (!discordToken || /\s/u.test(discordToken)) configError('DISCORD_BOT_TOKEN', 'Bot tokeni boşluksuz girilmeli.');
    if (!Object.values(discordChannels).some(Boolean)) configError('DISCORD_MATCH_CHANNEL_ID / DISCORD_CHAT_CHANNEL_ID / DISCORD_BAN_CHANNEL_ID / DISCORD_STATS_CHANNEL_ID', 'En az bir kanal girilmeli.');
    if (discordChannels.MATCH && !boolean(env, 'REPLAY_ENABLED', true)) configError('REPLAY_ENABLED', 'Discord maç kaydı için true olmalı.');
  }
  const settings = Object.freeze({
    databaseProvider: provider,
    room: Object.freeze({
      name: text(env, 'ROOM_NAME', 'UFEG') || 'UFEG',
      password: text(env, 'ROOM_PASSWORD') || null,
      showInRoomList: boolean(env, 'ROOM_PUBLIC', false),
      maxPlayerCount, premiumReservedSlots, adminReservedSlots,
      premiumDiscordUrl: vipInfoUrl,
      noPlayer: true,
      geo: Object.freeze({ flag, lat: number(env, 'ROOM_LATITUDE', 41.0082, -90, 90),
        lon: number(env, 'ROOM_LONGITUDE', 28.9784, -180, 180) }),
      token: text(env, 'HAXBALL_TOKEN'),
      hostName: text(env, 'BOT_NAME', 'SOCCER BOT') || 'SOCCER BOT',
      hostAvatar: text(env, 'BOT_AVATAR') || null,
    }),
    ownerAuth, managementAuths, seniorAdminAuths, regularAdminAuths, adminAuths: Object.freeze(adminAuths),
    discordUrl, vipInfoUrl,
    discord: Object.freeze({ enabled: discordEnabled, token: discordToken,
      matchChannelId: discordChannels.MATCH, chatChannelId: discordChannels.CHAT, banChannelId: discordChannels.BAN,
      statsChannelId: discordChannels.STATS }),
    matchDurationMinutes: number(env, 'MATCH_DURATION_MINUTES', 15, 1, 90),
    replayEnabled: boolean(env, 'REPLAY_ENABLED', true),
    mapNamePrefix: text(env, 'MAP_NAME_PREFIX', 'UFEG') || 'UFEG',
    performance: Object.freeze({
      enabled: boolean(env, 'PERFORMANCE_MONITOR_ENABLED', false),
      sampleSeconds: number(env, 'PERFORMANCE_SAMPLE_SECONDS', 15, 5, 300),
      maxLogBytes: number(env, 'PERFORMANCE_LOG_MAX_KB', 512, 64, 10240, true) * 1024,
    }),
    syncDiagnosticsEnabled: boolean(env, 'SYNC_DIAGNOSTICS_ENABLED', true),
    pm2AppName: text(env, 'PM2_APP_NAME', 'ufeg-bot') || 'ufeg-bot',
  });
  if (requirePrivate) {
    for (const key of ['HAXBALL_TOKEN', 'OWNER_AUTH', ...(provider==='supabase'?['SUPABASE_URL', 'SUPABASE_DB_URL']:[])]) {
      if (!text(env, key)) configError(key, '.env içinde doldurulmalı.');
    }
    if (provider==='supabase') {
      if (!text(env, 'SUPABASE_SECRET_KEY') && !text(env, 'SUPABASE_SERVICE_ROLE_KEY')) configError('SUPABASE_SECRET_KEY', '.env içinde doldurulmalı.');
    } else loadDatabaseSettings(env);
  }
  return settings;
}
module.exports = { loadServerSettings };
