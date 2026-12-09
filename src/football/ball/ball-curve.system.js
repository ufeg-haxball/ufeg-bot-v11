const defaultConfig = require('../../../config/rules/ball-curve.config');
const { DEFAULTS: falsoDefaults, computeFalso, shouldEndFalso } = require('./falso-model');
const { createChargeBarSystem } = require('./charge-bar.system');
const { getGoalKickTargetSpeed, getFreeKickTargetSpeed } = require('./goal-kick-power');

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function lerp(minimum, maximum, ratio) {
  return minimum + (maximum - minimum) * ratio;
}

function vectorLength(vector) {
  return Math.hypot(Number(vector?.x) || 0, Number(vector?.y) || 0);
}

function normalizeAngle(angle) {
  let normalized = angle;
  while (normalized > Math.PI) normalized -= 2 * Math.PI;
  while (normalized < -Math.PI) normalized += 2 * Math.PI;
  return normalized;
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  if (typeof room?.getPlayerList === 'function') return room.getPlayerList();
  return [];
}

function getPlayerDisc(room, player) {
  if (player?.disc) return player.disc;
  return room?.getPlayerDisc?.(player?.id) ?? null;
}

function isPlaying(player) {
  const teamId =
    typeof player?.team === 'object' ? player.team?.id : player?.team;
  return teamId === 1 || teamId === 2;
}

function isTouchingBall(playerDisc, ball, tolerance) {
  if (!playerDisc?.pos || !ball?.pos) return false;

  const deltaX = playerDisc.pos.x - ball.pos.x;
  const deltaY = playerDisc.pos.y - ball.pos.y;
  const maximumDistance =
    (Number(playerDisc.radius) || 0) + (Number(ball.radius) || 0) + tolerance;

  return Math.hypot(deltaX, deltaY) <= maximumDistance;
}

function getContactAngle(playerDisc, ball) {
  const deltaX = playerDisc?.pos?.x - ball?.pos?.x;
  const deltaY = playerDisc?.pos?.y - ball?.pos?.y;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return null;
  if (deltaX === 0 && deltaY === 0) return null;
  return Math.atan2(deltaY, deltaX);
}

function createPlayerState() {
  return {
    contactTicks: 0,
    missedContactTicks: 0,
    speedSamples: [],
    lastContactAngle: null,
    turnSamples: [],
    lastTurnDirection: 0,
    lastTurnAmount: 0,
    lastTurnAge: Infinity,
    neutralTicks: 0,
  };
}

function resetContact(state) {
  state.contactTicks = 0;
  state.missedContactTicks = 0;
  state.speedSamples.length = 0;
  state.lastContactAngle = null;
  state.turnSamples.length = 0;
  state.lastTurnDirection = 0;
  state.lastTurnAmount = 0;
  state.lastTurnAge = Infinity;
  state.neutralTicks = 0;
}

