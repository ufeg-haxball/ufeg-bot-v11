const { loadServerSettings } = require('../../config/server.config');

const { loadRoomSettings } = require("../../config/room/room.config");
const FootballRoomConfig = require("../room/football-room.config");
const { closePostgresDocumentStore } = require('../services/supabase/postgres-document.store');

function startRoom({
  API = require("node-haxball")(),
  settings = loadRoomSettings(),
  logger = console,
  exitProcess = code => process.exit(code),
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  shutdownGraceMs = 5000,
  sharedPremium = null,
  accountRepository,
  sharedAccountService,
  closeDatabase = closePostgresDocumentStore,
  enableMatchRecording = true,
  banReportScope = 'Football',
  performanceConfig = { enabled: false },
  enableSyncDiagnostics = true,
  discordConfig = { enabled: false },
  getVerifiedDiscordAccount,
  processEvents = typeof process === 'undefined' ? null : process,
} = {}) {
  if (!API?.Room || typeof API.Room.create !== "function") {
    throw new TypeError("Gecerli bir node-haxball API nesnesi gereklidir.");
  }

  const footballConfig = new FootballRoomConfig(API, {
    accountRepository,
    sharedAccountService,
    persistentAccountStorage: Boolean(accountRepository),
    enableMatchRecording,
    banReportScope,
    performanceConfig,
    enableSyncDiagnostics,
    discordConfig: { ...discordConfig, roomName: settings.name },
    getVerifiedDiscordAccount,
    initialRoomPassword: settings.password ?? null,
    sharedPremium: typeof sharedPremium === 'function' ? sharedPremium() : sharedPremium,
    capacityConfig: { publicLimit: settings.maxPlayerCount,
      premiumReservedSlots: settings.premiumReservedSlots ?? 0,
      adminReservedSlots: settings.adminReservedSlots ?? 0,
      premiumDiscordUrl: settings.premiumDiscordUrl },
    handlers: {
      roomLink(link) {
        logger.log(`Oda linki: ${link}`);
      },
    },
  });
  let closing = false, roomHandle;
  const onSignal = () => closeForRestart('process_shutdown', { exitCode: 0, disconnect: true });
  const onMessage = message => { if (message === 'shutdown') onSignal(); };
  function removeProcessHandlers() {
    processEvents?.removeListener?.('SIGINT', onSignal);
    processEvents?.removeListener?.('SIGTERM', onSignal);
    processEvents?.removeListener?.('message', onMessage);
  }
  function closeForRestart(reason, { exitCode = 1, disconnect = false } = {}) {
    if (closing) return;
    closing = true;
    if (disconnect) logger.log('Oda guvenli kapatiliyor.');
    else logger.error('Oda baglantisi kapandi:', reason);
    let exited = false;
    const exit = () => {
      if (exited) return;
      exited = true;
      removeProcessHandlers();
      exitProcess(exitCode);
    };
    // Give replay/outbox writes a bounded chance to finish; database connections
    // or stalled requests must not leave a disconnected PM2 process alive.
    const deadline = scheduleTimeout(exit, shutdownGraceMs);
    void Promise.resolve().then(() => footballConfig.finalize?.()).then(results => {
      for (const result of results ?? []) if (result?.status === 'rejected') {
        logger.error('Oda kapanis kaydi basarisiz:', result.reason?.code || 'save_failed');
      }
    }).catch(error => {
      logger.error('Oda kapanis hatasi:', error?.code || 'cleanup_failed');
    }).finally(async () => {
      try { await closeDatabase(); }
      catch { logger.error('Veritabani havuzu kapatilamadi.'); }
      cancelTimeout(deadline);
      exit();
    });
    // Close the network immediately so no new gameplay/account requests enter
    // while persistence is draining. Native onClose may reenter this function.
    if (disconnect) {
      try { roomHandle?.cancel?.(); }
      catch { logger.error('Oda baglantisi kapatilamadi.'); }
    }
  }

  const createParams = {
    ...(settings.geo ? { geo: settings.geo } : {}),
    name: settings.name,
    password: settings.password,
    showInRoomList: settings.showInRoomList,
    maxPlayerCount: settings.maxPlayerCount,
    unlimitedPlayerCount: (settings.adminReservedSlots ?? 0) > 0
      || require('../../config/rules/season-best-eleven.config').enabled,
    noPlayer: settings.noPlayer,
    token: settings.token,
    onError(error, playerId) {
      logger.error(`Oyuncu baglanti hatasi (id: ${playerId}):`, error);
    },
  };

  const commonParams = {
    storage: {
      player_name: settings.hostName,
      avatar: settings.hostAvatar,
    },
    libraries: [],
    config: footballConfig,
    renderer: null,
    plugins: [],
    debugDesync: true,
    onOpen() {
      logger.log(`Oda acildi: ${settings.name}`);
    },
    onClose: reason => closeForRestart(reason),
  };

  processEvents?.on?.('SIGINT', onSignal);
  processEvents?.on?.('SIGTERM', onSignal);
  processEvents?.on?.('message', onMessage);
  try {
    roomHandle = API.Room.create(createParams, commonParams);
    return roomHandle;
  } catch (error) {
    removeProcessHandlers();
    // Opt-in monitoring starts at config construction. A synchronous native
    // startup failure must release it too, even though onClose never ran.
    try {
      void Promise.resolve(footballConfig.finalize?.()).catch(cleanup => {
        logger.error('Oda acilis temizligi basarisiz:', cleanup?.code || 'cleanup_failed');
      });
    } catch { logger.error('Oda acilis temizligi basarisiz:', 'cleanup_failed'); }
    throw error;
  }
}

async function startProductionRoom() {
  const settings = loadServerSettings(process.env, { requirePrivate: true });
  const database = require('../services/database').getDatabaseRuntime();
  try {
    await database.check();
    return startRoom({
      settings: loadRoomSettings(settings.room),
      enableMatchRecording: settings.replayEnabled,
      banReportScope: settings.room.name,
      performanceConfig: settings.performance,
      enableSyncDiagnostics: settings.syncDiagnosticsEnabled,
      discordConfig: settings.discord,
      sharedPremium: database.premium,
      accountRepository: database.repository,
      sharedAccountService: database.identity,
      closeDatabase: () => database.close(),
    });
  } catch (error) { await database.close().catch(() => {}); throw error; }
}

if (require.main === module) {
  startProductionRoom().catch(error => {
    console.error(`Oda baslatilamadi: ${error.code || 'startup_failed'}`);
    process.exitCode = 1;
  });
}

module.exports = {
  startRoom,
  startProductionRoom,
};
