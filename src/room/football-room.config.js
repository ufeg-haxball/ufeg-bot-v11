const { setPremiumAuth, clearPremiumAuth } = require('../services/shared-premium');
const { createRoomCallbacks } = require("./callbacks");
const { createPenaltyCountdownBarSystem } = require("../football/ball/penalty-countdown-bar.system");
const { createPenaltyCurveSystem } = require('../football/ball/penalty-curve.system');
const { createPlayerAccessSystem } = require("./players/player-access.system");
const { getPlayerDisplayName } = require('./players/player-display-name');
const { createInactivitySystem } = require('./players/inactivity.system');
const { createRoomCapacitySystem } = require('./players/room-capacity.system');
const { createConnectionGuardSystem } = require('./players/connection-guard.system');
const { createDesyncDiagnostics } = require('./diagnostics/desync-diagnostics');
const { createCommandSystem } = require("../commands");
const { createTeamColorSystem } = require('./players/team-colors.system');
const {
  loadFormationStadium,
  loadLittleMatchStadium,
  loadMatchStadium,
  loadWarmupStadium,
  loadPenaltyStadium,
} = require("./maps/stadium-loader");
const {
  createWarmupTeamSystem,
} = require("../phases/warmup/warmup-team.system");
const {
  createBallCurveSystem,
} = require("../football/ball/ball-curve.system");
const { createSlideSystem } = require("../football/players/slide.system");
const {
  createMatchFlowSystem,
} = require("../phases/match-flow/match-flow.system");
const {
  createPlayerMatchDataSystem,
} = require("../football/match/player-match-data.system");
const {
  createFormationPositionSystem,
} = require("../phases/formation/formation-position.system");
const { createOffsideSystem } = require("../football/rules/offside.system");
const { createFoulSystem } = require("../football/rules/foul.system");
const { createThrowInSystem } = require("../football/rules/throw-in.system");
const { createCornerSystem } = require("../football/rules/corner.system");
const { createGoalKickSystem } = require("../football/rules/goal-kick.system");
const { createFreeKickSystem } = require("../football/rules/free-kick.system");
const { createPenaltySystem } = require('../football/rules/penalty.system');
const { createShootoutSystem } = require('../football/rules/shootout.system');
const { createRefereeSystem } = require('../football/rules/referee.system');
const { createRedCardBanSystem, createDisciplineBanSystem } = require('./players/red-card-ban.system');
const { createPlayerAvatarSystem } = require('../football/players/player-avatar.system');
const { createGoalAvatarSystem } = require('../football/players/goal-avatar.system');
const { createRestartBallWarningSystem } = require('../football/ball/restart-ball-warning.system');
const { isPremiumAuth: configuredPremiumAuth } = require('../../config/room/premium.config');
const { getPlayerAdminRole } = require('../../config/room/admins.config');
const { createSentOffPlayerSystem } = require('../football/players/sent-off-player.system');
const { createLittleMatchSuspensionSystem } = require('../football/players/little-match-suspension.system');
const { createSubstitutionSystem } = require('../football/players/substitution.system');
const {
  createRestartPlayerInvMassSystem,
} = require("../football/rules/restart-player-invmass.system");
const {
  createRuleControlSystem,
} = require("../football/rules/rule-control.system");
const { getLevelFromXP } = require("./players/player-progression");
const { getRankProgress } = require("../commands/rank-card");
const { getPositionLabel } = require('../football/players/position-label');
const { normalizeLanguage, t } = require("../i18n");
const { createAnnouncementFontSystem } = require("./players/player-font");
const { createMatchArchiveWriter } = require('../football/match/match-archive.writer');
const { createMatchResultWriter } = require('../football/match/match-result.writer');
const { createMatchClockSystem } = require('../football/match/match-clock.system');
const { createMatchRecordingSystem } = require('../football/match/match-recording.system');
const { createMatchResultReportSystem } = require('../football/match/match-result-report.system');
const { createNativeGoalEventSystem } = require('./native-goal-event');
const { announceMatchRatings } = require('../football/match/match-rating-announcement');
const { announceMatchWinner, announceMatchScore } = require('../football/match/match-end-announcement');
const { createTimedBanSystem } = require("./players/timed-ban.system");
const { createAdminBanSystem } = require('./players/admin-ban.system');
const { createBanJournal } = require('./players/ban-journal');
const { createStreakRecordStore } = require('./streak-record.store');
const { createBanReportWriter } = require('./players/ban-report.writer');
const { createDiscordRelay } = require('../services/discord/discord-relay');
const { readStatisticsLeaderboards } = require('../services/discord/statistics-message');

function withSystemHandler(handlers, eventName, systemHandler) {
  const externalHandler = handlers[eventName];

  return function combinedHandler(...args) {
    systemHandler(...args);

    if (externalHandler === undefined) return undefined;
    if (typeof externalHandler !== "function") {
      throw new TypeError(`${eventName} handler bir fonksiyon olmalıdır.`);
    }

    return externalHandler.apply(this, args);
  };
}