function createBallCurveSystem({
  getRoom,
  config = defaultConfig,
  runAfterGameTick = (callback) => callback(),
  isPlayerBlocked = () => false,
  getBall = () => getRoom()?.getBall?.(),
  getBallDiscId = () => config.ballDiscId,
} = {}) {
  if (typeof getRoom !== 'function') throw new TypeError('getRoom gereklidir.');
  if (typeof runAfterGameTick !== 'function') {
    throw new TypeError('runAfterGameTick bir fonksiyon olmalıdır.');
  }

  const playerStates = new Map();
  const chargeBarDebug=config.chargeBarDebug===true
    ? require('./charge-bar-debug').createChargeBarDebug({getRoom,
      options:{...config.chargeBarDebugOptions,width:(config.chargeBar ?? defaultConfig.chargeBar).width}})
    : null;
  const chargeBar = createChargeBarSystem({
    getRoom,
    config: config.chargeBar ?? defaultConfig.chargeBar,
    runAfterGameTick,
    debug: chargeBarDebug,
  });
  let chargeBarPlayerId = null;
  let isPaused = false;
  let activeSpin = null;
  let flight = null;
  let spinBall = null;
  let pendingGravityRestore = null;
  let spinGeneration = 0;
  const spinConfig = { ...falsoDefaults, ...config.spin, ticksPerSecond: config.ticksPerSecond };
  let contactFrame = 0;

  const minimumContactTicks = Math.round(
    config.contact.minSeconds * config.ticksPerSecond,
  );
  const maximumContactTicks = Math.round(
    config.contact.maxSeconds * config.ticksPerSecond,
  );

  function getChargeRatio(state) {
    return clamp(
      (state.contactTicks - minimumContactTicks) /
        Math.max(1, maximumContactTicks - minimumContactTicks),
      0,
      1,
    );
  }

  // Set-piece vuruşları bar açılmadan da güç alır; bu yüzden oranı 0'da kırpmayız.
  // Negatif değer = eşik altı temas (ct=0 -> -minTicks/aralık).
  function getRawChargeRatio(state) {
    return clamp(
      (state.contactTicks - minimumContactTicks) /
        Math.max(1, maximumContactTicks - minimumContactTicks),
      -minimumContactTicks / Math.max(1, maximumContactTicks - minimumContactTicks),
      1,
    );
  }

  function hideChargeBar(immediate = false) {
    chargeBarPlayerId = null;
    chargeBar.hide({ immediate });
  }

  function updateChargeBar(room, ball) {
    const candidates = config.enabled
      ? getPlayers(room).filter((player) => {
          const state = playerStates.get(player.id);
          return (
            isPlaying(player) &&
            state?.contactTicks > 0 &&
            state?.contactTicks >= minimumContactTicks &&
            state.missedContactTicks <= config.contact.graceTicks &&
            getPlayerDisc(room, player)
          );
        })
      : [];
    // İki oyuncu aynı anda topa yakınken bar her karede el değiştirmez.
    let player = candidates.find(
      (candidate) => candidate.id === chargeBarPlayerId,
    );
    if (!player) {
      let nearestDistance = Infinity;
      for (const candidate of candidates) {
        const pos = getPlayerDisc(room, candidate)?.pos;
        const distance = Math.hypot(pos?.x - ball.pos.x, pos?.y - ball.pos.y);
        if (distance < nearestDistance) {
          player = candidate;
          nearestDistance = distance;
        }
      }
    }
    if (!player) {
      hideChargeBar();
      if (config.enabled && config.chargeBar?.preRoll?.enabled === true) {
        let preparing = null, mostTicks = 0, nearest = Infinity;
        for (const candidate of getPlayers(room)) {
          const state = playerStates.get(candidate.id);
          const pos = getPlayerDisc(room, candidate)?.pos;
          if (!isPlaying(candidate) || !pos || !state || state.contactTicks <= 0 ||
            state.contactTicks >= minimumContactTicks || state.missedContactTicks > config.contact.graceTicks) continue;
          const distance = Math.hypot(pos.x - ball.pos.x, pos.y - ball.pos.y);
          if (state.contactTicks > mostTicks || (state.contactTicks === mostTicks && distance < nearest)) {
            preparing = candidate; mostTicks = state.contactTicks; nearest = distance;
          }
        }
        if (preparing) chargeBar.prepare(preparing.id);
      }
      return;
    }
    chargeBarPlayerId = player.id;
    chargeBar.update(player.id, getChargeRatio(playerStates.get(player.id)));
  }

  function getPlayerState(playerId) {
    let state = playerStates.get(playerId);
    if (!state) {
      state = createPlayerState();
      playerStates.set(playerId, state);
    }
    return state;
  }

  function addSpeedSample(state, speed) {
    state.speedSamples.push(speed);
    while (state.speedSamples.length > config.slowdown.sampleTicks) {
      state.speedSamples.shift();
    }
  }

  function updateTurn(state, playerDisc, ball) {
    const windowTicks = Math.max(1, Math.floor(spinConfig.turnWindowTicks));
    // Age by physics frames, not calls: a native kick also samples this frame.
    state.turnSamples = state.turnSamples.filter(sample => contactFrame - sample.tick < windowTicks);
    const contactAngle = getContactAngle(playerDisc, ball);
    if (contactAngle !== null) {
      if (state.lastContactAngle !== null &&
          vectorLength(playerDisc?.speed) >= config.turn.minPlayerSpeed) {
        const delta = normalizeAngle(contactAngle - state.lastContactAngle);
        if (delta !== 0) {
          const latest = state.turnSamples.at(-1);
          if (latest?.tick === contactFrame) latest.delta += delta;
          else state.turnSamples.push({ tick: contactFrame, delta });
        }
      }
      state.lastContactAngle = contactAngle;
    }
    const net = state.turnSamples.reduce((sum, sample) => sum + sample.delta, 0);
    state.lastTurnDirection = Math.sign(net);
    state.lastTurnAmount = Math.abs(net);
    state.lastTurnAge = state.turnSamples.length
      ? contactFrame - state.turnSamples.at(-1).tick : Infinity;
  }

  function updatePlayerContact(room, player, ball) {
    const state = getPlayerState(player.id);
    const playerDisc = getPlayerDisc(room, player);
    if (isPlayerBlocked(player.id)) {
      resetContact(state);
      return;
    }

    if (
      !isPlaying(player) ||
      !playerDisc ||
      !isTouchingBall(playerDisc, ball, config.contact.tolerance)
    ) {
      state.missedContactTicks += 1;
      if (state.missedContactTicks > config.contact.graceTicks) {
        resetContact(state);
      }
      return;
    }

    if (state.contactTicks === 0) resetContact(state);

    state.missedContactTicks = 0;
    state.contactTicks = Math.min(maximumContactTicks, state.contactTicks + 1);
    addSpeedSample(state, vectorLength(playerDisc.speed));
    updateTurn(state, playerDisc, ball);
  }

  function isPlayerSlowing(state, currentSpeed) {
    if (state.speedSamples.length === 0) return false;

    const recentPeak = Math.max(...state.speedSamples);
    const speedDrop = recentPeak - currentSpeed;

    return (
      speedDrop >= config.slowdown.minSpeedDrop &&
      currentSpeed <= recentPeak * config.slowdown.speedRatio
    );
  }

  function scheduleBallProperties(
    room,
    properties,
    generation = spinGeneration,
  ) {
    const expectedBall = getBall();
    runAfterGameTick(() => {
      if (generation !== spinGeneration) return;
      const ball = getBall();
      if (!ball || ball !== expectedBall) return;
      const values =
        typeof properties === 'function' ? properties(ball) : properties;
      if (values) room.setDiscProperties?.(getBallDiscId(), values);
    });
  }

  function announceDecision(room, playerId, message, active = false) {
    if (
      !config.debugAnnouncements ||
      typeof room?.sendAnnouncement !== 'function'
    ) {
      return;
    }

    room.sendAnnouncement(
      active ? `🌀 FALSO AKTİF — ${message}` : `⚪ FALSO YOK — ${message}`,
      playerId,
      active ? 0x55ddff : 0xffcc66,
      'bold',
      0,
    );
  }

  function stopSpin(room = getRoom()) {
    const restoration = flight
      ? { ball: spinBall, gravity: flight.baseGravity }
      : pendingGravityRestore;
    // Eski vuruşun bekleyen gravity/hız yazıları sonraki vuruşa taşınmaz.
    spinGeneration += 1;
    activeSpin = null;
    flight = null;
    spinBall = null;
    if (!restoration) return null;
    if (getBall() !== restoration.ball) {
      pendingGravityRestore = null;
      return null;
    }

    // Gol/pozisyon sıfırlama aynı karede peş peşe gelebilir. Son sıfırlama
    // bekleyen eski gravity'yi iptal ederken geri yükleme işini devralır.
    pendingGravityRestore = restoration;
    scheduleBallProperties(room, () => {
      pendingGravityRestore = null;
      return {
        xgravity: restoration.gravity.x,
        ygravity: restoration.gravity.y,
      };
    });

    return restoration.gravity;
  }

  function getChargedKick(ball, chargeRatio, goalKick, freeKick = null, corner = false) {
    const currentSpeed = vectorLength(ball.speed);
    if (currentSpeed === 0) {
      return { targetSpeed: 0, properties: {} };
    }

    // Çarpan eğrisi 0..1 aralığında; aralık dışı (negatif) oran yalnız
    // kale/serbest vuruşun aralık hesabına gider.
    const charge = Math.max(0, Math.min(1, chargeRatio));
    const profile = corner
      ? { ...defaultConfig.chargedKick.corner, ...config.chargedKick.corner }
      : config.chargedKick;
    const exponent = Number(profile.powerExponent ?? config.chargedKick.powerExponent
      ?? defaultConfig.chargedKick.powerExponent) || 1;

    // Replay ölçümü: çarpan şarjla (r^0.85) artıyor; eski r^2 orta seviyede çok zayıftı.
    const power = Math.pow(charge, exponent);

    // Hız, top oyuncudan çıktığı anda bir kere belirlenir. Uçuşta ek itiş,
    // yapay fren veya hedef hıza çekme uygulanmaz.
    const multiplier = lerp(
      profile.minSpeedMultiplier,
      profile.maxSpeedMultiplier,
      power,
    );
    // Korner profili kendi tavanını taşıyabilir; yoksa normal tavan kullanılır.
    const speedCap = Number(profile.maxBallSpeed) > 0
      ? Number(profile.maxBallSpeed) : config.chargedKick.maxBallSpeed;
    const ordinarySpeed = Math.min(speedCap, currentSpeed * multiplier);
    const targetSpeed = freeKick
      ? getFreeKickTargetSpeed(ball, chargeRatio, ordinarySpeed, freeKick)
      : getGoalKickTargetSpeed(ball, chargeRatio, ordinarySpeed, goalKick);
    const scale = targetSpeed / currentSpeed;
    return {
      targetSpeed,
      properties: {
        xspeed: ball.speed.x * scale,
        yspeed: ball.speed.y * scale,
      },
    };
  }

  function startSpin(playerId, state, launchVelocity, baseGravity, isGoalKick) {
    const result = computeFalso({
      turnDeltasRad: state.turnSamples.map(sample => sample.delta),
      launchVelocity,
      isGoalKick,
    }, spinConfig);
    if (!result) return null;
    const totalTicks = Math.round(spinConfig.maxDurationSeconds * config.ticksPerSecond);
    activeSpin = {
      playerId,
      direction: result.direction,
      turnAmount: result.turnDegrees * Math.PI / 180,
      magnitude: result.magnitude,
      curveGravity: { ...result.gravity },
      launchDirection: { ...result.launchDirection },
      totalTicks,
      remainingTicks: totalTicks,
      elapsedTicks: 0,
      baseGravity: {
        x: Number(baseGravity?.x) || 0,
        y: Number(baseGravity?.y) || 0,
      },
      generation: spinGeneration,
    };
    return { ...activeSpin, curveGravity: { ...activeSpin.curveGravity },
      launchDirection: { ...activeSpin.launchDirection }, baseGravity: { ...activeSpin.baseGravity } };
  }

  function handlePlayerBallKick(playerId, { isSetPiece = false, goalKick = null, freeKick = null, corner = false, preserveSpeed = false } = {}) {
    const room = getRoom();
    const barWasOpen = chargeBarPlayerId === playerId;
    hideChargeBar();
    const previousBaseGravity = stopSpin(room);

    if (!config.enabled) return { activated: false, reason: 'disabled' };

    const ball = getBall();
    const player = room?.getPlayer?.(playerId);
    const playerDisc = getPlayerDisc(room, player);
    const state = playerStates.get(playerId);
    const boostUnchargedFreeKick = () => {
      // Bar acilmadan serbest vurus gucu yalniz bu uyumluluk ayariyla verilir.
      if (!config.freeKickBoostWithoutSpin || !freeKick || !ball?.speed) return;
      const nativeSpeed = vectorLength(ball.speed);
      if (!(nativeSpeed > 0)) return;
      const targetSpeed = getFreeKickTargetSpeed(ball, 0, nativeSpeed, freeKick);
      const properties = { xspeed: ball.speed.x * targetSpeed / nativeSpeed,
        yspeed: ball.speed.y * targetSpeed / nativeSpeed };
      const stadium = room?.stadium, game = room?.gameState, revision = spinGeneration;
      runAfterGameTick(() => {
        if (getRoom() === room && room?.stadium === stadium && room?.gameState === game
          && getBall() === ball && revision === spinGeneration) room?.setDiscProperties?.(getBallDiscId(), properties);
      });
    };

    if (isPlayerBlocked(playerId)) {
      if (state) resetContact(state);
      return { activated: false, reason: 'player_sliding' };
    }

    if (!ball?.speed || !playerDisc?.speed || !state) {
      boostUnchargedFreeKick();
      announceDecision(room, playerId, 'oyuncu veya top verisi bulunamadı');
      return { activated: false, reason: 'missing_state' };
    }

    // gameTick ile vuruş olayı arasında fizik ilerleyebilir. Vuruşla aynı karedeki
    // son yön değişimini kaçırmamak için temas açısını karardan hemen önce de ölç.
    updateTurn(state, playerDisc, ball);

    if (state.contactTicks === 0) {
      boostUnchargedFreeKick();
      announceDecision(room, playerId, 'temas kaydı bulunamadı');
      resetContact(state);
      return { activated: false, reason: 'no_contact' };
    }

    // Barın açıldığı eşik ile şarjlı/falsolu vuruş eşiği aynıdır.
    // Ondan önce motorun normal vuruş hızı ve düz uçuşu aynen korunur.
    // Kale vuruşu, serbest vuruş ve korner da aynı kurala tabidir: bar açılmadan
    // (temas < minSeconds) falso/güç yok. Replay'de bu vuruşlar kısa temasla da
    // falso almıştı; istenirse contact.waiveBarForSetPieces = true yapılır.
    const waivesBar = Boolean(config.contact.waiveBarForSetPieces)
      && isSetPiece && Boolean(goalKick || freeKick || corner);
    if (!waivesBar && (!barWasOpen || state.contactTicks < minimumContactTicks)) {
      boostUnchargedFreeKick();
      announceDecision(room, playerId, 'güç barı henüz açılmadı');
      resetContact(state);
      return { activated: false, reason: 'charge_not_ready' };
    }

    // HaxBall input maskesinde ilk dört bit yön tuşlarıdır. Oyuncu bar açıkken
    // yön tuşlarını bırakıp yalnız kick'e basarsa doğal pas/vuruş korunur:
    // şarj hızı ve falso uygulanmaz. Input bilgisi olmayan özel adaptörlerde eski
    // davranış sürer; gerçek node-haxball oyuncularında input her zaman sayıdır.
    const input = Number(player.input);
    if (!isSetPiece && Number.isInteger(input) && (input & 15) === 0) {
      announceDecision(room, playerId, 'yön tuşları bırakıldı, normal vuruş');
      resetContact(state);
      return { activated: false, reason: 'direction_released' };
    }

    if (!isSetPiece && isPlayerSlowing(state, vectorLength(playerDisc.speed))) {
      announceDecision(room, playerId, 'vuruş anında yavaşlama algılandı');
      resetContact(state);
      return { activated: false, reason: 'player_slowing' };
    }

    const chargeRatio = getChargeRatio(state);
    // Vurus gucu sarj oranina baglidir; falso kuvveti son uc karedeki donusten gelir.
    const speedChargeRatio = waivesBar ? getRawChargeRatio(state) : chargeRatio;
    // Penalties already calculated their own release speed. Curve must not
    // stack an ordinary charged-kick multiplier on that synchronized write.
    const { targetSpeed, properties } = preserveSpeed
      ? { targetSpeed: vectorLength(ball.speed), properties: {
          xspeed: ball.speed.x, yspeed: ball.speed.y,
        } }
      : getChargedKick(ball, speedChargeRatio, goalKick, freeKick, corner);
    const baseGravity = previousBaseGravity || ball.gravity;
    const spin = startSpin(playerId, state, {
      x: properties.xspeed, y: properties.yspeed,
    }, baseGravity, Boolean(goalKick));
    if (spin) {
      spinBall = ball;
      flight = {
        playerId,
        elapsedTicks: 0,
        baseGravity: {
          x: Number(baseGravity?.x) || 0,
          y: Number(baseGravity?.y) || 0,
        },
      };
      properties.xgravity = flight.baseGravity.x + activeSpin.curveGravity.x;
      properties.ygravity = flight.baseGravity.y + activeSpin.curveGravity.y;
    }
    // Bar hazirsa donus acisi olmasa da sarjli vurus gucu uygulanir.
    // Acik oyunda yon tuslarini birakmak yukaridaki normal vurus yolunu secer;
    // duran toplarda ise yon tuslari birakilsa da sarj gucu korunur.
    scheduleBallProperties(room, properties);

    announceDecision(
      room,
      playerId,
      spin
        ? `dönüş ${(spin.turnAmount * 180 / Math.PI).toFixed(1)}°, kuvvet ${spin.magnitude.toFixed(4)}`
        : 'son üç karede yeterli dönüş yok',
      Boolean(spin),
    );

    resetContact(state);
    return { activated: true, chargeRatio, targetSpeed, spin };
  }

  function applySpin(room, ball) {
    if (!flight || !activeSpin || !ball?.speed) return;
    flight.elapsedTicks += 1;
    activeSpin.elapsedTicks += 1;
    activeSpin.remainingTicks = activeSpin.totalTicks - activeSpin.elapsedTicks;
    // Constant world-space gravity is already synchronized at launch.
    // Only the native engine advances the velocity during flight.
    if (shouldEndFalso({
      velocity: ball.speed, launchDirection: activeSpin.launchDirection,
      elapsedTicks: activeSpin.elapsedTicks,
    }, spinConfig)) stopSpin(room);
  }

  function stopAfterCollision() {
    // Clear through the synchronized scheduler, never mutate the collision solver.
    stopSpin();
  }

  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    if (!flight || !config.spin.endOnCollision) return;
    let otherPlayerId;
    if (discId1 === getBallDiscId() && playerId1 == null) otherPlayerId = playerId2;
    else if (discId2 === getBallDiscId() && playerId2 == null) otherPlayerId = playerId1;
    else return;

    if (
      otherPlayerId === flight.playerId &&
      flight.elapsedTicks <= config.spin.kickerCollisionGraceTicks
    )
      return;
    stopAfterCollision();
  }

  function handleCollisionDiscVsSurface(discId, playerId = null) {
    if (playerId == null && flight && config.spin.endOnCollision && discId === getBallDiscId())
      stopAfterCollision();
  }

  function handleGameTick() {
    if (isPaused) return;
    const room = getRoom();
    // GamePlayState.AfterGoal / Ending: motor tick üretmeye devam eder,
    // fakat gol kutlamasında veya maç sonunda yeni şarj birikmemelidir.
    if (room?.gameState?.state === 2 || room?.gameState?.state === 3) {
      resetAll();
      return;
    }
    const ball = getBall();
    if (!ball || (flight && ball !== spinBall)) {
      resetAll();
      return;
    }

    contactFrame += 1;
    for (const player of getPlayers(room)) {
      updatePlayerContact(room, player, ball);
    }
    updateChargeBar(room, ball);
    applySpin(room, ball);
  }

  function handlePlayerLeave(playerOrId) {
    const playerId =
      typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    playerStates.delete(playerId);
    if (chargeBarPlayerId === playerId) hideChargeBar();
    // Top vuruştan sonra bağımsızdır; oyuncu ayrılınca uçuşu aniden kesilmez.
  }

  function handlePlayerTeamChange(playerId) {
    playerStates.delete(playerId);
    if (chargeBarPlayerId === playerId) hideChargeBar();
  }

  function handleGamePauseChange(paused) {
    isPaused = Boolean(paused);
  }

  function resetAll() {
    hideChargeBar(true);
    isPaused = false;
    stopSpin();
    playerStates.clear();
  }

  function getState() {
    return {
      flight: flight
        ? { ...flight, baseGravity: { ...flight.baseGravity } }
        : null,
      activeSpin: activeSpin
        ? {
            ...activeSpin,
            baseGravity: { ...activeSpin.baseGravity },
            launchDirection: { ...activeSpin.launchDirection },
            curveGravity: { ...activeSpin.curveGravity },
          }
        : null,
      players: new Map(
        [...playerStates].map(([playerId, state]) => [
          playerId,
          { ...state, speedSamples: [...state.speedSamples],
            turnSamples: state.turnSamples.map(sample => ({ ...sample })) },
        ]),
      ),
    };
  }

  return {
    ...(chargeBarDebug?{observeChargeBarOperation:chargeBarDebug.observeEvent}:{}),
    getState,
    replacePlayer(oldId, newId) {
      const { replaceMapKey, replacePlayerReferences } = require('../../room/players/player-transfer');
      replaceMapKey(playerStates, oldId, newId);
      replacePlayerReferences(activeSpin, oldId, newId);
      replacePlayerReferences(flight, oldId, newId);
      if (chargeBarPlayerId === oldId) {
        chargeBarPlayerId = newId;
        chargeBar.update(newId, getChargeRatio(playerStates.get(newId)));
      }
    },
    handleCollisionDiscVsDisc,
    handleCollisionDiscVsSurface,
    handleGameTick,
    handleGamePauseChange,
    handlePlayerBallKick,
    handlePlayerLeave,
    handlePlayerTeamChange,
    resetAll,
  };
}

module.exports = {
  createBallCurveSystem,
};
