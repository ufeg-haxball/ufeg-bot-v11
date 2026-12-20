// Local validation only: no room creation, network request or SQL execution.
function checkConfig() {
  const { loadServerSettings } = require('../config/server.config');
  const settings = loadServerSettings(process.env, { requirePrivate: true });
  require('../config/room/room.config').loadRoomSettings(settings.room);
  if(settings.databaseProvider==='supabase') {
    require('../src/services/supabase/standalone-database').connectionSettings();
    require('../src/services/supabase/postgres-document.store').poolOptions();
  } else require('../config/database.config').loadDatabaseSettings();
  const { entries } = require('../src/i18n/announcement-catalog');
  require('../src/i18n/message-theme').validateMessageTheme();
  const { catalog } = require('../src/room/players/team-colors.system');
  const normal = settings.room.maxPlayerCount - settings.room.premiumReservedSlots;
  console.log(`Yerel ayarlar: OK (${normal} normal + ${settings.room.premiumReservedSlots} Premium + ${settings.room.adminReservedSlots} yönetici)`);
  console.log(`Anonslar: OK (${Object.keys(entries).length} TR/EN anahtar)`);
  console.log(`Formalar: OK (${catalog.presets.length} hazır seçenek)`);
  if (!settings.discordUrl) console.log('Bilgi: DISCORD_URL boş; topluluk bağlantısı gösterilmeyecek.');
  console.log(settings.discord.enabled
    ? `Discord: açık (maç: ${settings.discord.matchChannelId ? 'açık' : 'kapalı'}, sohbet: ${settings.discord.chatChannelId ? 'açık' : 'kapalı'}, ban: ${settings.discord.banChannelId ? 'açık' : 'kapalı'}, istatistik: ${settings.discord.statsChannelId ? 'açık' : 'kapalı'}). Canlı teslim bu kontrolle doğrulanmaz.`
    : 'Discord aktarımı: kapalı. Ayarlar: .env.example içindeki DISCORD_* alanları.');
  if (settings.room.maxPlayerCount + settings.room.adminReservedSlots < 14) console.log('Bilgi: Kapasite 14’ten düşük; normal diziliş eşiğine ulaşılamaz.');
  console.log('Canlı veritabanı kontrolü için: npm run db:check');
}
if (require.main === module) {
  try { checkConfig(); }
  catch (error) {
    console.error('Ayar kontrolü başarısız: ' + (['invalid_server_configuration','invalid_database_configuration'].includes(error.code) ? error.message
      : error.code || (/Anons|anons/u.test(error.message) ? error.message : 'configuration_invalid')));
    process.exitCode = 1;
  }
}
module.exports = { checkConfig };