module.exports = function FootballRoomConfig(API, options = {}) {
  if (!API || !API.RoomConfig || !API.AllowFlags) {
    throw new TypeError("Geçerli bir node-haxball API nesnesi gereklidir.");
  }

  const { AllowFlags, RoomConfig } = API;
  const handlers = options.handlers || {};
  const discordRelay = createDiscordRelay({ ...options.discordConfig,
    getStatistics: options.discordConfig?.getStatistics ?? (() => readStatisticsLeaderboards(getPlayerDataRepository())),
  });
  this.discordRelay = discordRelay;
  const relayPlayerChat = ({ player, session, message, scope = 'general', teamId }) => {
    // Observe delivered player messages once, never raw SendChat operations:
    // registration/login/password commands must not reach Discord.
    try {
      discordRelay.enqueueChat({ playerId: player.id,
        name: getPlayerDisplayName(player, session), message, scope,
        teamId: teamId ?? (typeof player.team === 'object' ? player.team.id : player.team) });
    } catch { /* External delivery cannot change chat/gameplay behavior. */ }
  };
  const isPremiumPlayer = player => {
    if (!player) return false;
    if (options.isPremiumAuth) return options.isPremiumAuth(player.auth);
    if (!options.sharedPremium) return configuredPremiumAuth(player.auth);
    const session = this.playerSessions?.get(player.id);
    return session?.login === true && session.vip === 1;
  };
  const isPremiumConnectionAuth = auth => options.sharedPremium
    ? (this.room?.players ?? []).some(player => player.auth === auth && isPremiumPlayer(player))
    : (options.isPremiumAuth ?? configuredPremiumAuth)(auth);
  let seasonBestEleven = null;
  const capacitySystem = createRoomCapacitySystem({ getRoom: () => this.room, ...options.capacityConfig,
    isInternalPlayer: player => seasonBestEleven?.isInternal(player) ?? false,
    isPremiumAuth: options.capacityConfig?.isPremiumAuth ?? isPremiumConnectionAuth,
    deferPremium: Boolean(options.sharedPremium) });
  this.roomCapacitySystem = capacitySystem;
  const announcementFonts = createAnnouncementFontSystem({
    getSession: (id) => this.playerSessions?.get(id),
  });
  const ruleControlSystem = createRuleControlSystem({
    config: options.ruleControlConfig,
    onChange: options.onRuleControlChange,
  });
  let botEnabled = true;
  this.isBotEnabled = () => botEnabled;
  let slideSystem = null;
  let foulSystem = null;
  let throwInSystem = null;
  let cornerSystem = null;
  let goalKickSystem = null;
  let freeKickSystem = null;
  let penaltySystem = null;
  let shootoutSystem = null;
  let matchFlowSystem = null;
  let formationPositionSystem = null;
  let penaltyCountdownBar = null;
  let matchClockSystem = null;
  let nativePhysicsDepth = 0;
  let nativeSolverDepth = 0;
  let pendingFoulRestart = null;
  const syncDiagnostics = createDesyncDiagnostics({ getRoom: () => this.room,
    enabled: options.enableSyncDiagnostics !== false, ...options.syncDiagnosticsOptions });
  let matchEnding = false;
  const transferringPlayers = new Set();
  const replacedPlayers = new Set();
  const unsynchronizedPlayers = new Set();
  const performanceMonitor = require('./diagnostics/performance-monitor').createPerformanceMonitor({
    getRoom: () => this.room, ...options.performanceConfig,
    getResources: () => ({ sessions:this.playerSessions?.sessions?.size??0, joinIdentities:joiningPlayers.size,
      pendingCareerResults:latestCareerByUid.size(), unsynchronizedPlayers:unsynchronizedPlayers.size,
      banState:timedBans?.getResourceCounts?.()??null }),
  });
  this.performanceMonitor = performanceMonitor;
  let syncNoticeAt = 0, syncNoticeCount = 0;
  let matchFinished = false;
  let pendingGoalDifference = null;
  let regulationScore = null;
  let officialScore = null;
  const matchResultReportSystem = createMatchResultReportSystem({
    getRoom: () => this.room,
    getPlayerName: player => getPlayerDisplayName(player, this.playerSessions?.get(player.id)),
    isExcluded: id => isPlayerSentOff(id),
  });
  this.matchResultReportSystem = matchResultReportSystem;
  const matchRecordingSystem = createMatchRecordingSystem({
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    isShootoutActive: () => Boolean(shootoutSystem?.isActive()),
    enabled: options.enableMatchRecording !== false,
    includeShootout: options.recordShootout !== false,
    directory: options.matchRecordingDirectory,
    onStarted: details => matchResultReportSystem.start(details),
    getSummary: details => matchResultReportSystem.finish({
      winningTeamId: details.winningTeamId,
      score: officialScore ?? regulationScore ?? matchDataSystem?.store.getState()?.score
        ?? { red: this.room?.gameState?.redScore ?? 0, blue: this.room?.gameState?.blueScore ?? 0 },
      shootoutScore: regulationScore && shootoutSystem?.state.status === 'finished'
        ? shootoutSystem.state.score : null,
    }),
    onSaved: details => {
      console.log(`[MATCH RECORDING] ${details.file}`);
      discordRelay.enqueueMatch(details);
      return Promise.all([
        options.onMatchRecordingSaved?.(details),
        details.result ? options.onMatchResultPrepared?.(details) : undefined,
      ]);
    },
    onError: options.onMatchRecordingError,
  });
  this.matchRecordingSystem = matchRecordingSystem;
  const closedGameplay = () => (matchFinished || pendingGoalDifference != null)
    && ['match', 'shootout'].includes(this.currentMapType);
  const celebratingGoal = () => ['match', 'little_match'].includes(this.currentMapType)
    && this.room?.gameState?.state === 2;
  this.isMatchFinished = () => matchFinished || pendingGoalDifference != null;
  let penaltyKickInProgress = false;
  const nativeGoalEvents = createNativeGoalEventSystem({ getRoom: () => this.room });
  const getActiveBallDiscId = () => shootoutSystem?.isActive()
    ? shootoutSystem.getBallDiscId() : 0;
  const getActiveBall = () => shootoutSystem?.isActive()
    ? shootoutSystem.getBall() : this.room?.getBall?.();
  let refereeSystem = null;
  const substitutionSystem = createSubstitutionSystem({
    getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
    getAssignment: id => matchFlowSystem?.state.lineup?.assignments?.find(a => a.playerId === id),
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    getVacancies: () => matchFlowSystem?.getMatchVacancies() ?? [],
    hasCandidates: () => Boolean(matchFlowSystem?.getMatchCandidates().length),
    promptCaptains: () => matchFlowSystem?.beginPausedRecruitment(),
    isRestartActive: () => isRestartActive(),
    config: options.substitutionConfig,
  });
  const avatars = createPlayerAvatarSystem({ getRoom: () => this.room,
    canCustomize: id => Boolean(this.playerSessions?.get(id)?.login
      && isPremiumPlayer(this.room?.getPlayer?.(id))),
  });
  const goalAvatarSystem = createGoalAvatarSystem({ getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType, avatars,
    scheduleTimeout: options.goalAvatarScheduleTimeout,
    cancelTimeout: options.goalAvatarCancelTimeout,
  });
  const sentOffPlayers = createSentOffPlayerSystem({
    getRoom: () => this.room,
    getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
    OperationType: API.OperationType,
    positions: { ...require('../../config/rules/substitution.config').positions,
      ...options.substitutionConfig?.positions },
    scheduleTimeout: options.refereeScheduleTimeout,
    cancelTimeout: options.refereeCancelTimeout,
  });
  const getDisciplineIdentity = id => {
    const player = this.room?.getPlayer?.(id) ?? this.room?.players?.find(p => p.id === id);
    const auth = getAccessPlayer(player)?.auth ?? this.playerSessions?.get(id)?.auth;
    return auth ? `auth:${auth}` : this.playerSessions?.get(id)?.uid
      ? `uid:${this.playerSessions.get(id).uid}` : `id:${id}`;
  };
  const littleMatchSuspensions = createLittleMatchSuspensionSystem({
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    getIdentity: getDisciplineIdentity,
    canReturn: id => !playerAccess || Boolean(this.playerSessions?.get(id)?.login
      && !this.playerSessions.get(id).afk),
    runAfterGameTick: API.Utils?.runAfterGameTick ?? queueMicrotask,
    scheduleTimeout: options.refereeScheduleTimeout,
    cancelTimeout: options.refereeCancelTimeout,
  });
  const isPlayerSentOff = id => sentOffPlayers.isLocked(id) || littleMatchSuspensions.isSuspended(id);
  this.littleMatchSuspensionSystem = littleMatchSuspensions;
  let setPieceKickInProgress = false;
  let goalKickInProgress = null;
  let freeKickInProgress = null;
  let cornerKickInProgress = false;
  const restartPlayerInvMassSystem = createRestartPlayerInvMassSystem({
    getRoom: () => this.room,
    lockedInvMass: options.restartPlayerInvMass ?? 100000,
  });
  const isRestartActive = () => Boolean(
    throwInSystem?.isRestartActive()
      || cornerSystem?.isRestartActive()
      || goalKickSystem?.isRestartActive()
      || freeKickSystem?.isRestartActive()
      || penaltySystem?.isRestartActive()
      || offsideSystem?.state.active,
  );
  const slideAllowed = () => {
    return ['match', 'little_match'].includes(this.currentMapType)
      && !matchFinished && !isRestartActive() && !shootoutSystem?.isActive();
  };
  const inactivitySystem = createInactivitySystem({
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    getSession: id => this.playerSessions?.get(id),
    isSuspended: () => matchFinished || isRestartActive() || shootoutSystem?.isActive(),
    isPlayerExcluded: id => isPlayerSentOff(id) || substitutionSystem.isWaiting(id)
      || Boolean(foulSystem?.isPlayerLocked(id)) || Boolean(freeKickSystem?.isRepositioning(id)),
    config: options.inactivityConfig,
  });
  let archiveRepository = options.accountRepository;
  const getPlayerDataRepository = () => (archiveRepository
    ??= require('../services/database').getConfiguredAccountRepository({ sharedAccountService: options.sharedAccountService }));
  const latestCareerByUid = require('./players/pending-career-results').createPendingCareerResults(
    () => this.playerSessions?.sessions?.values());
  const matchResultWriter = options.enableMatchResults !== false
    && (options.enablePlayerAccess !== false || options.enableMatchResults === true)
    ? createMatchResultWriter({
      getRepository: getPlayerDataRepository,
      directory: options.matchResultDirectory,
      onRecorded: ({ appearances, results }) => {
        // This fires only after all career/index writes succeed, including a
        // recovered result outbox. Do not refresh at the earlier final whistle.
        discordRelay.requestStatisticsRefresh();
        for (const result of results) {
          latestCareerByUid.remember(result);
        }
        for (const session of this.playerSessions?.sessions?.values?.() ?? []) {
          const history = appearances.find(entry => entry.uid === session.uid)?.positionHistory;
          if (history && history.matches >= (session.positionHistory?.matches || 0)) session.positionHistory = history;
          const result = results.find(entry => entry.uid === session.uid);
          if (result && result.statsRevision >= (session.statsRevision || 0)) {
            session.stats = result.stats;
            session.statsRevision = result.statsRevision;
            session.xp = result.xp ?? session.xp;
            if ((result.career?.revision ?? -1) >= (session.career?.revision ?? 0)) session.career = result.career;
            require('../services/career/notifications').notifyCareerResult(this.room, session, result);
          }
        }
      },
    }) : null;
  this.matchResultWriter = matchResultWriter;
  const persistMatchPlayerData = match => {
    if (match?.reason === 'ended' && match.players?.some(player => player.uid)) {
      void matchResultWriter?.enqueue(match);
    }
  };
  // Full event archives are opt-in. Runtime statistics and match ratings do
  // not require uploading the heavy telemetry document to Supabase.
  const matchArchiveWriter = options.enableMatchArchives === true
    && (options.enablePlayerAccess !== false || options.enableMatchArchives === true)
    && (!archiveRepository || typeof archiveRepository.saveMatchArchive === 'function')
    ? createMatchArchiveWriter({
      getRepository: getPlayerDataRepository,
      directory: options.matchArchiveDirectory,
    }) : null;
  this.matchArchiveWriter = matchArchiveWriter;
  let pendingMatchReport = null;
  let pendingMatchStreak = null;
  const captureMatchStreak = () => {
    const streak = matchFlowSystem?.state.winStreak;
    if (!pendingMatchReport
      || streak?.teamId !== pendingMatchReport.winningTeamId || !(streak?.count > 0)) return;
    pendingMatchStreak = { ...streak };
  };
  const publishMatchReport = () => {
    if (!pendingMatchReport) return false;
    const report = pendingMatchReport;
    const winStreak = pendingMatchStreak;
    pendingMatchReport = null;
    pendingMatchStreak = null;
    return announceMatchRatings({
      room: this.room,
      match: report,
      winStreak,
      getSession: playerId => this.playerSessions?.get(playerId),
      ticksPerSecond: options.matchDataConfig?.ticksPerSecond ?? 60,
    });
  };
  const matchDataSystem = options.enableMatchData !== false
    ? createPlayerMatchDataSystem({
        getRoom: () => this.room,
        getBall: getActiveBall,
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        getPlayerRoles: (player) => ({
          isWaiting: substitutionSystem.isWaiting(player.id),
          isCaptain: Object.values(this.matchFlowSystem?.state.captains ?? {})
            .includes(player.id),
          primaryPosition: this.matchFlowSystem?.state.lineup?.assignments
            ?.find((assignment) => assignment.playerId === player.id)?.role ?? "",
          positionSlot: getPositionLabel(this.matchFlowSystem?.state.lineup?.assignments
            ?.find(assignment => assignment.playerId === player.id)) ?? '',
          isGoalkeeper: this.matchFlowSystem?.state.lineup?.assignments
            ?.some((assignment) => (
              assignment.playerId === player.id && assignment.role === "goalkeeper"
            )) ?? false,
        }),
        isBallInPlay: (room) => {
          const baseInPlay = typeof options.isBallInPlay === "function"
            ? Boolean(options.isBallInPlay(room))
            : room?.gameState?.state === 1;
          return baseInPlay && !isRestartActive();
        },
        config: options.matchDataConfig,
        now: options.matchDataNow,
        telemetryConfig: options.matchTelemetryConfig,
        ratingConfig: options.matchRatingConfig,
        onGoal: event => {
          matchResultReportSystem.recordGoal(event);
          goalAvatarSystem.handleGoal(event);
        },
        onFinished: match => {
          if (options.enableMatchArchives === true) void matchArchiveWriter?.enqueue(match);
          if (match?.reason === 'ended') {
            pendingMatchReport = match;
            pendingMatchStreak = null;
            persistMatchPlayerData(match);
          }
          options.onMatchDataFinished?.(match);
        },
      })
    : null;

  // runAfterGameTick is a microtask. During catch-up the next pre-physics
  // tick can arrive first. Drain once at whichever safe boundary comes first.
  const pendingCurveWrites = new Set();
  function afterCurveStep(callback) {
    const once = () => {
      if (pendingCurveWrites.delete(once)) callback();
    };
    pendingCurveWrites.add(once);
    (API.Utils?.runAfterGameTick ?? queueMicrotask)(once);
  }

  const ballCurveSystem =
    options.enableBallCurve !== false
      ? createBallCurveSystem({
          getRoom: () => this.room,
          getBall: getActiveBall,
          getBallDiscId: getActiveBallDiscId,
          config: options.ballCurveConfig,
          isPlayerBlocked: (playerId) => Boolean(
            substitutionSystem.isWaiting(playerId)
              || freeKickSystem?.isRepositioning(playerId)
              || penaltySystem?.isShotActiveFor(playerId)
              || isPlayerSentOff(playerId)
              ||
            slideSystem?.isPlayerLocked(playerId)
              || foulSystem?.isPlayerLocked(playerId),
          ),
          runAfterGameTick: afterCurveStep,
        })
      : null;
  const penaltyCurveSystem = createPenaltyCurveSystem({
    getRoom: () => this.room, getBall: getActiveBall, getBallDiscId: getActiveBallDiscId,
    curveConfig: options.ballCurveConfig, shotConfig: options.penaltyShotConfig,
    runAfterGameTick: afterCurveStep,
    isEnabled: () => Boolean(ballCurveSystem) && ruleControlSystem.isFeatureEnabled('ballCurve'),
    isPlayerBlocked: id => substitutionSystem.isWaiting(id) || isPlayerSentOff(id)
      || slideSystem?.isPlayerLocked(id) || foulSystem?.isPlayerLocked(id),
  });
  const offsideSystem = options.enableOffside !== false
    ? createOffsideSystem({
        OperationType: API.OperationType,
        getRoom: () => this.room,
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        isWaiting: (playerId) => substitutionSystem.isWaiting(playerId) || isPlayerSentOff(playerId),
        config: {
          ...options.offsideConfig,
          restartArea: {
            ...options.offsideConfig?.restartArea,
            redFlag: API.CollisionFlags?.red ?? 2,
            blueFlag: API.CollisionFlags?.blue ?? 4,
            blockedFlag: API.CollisionFlags?.free18 ?? 33554432,
          },
        },
        runAfterGameTick:
          API.Utils?.runAfterGameTick || ((callback) => callback()),
        restartPlayerInvMass: restartPlayerInvMassSystem,
        scheduleTimeout: options.offsideScheduleTimeout,
        cancelTimeout: options.offsideCancelTimeout,
        onOffside: (event) => {
          if (refereeSystem?.handleAction('offside')) return false;
          matchDataSystem?.telemetry.stoppage('offside');
          ballCurveSystem?.resetAll();
          foulSystem?.resetAll();
          matchClockSystem?.handleStoppage(event.restartTeamId, 'offside');
          options.onOffside?.(event);
        },
        onRestartReady: () => substitutionSystem.handleStoppage(),
        onRestartTaken: event => {
          matchDataSystem?.handleRestartTaken(event.takerId, 'offside');
          // These handlers skip the native kick while the offside restart is
          // active. Forward its last touch before the next boundary crossing.
          if (ruleControlSystem.isFeatureEnabled('throwIn')) {
            throwInSystem?.handlePlayerBallKick(event.takerId);
          }
          if (ruleControlSystem.isFeatureEnabled('corner')) {
            cornerSystem?.handlePlayerBallKick(event.takerId);
          }
          if (ruleControlSystem.isFeatureEnabled('goalKick')) {
            goalKickSystem?.handleExternalRestartTaken({
              playerId: event.takerId, kind: 'offside', spot: this.room?.getBall?.()?.pos,
            });
          }
        },
      })
    : null;
  foulSystem = options.enableFouls !== false
    ? createFoulSystem({
        deferAnnouncement: true,
        externalMotion: true,
        isSliding: id => slideSystem?.isPlayerLocked(id),
        getRoom: () => this.room,
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        OperationType: API.OperationType,
        config: options.foulConfig,
        isTeamAttacking: foul => refereeSystem?.isTeamAttacking(foul) ?? false,
        isPlayerExcluded: id => substitutionSystem.isWaiting(id) || isPlayerSentOff(id),
        runAfterGameTick: afterCurveStep,
        decideFoul: candidate => options.decideFoul?.(candidate)
          ?? (ruleControlSystem.isFeatureEnabled("referee")
            ? refereeSystem?.decideFoul(candidate)
            : null),
        onFoul: (event, whistle) => {
          if (closedGameplay()) return;
          syncDiagnostics.record('foul_assessed', { foulId: event.id,
            offenderId: event.offenderId, victimId: event.victimId,
            sanction: event.decision?.sanction ?? null });
          matchDataSystem?.telemetry.event('foul_assessment', {
            offenderId: event.offenderId, victimId: event.victimId,
            sanction: event.decision?.sanction ?? null, reason: event.decision?.reason ?? null,
          });
          // Keep a pass which started just before the foul alive while the
          // referee considers advantage. If play is stopped, restartFoul
          // clears offside together with the other active restart systems.
          matchDataSystem?.handleFoul({ ...event, decision: { ...event.decision, sanction: 'none' } });
          if (ruleControlSystem.isFeatureEnabled("referee")) {
            refereeSystem?.handleFoul(event, whistle);
          } else {
            whistle();
            restartFoul(event);
          }
          options.onFoul?.(event);
        },
      })
    : null;
  function restartFoul(event) {
    if (finalized || closedGameplay()) return;
    if (nativeSolverDepth > 0) {
      const room = thisConfig.room, game = room?.gameState, stadium = room?.stadium;
      const token = pendingFoulRestart = {};
      (API.Utils?.runAfterGameTick ?? queueMicrotask)(() => {
        if (pendingFoulRestart !== token) return;
        pendingFoulRestart = null;
        if (thisConfig.room !== room || room?.gameState !== game || room?.stadium !== stadium) return;
        restartFoul(event);
      });
      return;
    }
    pendingFoulRestart = null;
    if (ruleControlSystem.isFeatureEnabled("freeKick")) {
      // Clear the old restart and player physics before setting up the free
      // kick, so the previous state cannot overwrite its collision settings.
      offsideSystem?.resetAll();
      throwInSystem?.resetAll();
      cornerSystem?.resetAll();
      goalKickSystem?.resetAll();
      freeKickSystem?.resetAll();
      penaltySystem?.resetAll();
      ballCurveSystem?.resetAll();
      freeKickSystem?.handleFoul(event);
    } else {
      ballCurveSystem?.handlePlayerTeamChange(event.victimId);
      slideSystem?.handlePlayerTeamChange(event.victimId);
    }
  }
  throwInSystem = options.enableThrowIns !== false
    ? createThrowInSystem({
        getRoom: () => this.room,
        runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        config: {
          ...options.throwInConfig,
          defenderBarrier: {
            ...options.throwInConfig?.defenderBarrier,
            redFlag: API.CollisionFlags?.red ?? 2,
            blueFlag: API.CollisionFlags?.blue ?? 4,
            c0Flag: API.CollisionFlags?.c0 ?? 268435456,
          },
        },
        restartPlayerInvMass: restartPlayerInvMassSystem,
        onThrowInAwarded: (event) => {
          goalAvatarSystem.clearTouches();
          if (refereeSystem?.handleAction('throw_in')) return;
          matchDataSystem?.telemetry.stoppage('throw_in');
          cornerSystem?.resetAll();
          goalKickSystem?.resetAll();
          offsideSystem?.resetAll();
          ballCurveSystem?.resetAll();
          foulSystem?.resetAll();
          substitutionSystem.handleStoppage();
          matchClockSystem?.handleStoppage(event.teamId, 'throw_in');
          options.onThrowInAwarded?.(event);
        },
        onGoalLineExit: (event) => {
          if (ruleControlSystem.isFeatureEnabled("goalKick")) {
            goalKickSystem?.awardGoalKick({
              side: event.side,
              vertical: event.vertical,
              reason: "throw_in_goal_line_exit",
              lastTouch: event.lastTouch,
            });
          }
          options.onThrowInGoalLineExit?.(event);
        },
        onThrowInTaken: (event) => {
          offsideSystem?.handleRestartTaken(event.throwerId, 'throw_in');
          // Both goal-line rules were suspended during the throw. Seed them
          // with the actual thrower's touch, not an unknown/stale opponent.
          const touch = { playerId: event.throwerId, kind: 'throw_in', lastTouch: event.lastTouch,
            spot: { x: event.entryX, y: throwInSystem.settings.field[event.side] } };
          cornerSystem?.handleExternalRestartTaken(touch);
          goalKickSystem?.handleExternalRestartTaken(touch);
          matchDataSystem?.handleThrowInTaken(event);
          goalAvatarSystem.handleRestartTaken(event.throwerId);
          options.onThrowInTaken?.(event);
        },
      })
    : null;
  cornerSystem = options.enableCorners !== false
    ? createCornerSystem({
        getRoom: () => this.room,
        runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        OperationType: API.OperationType,
        restartPlayerInvMass: restartPlayerInvMassSystem,
        config: {
          ...options.cornerConfig,
          exclusionArea: {
            ...options.cornerConfig?.exclusionArea,
            redFlag: API.CollisionFlags?.red ?? 2,
            blueFlag: API.CollisionFlags?.blue ?? 4,
            defenderFlag: API.CollisionFlags?.free19 ?? 67108864,
          },
        },
        onCornerAwarded: (event) => {
          goalAvatarSystem.clearTouches();
          if (refereeSystem?.handleAction('corner')) return;
          matchDataSystem?.telemetry.stoppage('corner');
          throwInSystem?.resetAll();
          goalKickSystem?.resetAll();
          offsideSystem?.resetAll();
          ballCurveSystem?.resetAll();
          foulSystem?.resetAll();
          substitutionSystem.handleStoppage();
          matchClockSystem?.handleStoppage(event.teamId, 'corner');
          options.onCornerAwarded?.(event);
        },
        onCornerTaken: (event) => {
          offsideSystem?.handleRestartTaken(event.takerId, 'corner');
          // Kale vurusu sistemi korner aktifken bilerek bekletilir. Korner
          // bittigi anda kullanan oyuncuyu ve korner noktasini aktarmazsak,
          // dogrudan son cizgiden auta giden topun son dokunusu kaybolur.
          goalKickSystem?.handleExternalRestartTaken({
            playerId: event.takerId,
            kind: "corner",
            spot: event.spot,
          });
          matchDataSystem?.handleCornerTaken(event);
          goalAvatarSystem.handleRestartTaken(event.takerId);
          options.onCornerTaken?.(event);
        },
        onCornerExpired: event => {
          if (ruleControlSystem.isFeatureEnabled('goalKick')) {
            goalKickSystem?.awardGoalKick({ side: event.side, vertical: event.vertical,
              reason: event.reason });
          }
          options.onCornerExpired?.(event);
        },
      })
    : null;
  goalKickSystem = options.enableGoalKicks !== false
    ? createGoalKickSystem({
        getRoom: () => this.room,
        runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        OperationType: API.OperationType,
        restartPlayerInvMass: restartPlayerInvMassSystem,
        config: {
          ...options.goalKickConfig,
          defenderBarrier: {
            ...options.goalKickConfig?.defenderBarrier,
            redFlag: API.CollisionFlags?.red ?? 2,
            blueFlag: API.CollisionFlags?.blue ?? 4,
            redGoalDefenderFlag: API.CollisionFlags?.c2 ?? 1073741824,
            blueGoalDefenderFlag: API.CollisionFlags?.c3 ?? -2147483648,
          },
        },
        onGoalKickAwarded: (event) => {
          goalAvatarSystem.clearTouches();
          if (refereeSystem?.handleAction('goal_kick')) return;
          matchDataSystem?.telemetry.stoppage('goal_kick');
          throwInSystem?.resetAll();
          cornerSystem?.resetAll();
          offsideSystem?.resetAll();
          ballCurveSystem?.resetAll();
          foulSystem?.resetAll();
          substitutionSystem.handleStoppage();
          matchClockSystem?.handleStoppage(event.teamId, 'goal_kick');
          options.onGoalKickAwarded?.(event);
        },
        onGoalKickTaken: (event) => {
          offsideSystem?.handleGoalKickTaken(event.takerId);
          matchDataSystem?.handleGoalKickTaken(event);
          goalAvatarSystem.handleRestartTaken(event.takerId);
          options.onGoalKickTaken?.(event);
        },
        onGoalKickExpired: event => {
          // This is ordinary play, with no goal-kick offside exemption or attempt.
          offsideSystem?.resetAll();
          ballCurveSystem?.resetAll();
          options.onGoalKickExpired?.(event);
        },
      })
    : null;
  // Keep the main pitch's range reference before little-match placement and
  // barrier geometry is installed. Equal charge must produce equal launch
  // power in both phases; the ball still starts at its real restart spot.
  const goalKickPowerGeometry = {
    field: goalKickSystem?.settings.field ?? require('../../config/rules/goal-kick.config').field,
    spots: goalKickSystem?.settings.spots ?? require('../../config/rules/goal-kick.config').spots,
  };
  freeKickSystem = options.enableFreeKicks !== false
    ? createFreeKickSystem({
        runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
        onPrepareDefendingPlayer: id => {
          foulSystem?.handlePlayerLeave(id);
          ballCurveSystem?.handlePlayerLeave(id);
        },
        getPlayerRole: id => matchFlowSystem?.state.lineup?.assignments?.find(a => a.playerId === id)?.role
          ?? this.playerSessions?.get(id)?.primaryPosition ?? null,
        isPlayerBlocked: id => isPlayerSentOff(id) || substitutionSystem.isWaiting(id),
        isPlayerSliding: id => Boolean(slideSystem?.isPlayerLocked(id)),
        isPlayerStumbling: id => Boolean(foulSystem?.isPlayerLocked(id)),
        getRoom: () => this.room,
        getCurrentMapType: () => this.currentMapType,
        getSession: (playerId) => this.playerSessions?.get(playerId),
        OperationType: API.OperationType,
        restartPlayerInvMass: restartPlayerInvMassSystem,
        config: {
          ...options.freeKickConfig,
          exclusionArea: {
            ...options.freeKickConfig?.exclusionArea,
            redFlag: API.CollisionFlags?.red ?? 2,
            blueFlag: API.CollisionFlags?.blue ?? 4,
            blockedFlag: API.CollisionFlags?.free18 ?? 33554432,
          },
        },
        onFreeKickAwarded: (event) => {
          syncDiagnostics.record('free_kick_awarded', { restartId: event.restartId,
            foulId: event.foulId, teamId: event.teamId, spot: event.spot });
          goalAvatarSystem.clearTouches();
          refereeSystem?.handleAction('free_kick');
          matchDataSystem?.telemetry.stoppage('free_kick');
          substitutionSystem.handleStoppage();
          matchClockSystem?.handleStoppage(event.teamId, 'free_kick');
          options.onFreeKickAwarded?.(event);
        },
        onFreeKickTaken: (event) => {
          syncDiagnostics.record('free_kick_taken', { restartId: event.restartId, takerId: event.takerId });
          matchDataSystem?.handleFreeKickTaken(event);
          goalAvatarSystem.handleRestartTaken(event.takerId);
          options.onFreeKickTaken?.(event);
        },
        onFreeKickExpired: (event) => {
          syncDiagnostics.record('free_kick_expired', { restartId: event.restartId });
          options.onFreeKickExpired?.(event);
        },
        onPenaltyCandidate: event => {
          const enabled = ruleControlSystem.isFeatureEnabled('penalty') && penaltySystem?.settings.enabled;
          const room = this.room, game = room?.gameState, stadium = room?.stadium;
          let handled = enabled && penaltySystem.awardPenalty(event);
          if (enabled && !handled && game && room === this.room && game === room.gameState && stadium === room.stadium) {
            const distance = p => Math.hypot(p.disc.pos.x - event.spot.x, p.disc.pos.y - event.spot.y);
            const taker = room.players.filter(p => (p.team?.id ?? p.team) === event.teamId && p.disc?.pos
              && !isPlayerSentOff(p.id) && !substitutionSystem.isWaiting(p.id))
              .sort((a,b) => distance(a)-distance(b) || a.id-b.id)[0];
            handled = penaltySystem.awardPenalty({ ...event, victimId: taker?.id });
            if (!handled && game === this.room?.gameState && stadium === this.room.stadium) {
              penaltySystem.resetAll();
              freeKickSystem.resetAll();
              pauseForReview('penalty_setup_failed', { foulId: event.foulId },
                'Penaltı kurulamadı. Vurucuyu, kaleciyi ve haritayı kontrol edin.',
                'Penalty setup failed. Check taker, goalkeeper and stadium.');
            }
          }
          options.onPenaltyCandidate?.(event);
          return Boolean(enabled);
        },
      })
    : null;
  penaltySystem = options.enablePenalties !== false ? createPenaltySystem({
    isPlayerBlocked: id => isPlayerSentOff(id) || substitutionSystem.isWaiting(id),
    getSession: id => this.playerSessions?.get(id),
    getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    OperationType: API.OperationType,
    config: options.penaltyConfig,
    shotConfig: options.penaltyShotConfig,
    afterShotStep: afterCurveStep,
    runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
    onShotReleased: event => {
      offsideSystem?.handlePenaltyShotReleased(event);
      options.onPenaltyShotReleased?.(event);
    },
    onShotApplied: event => {
      penaltyCurveSystem.handleShotApplied(event);
      matchDataSystem?.handlePenaltyShotReleased(event);
    },
    scheduleTimeout: options.penaltyScheduleTimeout,
    cancelTimeout: options.penaltyCancelTimeout,
    onRetry: event => {
      penaltyCurveSystem.resetAll();
      ballCurveSystem?.resetAll();
      options.onPenaltyRetry?.(event);
    },
    getGoalkeeper: teamId => {
      const assigned = matchFlowSystem?.state.lineup?.assignments?.find(a => a.teamId === teamId && a.role === 'goalkeeper');
      return this.room?.getPlayer?.(assigned?.playerId)
        ?? this.room?.players?.find(p => (typeof p.team === 'object' ? p.team.id : p.team) === teamId
          && matchDataSystem?.store.get(p.id)?.isGoalkeeper);
    },
    getPlayerRole: playerId => matchFlowSystem?.state.lineup?.assignments
      ?.find(assignment => assignment.playerId === playerId)?.role
      ?? this.playerSessions?.get(playerId)?.primaryPosition
      ?? matchDataSystem?.store.get(playerId)?.roles?.primaryPosition
      ?? null,
    onAwarded: event => {
      goalAvatarSystem.clearTouches();
      penaltyCurveSystem.resetAll();
      refereeSystem?.handleAction('penalty');
      offsideSystem?.resetAll();
      ballCurveSystem?.resetAll();
      matchDataSystem?.telemetry.stoppage('penalty');
      substitutionSystem.handleStoppage();
      matchClockSystem?.handleStoppage(event.teamId, 'penalty');
      options.onPenaltyAwarded?.(event);
    },
    onTaken: event => {
      if (event.kind === 'contact') penaltyCurveSystem.startDribble(event.takerId);
      offsideSystem?.handlePenaltyTaken(event.takerId);
      matchDataSystem?.handleRestartTaken(event.takerId, 'penalty');
      goalAvatarSystem.handleRestartTaken(event.takerId);
      goalKickSystem?.handleExternalRestartTaken({ playerId: event.takerId, kind: 'penalty', spot: event.spot });
      matchDataSystem?.store.increment(event.takerId, 'penaltiesTaken');
      options.onPenaltyTaken?.(event);
    },
    onUnavailable: options.onPenaltyUnavailable,
    onCancelled: options.onPenaltyCancelled,
    onExpired: event => {
      goalKickSystem?.awardGoalKick({ side: event.side, vertical: 'top', reason: event.reason });
    },
  }) : null;
  const redCardBans = createRedCardBanSystem({
    getSession: id => this.playerSessions?.get(id),
    getConnection: id => this.room?.getPlayer?.(id)?.conn ?? this.playerSessions?.get(id)?.conn,
    getTimedBans: () => timedBans,
    scheduleTimeout: options.refereeScheduleTimeout,
    cancelTimeout: options.refereeCancelTimeout,
  });
  const positionViolationBans = createDisciplineBanSystem({
    getSession: id => this.playerSessions?.get(id),
    getConnection: id => this.room?.getPlayer?.(id)?.conn ?? this.playerSessions?.get(id)?.conn,
    getTimedBans: () => timedBans,
    scheduleTimeout: options.refereeScheduleTimeout,
    cancelTimeout: options.refereeCancelTimeout,
    banMinutes: 60,
    reasonKey: 'positionViolation.banReason',
    operationPrefix: 'position-violation',
  });
  refereeSystem = createRefereeSystem({
    runAfterGameTick: API.Utils?.runAfterGameTick ?? queueMicrotask,
    getFormationSlots: (teamId, formationId) => formationPositionSystem?.config
      .formations[formationId]?.teams[teamId] ?? [],
    getPlayerName: (id, fallback) => getPlayerDisplayName({ id, name: fallback }, this.playerSessions?.get(id)),
    getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    getIdentity: getDisciplineIdentity,
    getMatchId: () => matchDataSystem?.store.getState()?.matchId,
    getSpinTicks: () => ballCurveSystem?.getSpinTicks(),
    isOffside: id => offsideSystem?.isCandidate(id),
    isPlayerExcluded: id => substitutionSystem.isWaiting(id) || isPlayerSentOff(id),
    avatars,
    scheduleTimeout: options.refereeScheduleTimeout,
    cancelTimeout: options.refereeCancelTimeout,
    getAssignments: () => (matchFlowSystem?.state.lineup?.assignments ?? [])
      .filter(a => !substitutionSystem.isWaiting(a.playerId) && !isPlayerSentOff(a.playerId)),
    config: options.refereeConfig,
    isRestartActive,
    onRestart: restartFoul,
    onSendOff: (id, foul, seconds) => {
      slideSystem?.handlePlayerLeave(id);
      ballCurveSystem?.handlePlayerLeave(id);
      let started;
      if (this.currentMapType === 'little_match') {
        started = littleMatchSuspensions.start(id);
        // Temporary exclusions finish with a clean ledger and must never
        // activate the normal match's reconnect kick.
        if (started) refereeSystem.clearPlayerDiscipline(id);
      } else {
        started = sentOffPlayers.start(id, foul.offenderTeamId, seconds, { display: !matchEnding });
      }
      if (started) penaltySystem?.handlePlayerUnavailable(id);
      return started;
    },
    onDecision: event => {
      syncDiagnostics.record('referee_decision', { decision: event.type,
        reason: event.reason ?? null, foulId: event.foul?.id ?? null,
        playerId: event.playerId ?? null });
      if (['advantage_started', 'advantage_attack_started'].includes(event.type)) {
        foulSystem?.releaseVictim(event.foul.victimId);
      }
      matchDataSystem?.telemetry.event('referee_decision', {
        decisionType: event.type, reason: event.reason ?? null,
        sanction: event.sanction ?? null, playerId: event.playerId ?? null,
        offenderId: event.foul?.offenderId ?? null, victimId: event.foul?.victimId ?? null,
        secondYellow: event.secondYellow ?? false,
      });
      if (event.type === 'position_expelled') {
        positionViolationBans.award(event.playerId, 0);
      }
      if (event.type === 'card_awarded' && event.sanction === 'red' && this.currentMapType !== 'little_match') {
        redCardBans.award(event.playerId, matchEnding ? 0 : refereeSystem.settings.cardSeconds);
      }
      if (event.type === 'card_awarded' && ['yellow', 'red'].includes(event.sanction)) {
        if (event.secondYellow) matchDataSystem?.store.recordCard(event.playerId, 'yellow');
        matchDataSystem?.store.recordCard(event.playerId, event.sanction);
      }
      options.onRefereeDecision?.(event);
    },
    onPositionSample: event => {
      matchDataSystem?.store.setPositioning(event.playerId, event);
      options.onPositionSample?.(event);
    },
  });
  ruleControlSystem.registerFeature('referee', {
    available: true,
    onDisable: () => refereeSystem.resetAll(),
  });
  formationPositionSystem = options.enableFormationPositions !== false
    ? createFormationPositionSystem({
        getRoom: () => this.room,
        runAfterGameTick: API.Utils?.runAfterGameTick ?? queueMicrotask,
        getCurrentMapType: () => this.currentMapType,
        isCaptain: (playerId, teamId) => (
          this.matchFlowSystem?.state.captains?.[teamId] === playerId
        ),
        onComplete: (lineup) => matchFlowSystem?.handleFormationComplete(lineup),
        onPositionSelected: options.onFormationPositionSelected,
        onPositionReleased: () => matchFlowSystem?.handleFormationSelectionChanged(),
        getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
        scheduleTimeout: options.formationScheduleTimeout,
        getPlayerName: player => getPlayerDisplayName(player, this.playerSessions?.get(player.id)),
        cancelTimeout: options.formationCancelTimeout,
        config: {
          ...(API.CollisionFlags?.c1 === undefined
            ? {}
            : { c1Flag: API.CollisionFlags.c1 }),
          ...options.formationPositionConfig,
        },
      })
    : null;

  ruleControlSystem.registerFeature("offside", {
    available: Boolean(offsideSystem),
    onDisable: () => offsideSystem?.resetAll(),
  });
  ruleControlSystem.registerFeature("foul", {
    available: Boolean(foulSystem),
    onDisable: () => foulSystem?.resetAll(),
  });
  ruleControlSystem.registerFeature("slide", {
    available: options.enableSlide !== false,
    onDisable: () => {
      slideSystem?.resetAll();
      // Bekleyen faul adayları kayma kapandıktan sonra sonuçlanmamalı.
      foulSystem?.resetAll();
    },
  });
  ruleControlSystem.registerFeature("ballCurve", {
    available: Boolean(ballCurveSystem),
    onDisable: () => {
      penaltyCurveSystem.resetAll();
      ballCurveSystem?.resetAll();
    },
  });
  ruleControlSystem.registerFeature("throwIn", {
    available: Boolean(throwInSystem),
    onDisable: () => throwInSystem?.resetAll({ returnBallToField: true }),
  });
  ruleControlSystem.registerFeature("corner", {
    available: Boolean(cornerSystem),
    onDisable: () => cornerSystem?.resetAll({ returnBallToField: true }),
  });
  ruleControlSystem.registerFeature("goalKick", {
    available: Boolean(goalKickSystem),
    onDisable: () => goalKickSystem?.resetAll({ returnBallToField: true }),
  });
  ruleControlSystem.registerFeature("freeKick", {
    available: Boolean(freeKickSystem),
    onDisable: () => freeKickSystem?.resetAll({ returnBallToField: true }),
  });
  ruleControlSystem.registerFeature('penalty', {
    available: Boolean(penaltySystem), onDisable: () => penaltySystem?.resetAll(),
  });
  const callbackHandlers = { ...handlers };
  for (const name of ['gameStart', 'gameStop', 'gameEnd', 'stadiumChange']) {
    callbackHandlers[name] = withSystemHandler(callbackHandlers, name, () => substitutionSystem.resetAll());
  }
  callbackHandlers.gamePauseChange = withSystemHandler(callbackHandlers, 'gamePauseChange',
    value => substitutionSystem.handleGamePauseChange(value));
  for (const [name, handler] of [
    ['operationReceived', (...args) => penaltySystem?.handleOperationReceived(...args)],
    ['gamePauseChange', value => penaltySystem?.handleGamePauseChange(value)],
    ['playerLeave', p => penaltySystem?.handlePlayerLeave(p)],
    ['playerTeamChange', id => penaltySystem?.handlePlayerTeamChange(id)],
    ...['gameStart', 'gameStop', 'gameEnd', 'positionsReset', 'teamGoal', 'stadiumChange']
      .map(name => [name, () => penaltySystem?.resetAll()]),
  ]) callbackHandlers[name] = withSystemHandler(callbackHandlers, name, handler);
  callbackHandlers.gamePauseChange = withSystemHandler(callbackHandlers, 'gamePauseChange',
    value => refereeSystem.handleGamePauseChange(value));

  for (const eventName of [
    "gameStart",
    "gameStop",
    "gameEnd",
    "stadiumChange",
  ]) {
    callbackHandlers[eventName] = withSystemHandler(
      callbackHandlers,
      eventName,
      () => refereeSystem.resetAll(),
    );
  }

  // Ofsayt en son karar verir. Böylece aynı top temasını önce mevcut fizik ve
  // istatistik sistemleri işler; ofsayt verilirse onların kalan hareketi temizlenir.
  if (offsideSystem) {
    for (const [eventName, handler] of [
      ["operationReceived", (...args) => (
        ruleControlSystem.isFeatureEnabled("offside")
          ? offsideSystem.handleOperationReceived(...args) : true
      )],
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("offside")
          && (offsideSystem.state.active || !isRestartActive())) {
          offsideSystem.handleGameTick();
        }
      }],
      ["playerBallKick", (playerId) => {
        if (ruleControlSystem.isFeatureEnabled("offside")
          && (offsideSystem.state.active || !isRestartActive())) {
          offsideSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["collisionDiscVsDisc", (...args) => {
        if (!ruleControlSystem.isFeatureEnabled("offside") || (!offsideSystem.state.active && isRestartActive())) return;
        const pass = offsideSystem.state.pendingPass;
        if (!pass || !foulSystem?.hasPendingContact(args[1], args[3])) {
          return offsideSystem.handleCollisionDiscVsDisc(...args);
        }
        // Let the swept contact settle first. A whistle clears this pass.
        afterCurveStep(() => {
          if (!isRestartActive() && offsideSystem.state.pendingPass === pass
            && ruleControlSystem.isFeatureEnabled("offside")) offsideSystem.handleCollisionDiscVsDisc(...args);
        });
      }],
      ["playerLeave", (player) => offsideSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (...args) => offsideSystem.handlePlayerTeamChange(...args)],
      ["gamePauseChange", (...args) => offsideSystem.handleGamePauseChange(...args)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => offsideSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(
        callbackHandlers,
        eventName,
        handler,
      );
    }
  }

  if (ballCurveSystem) {
    callbackHandlers.gameTick = withSystemHandler(
      callbackHandlers,
      "gameTick",
      () => {
        if (this.currentMapType !== "warmup" && ruleControlSystem.isFeatureEnabled("ballCurve")
          && !throwInSystem?.isRestartActive() && !penaltySystem?.isRestartActive()
          && !penaltyKickInProgress) {
          ballCurveSystem.handleGameTick();
        }
      },
    );
    callbackHandlers.playerBallKick = withSystemHandler(
      callbackHandlers,
      "playerBallKick",
      (playerId) => {
        if (this.currentMapType !== "warmup" && ruleControlSystem.isFeatureEnabled("ballCurve")
          && !throwInSystem?.isRestartActive() && !penaltySystem?.isRestartActive()
          && !penaltyKickInProgress) {
          ballCurveSystem.handlePlayerBallKick(playerId, {
            isSetPiece: setPieceKickInProgress,
            goalKick: goalKickInProgress,
            freeKick: freeKickInProgress,
            corner: cornerKickInProgress,
          });
        }
      },
    );
    callbackHandlers.playerLeave = withSystemHandler(
      callbackHandlers,
      "playerLeave",
      (player) => {
        penaltyCurveSystem.handlePlayerLeave(player);
        ballCurveSystem.handlePlayerLeave(player);
      },
    );
    callbackHandlers.playerTeamChange = withSystemHandler(
      callbackHandlers,
      "playerTeamChange",
      (playerId) => {
        penaltyCurveSystem.handlePlayerLeave(playerId);
        ballCurveSystem.handlePlayerTeamChange(playerId);
      },
    );
    callbackHandlers.gamePauseChange = withSystemHandler(
      callbackHandlers,
      "gamePauseChange",
      (isPaused) => {
        penaltyCurveSystem.handleGamePauseChange(isPaused);
        ballCurveSystem.handleGamePauseChange(isPaused);
      },
    );
    callbackHandlers.collisionDiscVsDisc = withSystemHandler(
      callbackHandlers,
      "collisionDiscVsDisc",
      (...args) => (
        ruleControlSystem.isFeatureEnabled("ballCurve")
          && !throwInSystem?.isRestartActive()
          ? ballCurveSystem.handleCollisionDiscVsDisc(...args)
          : undefined
      ),
    );
    for (const eventName of ["collisionDiscVsSegment", "collisionDiscVsPlane"]) {
      callbackHandlers[eventName] = withSystemHandler(
        callbackHandlers,
        eventName,
        (discId, playerId) => {
          penaltyCurveSystem.handleCollisionDiscVsSurface(discId, playerId);
          if (ruleControlSystem.isFeatureEnabled("ballCurve")
            && !throwInSystem?.isRestartActive()) {
            ballCurveSystem.handleCollisionDiscVsSurface(discId, playerId);
          }
        },
      );
    }

    for (const eventName of [
      "gameStart",
      "gameStop",
      "gameEnd",
      "positionsReset",
      "teamGoal",
      "stadiumChange",
    ]) {
      callbackHandlers[eventName] = withSystemHandler(
        callbackHandlers,
        eventName,
        () => {
          penaltyCurveSystem.resetAll();
          ballCurveSystem.resetAll();
        },
      );
    }
  }

  if (options.enableSlide !== false) {
    slideSystem = createSlideSystem({
      getRoom: () => this.room,
      getPenaltyAreas: () => freeKickSystem?.settings.penaltyAreas,
      getSession: id => this.playerSessions?.get(id),
      getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
      isPlayerBlocked: id => substitutionSystem.isWaiting(id) || isPlayerSentOff(id)
        || freeKickSystem?.isRepositioning(id),
      avatars,
      config: options.slideConfig,
      OperationType: API.OperationType,
      now: options.slideNow,
      scheduleTimeout: options.slideScheduleTimeout,
      cancelTimeout: options.slideCancelTimeout,
      runAfterGameTick: API.Utils?.runAfterGameTick || ((callback) => callback()),
      onSlideStart: (playerId) => {
        // Celebration slides are cosmetic: no foul candidates or match stats.
        if (this.room?.gameState?.state === 2) return;
        if (ruleControlSystem.isFeatureEnabled("foul")) {
          foulSystem?.handleSlideStart(playerId);
        }
        ballCurveSystem?.handlePlayerTeamChange(playerId);
        matchDataSystem?.handleSlideStart(playerId);
      },
      onSlideBallContact: (event) => {
        if (this.room?.gameState?.state === 2) return;
        matchDataSystem?.telemetry.event('slide_ball_contact', {
          playerId: event.slidingPlayerId, source: event.source ?? null,
        });
        if (ruleControlSystem.isFeatureEnabled("foul")) {
          foulSystem?.handleSlideBallContact(event);
        }
        options.onSlideBallContact?.(event);
      },
      onSlidePlayerCollision: (event) => {
        if (this.room?.gameState?.state === 2 || isRestartActive()) return;
        matchDataSystem?.handleSlidePlayerCollision(event);
        if (ruleControlSystem.isFeatureEnabled("foul")) {
          foulSystem?.handleSlidePlayerCollision(event);
        }
        options.onSlidePlayerCollision?.(event);
      },
    });
    // Kayma önce ilerler; aynı tick'te bar artık kilitli oyuncuya şarj biriktirmez.
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (['match', 'little_match'].includes(this.currentMapType) && !matchFinished && ruleControlSystem.isFeatureEnabled("slide")) {
          slideSystem.handleGameTick({ allowNewSlides: slideAllowed() });
        }
      }],
      ["playerBallKick", (playerId) => {
        if ((slideAllowed() || slideSystem.isPlayerLocked(playerId)) && ruleControlSystem.isFeatureEnabled("slide")) {
          slideSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["collisionDiscVsDisc", (...args) => {
        if (['match', 'little_match'].includes(this.currentMapType) && !matchFinished && ruleControlSystem.isFeatureEnabled("slide")) {
          slideSystem.handleCollisionDiscVsDisc(...args);
        }
      }],
      ["operationReceived", (...args) => {
        if ((slideAllowed() || slideSystem.isPlayerLocked(args[1]?.byId)) && ruleControlSystem.isFeatureEnabled("slide")) {
          slideSystem.handleOperationReceived(...args);
        }
      }],
      ["playerLeave", (player) => slideSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => slideSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => slideSystem.handleGamePauseChange(value)],
      ...["gameStart", "gameStop", "gameEnd", "stadiumChange"]
        .map((name) => [name, () => slideSystem.resetAll({ clearCooldowns: true })]),
      ["positionsReset", () => slideSystem.resetAll({ clearTrails: false, clearCooldowns: true })],
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  if (foulSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("foul")) {
          foulSystem.handleGameTick();
        }
      }],
      ["operationReceived", (...args) => (
        ruleControlSystem.isFeatureEnabled("foul")
          ? foulSystem.handleOperationReceived(...args)
          : true
      )],
      ["playerLeave", (player) => foulSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => foulSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => foulSystem.handleGamePauseChange(value)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => foulSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  if (matchDataSystem) {
    for (const [eventName, handler] of [
      ["gameStart", () => matchDataSystem.handleGameStart()],
      ["gameStop", () => matchDataSystem.handleGameStop()],
      ["gameEnd", (winner) => matchDataSystem.handleGameEnd(winner)],
      ["gameTick", () => matchDataSystem.handleGameTick()],
      ["stadiumChange", () => matchDataSystem.handleStadiumChange()],
      ["positionsReset", () => matchDataSystem.handlePositionsReset()],
      ["teamGoal", (...args) => matchDataSystem.handleTeamGoal(...args)],
      ["playerJoin", (player) => matchDataSystem.handlePlayerJoin(player)],
      ["playerTeamChange", (...args) => matchDataSystem.handlePlayerTeamChange(...args)],
      ["playerBallKick", (playerId) => matchDataSystem.handlePlayerBallKick(playerId)],
      ["gamePauseChange", (value) => matchDataSystem.handleGamePauseChange(value)],
      ["collisionDiscVsDisc", (...args) => matchDataSystem.handleCollisionDiscVsDisc(...args)],
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  // Taç sistemi en son sarilir ve bu nedenle fizik olaylarini ilk gorur.
  // Boylece taç beklenirken ofsayt pas kaydi acilmaz; top disari ciktiginda
  // devam eden falso/kayma/faul durumlari da tek noktadan temizlenir.
  if (throwInSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("throwIn") && !penaltySystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          throwInSystem.handleGameTick();
        }
      }],
      ["playerBallKick", (playerId) => {
        if (ruleControlSystem.isFeatureEnabled("throwIn") && !penaltySystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          throwInSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["collisionDiscVsDisc", (...args) => (
        ruleControlSystem.isFeatureEnabled("throwIn") && !penaltySystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active
          ? throwInSystem.handleCollisionDiscVsDisc(...args)
          : undefined
      )],
      ["playerLeave", (player) => throwInSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => throwInSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => throwInSystem.handleGamePauseChange(value)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => throwInSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  // Korner disari-cikis denetimini tac sisteminden once yapar. Korner aktifken
  // diger top kurallari bekletilir; fizik yazilari collision callback'inden
  // degil game tick / input olaylarindan yapilir.
  if (cornerSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("corner") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          cornerSystem.handleGameTick();
        }
      }],
      ["operationReceived", (...args) => (
        ruleControlSystem.isFeatureEnabled("corner")
          ? cornerSystem.handleOperationReceived(...args)
          : true
      )],
      ["playerBallKick", (playerId) => {
        if (ruleControlSystem.isFeatureEnabled("corner") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          cornerSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["collisionDiscVsDisc", (...args) => (
        ruleControlSystem.isFeatureEnabled("corner") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active
          ? cornerSystem.handleCollisionDiscVsDisc(...args)
          : undefined
      )],
      ["playerLeave", (player) => cornerSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => cornerSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => cornerSystem.handleGamePauseChange(value)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => cornerSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  // Kale vurusu en dis sarmal olarak son-cizgi cikisini ilk degerlendirir.
  // Hucum takimi son dokunduysa kale vurusu acilir; aksi durumda korner sistemi
  // ayni cikisi bir sonraki handlerda ele alir.
  if (goalKickSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("goalKick") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          goalKickSystem.handleGameTick();
        }
      }],
      ["operationReceived", (...args) => (
        ruleControlSystem.isFeatureEnabled("goalKick")
          ? goalKickSystem.handleOperationReceived(...args)
          : true
      )],
      ["playerBallKick", (playerId) => {
        if (ruleControlSystem.isFeatureEnabled("goalKick") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          goalKickSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["collisionDiscVsDisc", (...args) => (
        ruleControlSystem.isFeatureEnabled("goalKick") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !freeKickSystem?.isRestartActive() && !offsideSystem?.state.active
          ? goalKickSystem.handleCollisionDiscVsDisc(...args)
          : undefined
      )],
      ["playerLeave", (player) => goalKickSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => goalKickSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => goalKickSystem.handleGamePauseChange(value)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => goalKickSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  // Serbest vurus, faul karariyla baslar. Aktifken diger duran top
  // sistemlerinin topu veya oyuncu katmanlarini degistirmesine izin verilmez.
  if (freeKickSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => {
        if (ruleControlSystem.isFeatureEnabled("freeKick") && !penaltySystem?.isRestartActive()
          && !throwInSystem?.isRestartActive()
          && !cornerSystem?.isRestartActive()
          && !goalKickSystem?.isRestartActive() && !offsideSystem?.state.active) {
          freeKickSystem.handleGameTick();
        }
      }],
      ["operationReceived", (...args) => (
        ruleControlSystem.isFeatureEnabled("freeKick")
          ? freeKickSystem.handleOperationReceived(...args)
          : true
      )],
      ["playerBallKick", (playerId) => {
        if (ruleControlSystem.isFeatureEnabled("freeKick")) {
          freeKickSystem.handlePlayerBallKick(playerId);
        }
      }],
      ["playerLeave", (player) => freeKickSystem.handlePlayerLeave(player)],
      ["playerTeamChange", (playerId) => freeKickSystem.handlePlayerTeamChange(playerId)],
      ["gamePauseChange", (value) => freeKickSystem.handleGamePauseChange(value)],
      ...[
        "gameStart",
        "gameStop",
        "gameEnd",
        "positionsReset",
        "teamGoal",
        "stadiumChange",
      ].map((name) => [name, () => freeKickSystem.resetAll()]),
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  if (formationPositionSystem) {
    for (const [eventName, handler] of [
      ["gameTick", () => formationPositionSystem.handleGameTick()],
      ["playerInputChange", (...args) => formationPositionSystem.handlePlayerInputChange(...args)],
      ["operationReceived", (type, operation) => (
        formationPositionSystem.handleOperationReceived(type, operation, API.OperationType)
      )],
      ["playerTeamChange", (...args) => formationPositionSystem.handlePlayerTeamChange(...args)],
      ["gameStop", () => formationPositionSystem.resetAll()],
      ["gameEnd", () => formationPositionSystem.resetAll()],
      ["stadiumChange", () => formationPositionSystem.resetAll()],
    ]) {
      callbackHandlers[eventName] = withSystemHandler(callbackHandlers, eventName, handler);
    }
  }

  Object.setPrototypeOf(this, RoomConfig.prototype);
  RoomConfig.call(this, {
    name: "ufeg-real-soccer",
    version: "0.1.0",
    author: "ufeg-bot",
    description: "Ufeg Real Soccer ana oda yapılandırması",
    allowFlags: AllowFlags.CreateRoom | AllowFlags.JoinRoom,
  });

  // `modifyPlayerDataBefore` is the earliest callback that always receives
  // the unmodified nickname together with conn/auth.  Keep that immutable
  // join identity: map/stadium transitions may cause the public Player object
  // observed by later callbacks to be incomplete for a short time.
  const joiningPlayers = new Map();
  const cacheJoiningPlayer = (playerId, name, flag, avatar, conn, auth) => {
    const identity = { name, flag, avatar, conn, auth, sourceAuth: auth, sourceConn: conn };
    joiningPlayers.set(playerId, identity);
    return identity;
  };
  this.modifyPlayerDataBefore = (playerId, name, flag, avatar, conn, auth) => {
    if (seasonBestEleven?.isInternal(playerId)) return [[name, flag, avatar]];
    if (!capacitySystem.reserve(playerId, auth)) return null;
    cacheJoiningPlayer(playerId, name, flag, avatar, conn, auth);
    const prefix = `[${playerId}] `;
    const shortenedName = Array.from(String(name ?? "Player"))
      .slice(0, Math.max(0, 25 - prefix.length))
      .join("");
    return [[`${prefix}${shortenedName}`, flag, avatar]];
  };
  const getAccessPlayer = player => {
    if (!player) return player;
    let joiningPlayer = joiningPlayers.get(player.id);
    if (joiningPlayer) {
      // node-haxball exposes Player fields (including `id`) through
      // non-enumerable accessors. Object spread would silently drop those
      // fields and create an authentication session under `undefined`.
      // Inherit from the live Player object and override only the immutable
      // identity captured before the visible nickname was prefixed.
      const accessPlayer = Object.create(player);
      Object.defineProperties(accessPlayer, {
        name: { value: joiningPlayer.name, enumerable: true },
        flag: { value: joiningPlayer.flag ?? player.flag, enumerable: true },
        avatar: { value: joiningPlayer.avatar ?? player.avatar, enumerable: true },
        conn: { value: joiningPlayer.conn ?? player.conn, enumerable: true },
        auth: { value: joiningPlayer.auth ?? player.auth, enumerable: true },
      });
      return accessPlayer;
    }

    // The room-generated ID prefix is presentation-only and must never be
    // included in account-name validation, even if the original-name cache
    // was missed by a join/chat callback race.
    const generatedPrefix = `[${player.id}] `;
    const visibleName = String(player.name ?? "");
    if (!visibleName.startsWith(generatedPrefix)) return player;
    const accessPlayer = Object.create(player);
    Object.defineProperty(accessPlayer, 'name', {
      value: visibleName.slice(generatedPrefix.length),
      enumerable: true,
    });
    return accessPlayer;
  };

  const messageTheme = require('../i18n/message-theme').theme;
  const formatThemedMessage = require('../i18n/message-format').format;
  const choosePremiumChatColor = () => Number.parseInt(messageTheme.labels.Premium.color.slice(1), 16);
  const sendFormattedPlayerChat = (playerId, message) => {
    const room = this.room;
    const player = room?.getPlayer?.(playerId);
    const session = this.playerSessions?.get(playerId);
    if (!player || !session?.login) return true;

    const stats = session.stats ?? {};
    const rank = getRankProgress(stats.rankPoints ?? stats.seasonPoints ?? 0).currentRank;
    const premium = isPremiumPlayer(player);
    const adminRole = getPlayerAdminRole(player);
    const chatStyle = adminRole ? 'admin-chat-bold' : 'normal';
    // Theme colors are fixed; administrative priority and per-recipient
    // language/font preferences still belong to the existing chat pipeline.
    const themeLabel = premium ? 'Premium' : t('tr', `rank.${rank.key}`);
    const themedChat = !adminRole ? formatThemedMessage('chat', {
      level: getLevelFromXP(session.xp), label: themeLabel,
      name: getPlayerDisplayName(player, session), message: String(message ?? ''),
    }) : null;
    const chatColor = adminRole ? Number.parseInt(messageTheme.adminChat.color.slice(1), 16) : themedChat?.color ?? (premium
      ? (session.premiumChatColor ??= choosePremiumChatColor()) : rank.color);
    const formatMessage = language => (adminRole && formatThemedMessage('adminChat', {
      level: getLevelFromXP(session.xp), label: t(language, `chat.role.${adminRole}`),
      name: getPlayerDisplayName(player, session), message: String(message ?? ''),
    })?.text) || (themedChat && formatThemedMessage('chat', {
      level: getLevelFromXP(session.xp), label: themeLabel,
      name: getPlayerDisplayName(player, session), message: String(message ?? ''), language,
    }).text) || t(language, 'chat.player', {
      level: getLevelFromXP(session.xp),
      market: require('../services/career/presentation').chatMarket(session),
      rank: adminRole ? t(language, `chat.role.${adminRole}`) : premium ? 'Premium' : t(language, `rank.${rank.key}`),
      name: getPlayerDisplayName(player, session),
      message: String(message ?? ''),
    });
    const now = (options.chatNow ?? Date.now)();
    if (session.lastChatAt != null && now - session.lastChatAt < 1000) {
      session.lastChatAt = now;
      const language = normalizeLanguage(session.language);
      room.sendAnnouncement?.(t(language, 'chat.slowMode', { message: formatMessage(language) }),
        playerId, adminRole || premium ? chatColor : 0x666666, chatStyle, 0);
      return false;
    }
    session.lastChatAt = now;
    const recipients = room.getPlayerList?.() ?? room.players ?? [];
    for (const recipient of recipients) {
      const language = normalizeLanguage(this.playerSessions?.get(recipient.id)?.language);
      room.sendAnnouncement?.(
        formatMessage(language),
        recipient.id,
        chatColor,
        chatStyle,
        0,
      );
    }
    relayPlayerChat({ player, session, message: String(message ?? '') });
    return false;
  };

  const callbacks = createRoomCallbacks(callbackHandlers, this);
  const playerAccessEnabled = options.enablePlayerAccess !== false;
  let banRepository = options.accountRepository;
  const banReportWriter = options.enableBanReports !== false ? createBanReportWriter({
    directory: options.banReportDirectory,
    onPrepared: details => {
      discordRelay.enqueueBan(details);
      return options.onBanReportPrepared?.(details);
    },
    onError: options.onBanReportError,
  }) : null;
  this.banReportWriter = banReportWriter;
  const timedBans = playerAccessEnabled && options.enableTimedBans !== false
    ? createTimedBanSystem({
        getRoom: () => this.room,
        getSession: (id) => this.playerSessions?.get(id),
        reportScope: options.banReportScope ?? 'v11 Football #1',
        getVerifiedDiscordAccount: options.getVerifiedDiscordAccount,
        onBanApplied: report => banReportWriter?.enqueue(report),
        journal: options.banJournal ?? (options.accountRepository && !options.persistentAccountStorage ? undefined : createBanJournal(options.banJournalDirectory)),
        getRepository: () => {
          banRepository ??= require("../services/database").getConfiguredAccountRepository({ sharedAccountService: options.sharedAccountService });
          return banRepository;
        },
      })
    : null;
  this.timedBanSystem = timedBans;
  const adminBans = createAdminBanSystem({ getRoom: () => this.room,
    getSession: id => this.playerSessions?.get(id), getTimedBans: () => timedBans,
    getAccessPlayer, OperationType: API.OperationType });
  let warmupTeamSystem = null;
  const playerAccess = playerAccessEnabled
    ? createPlayerAccessSystem({
        getRoom: () => this.room,
        getPlayerForAccess: getAccessPlayer,
        getAfkReconnectBlockUntil: auth => commandSystem?.afkSystem.getReconnectBlockUntil(auth) ?? 0,
        OperationType: API.OperationType,
        accountRepository: options.accountRepository,
        sharedAccountService: options.sharedAccountService,
        beforeAuthenticate: options.sharedPremium ? async (player, session, account) => {
          const room = this.room, nativePlayer = room?.getPlayer?.(player.id), uid = account.uid;
          const expiry = await options.sharedPremium.get(session.auth, uid);
          if (this.room !== room || playerAccess.sessions.get(player.id) !== session
            || !nativePlayer || room?.getPlayer?.(player.id) !== nativePlayer || account.uid !== uid) return false;
          if (!Number.isSafeInteger(expiry)) throw Object.assign(new Error('invalid_premium_response'), { code: 'invalid_premium_response' });
          account.premiumUntil = expiry;
          account.vip = expiry > Date.now() ? 1 : 0;
          return capacitySystem.admit(nativePlayer, nativePlayer.auth, account.vip === 1);
        } : undefined,
        onSessionAuthenticated: (player, session) => {
          if (options.sharedPremium) {
            const nativePlayer = this.room?.getPlayer?.(player.id);
            if (nativePlayer) setPremiumAuth(nativePlayer.auth, session.uid, session.premiumUntil);
          }
          if (isPremiumPlayer(this.room?.getPlayer?.(player.id)) && session.premiumChatColor == null) {
            session.premiumChatColor = choosePremiumChatColor();
          }
        },
        createLoginGate: options.createLoginGate,
        now: options.playerAccessNow,
        getActiveBan: (identity) => timedBans?.getActiveBan(identity) ?? null,
        scheduleTimeout: options.playerAccessScheduleTimeout,
        cancelTimeout: options.playerAccessCancelTimeout,
        onSessionReplaced: ({ oldPlayer, newPlayer, oldSession, newSession }) => {
          if (!oldPlayer || !newPlayer) return;
          const oldId = oldPlayer.id, newId = newPlayer.id;
          transferringPlayers.add(oldId);
          transferringPlayers.add(newId);
          try {
            // Cancel an in-progress slide safely, but never reset its cooldown.
            slideSystem?.replacePlayer(oldId, newId);
            const oldDisc = oldPlayer.disc ?? this.room?.getPlayerDisc?.(oldId);
            const physics = oldDisc?.pos ? {
              x: oldDisc.pos.x, y: oldDisc.pos.y,
              xspeed: oldDisc.speed?.x ?? 0, yspeed: oldDisc.speed?.y ?? 0,
              xgravity: oldDisc.gravity?.x ?? 0, ygravity: oldDisc.gravity?.y ?? 0,
              invMass: oldDisc.invMass, cGroup: oldDisc.cGroup, cMask: oldDisc.cMask,
              damping: oldDisc.damping, radius: oldDisc.radius, bCoeff: oldDisc.bCoef,
            } : null;
            const assignment = matchFlowSystem?.state.lineup?.assignments?.find(a => a.playerId === oldId)
              ?? formationPositionSystem?.state.assignments.get(oldId);
            newSession.primaryPosition = assignment?.role ?? oldSession.primaryPosition;
            for (const key of ['joinedAt', 'lastCommandAt', 'lastChatAt', 'mutedUntil']) newSession[key] = oldSession[key];
            if (oldSession.uid === newSession.uid && oldSession.statsRevision >= newSession.statsRevision) {
              for (const key of ['stats', 'statsRevision', 'xp']) newSession[key] = oldSession[key];
            }
            matchFlowSystem?.replacePlayer(oldId, newId);
            const teamId = typeof oldPlayer.team === 'object' ? oldPlayer.team.id : oldPlayer.team;
            this.room?.setPlayerTeam?.(newId, teamId);
            if (physics) this.room?.setPlayerDiscProperties?.(newId,
              Object.fromEntries(Object.entries(physics).filter(([, value]) => value !== undefined)));
            for (const system of [formationPositionSystem, shootoutSystem, substitutionSystem,
              restartPlayerInvMassSystem, throwInSystem, cornerSystem, goalKickSystem,
              freeKickSystem, penaltySystem, offsideSystem, refereeSystem, foulSystem, matchDataSystem]) {
              system?.replacePlayer?.(oldId, newId);
            }
            const currentAssignment = matchFlowSystem?.state.lineup?.assignments?.find(a => a.playerId === newId)
              ?? formationPositionSystem?.state.assignments.get(newId);
            avatars.replacePlayer(oldId, newId, currentAssignment?.slotKey);
            ballCurveSystem?.replacePlayer(oldId, newId);
            penaltyCurveSystem.replacePlayer(oldId, newId);
            commandSystem?.banVotes.replacePlayer(oldId, newId);
            inactivitySystem.replacePlayer(oldId, newId);
            matchResultReportSystem.replacePlayer(oldId, newId);
            if (this.currentMapType === 'match' && !shootoutSystem?.isActive()
              && !closedGameplay() && [1, 2].includes(teamId) && !substitutionSystem.isWaiting(newId)) {
              // Keep the roster slot, but a reconnect during live play must
              // enter through the bench. An existing stoppage is already safe.
              substitutionSystem.handleSelected({ playerId: newId, teamId,
                immediate: isRestartActive() || this.room?.gameState?.state !== 1 });
              substitutionSystem.syncPlayers();
            }
            newSession.transferredFrom = oldId;
            replacedPlayers.add(oldId);
          } finally {
            transferringPlayers.delete(oldId);
            transferringPlayers.delete(newId);
          }
        },
        onAuthenticated: (player) => {
          const session = this.playerSessions?.get(player.id);
          const latest = latestCareerByUid.get(session);
          if (latest && latest.statsRevision > (session.statsRevision || 0)) {
            session.stats = latest.stats;
            session.statsRevision = latest.statsRevision;
            session.xp = latest.xp ?? session.xp;
            if ((latest.career?.revision ?? -1) >= (session.career?.revision ?? 0)) session.career = latest.career;
          }
          latestCareerByUid.prune();
          refereeSystem.handlePlayerJoin(player);
          if (session?.transferredFrom != null) {
            delete session.transferredFrom;
            return true;
          }
          const result = matchFlowSystem
            ? matchFlowSystem.handleAuthenticated(player)
            : warmupTeamSystem?.assignPlayer(player);
          matchDataSystem?.handleAuthenticated(player);
          return result;
        },
        registrationTimeoutMs: options.registrationTimeoutMs,
        config: options.playerAccessConfig,
      })
    : null;
  warmupTeamSystem = playerAccess
    ? createWarmupTeamSystem({
        getRoom: () => this.room,
        getCurrentMapType: () => this.currentMapType,
        sessions: playerAccess.sessions,
      })
    : null;
  if (playerAccess && options.enableMatchFlow !== false) {
    const stadiumCache = new Map();
    const stadiumLoaders = {
      warmup: () => loadWarmupStadium(API.Utils, options.warmupMapPath),
      little_match: () => loadLittleMatchStadium(API.Utils, options.littleMatchMapPath),
      formation: () => loadFormationStadium(API.Utils, options.formationMapPath),
      match: () => loadMatchStadium(API.Utils, options.matchMapPath),
      penalty_red: () => loadPenaltyStadium(API.Utils, 'red'),
      penalty_blue: () => loadPenaltyStadium(API.Utils, 'blue'),
    };
    const loadFlowStadium = (mapType) => {
      if (options.stadiums?.[mapType]) return options.stadiums[mapType];
      if (!stadiumCache.has(mapType)) {
        const loader = stadiumLoaders[mapType];
        if (!loader) throw new Error(`Bilinmeyen harita turu: ${mapType}`);
        stadiumCache.set(mapType, loader());
      }
      return stadiumCache.get(mapType);
    };

    matchFlowSystem = createMatchFlowSystem({
      streakRecordStore: options.streakRecordStore ?? ((!options.accountRepository || options.persistentAccountStorage || options.streakRecordDirectory)
        ? createStreakRecordStore(options.streakRecordDirectory) : null),
      getRoom: () => this.room,
      sessions: playerAccess.sessions,
      OperationType: API.OperationType,
      config: { ...options.matchFlowConfig,
        // A result must remain readable even when other map swaps are instant.
        postMatchDelayMs: Math.max(5000, Number(options.matchFlowConfig?.postMatchDelayMs) || 0) },
      random: options.matchFlowRandom,
      scheduleTimeout: options.matchFlowScheduleTimeout,
      cancelTimeout: options.matchFlowCancelTimeout,
      runAfterGameTick: API.Utils?.runAfterGameTick ?? queueMicrotask,
      now: options.matchFlowNow,
      loadStadium: loadFlowStadium,
      onPhaseChange: (mapType) => {
        this.currentMapType = mapType;
        seasonBestEleven?.phaseChanged(mapType);
        littleMatchSuspensions.handlePhaseChange(mapType);
        if (mapType !== 'shootout' && shootoutSystem?.isActive()) shootoutSystem.cancel('phase_changed');
        if (mapType !== 'match' && mapType !== 'shootout') publishMatchReport();
      },
      getFormationSlots: (teamId, formationId) => formationPositionSystem?.config
        .formations[formationId]?.teams[teamId] ?? [],
      onMatchForfeit: winner => finishMatch(winner, 'forfeit'),
      isPlayerExcluded: id => isPlayerSentOff(id),
      isTeamChangeLocked: id => Boolean(
        (freeKickSystem?.state.restart?.exclusiveToVictim && freeKickSystem.state.restart.victimId === id)
        || penaltySystem?.state.restart?.takerId === id || penaltySystem?.isShotActiveFor(id)
      ),
      onDraftComplete: formationPositionSystem
        ? ({ assignments, preserveSelections }) => (
            preserveSelections
              ? formationPositionSystem.syncExpectedTeams(assignments)
              : formationPositionSystem.startSelection(assignments)
          )
        : null,
      onDraftRosterChanged: formationPositionSystem
        ? ({ assignments }) => formationPositionSystem.state.active
          ? formationPositionSystem.syncExpectedTeams(assignments)
          : formationPositionSystem.startSelection(assignments, { timed: true })
        : undefined,
      onPostMatchFormation: formationPositionSystem
        ? ({ assignments, preservedAssignments }) => formationPositionSystem.startSelection(
            assignments,
            { timed: true, initialAssignments: preservedAssignments },
          )
        : undefined,
      onPositioningCancelled: () => formationPositionSystem?.resetAll(),
      onMatchPlayerSelected: event => {
        substitutionSystem.handleSelected(event);
        if (event.assignment) {
          const session = this.playerSessions?.get(event.playerId);
          if (session) session.primaryPosition = event.assignment.role;
          matchDataSystem?.store.setRole(event.playerId, {
            primaryPosition: event.assignment.role, positionSlot: getPositionLabel(event.assignment),
            isGoalkeeper: event.assignment.role === 'goalkeeper',
          });
        }
      },
      isPremiumAuth: isPremiumConnectionAuth,
      isPositionChangeAllowed: id => !closedGameplay() && !isRestartActive()
        && !substitutionSystem.isWaiting(id) && !foulSystem?.isPlayerLocked(id),
      onMatchPositionChanged: event => {
        matchDataSystem?.store.setRole(event.playerId, {
          primaryPosition: event.assignment.role,
          positionSlot: getPositionLabel(event.assignment),
          isGoalkeeper: event.assignment.role === 'goalkeeper',
        });
        refereeSystem.handlePositionChanged(event.playerId);
        avatars.syncJerseys(matchFlowSystem.state.lineup?.assignments ?? []);
        options.onMatchPositionChanged?.(event);
      },
      onMatchRosterChanged: () => {
        const rosterRoom = this.room, rosterGame = this.room?.gameState;
        const rosterStadium = this.room?.stadium;
        const syncRosterPhysics = () => {
          if (this.room !== rosterRoom || this.room?.gameState !== rosterGame
            || this.room?.stadium !== rosterStadium || closedGameplay()) return;
          substitutionSystem.syncPlayers();
        };
        (API.Utils?.runAfterGameTick ?? queueMicrotask)(syncRosterPhysics);
      },
    });
    shootoutSystem = options.enableShootout !== false
      ? createShootoutSystem({
          getRoom: () => this.room,
          loadStadium: loadFlowStadium,
          getSession: playerId => this.playerSessions?.get(playerId),
          config: { mapTransitionMs: options.matchFlowConfig?.mapTransitionMs ?? 1000,
            ...options.shootoutConfig },
          runupConfig: options.shootoutRunupConfig,
          shotConfig: options.penaltyShotConfig,
          afterShotStep: afterCurveStep,
          runAfterGameTick: API.Utils?.runAfterGameTick || (callback => callback()),
          scheduleTimeout: options.shootoutScheduleTimeout,
          cancelTimeout: options.shootoutCancelTimeout,
          onStart: details => {
            regulationScore = { ...(matchDataSystem?.store.getState()?.score
              ?? { red: this.room?.gameState?.redScore ?? 0, blue: this.room?.gameState?.blueScore ?? 0 }) };
            if (!matchFlowSystem.beginShootout()) {
              throw new Error('Penalti serisi yalnızca biten ana maçtan başlatılabilir.');
            }
            announceMatchScore({ room: this.room, score: regulationScore,
              getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en' });
            for (const player of this.room?.players ?? []) this.room.sendAnnouncement?.(
              t(this.playerSessions?.get(player.id)?.language ?? 'en', 'shootout.started'),
              player.id, 0xffffff, 'shootout-bold', 1);
            matchDataSystem?.beginShootout(details);
            options.onShootoutStarted?.(details);
          },
          onAttempt: event => {
            penaltyCurveSystem.resetAll();
            if (!shootoutSystem.settings.mapManaged) penaltyCountdownBar?.start({ manual: true });
            options.onShootoutAttempt?.(event);
          },
          onKick: event => options.onShootoutKick?.(event),
          onContact: event => penaltyCurveSystem.startDribble(event.playerId),
          onShotApplied: event => penaltyCurveSystem.handleShotApplied(event),
          onResult: result => {
            penaltyCurveSystem.resetAll();
            matchDataSystem?.recordShootoutAttempt(result);
            options.onShootoutResult?.(result);
          },
          onProgress: value => penaltyCountdownBar?.setProgress(value),
          onFinished: result => {
            penaltyCountdownBar?.stop();
            if (result.reason === 'forfeit') announceForfeit(result.winningTeamId);
            matchDataSystem?.finishShootout(result);
            concludeMatch(result.winningTeamId, result.score);
            matchFlowSystem.completeShootout(result.winningTeamId);
            captureMatchStreak();
            options.onShootoutFinished?.(result);
          },
          onCancelled: event => {
            penaltyCurveSystem.resetAll();
            penaltyCountdownBar?.stop();
            matchFlowSystem.cancelShootout();
            matchDataSystem?.cancelShootout(event.reason);
            options.onShootoutCancelled?.(event);
          },
        })
      : null;
  }
  const teamColorSystem = createTeamColorSystem({ getRoom: () => this.room });
  this.teamColorSystem = teamColorSystem;
  const centerBallSystem = require('./players/center-ball.system').createCenterBallSystem({
    getRoom: () => this.room, getCurrentMapType: () => this.currentMapType,
    isClosed: () => (this.currentMapType === 'match' && (matchEnding || closedGameplay())) || shootoutSystem?.isActive(),
    scheduleTimeout: options.centerBallScheduleTimeout,
    cancelTimeout: options.centerBallCancelTimeout,
    resetBall: room => {
      const paused = (room.gameState?.pauseGameTickCounter ?? 0) > 0;
      // Cancel only transient play, retaining cards, positional discipline,
      // substitutes, statistics and the native game's score/time/phase.
      refereeSystem?.cancelPendingRestart();
      offsideSystem?.resetAll(); foulSystem?.resetAll();
      throwInSystem?.resetAll(); cornerSystem?.resetAll(); goalKickSystem?.resetAll();
      freeKickSystem?.resetAll(); penaltySystem?.resetAll({ preservePause: true });
      restartPlayerInvMassSystem.resetAll();
      penaltyCountdownBar?.stop(); penaltyCurveSystem.resetAll();
      ballCurveSystem?.resetAll();
      restartBallWarning.resetAll();
      for (const system of [foulSystem, offsideSystem, freeKickSystem, penaltySystem,
        ballCurveSystem, penaltyCurveSystem]) system?.handleGamePauseChange?.(paused);
      const original = room.stadium?.discs?.[0];
      const properties = { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 };
      for (const key of ['radius', 'invMass', 'damping', 'bCoef', 'cMask', 'cGroup', 'color']) {
        if (Number.isFinite(original?.[key])) properties[key] = original[key];
      }
      room.setDiscProperties(0, properties);
      matchDataSystem?.handleBallPlacement();
      nativeGoalEvents.observe();
    },
  });
  this.centerBallSystem = centerBallSystem;
  const commandSystem =
    playerAccess && options.enableCommands !== false
      ? createCommandSystem({
          getRoom: () => this.room,
          OperationType: API.OperationType,
          sessions: playerAccess.sessions,
          initialRoomPassword: options.initialRoomPassword,
          accountRepository: options.accountRepository,
          sharedAccountService: options.sharedAccountService,
          teamColors: teamColorSystem,
          premiumService: options.sharedPremium,
          centerBall: centerBallSystem,
          formationPositions: formationPositionSystem,
          matchFlow: matchFlowSystem,
          timedBans,
          adminBans,
          banVoteOptions: { ...options.banVoteOptions, isWaiting: id => substitutionSystem.isWaiting(id) },
          afkOptions: options.afkOptions,
          // A recipient may put any club name in the map title. Names are
          // cosmetic; only the actual phase determines command eligibility.
          getCurrentMapType: () => this.currentMapType,
          onRosterChange: () => matchFlowSystem?.evaluateRoster(),
          restartRoom: () => this.restartRoom(),
          botControl: { setEnabled: (value, isCurrent) => this.setBotEnabled(value, { isCurrent }) },
          roomCapacity: capacitySystem,
          commandCooldownMs: options.commandCooldownMs,
          onTeamChatSent: relayPlayerChat,
        })
      : null;

  Object.assign(this, callbacks);
  const teamColorsChangeHandler = this.onTeamColorsChange;
  this.onTeamColorsChange = (...args) => {
    teamColorSystem.handleTeamColorsChange(...args);
    return teamColorsChangeHandler?.apply(this, args);
  };
  this.onPlayerSyncChange = (playerId, isDesynchronized, ...args) => {
    performanceMonitor.syncChange(isDesynchronized);
    // Native value is the checksum-MISMATCH flag: true means desynchronized,
    // false means "back in sync" (also the initial value for new players).
    if (!isDesynchronized) unsynchronizedPlayers.delete(playerId);
    else if (!unsynchronizedPlayers.has(playerId)) {
      unsynchronizedPlayers.add(playerId);
      // Diagnostics only: never hide desync or alter physics to silence it.
      // Do not include player names, auth, conn or account/session data.
      const details = {
        playerId,
        map: this.currentMapType,
        phase: matchFlowSystem?.state.phase ?? null,
        playerCount: this.room?.players?.length ?? 0,
        throwInActive: Boolean(throwInSystem?.isRestartActive()),
        freeKickActive: Boolean(freeKickSystem?.isRestartActive()),
        cornerActive: Boolean(cornerSystem?.isRestartActive()),
        goalKickActive: Boolean(goalKickSystem?.isRestartActive()),
        penaltyActive: Boolean(penaltySystem?.isRestartActive()),
        advantageActive: Boolean(refereeSystem?.getPendingFoul()),
        ballCurveEnabled: ruleControlSystem.isFeatureEnabled('ballCurve'),
      };
      try {
        if (options.onSyncDiagnostic) options.onSyncDiagnostic(details);
        else {
          const stamp=Date.now();
          if(stamp-syncNoticeAt>=10000){syncNoticeAt=stamp;syncNoticeCount=0;}
          if(syncNoticeCount++<5)console.warn('[ROOM SYNC]', JSON.stringify(details));
        }
      } catch {
        console.warn('[ROOM SYNC] diagnostic_failed');
      }
      syncDiagnostics.report(details);
    }
    return callbacks.onPlayerSyncChange(playerId, isDesynchronized, ...args);
  };
  penaltyCountdownBar = createPenaltyCountdownBarSystem({ getRoom: () => this.room });
  for (const name of ['onStadiumChange', 'onGameStart']) {
    const previous = this[name];
    this[name] = (...args) => {
      const result = previous.apply(this, args);
      if (!shootoutSystem?.isActive() || !shootoutSystem.settings.mapManaged) penaltyCountdownBar.start();
      return result;
    };
  }
  for (const name of ['onGameStop', 'onGameEnd']) {
    const previous = this[name];
    this[name] = (...args) => {
      penaltyCountdownBar.stop();
      return previous.apply(this, args);
    };
  }
  const positionsResetHandler = this.onPositionsReset;
  this.onPositionsReset = (...args) => {
    const result = positionsResetHandler.apply(this, args);
    refereeSystem.handlePositionsReset();
    matchFlowSystem?.handlePositionsReset();
    penaltyCountdownBar.redraw();
    return result;
  };
  this.refereeSystem = refereeSystem;
  const refereeActive = () => ruleControlSystem.isFeatureEnabled('referee');
  let scoreConflict = false;
  const pauseForReview = (reason, details, tr, en) => {
    const room = this.room;
    if (!room?.gameState) return;
    // A pause emitted inside a native goal would reach peers before the goal frame.
    if (nativeSolverDepth > 0) {
      const game = room.gameState, stadium = room.stadium;
      (API.Utils?.runAfterGameTick ?? queueMicrotask)(() => {
        if (this.room === room && room.gameState === game && room.stadium === stadium)
          pauseForReview(reason, details, tr, en);
      });
      return;
    }
    syncDiagnostics.record(reason, details);
    if (typeof room.setGamePaused === 'function') room.setGamePaused(true);
    else if (!room.gameState.pauseGameTickCounter && !(typeof room.isGamePaused === 'function' && room.isGamePaused())) room.pauseGame?.();
    for (const player of room.players ?? []) {
      if (player.isAdmin || getPlayerAdminRole(player)) {
        room.sendAnnouncement?.(this.playerSessions?.get(player.id)?.language === 'en' ? en : tr,
          player.id, 0xff4242, 'bold', 1);
      }
    }
  };
  const teamGoalHandler = this.onTeamGoal;
  this.onTeamGoal = (...args) => {
    if (shootoutSystem?.isActive()) {
      if (!shootoutSystem.settings.mapManaged) args = nativeGoalEvents.normalize(args);
      shootoutSystem.handleTeamGoal(...args);
      return;
    }
    args = nativeGoalEvents.normalize(args);
    // Helper-disc scores are reserved for separate map mechanics.
    if (args[3] != null && args[3] !== 0) return;
    if (scoreConflict) return;
    const legalContact = !refereeActive() || foulSystem?.resolveForGoal(args[0]) !== false;
    if (!legalContact || (refereeActive() && refereeSystem.handleGoal(args[0]) === false)) {
      const game = this.room?.gameState;
      const score = matchDataSystem?.store.getState()?.score;
      if (game && (!score || game.redScore !== score.red || game.blueScore !== score.blue)) {
        scoreConflict = true;
        pauseForReview('invalid_native_goal', { red: game.redScore, blue: game.blueScore, official: score },
          'İptal edilen gol sonrası skor uyuşmazlığı. Maç durduruldu.',
          'Score mismatch after disallowed goal. Match paused.');
      }
      return;
    }
    centerBallSystem.cancel();
    // Recruitment must not pause the deciding goal before its native reset.
    // Telemetry has not counted this goal yet; native scores already have.
    const previousScore = matchDataSystem?.store.getState()?.score;
    const projectedRed = previousScore ? previousScore.red + (args[0] === 1 ? 1 : 0)
      : this.room?.gameState?.redScore ?? 0;
    const projectedBlue = previousScore ? previousScore.blue + (args[0] === 2 ? 1 : 0)
      : this.room?.gameState?.blueScore ?? 0;
    const decidingRegulationGoal = this.currentMapType === 'match'
      && !matchEnding
      && Math.abs(projectedRed - projectedBlue) >= 3;
    if (!decidingRegulationGoal) substitutionSystem.handleStoppage();
    const result = teamGoalHandler.apply(this, args);
    goalAvatarSystem.handleUntrackedGoal(args[0]);
    // Count and announce the deciding goal before closing normal regulation.
    // A score difference is not a score limit: 5-2 must finish just like 3-0.
    if (this.currentMapType === 'match' && !matchEnding) {
      const score = matchDataSystem?.store.getState()?.score
        ?? { red: this.room?.gameState?.redScore ?? 0, blue: this.room?.gameState?.blueScore ?? 0 };
      if (Math.abs(score.red - score.blue) >= 3) {
        const winner = score.red > score.blue ? 1 : 2;
        if (this.room?.gameState?.state === 2) {
          // Lock the decisive score now, but let the native goal celebration
          // reach its kickoff reset before pausing and processing the result.
          pendingGoalDifference = { room: this.room, game: this.room.gameState,
            stadium: this.room.stadium, winner };
          matchEnding = true;
          matchClockSystem?.handleGameStop();
        } else finishMatch(winner, 'goal_difference');
        return result;
      }
    }
    matchClockSystem?.handleGoal();
    return result;
  };
  const collisionHandler = this.onCollisionDiscVsDisc;
  this.onCollisionDiscVsDisc = (...args) => {
    penaltyCurveSystem.handleCollisionDiscVsDisc(...args);
    if (shootoutSystem?.isActive()) {
      shootoutSystem.handleCollisionDiscVsDisc(...args);
      return;
    }
    if (ruleControlSystem.isFeatureEnabled('penalty')) {
      // Release penalty-only barriers before the ordinary touch/restart
      // callbacks observe this first live contact. No kick input is required.
      penaltySystem?.handleCollisionDiscVsDisc(...args);
    }
    const observedFoul = refereeSystem.getPendingFoul();
    const result = collisionHandler.apply(this, args);
    const [disc1, player1, disc2, player2] = args;
    const id = disc1 === 0 && player1 == null ? player2
      : disc2 === 0 && player2 == null ? player1 : null;
    if (id != null) {
      const update = () => {
        if (closedGameplay() || celebratingGoal()) return;
        if (observedFoul && refereeActive()) refereeSystem.handleTouch(id, observedFoul);
        matchClockSystem?.handleTouch(id);
      };
      if (API.Utils?.runAfterGameTick) API.Utils.runAfterGameTick(update);
      else update();
    }
    return result;
  };
  for (const name of ['onGameStart', 'onGameStop', 'onGameEnd', 'onStadiumChange']) {
    const handler = this[name];
    this[name] = (...args) => {
      pendingFoulRestart = null;
      if (name === 'onGameEnd') refereeSystem.handleMatchEnd();
      refereeSystem.resetAll();
      return handler.apply(this, args);
    };
  }
  // Restart handlers close the restart before the curve handler runs.
  // Capture its status at the entrance to this kick callback.
  this.onPlayerBallKick = (...args) => {
    if (isPlayerSentOff(args[0])) return;
    if (shootoutSystem?.isActive()) {
      if (shootoutSystem.state.current?.kicked) penaltyCurveSystem.resetAll();
      shootoutSystem.handlePlayerBallKick(args[0]);
      return;
    }
    const penaltyKick = Boolean(penaltySystem?.isRestartActive() || penaltySystem?.isShotActiveFor(args[0]));
    if (!penaltyKick && ruleControlSystem.isFeatureEnabled('freeKick')
      && freeKickSystem?.handleKickAttempt(args[0]) === false) {
      // Native held input may kick before the whistle's input clear arrives.
      // Reject the event before curve, shot statistics or restart-touch logic.
      ballCurveSystem?.resetAll();
      return;
    }
    if (!penaltyKick) penaltyCurveSystem.resetAll();
    const penaltyTaken = ruleControlSystem.isFeatureEnabled('penalty') && penaltySystem?.handlePlayerBallKick(args[0]);
    if (penaltyKick && !penaltyTaken) return;
    const pendingAdvantage = refereeSystem.getPendingFoul();
    const kickDisc = pendingAdvantage && this.room?.getPlayer?.(args[0])?.disc;
    if (refereeActive() && refereeSystem.shouldRecallOnTouch(args[0], pendingAdvantage)) {
      // This callback runs INSIDE the native kick/physics step. Relocating
      // the ball/wall here makes the host complete a kick that peers, which
      // receive the relocation before that frame, never execute. Even when
      // disc positions look equal, isKicking and kick-rate counters diverge.
      // Ignore the invalid attacking action as before, but recall the foul
      // only after both peers can finish the original native kick.
      const room = this.room, game = room?.gameState, stadium = room?.stadium;
      const recall = () => {
        if (this.room !== room || room?.gameState !== game || room?.stadium !== stadium
          || closedGameplay() || celebratingGoal()) return;
        if (room.getPlayer?.(args[0])?.disc === kickDisc) refereeSystem.handleKick(args[0], pendingAdvantage);
      };
      (API.Utils?.runAfterGameTick ?? queueMicrotask)(recall);
      return;
    }
    matchClockSystem?.handleTouch(args[0]);
    const previous = setPieceKickInProgress;
    const previousPenalty = penaltyKickInProgress;
    const previousGoalKick = goalKickInProgress;
    const previousFreeKick = freeKickInProgress;
    const previousCornerKick = cornerKickInProgress;
    const goalRestart = goalKickSystem?.state.restart;
    const kicker = this.room?.getPlayer?.(args[0]);
    const kickerTeam = typeof kicker?.team === 'object' ? kicker.team.id : kicker?.team;
    // The restart callback clears state before the curve callback. Carry only
    // this kick's goal-kick context across that callback chain.
    goalKickInProgress = !penaltyKick && goalRestart && goalRestart.teamId === kickerTeam ? {
      teamId: goalRestart.teamId,
      spot: this.currentMapType === 'little_match'
        ? goalKickPowerGeometry.spots[`${goalRestart.side}${goalRestart.vertical === 'top' ? 'Top' : 'Bottom'}`]
        : { ...goalRestart.spot },
      field: goalKickPowerGeometry.field, power: goalKickSystem.settings.chargedKick,
    } : null;
    const freeRestart = freeKickSystem?.state.restart;
    freeKickInProgress = !penaltyKick && freeRestart && freeRestart.teamId === kickerTeam ? {
      teamId: freeRestart.teamId,
      // Compare with the same charge from the team's normal goal-kick spot,
      // not a fictitious goal kick taken beside the opposing penalty area.
      spot: { x: kickerTeam === 1 ? goalKickPowerGeometry.spots.leftTop.x
        : goalKickPowerGeometry.spots.rightTop.x },
      field: goalKickPowerGeometry.field,
      power: goalKickSystem?.settings.chargedKick ?? require('../../config/rules/goal-kick.config').chargedKick,
    } : null;
    penaltyKickInProgress = penaltyKick;
    cornerKickInProgress = !penaltyKick && Boolean(cornerSystem?.isRestartActive());
    if (penaltyKick) ballCurveSystem?.resetAll();
    setPieceKickInProgress = Boolean(
      cornerSystem?.isRestartActive()
        || goalKickSystem?.isRestartActive()
        || freeKickSystem?.isRestartActive()
        || offsideSystem?.state.active,
    );
    const observedFoul = refereeSystem.getPendingFoul();
    try {
      return callbacks.onPlayerBallKick(...args);
    } finally {
      setPieceKickInProgress = previous;
      penaltyKickInProgress = previousPenalty;
      goalKickInProgress = previousGoalKick;
      freeKickInProgress = previousFreeKick;
      cornerKickInProgress = previousCornerKick;
      const assessKick = () => {
        if (pendingAdvantage && observedFoul === pendingAdvantage && refereeActive()
          && !closedGameplay() && !celebratingGoal() && this.room?.getPlayer?.(args[0])?.disc === kickDisc)
          refereeSystem.handleKick(args[0], observedFoul);
        if (!closedGameplay() && !celebratingGoal()) {
          matchDataSystem?.captureBallMotion();
        }
      };
      if (pendingAdvantage) afterCurveStep(assessKick);
      else if (API.Utils?.runAfterGameTick) API.Utils.runAfterGameTick(assessKick);
      else assessKick();
    }
  };
  this.ballCurveSystem = ballCurveSystem;
  this.penaltyCurveSystem = penaltyCurveSystem;
  this.slideSystem = slideSystem;
  this.matchDataSystem = matchDataSystem;
  this.matchData = matchDataSystem?.store ?? null;
  this.offsideSystem = offsideSystem;
  this.restartPlayerInvMassSystem = restartPlayerInvMassSystem;
  this.foulSystem = foulSystem;
  this.throwInSystem = throwInSystem;
  this.cornerSystem = cornerSystem;
  this.goalKickSystem = goalKickSystem;
  this.freeKickSystem = freeKickSystem;
  this.penaltySystem = penaltySystem;
  this.shootoutSystem = shootoutSystem;
  const littleMatchRules = require('../../config/rules/little-match.config');
  const { installLittleMatchSettings } = require('../football/rules/phase-rule-settings');
  for (const [name, system] of Object.entries({ throwIn: throwInSystem, corner: cornerSystem,
    goalKick: goalKickSystem, freeKick: freeKickSystem, penalty: penaltySystem, referee: refereeSystem })) {
    installLittleMatchSettings(system?.settings, littleMatchRules[name], () => this.currentMapType);
  }
  this.substitutionSystem = substitutionSystem;
  this.inactivitySystem = inactivitySystem;
  this.ruleControlSystem = ruleControlSystem;
  this.ruleControl = ruleControlSystem;
  this.formationPositionSystem = formationPositionSystem;
  this.formationPositions = formationPositionSystem ?? null;

  if (playerAccess) {
    this.playerAccessSystem = playerAccess;
    this.playerSessions = playerAccess.sessions;
    this.commandSystem = commandSystem;
    this.warmupTeamSystem = warmupTeamSystem;
    this.matchFlowSystem = matchFlowSystem;

    this.onPlayerJoin = function onPlayerJoin(...args) {
      refereeSystem.handlePlayerJoin(args[0]);
      const player = args[0];
      const accessPlayer = getAccessPlayer(player);
      if (playerAccess.handlePlayerJoin(accessPlayer, ...args.slice(1)) === false) {
        joiningPlayers.delete(player?.id);
        return false;
      }
      const session = playerAccess.sessions.get(player.id);
      if (session && session.premiumChatColor == null
        && isPremiumPlayer(player)) {
        session.premiumChatColor = choosePremiumChatColor();
      }
      shootoutSystem?.handlePlayerJoin(args[0]);
      return callbacks.onPlayerJoin(...args);
    };

    this.onPlayerTeamChange = function onPlayerTeamChange(...args) {
      playerAccess.handlePlayerTeamChange(...args);
      substitutionSystem.handlePlayerTeamChange(args[0], args[1]);
      matchFlowSystem?.handlePlayerTeamChange(...args);
      shootoutSystem?.handlePlayerTeamChange(...args);
      return callbacks.onPlayerTeamChange(...args);
    };

    this.onOperationReceived = function onOperationReceived(...args) {
      if (playerAccess.handleOperationReceived(...args) === false) return false;
      if (commandSystem?.handleOperationReceived(...args) === false) return false;
      if (matchFlowSystem?.handleOperationReceived(...args) === false) return false;
      if (args[0] === API.OperationType.SendChat
        && sendFormattedPlayerChat(args[1]?.byId, args[1]?.text) === false) return false;
      return callbacks.onOperationReceived(...args);
    };

    this.onGameStart = function onGameStart(...args) {
      matchFlowSystem?.handleGameStart(...args);
      // A manual stop/start clears the engine pause without a PauseChange
      // event. Normal shootout map setup initializes itself after startGame;
      // manual starts must also release the series' remembered pause state.
      if (shootoutSystem?.isActive() && !shootoutSystem.state.transitioning) {
        shootoutSystem.handleGameStart();
      }
      const result = callbacks.onGameStart(...args);
      // Starting a native game always starts unpaused, even when the previous
      // game was stopped during a manual pause. No PauseChange event is sent
      // for that implicit reset, so restart rules must follow it explicitly.
      for (const system of [throwInSystem, cornerSystem, goalKickSystem, freeKickSystem, penaltySystem]) {
        system?.handleGamePauseChange(false);
      }
      if (!shootoutSystem?.isActive() || !shootoutSystem.settings.mapManaged) penaltyCountdownBar.start();
      return result;
    };

    this.onGameStop = function onGameStop(...args) {
      penaltyCountdownBar.stop();
      matchFlowSystem?.handleGameStop(...args);
      return callbacks.onGameStop(...args);
    };

    this.onGameEnd = function onGameEnd(...args) {
      refereeSystem.handleMatchEnd();
      penaltyCountdownBar.stop();
      const winner = typeof args[0] === 'number' ? args[0] : args[0]?.id;
      const score = matchDataSystem?.store.getState()?.score;
      const tied = score ? score.red === score.blue : winner !== 1 && winner !== 2;
      if (matchFlowSystem?.state.phase === matchFlowSystem.PHASE.MATCH
        && winner !== 1 && winner !== 2 && tied
        && shootoutSystem?.start(matchFlowSystem.getShootoutRoster(matchDataSystem?.getRegulationRatings())
          .filter(entry => !isPlayerSentOff(entry.playerId)))) {
        return true;
      }
      const result = callbacks.onGameEnd(...args);
      matchFlowSystem?.handleGameEnd(...args);
      captureMatchStreak();
      return result;
    };
  }

  const operationReceivedHandler = this.onOperationReceived;
  this.onOperationReceived = (...args) => {
    if (API.OperationType.SetTeamColors != null && args[0] === API.OperationType.SetTeamColors
      && Number(args[1]?.byId) > 0 && !this.room?.getPlayer?.(args[1].byId)?.isAdmin) return false;
    if (Number(args[1]?.byId) > 0
      && [API.OperationType.SetAvatar, API.OperationType.SetHeadlessAvatar]
        .some(type => type != null && type === args[0])) {
      const operation = args[1], id = operation.byId;
      // Clients can only customize themselves. Render through server layers;
      // forwarding a native headless write would overwrite cards/warnings.
      if (args[0] !== API.OperationType.SetHeadlessAvatar || operation.playerId === id) {
        avatars.setCustomAvatar(id, operation.value);
      }
      return false;
    }
    if (adminBans.handleOperationReceived(...args) === false) return false;
    sentOffPlayers.handleOperationReceived(...args);
    if (littleMatchSuspensions.isSuspended(args[1]?.byId)
      && API.OperationType.SendInput != null && args[0] === API.OperationType.SendInput) args[1].input = 0;
    // Native movement can continue during celebrations and after the result;
    // bypass charge, offside and referee input handlers in these intervals.
    if ((closedGameplay() || celebratingGoal()) && API.OperationType.SendInput != null
      && args[0] === API.OperationType.SendInput) {
      if (!closedGameplay() && slideAllowed() && ruleControlSystem.isFeatureEnabled('slide')) {
        slideSystem?.handleOperationReceived(...args);
      }
      return true;
    }
    return operationReceivedHandler?.apply(this, args);
  };

  this.onPlayerLeave = function onPlayerLeave(...args) {
    inactivitySystem.forget(args[0]?.id ?? args[0]);
    shootoutSystem?.handlePlayerLeave(args[0]);
    joiningPlayers.delete(args[0]?.id);
    commandSystem?.afkSystem.forget(args[0]?.id ?? args[0]);
    substitutionSystem.handlePlayerLeave(args[0]);
    refereeSystem.handlePlayerLeave(args[0]);
    sentOffPlayers.forget(args[0]);
    avatars.forget(args[0]?.id ?? args[0]);
    restartPlayerInvMassSystem.forgetPlayer(args[0]?.id ?? args[0]);
    // Akış sistemi yeni oyunu açmadan önce ayrılan oyuncunun eski kaydını kapat.
    matchDataSystem?.handlePlayerLeave(...args);
    formationPositionSystem?.handlePlayerLeave(...args);
    playerAccess?.handlePlayerLeave(...args);
    matchFlowSystem?.handlePlayerLeave(...args);
    if (isRestartActive() && !penaltySystem?.isRestartActive()) substitutionSystem.handleStoppage();
    return callbacks.onPlayerLeave(...args);
  };

  const teamChangeHandler = this.onPlayerTeamChange;
  this.onPlayerTeamChange = (...args) => {
    inactivitySystem.forget(args[0]?.id ?? args[0]);
    try {
      return teamChangeHandler.apply(this, args);
    } finally {
      littleMatchSuspensions.handlePlayerTeamChange(args[0]);
      commandSystem?.banVotes.handlePlayerTeamChange(args[0], args[1]);
      const changedRoom = this.room, changedStadium = this.room?.stadium;
      const changedGame = this.room?.gameState;
      const changedPlayer = this.room?.getPlayer?.(args[0]);
      const changedTeam = typeof changedPlayer?.team === 'object' ? changedPlayer.team.id : changedPlayer?.team;
      if (this.currentMapType === 'little_match' && changedGame
        && [1, 2].includes(args[1]) && changedTeam === args[1] && this.playerSessions?.get(args[0])?.login
        && !littleMatchSuspensions.isSuspended(args[0])) {
        substitutionSystem.handleSelected({ playerId: args[0], teamId: args[1], immediate: true });
      }
      const syncSubstitute = () => {
        // Team changes create/remove native discs. Never emit nested physics
        // events before the outer team event has been broadcast to clients.
        if (this.room !== changedRoom || this.room?.stadium !== changedStadium
          || this.room?.gameState !== changedGame) return;
        restartPlayerInvMassSystem.forgetPlayer(args[0], true);
        if (!closedGameplay()) restartPlayerInvMassSystem.syncPlayers();
        // A drag during an existing stoppage can use that same stoppage.
        if (this.room?.getPlayer?.(args[2])?.isAdmin
          && !closedGameplay() && isRestartActive() && !penaltySystem?.isRestartActive()) {
          substitutionSystem.handleStoppage();
        }
        if (!closedGameplay()) substitutionSystem.syncPlayers();
        sentOffPlayers.syncPlayers();
      };
      if (API.Utils?.runAfterGameTick) API.Utils.runAfterGameTick(syncSubstitute);
      else queueMicrotask(syncSubstitute);
    }
  };
  const gamePauseChangeHandler = this.onGamePauseChange;
  this.onGamePauseChange = (...args) => {
    inactivitySystem.handleGamePauseChange(args[0]);
    shootoutSystem?.handleGamePauseChange(args[0]);
    matchFlowSystem?.handleGamePauseChange(args[0]);
    return gamePauseChangeHandler?.apply(this, args);
  };
  const gameTickHandler = this.onGameTick;
  this.onGameTick = (...args) => {
    if (matchFlowSystem?.handleGameTick()) return;
    penaltyCurveSystem.handleGameTick();
    // Observe exits before restart callbacks reposition the ball.
    matchDataSystem?.telemetry.observeBall();
    commandSystem?.banVotes.handleGameTick();
    if (shootoutSystem?.isActive()) {
      // The regular callback chain also advances offside, restart and foul
      // rules. Shootouts use their own timer and ordinary native kicks.
      matchDataSystem?.handleGameTick();
      shootoutSystem.handleGameTick();
      nativeGoalEvents.observe();
      return;
    }
    if (ruleControlSystem.isFeatureEnabled('penalty')) penaltySystem?.handleGameTick();
    if (refereeActive()) {
      refereeSystem.handleGameTick(refereeSystem.beforePhysics());
    }
    const result = gameTickHandler.apply(this, args);
    restartPlayerInvMassSystem.syncPlayers();
    substitutionSystem.syncPlayers();
    sentOffPlayers.syncPlayers();
    matchClockSystem?.handleGameTick();
    // Sample after slide impulses and other queued physics changes, before
    // the next native simulation step can resolve a collision.
    const capture = () => {
      if (closedGameplay()) return;
      foulSystem?.sampleActiveSlides();
      matchDataSystem?.captureBallMotion();
    };
    if (API.Utils?.runAfterGameTick) API.Utils.runAfterGameTick(capture);
    else capture();
    // Sample after restart placement, immediately before native physics. A
    // scripted teleport across a goal line must not look like a scored shot.
    nativeGoalEvents.observe();
    inactivitySystem.handleGameTick();
    return result;
  };

  function concludeMatch(winner, shootoutScore = null) {
    if (matchFinished || ![1, 2].includes(winner)) return false;
    matchFinished = true;
    centerBallSystem.cancel();
    matchEnding = true;
    matchRecordingSystem.finish({ winningTeamId: winner });
    matchClockSystem?.handleGameStop();
    commandSystem?.banVotes.handleGameStop();
    penaltyCountdownBar?.stop();
    penaltyCurveSystem.resetAll();
    refereeSystem.resetAll();
    slideSystem?.resetAll({ clearCooldowns: true });
    ballCurveSystem?.resetAll();
    offsideSystem?.resetAll();
    foulSystem?.resetAll();
    throwInSystem?.resetAll();
    cornerSystem?.resetAll();
    goalKickSystem?.resetAll();
    freeKickSystem?.resetAll();
    penaltySystem?.resetAll();
    restartPlayerInvMassSystem.resetAll();
    substitutionSystem.resetAll();
    return announceMatchWinner({ room: thisConfig.room, winningTeamId: winner,
      getLanguage: id => thisConfig.playerSessions?.get(id)?.language ?? 'en',
      score: officialScore ?? (shootoutScore ? regulationScore : null) ?? matchDataSystem?.store.getState()?.score
        ?? { red: thisConfig.room?.gameState?.redScore ?? 0, blue: thisConfig.room?.gameState?.blueScore ?? 0 },
      shootoutScore });
  }

  function finishMatch(explicitWinner, reason = 'time') {
    if (shootoutSystem?.isActive()) {
      return reason === 'forfeit' ? shootoutSystem.forfeit(explicitWinner) : false;
    }
    if (scoreConflict || matchEnding || thisConfig.currentMapType !== 'match') return false;
    matchEnding = true;
    const score = matchDataSystem?.store.getState()?.score
      ?? { red: thisConfig.room?.gameState?.redScore ?? 0, blue: thisConfig.room?.gameState?.blueScore ?? 0 };
    const winner = explicitWinner ?? (score.red === score.blue ? 0 : score.red > score.blue ? 1 : 2);
    if (reason === 'forfeit') {
      officialScore = winner === 1 ? { red: 3, blue: 0 } : { red: 0, blue: 3 };
      matchDataSystem?.store.recordForfeit(winner);
      announceForfeit(winner);
    }
    if (reason === 'goal_difference') {
      for (const player of thisConfig.room?.players ?? []) {
        const language = thisConfig.playerSessions?.get(player.id)?.language ?? 'en';
        require('../i18n/message-theme').sendTranslated(thisConfig.room, language, 'matchEnd.goalDifference', {
          lead: Math.abs(score.red - score.blue),
          icon: winner === 1 ? '🔴' : '🔵',
          team: t(language, winner === 1 ? 'flow.team.red' : 'flow.team.blue'),
        }, player.id, { style: 'normal', sound: 1 });
      }
    }
    thisConfig.onGameEnd(winner);
    return true;
  }
  function announceForfeit(winner) {
    for (const player of thisConfig.room?.players ?? []) thisConfig.room.sendAnnouncement?.(
      t(thisConfig.playerSessions?.get(player.id)?.language ?? 'en', 'matchClock.forfeit',
        { team: winner === 1 ? '🔴' : '🔵' }), player.id, 0x55aaff, 'bold', 1);
  }
  const thisConfig = this;
  matchClockSystem = createMatchClockSystem({
    getRoom: () => this.room,
    getCurrentMapType: () => this.currentMapType,
    isRestartActive,
    hasAdvantage: () => Boolean(refereeSystem.getPendingFoul()),
    getRestartType: () => offsideSystem?.state.active ? 'offside'
      : penaltySystem?.isRestartActive() ? 'penalty' : freeKickSystem?.isRestartActive() ? 'free_kick'
        : goalKickSystem?.isRestartActive() ? 'goal_kick' : cornerSystem?.isRestartActive() ? 'corner'
          : throwInSystem?.isRestartActive() ? 'throw_in' : null,
    getRestartTeam: () => (offsideSystem?.state.active ? offsideSystem.state.event?.restartTeamId : null)
      ?? penaltySystem?.state.restart?.teamId ?? freeKickSystem?.state.restart?.teamId
      ?? goalKickSystem?.state.restart?.teamId ?? cornerSystem?.state.restart?.teamId
      ?? throwInSystem?.state.restart?.teamId,
    getLanguage: id => this.playerSessions?.get(id)?.language ?? 'en',
    config: { durationSeconds: (options.matchFlowConfig?.matchDurationMinutes
      ?? require('../../config/rules/match-flow.config').matchDurationMinutes) * 60,
      ...options.matchClockConfig },
    onFinished: event => {
      const room = this.room, game = room?.gameState, stadium = room?.stadium;
      const finishCurrentGame = () => {
        if (this.room !== room || room?.gameState !== game || room?.stadium !== stadium
          || this.currentMapType !== 'match' || !matchClockSystem?.state.finished) return;
        finishMatch(null, event.reason);
      };
      // The native tick advances the host before invoking onGameTick. Pausing
      // inside that callback freezes a replaying client one frame earlier,
      // including any players still running/sliding at the final whistle.
      // Emit result cleanup and pause after both engines finish this frame.
      if (nativePhysicsDepth > 0) (API.Utils?.runAfterGameTick ?? queueMicrotask)(finishCurrentGame);
      else finishCurrentGame();
    },
    onAddedTime: options.onAddedTime ?? (event => console.log('[MATCH CLOCK]', JSON.stringify(event))),
  });
  this.matchClockSystem = matchClockSystem;
  for (const [event, method] of [
    ['onGameStart', 'handleGameStart'], ['onGameStop', 'handleGameStop'],
    ['onGameEnd', 'handleGameStop'], ['onStadiumChange', 'handleGameStop'],
    ['onGamePauseChange', 'handleGamePauseChange'],
  ]) {
    const previous = this[event];
    this[event] = (...args) => {
      if (event === 'onGameStart' && this.currentMapType === 'match') matchEnding = false;
      matchClockSystem[method](...args);
      return previous?.apply(this, args);
    };
  }

  for (const [event, method] of [
    ['onGameStart', 'handleGameStart'], ['onGameStop', 'handleGameStop'],
    ['onGameEnd', 'handleGameStop'], ['onStadiumChange', 'handleGameStop'],
    ['onGamePauseChange', 'handleGamePauseChange'], ['onPlayerLeave', 'handlePlayerLeave'],
  ]) {
    const handler = this[event];
    this[event] = (...args) => {
      const result = handler?.apply(this, args);
      commandSystem?.banVotes[method](...args);
      return result;
    };
  }

  const finalGameEndHandler = this.onGameEnd;
  this.onGameEnd = (...args) => {
    if (closedGameplay()) return false;
    if (this.currentMapType === 'match') {
      matchEnding = true;
      refereeSystem.handleMatchEnd();
      sentOffPlayers.expelAll();
      matchResultReportSystem.captureRegulationEnd();
      if (options.recordShootout === false) matchRecordingSystem.handleRegulationEnd(args[0]);
    }
    const winner = typeof args[0] === 'number' ? args[0] : args[0]?.id;
    if (this.currentMapType === 'match' && [1, 2].includes(winner)) {
      // Commit earned cards before resetting referee state or finalizing stats.
      refereeSystem.handleMatchEnd();
      concludeMatch(winner);
      // Freeze only regulation results. Shootout finals keep their native
      // Victory display, and the existing wall-clock map delay still runs.
      const room = this.room;
      if (room?.gameState) {
        if (typeof room.setGamePaused === 'function') room.setGamePaused(true);
        else if (typeof room.pauseGame === 'function'
          && !(typeof room.isGamePaused === 'function'
            ? room.isGamePaused() : room.gameState.pauseGameTickCounter === 120)) room.pauseGame();
      }
    }
    return finalGameEndHandler.apply(this, args);
  };
  const freshGameStartHandler = this.onGameStart;
  this.onGameStart = (...args) => {
    inactivitySystem.resetAll();
    pendingGoalDifference = null;
    if (this.currentMapType !== 'shootout') {
      matchFinished = false;
      regulationScore = null;
      officialScore = null;
    }
    scoreConflict = false;
    return freshGameStartHandler.apply(this, args);
  };
  for (const event of ['onGameStop', 'onGameEnd', 'onStadiumChange']) {
    const previous = this[event];
    this[event] = (...args) => {
      inactivitySystem.resetAll();
      return previous?.apply(this, args);
    };
  }
  const inputChangeHandler = this.onPlayerInputChange;
  this.onPlayerInputChange = (...args) => {
    inactivitySystem.handleInputChange(args[0], args[1]);
    return inputChangeHandler?.apply(this, args);
  };
  for (const event of ['onGameTick', 'onPlayerInputChange', 'onPlayerBallKick',
    'onCollisionDiscVsDisc', 'onCollisionDiscVsSegment', 'onCollisionDiscVsPlane',
    'onTeamGoal', 'onPositionsReset']) {
    const previous = this[event];
    this[event] = (...args) => {
      if (event === 'onPositionsReset') shootoutSystem?.handlePositionsReset();
      if (event === 'onPositionsReset' && pendingGoalDifference) {
        const pending = pendingGoalDifference;
        // Emit the chosen formation first, after the native reset frame.
        // Finishing earlier would mark the flow stopped and discard that placement.
        matchFlowSystem?.handlePositionsReset();
        (API.Utils?.runAfterGameTick ?? queueMicrotask)(() => {
          if (pendingGoalDifference !== pending || this.room !== pending.room
            || this.room?.gameState !== pending.game || this.room?.stadium !== pending.stadium
            || this.currentMapType !== 'match' || pending.game.state !== 0) return;
          pendingGoalDifference = null;
          matchEnding = false;
          finishMatch(pending.winner, 'goal_difference');
        });
        return undefined;
      }
      if (closedGameplay()) return undefined;
      if (event !== 'onTeamGoal' && event !== 'onPositionsReset' && celebratingGoal()) {
        if (event === 'onGameTick') {
          // Cosmetic slides can continue; their celebration callbacks do not
          // create foul candidates or statistics. All referee rules stay idle.
          if (ruleControlSystem.isFeatureEnabled('slide')) {
            slideSystem?.handleGameTick({ allowNewSlides: slideAllowed() });
          }
          nativeGoalEvents.observe();
        }
        return undefined;
      }
      return previous?.apply(this, args);
    };
  }

  // Begin at the first advancing native gameTime, not at map load or kickoff
  // setup. One native recording spans pauses, stoppages and shootout map swaps.
  for (const [event, method] of [
    ['onGameStart', 'handleGameStart'], ['onGameTick', 'handleGameTick'],
    ['onGameStop', 'handleGameStop'], ['onStadiumChange', 'handleStadiumChange'],
  ]) {
    const previous = this[event];
    this[event] = (...args) => {
      matchRecordingSystem[method](...args);
      return previous?.apply(this, args);
    };
  }
  const recordingGameEndHandler = this.onGameEnd;
  this.onGameEnd = (...args) => {
    if (scoreConflict) return;
    const result = recordingGameEndHandler.apply(this, args);
    matchRecordingSystem.handleRegulationEnd(args[0]);
    return result;
  };

  const transferTeamChangeHandler = this.onPlayerTeamChange;
  this.onPlayerTeamChange = (...args) => {
    const id = args[0]?.id ?? args[0];
    if (transferringPlayers.has(id) || replacedPlayers.has(id)) return;
    return transferTeamChangeHandler?.apply(this, args);
  };
  const transferLeaveHandler = this.onPlayerLeave;
  this.onPlayerLeave = (...args) => {
    const id = args[0]?.id ?? args[0];
    goalAvatarSystem.forget(id);
    unsynchronizedPlayers.delete(id);
    capacitySystem.forget(id);
    const leavingAuth = args[0]?.auth;
    if (!(this.room?.players ?? []).some(player => player.id !== id && player.auth === leavingAuth)) clearPremiumAuth(leavingAuth);
    if (!replacedPlayers.delete(id)) return transferLeaveHandler?.apply(this, args);
    joiningPlayers.delete(id);
    commandSystem?.afkSystem.forget(id);
    avatars.forget(id);
    playerAccess?.handlePlayerLeave(args[0]);
  };

  const connectionGuard = createConnectionGuardSystem({
    getRoom: () => this.room,
    getIdentity: player => {
      const initial = joiningPlayers.get(player.id);
      return { auth: initial?.sourceAuth ?? player.auth, conn: initial?.sourceConn ?? player.conn };
    },
  });
  const capacityJoinHandler = this.onPlayerJoin;
  this.onPlayerJoin = (...args) => {
    // Admission privileges are tied to the verified native auth, never to
    // presentation or account names.
    const player = args[0];
    if (!connectionGuard.handlePlayerJoin(player)) {
      joiningPlayers.delete(player?.id);
      return false;
    }
    const admissionAuth = joiningPlayers.get(player?.id)?.sourceAuth ?? player?.auth;
    if (!capacitySystem.handlePlayerJoin(player, admissionAuth)) {
      joiningPlayers.delete(args[0]?.id);
      return false;
    }
    return capacityJoinHandler?.apply(this, args);
  };

  this.initialize = function initialize() {
    if (
      !this.room ||
      typeof this.room.setCurrentStadium !== "function" ||
      typeof this.room.startGame !== "function"
    ) {
      throw new Error("Isinma haritasi yuklenemedi: oda henuz hazir degil.");
    }

    syncDiagnostics.attach();
    performanceMonitor.attach();
    announcementFonts.attach(this.room);
    teamColorSystem.initialize();
    void matchArchiveWriter?.start();
    void matchResultWriter?.start();
    void timedBans?.ready().then(() => timedBans.flush())
      .catch((error) => console.error("[BAN LOAD]", error?.code || "load_failed"));
    if (matchFlowSystem) {
      matchFlowSystem.initialize();
    } else {
      const warmupStadium = loadWarmupStadium(API.Utils, options.warmupMapPath);
      this.room.setCurrentStadium(warmupStadium);
      this.currentMapType = "warmup";
      warmupTeamSystem?.balancePlayers();
      this.room.startGame();
    }

    const handler = handlers.initialize;

    if (handler !== undefined) {
      return handler.call(this);
    }

    return undefined;
  };

  const resetManagedGame = reason => {
    const room = this.room;
    shootoutSystem?.cancel(reason);
    matchRecordingSystem.finish({ reason });
    matchDataSystem?.handleGameStop();
    goalAvatarSystem.resetAll();
    penaltyCountdownBar.stop();
    penaltyCurveSystem.resetAll();
    refereeSystem.resetAll();
    slideSystem?.resetAll({ clearCooldowns: true });
    ballCurveSystem?.resetAll();
    offsideSystem?.resetAll();
    foulSystem?.resetAll();
    throwInSystem?.resetAll();
    cornerSystem?.resetAll();
    goalKickSystem?.resetAll();
    freeKickSystem?.resetAll();
    penaltySystem?.resetAll();
    restartPlayerInvMassSystem.resetAll();
    substitutionSystem.resetAll();
    formationPositionSystem?.resetAll();
    littleMatchSuspensions.resetAll();
    // A reset must not cancel an already earned, persisted red-card ban.
    sentOffPlayers.expelAll();
    inactivitySystem.resetAll();
    commandSystem?.banVotes.handleGameStop();
    matchClockSystem?.handleGameStop();
    restartBallWarning.resetAll();
    avatars.syncJerseys([]);
    matchEnding = matchFinished = false;
    regulationScore = officialScore = null;
    penaltyKickInProgress = false;
    for (const player of [...(room.players ?? [])]) {
      room.fakeSendPlayerInput?.(0, player.id);
      const session = this.playerSessions?.get(player.id);
      if (session) { session.primaryPosition = ''; session.matchData = null; }
    }
  };

  let roomRestartWork = null;
  this.restartRoom = ({ silent = false } = {}) => {
    if (finalized || !botEnabled || !matchFlowSystem || !this.room) return Promise.resolve(false);
    if (roomRestartWork) return roomRestartWork;
    const room = this.room;
    // Rebuild after the native chat operation completes, coalescing repeats.
    roomRestartWork = Promise.resolve().then(() => {
      if (finalized || !botEnabled || this.room !== room) return false;
      const restarted = matchFlowSystem.restart({ beforeStart: () => resetManagedGame('room_restarted') });
      for (const player of silent ? [] : room.players ?? []) if (this.playerSessions?.get(player.id)?.login) {
        room.sendAnnouncement?.(t(this.playerSessions.get(player.id).language, 'admin.roomRestarted'),
          player.id, 0x2ecc71, 'bold', 1);
      }
      return restarted;
    }).finally(() => { roomRestartWork = null; });
    return roomRestartWork;
  };

  let botControlWork = null;
  this.setBotEnabled = (value, { isCurrent = () => true } = {}) => {
    const enabled = Boolean(value), room = this.room;
    // Serialize opposite requests without mutating native state inside chat.
    const work = (botControlWork ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (roomRestartWork) await roomRestartWork;
      if (finalized || this.room !== room || !room || !matchFlowSystem || !isCurrent()) return false;
      if (botEnabled === enabled) {
        if (!enabled) room.stopGame?.();
        return true;
      }
      botEnabled = enabled;
      if (enabled) {
        ruleControlSystem.setEnabled(true);
        return this.restartRoom({ silent: true });
      }
      seasonBestEleven?.clear();
      matchFlowSystem.suspend();
      ruleControlSystem.setEnabled(false);
      centerBallSystem.cancel();
      resetManagedGame('bot_closed');
      pendingGoalDifference = null;
      this.currentMapType = 'manual';
      room.stopGame?.();
      return true;
    });
    const pending = work.finally(() => { if (botControlWork === pending) botControlWork = null; });
    botControlWork = pending;
    return pending;
  };

  let finalized = false;
  let finalizationWork = null;
  this.finalize = function finalize() {
    if (finalized) return finalizationWork;
    finalized = true;
    seasonBestEleven?.finalize();
    centerBallSystem.finalize();
    teamColorSystem.finalize();
    pendingGoalDifference = null;
    discordRelay.stopSending();
    goalAvatarSystem.resetAll();
    for (const player of this.room?.players ?? []) clearPremiumAuth(player.auth);
    capacitySystem.finalize();
    // Restore nested setter wrappers in reverse installation order.
    const pendingWrites = [performanceMonitor.finalize(), syncDiagnostics.finalize()];
    inactivitySystem.resetAll();
    transferringPlayers.clear();
    replacedPlayers.clear();
    unsynchronizedPlayers.clear();
    latestCareerByUid.clear();
    pendingWrites.push(matchRecordingSystem.finalize());
    matchClockSystem.handleGameStop();
    pendingWrites.push(matchResultWriter?.finalize());
    commandSystem?.finalize();
    redCardBans.finalize();
    sentOffPlayers.finalize();
    littleMatchSuspensions.finalize();
    positionViolationBans.finalize();
    pendingWrites.push(Promise.resolve(timedBans?.finalize()).then(() => banReportWriter?.finalize()));
    penaltyCountdownBar.stop();
    penaltyCurveSystem.resetAll();
    substitutionSystem.resetAll();
    refereeSystem.resetAll();
    slideSystem?.resetAll({ clearCooldowns: true });
    ballCurveSystem?.resetAll();
    offsideSystem?.resetAll();
    foulSystem?.resetAll();
    throwInSystem?.resetAll();
    cornerSystem?.resetAll();
    goalKickSystem?.resetAll();
    freeKickSystem?.resetAll();
    penaltySystem?.resetAll();
    shootoutSystem?.finalize();
    restartPlayerInvMassSystem.resetAll();
    matchFlowSystem?.finalize();
    matchDataSystem?.finalize();
    if (matchArchiveWriter) pendingWrites.push(matchArchiveWriter.flush().finally(() => matchArchiveWriter.finalize()));
    formationPositionSystem?.resetAll();
    playerAccess?.finalize();
    joiningPlayers.clear();
    announcementFonts.reset();
    const handler = handlers.finalize;

    if (handler !== undefined) {
      pendingWrites.push(handler.call(this));
    }

    // Replay/ban save callbacks can enqueue their final Discord job during
    // shutdown. Close the disk queue only after those callbacks have finished.
    finalizationWork = Promise.allSettled(pendingWrites).then(async results => {
      const delivery = await Promise.allSettled([discordRelay.finalize()]);
      return [...results, ...delivery];
    });
    return finalizationWork;
  };

  // Read assignments after the callback completes, so transfers, formation
  // selection and map changes have finished updating the logical roster.
  let jerseyQueued = false, jerseyClosed = false;
  function queueJerseys() {
    if (jerseyQueued || jerseyClosed) return;
    jerseyQueued = true;
    queueMicrotask(() => {
      jerseyQueued = false;
      if (jerseyClosed) return;
      const phase = matchFlowSystem?.state.phase;
      const assignments = phase === 'formation'
        ? [...(formationPositionSystem?.state.assignments.values() ?? [])]
        : phase === 'shootout' ? Object.values(shootoutSystem?.state.orders ?? {}).flat()
          : phase === 'match' ? matchFlowSystem?.state.lineup?.assignments ?? [] : [];
      avatars.syncJerseys(assignments);
      for (const session of playerAccess?.sessions?.sessions?.values() ?? []) session.originalJerseyNumber = null;
      for (const assignment of assignments) {
        const session = playerAccess?.sessions.get(assignment.playerId);
        if (session) session.originalJerseyNumber = avatars.getOriginalNumber(assignment.playerId);
      }
    });
  }
  for (const event of ['onGameTick', 'onPlayerInputChange', 'onPlayerTeamChange',
    'onPlayerJoin', 'onPlayerLeave', 'onStadiumChange', 'onGameStart', 'onGameEnd']) {
    const previous = this[event];
    this[event] = (...args) => {
      try { return previous?.apply(this, args); } finally { queueJerseys(); }
    };
  }
  const jerseyFinalize = this.finalize;
  this.finalize = (...args) => { jerseyClosed = true; return jerseyFinalize.apply(this, args); };

  for (const event of ['onPositionsReset', 'onGameStart', 'onGameStop', 'onStadiumChange']) {
    const previous = this[event];
    this[event] = (...args) => {
      if (event === 'onGameStop' || event === 'onStadiumChange') pendingGoalDifference = null;
      goalAvatarSystem.resetAll();
      return previous?.apply(this, args);
    };
  }
  for (const [event, method] of [['onGameTick', 'handleGameTick'],
    ['onPlayerBallKick', 'handlePlayerBallKick'],
    ['onCollisionDiscVsDisc', 'handleCollisionDiscVsDisc']]) {
    const previous = this[event];
    this[event] = (...args) => {
      goalAvatarSystem[method](...args);
      const result = previous?.apply(this, args);
      if (event === 'onGameTick') {
        (API.Utils?.runAfterGameTick ?? queueMicrotask)(() => goalAvatarSystem.captureBallMotion());
      }
      return result;
    };
  }


  let ballWarningClosed = false;
  const restartBallWarning = createRestartBallWarningSystem({
    getRoom: () => this.room,
    getWinStreak: () => matchFlowSystem?.state.winStreak,
    colors: throwInSystem?.settings.ballColors,
    getRestart: () => {
      if (ballWarningClosed || closedGameplay() || shootoutSystem?.isActive()) return null;
      const phase = this.currentMapType;
      if (!['match', 'little_match'].includes(phase)) return null;
      const penalty = penaltySystem?.state.restart;
      if (penalty) {
        const rate = penaltySystem.settings.ticksPerSecond;
        const preparationTicks = Math.round(penaltySystem.settings.waitSeconds * rate);
        return { teamId: penalty.teamId, ticksPerSecond: rate,
          elapsedTicks: penalty.phase === 'waiting' ? preparationTicks - penalty.remainingTicks
            : penalty.phase === 'ready'
              ? preparationTicks + Math.round(penaltySystem.settings.takeSeconds * rate) - penalty.takeTicks : null,
          remainingTicks: penalty.phase === 'ready' ? penalty.takeTicks : null };
      }
      for (const system of [throwInSystem, cornerSystem, goalKickSystem, freeKickSystem]) {
        const restart = system?.state.restart;
        if (!restart) continue;
        // A throw-in remains tracked until it crosses the sideline, but its
        // first valid touch has already released the ball and its colour.
        if (system === throwInSystem && restart.stage === 'entering') continue;
        const rate = system.settings.ticksPerSecond;
        return { teamId: restart.teamId, ticksPerSecond: rate,
          elapsedTicks: restart.elapsedTicks,
          remainingTicks: Math.round(system.settings.takeTimeoutSeconds * rate) - restart.elapsedTicks };
      }
      return null;
    },
  });
  for (const event of ['onGameTick', 'onPlayerBallKick', 'onCollisionDiscVsDisc', 'onTeamGoal',
    'onPositionsReset', 'onGameStart', 'onGameStop', 'onGameEnd', 'onStadiumChange',
    'onPlayerLeave', 'onPlayerTeamChange', 'onGamePauseChange', 'onOperationReceived']) {
    const previous = this[event];
    this[event] = (...args) => {
      try { return previous?.apply(this, args); }
      finally { restartBallWarning.sync(); }
    };
  }
  const warningFinalize = this.finalize;
  this.finalize = (...args) => {
    ballWarningClosed = true;
    restartBallWarning.resetAll();
    return warningFinalize.apply(this, args);
  };

  // Track the callback origin of synchronized API writes. Fake joins/leaves
  // must never be nested inside the native collision/goal solver.
  for (const name of ['onGameStart', 'onGameStop', 'onGameEnd', 'onStadiumChange']) {
    const handler = this[name];
    this[name] = (...args) => { centerBallSystem.cancel(); return handler?.apply(this, args); };
  }
  let resourceSweepTicks = 0;
  if (ballCurveSystem?.observeChargeBarOperation) {
    const previous=this.onOperationReceived;
    this.onOperationReceived=(...args)=>{
      ballCurveSystem.observeChargeBarOperation(...args);
      return previous?.apply(this,args);
    };
  }
  for (const event of ['onGameTick', 'onPlayerBallKick', 'onTeamGoal', 'onPositionsReset',
    'onCollisionDiscVsDisc', 'onCollisionDiscVsSegment', 'onCollisionDiscVsPlane',
    'onGameStart', 'onGameStop', 'onGameEnd', 'onStadiumChange', 'onPlayerTeamChange',
    'onPlayerJoin', 'onPlayerLeave', 'onGamePauseChange']) {
    const previous = this[event];
    const physics = ['onGameTick', 'onPlayerBallKick', 'onTeamGoal', 'onPositionsReset',
      'onCollisionDiscVsDisc', 'onCollisionDiscVsSegment', 'onCollisionDiscVsPlane'].includes(event);
    this[event] = (...args) => {
      const invoke = () => syncDiagnostics.event(event, args, () => {
      if (physics) nativePhysicsDepth++;
      if (physics && event !== 'onGameTick') nativeSolverDepth++;
      try { return previous?.apply(this, args); }
      finally {
        if (physics) nativePhysicsDepth--;
        if (physics && event !== 'onGameTick') nativeSolverDepth--;
      }
      });
      if (event === 'onPlayerLeave') {
        try {return invoke();} finally {latestCareerByUid.prune();}
      }
      if (['onGamePauseChange','onGameStart','onGameStop','onStadiumChange'].includes(event)) performanceMonitor.resetCadence();
      if (event !== 'onGameTick') return invoke();
      // Set iteration also drains the curve queued by a penalty release.
      if (pendingCurveWrites.size) for (const flush of pendingCurveWrites) flush();
      if (++resourceSweepTicks % 60 === 0) latestCareerByUid.prune();
      return performanceMonitor.enabled ? performanceMonitor.measureTick(invoke) : invoke();
    };
  }

  // Manual mode keeps native physics, authentication and moderation available,
  // while no managed game callback can move players, write stats or change maps.
  for (const event of ['onGameTick', 'onPlayerBallKick', 'onTeamGoal', 'onPositionsReset',
    'onCollisionDiscVsDisc', 'onCollisionDiscVsSegment', 'onCollisionDiscVsPlane',
    'onPlayerInputChange', 'onGameStart', 'onGameStop', 'onGameEnd', 'onStadiumChange',
    'onGamePauseChange', 'onPlayerTeamChange']) {
    const previous = this[event];
    this[event] = (...args) => {
      if (!botEnabled) {
        if (event === 'onPlayerTeamChange') playerAccess?.handlePlayerTeamChange(...args);
        return;
      }
      const result=previous?.apply(this, args);
      return result;
    };
  }
  const managedOperationHandler = this.onOperationReceived;
  this.onOperationReceived = (...args) => {
    if (botEnabled) return managedOperationHandler?.apply(this, args);
    if (adminBans.handleOperationReceived(...args) === false) return false;
    if (playerAccess?.handleOperationReceived(...args) === false) return false;
    if (commandSystem?.handleOperationReceived(...args) === false) return false;
    if (args[0] === API.OperationType.SendChat
      && sendFormattedPlayerChat(args[1]?.byId, args[1]?.text) === false) return false;
    return true;
  };
  seasonBestEleven = require('./players/season-best-eleven.system').createSeasonBestElevenSystem({
    getRoom: () => this.room, getRepository: getPlayerDataRepository,
    getPhase: () => botEnabled ? this.currentMapType : 'manual',
    settings: options.seasonBestElevenConfig ?? require('../../config/rules/season-best-eleven.config'),
    onError: code => console.error('[BEST 11]', code),
  });
  this.seasonBestElevenSystem = seasonBestEleven;
  // Native display bots have no account session and never enter managed
  // gameplay callbacks. The ID mark is held throughout join/leave dispatch.
  for (const event of ['onPlayerJoin', 'onPlayerLeave', 'onPlayerTeamChange',
    'onPlayerAdminChange', 'onPlayerInputChange', 'onPlayerBallKick', 'onPlayerSyncChange']) {
    const previous = this[event];
    this[event] = (...args) => {
      if (seasonBestEleven.isInternal(args[0])) return;
      try { return previous?.apply(this, args); }
      finally {
        if (event === 'onPlayerJoin' || event === 'onPlayerLeave') seasonBestEleven.publishCount();
      }
    };
  }
  for (const event of ['onGameStop', 'onStadiumChange']) {
    const previous = this[event];
    this[event] = (...args) => { seasonBestEleven.clear(); return previous?.apply(this, args); };
  }
  for (const event of ['onGameTick', 'onGameStart', 'onPositionsReset']) {
    const previous = this[event];
    this[event] = (...args) => {
      const result = previous?.apply(this, args);
      seasonBestEleven.place();
      return result;
    };
  }
  const bestElevenOperations = this.onOperationReceived;
  this.onOperationReceived = (type, message, ...args) => {
    if (seasonBestEleven.isInternal(message?.byId)) return false;
    if (seasonBestEleven.isInternal(message?.playerId) && message?.byId !== 0) return false;
    return bestElevenOperations?.call(this, type, message, ...args);
  };
};
