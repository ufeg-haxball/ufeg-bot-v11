const defaultConfig = require('../../../config/rules/slide.config');
const { createSlideTrailSystem } = require('./slide-trail.system');
const { launchVelocity, recoveryVelocity } = require('./replay-slide-motion');
const { normalizeLanguage, t } = require('../../i18n');
const {
  getPlayerDisplayName,
} = require('../../room/players/player-display-name');

const DIRECTION_MASK = 15;
const KICK_MASK = 16;

function getInputVector(input) {
  const x = Number(Boolean(input & 8)) - Number(Boolean(input & 4));
  const y = Number(Boolean(input & 2)) - Number(Boolean(input & 1));
  const magnitude = Math.hypot(x, y);
  return magnitude > 0 ? { x: x / magnitude, y: y / magnitude } : null;
}

function isInputAligned(input, direction, minimumDot) {
  const vector = getInputVector(input & DIRECTION_MASK);
  return Boolean(
    vector && vector.x * direction.x + vector.y * direction.y >= minimumDot,
  );
}

function directionsDiffer(first, second) {
  if (!first || !second) return false;
  return first.x * second.x + first.y * second.y < 0.999999;
}

function isPlaying(player) {
  const team =
    typeof player?.team === 'object' ? player.team?.id : player?.team;
  return team === 1 || team === 2;
}

function getDisc(room, player) {
  return player?.disc ?? room?.getPlayerDisc?.(player?.id);
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function createSlideSystem({
  getRoom,
  config: overrides = defaultConfig,
  OperationType = {},
  runAfterGameTick = (callback) => callback(),
  onSlideStart = () => {},
  onSlideBallContact = () => {},
  onSlidePlayerCollision = () => {},
  now = Date.now,
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  avatars = null,
  getLanguage = () => 'tr',
  getSession = () => null,
  getPenaltyAreas = () => null,
  getCooldownSeconds = () => null,
  isPlayerBlocked = () => false,
} = {}) {
  if (typeof getRoom !== 'function') throw new TypeError('getRoom gereklidir.');
  const config = {
    ...defaultConfig,
    ...overrides,
    trail: { ...defaultConfig.trail, ...overrides?.trail },
    replayMotion: { ...defaultConfig.replayMotion, ...overrides?.replayMotion },
  };
  const replayMotion = config.motionProfile === 'replay';
  const trail = createSlideTrailSystem({
    getRoom,
    config: config.trail,
    runAfterGameTick,
    now,
    scheduleTimeout,
    cancelTimeout,
  });
  const holdTicks = Math.max(
    1,
    Math.round(config.holdSeconds * config.ticksPerSecond),
  );
  const slideTicks = Math.max(
    1,
    Math.round(config.slideSeconds * config.ticksPerSecond),
  );
  const recoveryTicks = Math.max(
    1,
    Math.round(config.recoverySeconds * config.ticksPerSecond),
  );
  const players = new Map();
  const cooldowns = new Map();
  const syntheticInputs = new Set();
  const pendingRestores = new Map();
  let paused = false;

  function clearCooldownWarning(record) {
    if (!record?.warningVisible) return;
    cancelTimeout(record.warningTimer);
    record.warningVisible = false;
    const room = record.warningRoom;
    if (
      room !== getRoom() ||
      room?.getPlayer?.(record.player.id) !== record.player
    )
      return;
    if (avatars) avatars.clear(record.player.id, 'cooldown');
    else if (record.player.headlessAvatar === '⌛')
      room.setPlayerAvatar?.(record.player.id, record.savedAvatar, true);
  }

  function warnCooldown(player) {
    const record = cooldowns.get(player.id);
    if (!record || record.warned) return;
    record.warned = true;
    const room = getRoom();
    room?.sendAnnouncement?.(
      t(
        normalizeLanguage(getLanguage(player.id)),
        record.ownPenaltyArea ? 'slide.cooldownOwnArea' : 'slide.cooldown',
        {
          name: getPlayerDisplayName(player, getSession(player.id)),
          seconds: record.seconds,
        },
      ),
      player.id,
      0xd7d7d7,
      'normal',
      0,
    );
    record.warningRoom = room;
    record.savedAvatar = player.headlessAvatar ?? player.avatar ?? null;
    record.warningVisible = true;
    if (avatars) avatars.set(player.id, 'cooldown', '⌛');
    else room?.setPlayerAvatar?.(player.id, '⌛', true);
    record.warningTimer = scheduleTimeout(
      () => clearCooldownWarning(record),
      1500,
    );
    record.warningTimer?.unref?.();
  }

  function getCooldownRemainingSeconds(playerId) {
    const record = cooldowns.get(playerId);
    if (!record) return 0;
    const player = getRoom()?.getPlayer?.(playerId);
    const remaining = record.until - now();
    if (record.player !== player || remaining <= 0) {
      clearCooldownWarning(record);
      cooldowns.delete(playerId);
      return 0;
    }
    return remaining / 1000;
  }

  function isInOwnPenaltyArea(player, position) {
    const teamId =
      typeof player?.team === 'object' ? player.team?.id : player?.team;
    const area =
      (getPenaltyAreas() ?? config.penaltyAreas)?.[
        teamId === 1 ? 'left' : teamId === 2 ? 'right' : ''
      ];
    return Boolean(
      position &&
      area &&
      position.x >= area.minX &&
      position.x <= area.maxX &&
      position.y >= area.minY &&
      position.y <= area.maxY,
    );
  }

  function cooldownSecondsAt(player, position) {
    const seconds = Number(
      getCooldownSeconds(player, position) ?? (isInOwnPenaltyArea(player, position)
        ? config.penaltyAreaCooldownSeconds
        : config.cooldownSeconds),
    );
    return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  }

  function getLaunchWeight(tick) {
    if (tick < 0 || tick >= slideTicks || slideTicks === 1) return 0;
    return Math.sin((Math.PI * tick) / (slideTicks - 1)) ** 2;
  }

  function updateTrail(state, predictNextStep = false) {
    if (replayMotion && state.phase === 'sliding' && !state.correctionStarted) {
      const speed = state.saved?.disc?.speed;
      const magnitude = Math.hypot(speed?.x ?? 0, speed?.y ?? 0);
      if (magnitude > 0 && state.direction &&
        (speed.x * state.direction.x + speed.y * state.direction.y) / magnitude < Math.cos(2 * Math.PI / 180)) {
        state.correctionStarted = true; // Visual/debug marker, not a steering force.
        if (config.trail.pattern === 'auto') trail.setPattern(state.player.id, 'dashed');
      }
    }
    // Yön değişince iz görünen uç noktalarında sabitlenir; yeniden çizilmez.
    trail.update(state.player.id, { predictNextStep });
  }

  function getPlayerState(player) {
    let state = players.get(player.id);
    if (!state || state.player !== player) {
      state = {
        player,
        rawInput: Number(player.input) & 31,
        hasRawInput: false,
        holdTicks: 0,
        cooldownAttemptTicks: 0,
        phase: 'idle',
        remainingTicks: 0,
        requiresRelease: false,
        endPending: false,
        launchTick: 0,
        launchImpulse: 0,
        brakeTicks: 0,
        releaseTicks: 0,
        trailFinished: false,
        trailSuppressed: false,
        correctionStarted: false,
        correctionTicks: 0,
        chargeDirection: null,
        chargeDirectionChanged: false,
        slideInputDirection: null,
        ballIntervened: false,
        collidedPlayerIds: new Set(),
        revision: 0,
        saved: null,
      };
      players.set(player.id, state);
    }
    return state;
  }

  function isPlayerLocked(playerId) {
    const phase = players.get(playerId)?.phase;
    return phase === 'sliding' || phase === 'recovering';
  }

  function sendInput(room, playerId, input) {
    // fakeSendPlayerInput da host'un operasyon filtresinden geçer. Bu olay
    // oyuncunun gerçek tuş bırakması gibi kaydedilmemelidir.
    syntheticInputs.add(playerId);
    try {
      room.fakeSendPlayerInput(input, playerId);
    } finally {
      syntheticInputs.delete(playerId);
    }
  }

  function samePlayer(saved) {
    return (
      getRoom() === saved.room &&
      saved.room.getPlayer?.(saved.player.id) === saved.player
    );
  }

  function sameDisc(saved) {
    return (
      samePlayer(saved) &&
      saved.room.stadium === saved.stadium &&
      getDisc(saved.room, saved.player) === saved.disc
    );
  }

  function scheduleProperties(state, properties) {
    const saved = state.saved;
    const revision = state.revision;
    runAfterGameTick(() => {
      if (
        players.get(state.player.id) !== state ||
        state.revision !== revision ||
        state.saved !== saved ||
        !sameDisc(saved)
      )
        return;
      const values =
        typeof properties === 'function' ? properties(saved.disc) : properties;
      if (values) saved.room.setPlayerDiscProperties(state.player.id, values);
    });
  }

  function finish(state, resumeInput = true, resumeKick = false) {
    trail.finish(state.player.id);
    const saved = state.saved;
    state.revision += 1;
    state.saved = null;
    state.phase = 'idle';
    state.remainingTicks = 0;
    state.holdTicks = 0;
    state.endPending = false;
    state.launchTick = 0;
    state.launchImpulse = 0;
    state.brakeTicks = 0;
    state.releaseTicks = 0;
    state.trailFinished = false;
    state.trailSuppressed = false;
    state.correctionStarted = false;
    state.correctionTicks = 0;
    state.chargeDirection = null;
    state.chargeDirectionChanged = false;
    state.slideInputDirection = null;
    state.ballIntervened = false;
    state.collidedPlayerIds.clear();
    state.requiresRelease = Boolean(state.rawInput & KICK_MASK);
    if (!saved) return;

    const restoration = { saved };
    pendingRestores.set(state.player.id, restoration);
    runAfterGameTick(() => {
      if (pendingRestores.get(state.player.id) !== restoration) return;
      pendingRestores.delete(state.player.id);
      if (!samePlayer(saved)) return;
      if (avatars) avatars.clear(state.player.id, 'slide');
      else saved.room.setPlayerAvatar(state.player.id, saved.avatar, true);
      // Doğal toparlanma bitişinde hâlâ tutulan kick korunur. Reset/ayrılma gibi
      // kesintilerde ise yalnız yönler döner ve yanlışlıkla yeni vuruş oluşmaz.
      if (resumeInput)
        sendInput(
          saved.room,
          state.player.id,
          state.rawInput & (DIRECTION_MASK | (resumeKick ? KICK_MASK : 0)),
        );
    });
  }

  function rememberChargeDirection(state, input) {
    const direction = getInputVector(input & DIRECTION_MASK);
    if (!direction) return;
    if (directionsDiffer(state.chargeDirection, direction)) {
      state.chargeDirectionChanged = true;
    }
    state.chargeDirection = direction;
  }

  function begin(room, player, state, disc) {
    if (getCooldownRemainingSeconds(player.id) > 0) return;
    const speed = Math.hypot(disc.speed.x, disc.speed.y);
    if (speed < config.minPlayerSpeed || !(player.input & DIRECTION_MASK))
      return;
    if (
      typeof room.fakeSendPlayerInput !== 'function' ||
      typeof room.setPlayerDiscProperties !== 'function' ||
      typeof room.setPlayerAvatar !== 'function'
    )
      return;

    const pending = pendingRestores.get(player.id)?.saved;
    pendingRestores.delete(player.id);
    const inheritsRestore = pending && sameDisc(pending);
    state.saved = {
      room,
      player,
      disc,
      stadium: room.stadium,
      gravity: inheritsRestore
        ? pending.gravity
        : {
            x: Number(disc.gravity?.x) || 0,
            y: Number(disc.gravity?.y) || 0,
          },
      avatar:
        pending && samePlayer(pending)
          ? pending.avatar
          : (player.headlessAvatar ?? null),
    };
    // onGameTick, motorun kick denemesinden önce gelir. Aynı karede bir disc'e
    // vurulursa, aşağıdaki bekleyen başlangıç henüz fiziğe yazılmadan iptal edilir.
    state.phase = 'pending';
    state.remainingTicks = slideTicks;
    state.endPending = false;
    state.launchTick = 0;
    state.brakeTicks = 0;
    state.releaseTicks = 0;
    state.trailFinished = false;
    state.correctionStarted = false;
    state.correctionTicks = 0;
    // Hazırlıkta yönün değiştirilmesi fiziksel hızı aniden döndürmemeli.
    state.trailSuppressed = false;
    state.ballIntervened = false;
    state.collidedPlayerIds.clear();
    // GERÇEK momentum, kaymanın ana eksenidir. Son basılan tuşu doğrudan
    // yön seçersek oyuncu 90/180 derece aniden ışınlanmış gibi döner.
    // Input yönü kayma boyunca ancak sınırlı yön düzeltmesi sağlayabilir.
    state.direction = { x: disc.speed.x / speed, y: disc.speed.y / speed };
    state.slideInputDirection = { ...state.direction };
    state.holdTicks = 0;
    state.revision += 1;
    const revision = state.revision;
    const saved = state.saved;
    const cooldownSeconds = cooldownSecondsAt(player, disc.pos);
    const ownPenaltyArea = isInOwnPenaltyArea(player, disc.pos);
    const direction = state.direction;
    const replayLaunch = replayMotion ? launchVelocity({ ...disc.speed }, config, state.rawInput) : null;
    const initialAlongDirection =
      disc.speed.x * direction.x + disc.speed.y * direction.y;
    const physics = state.saved.stadium?.playerPhysics ?? {};
    const damping = Number(physics.damping ?? disc.damping) || 1;
    // Hız darbelerinin sin² zarfı ilk ve son kayma karesinde sıfırdır. Böylece
    // yüksek client extrapolation geçici bir kuvveti geleceğe taşıyıp sıçrama üretmez.
    // Genlik, değişmeyen input varsayımıyla hiçbir karede launchSpeed'i aşmayacak
    // şekilde çözülür; gerçek karede de aşağıdaki uygulama tekrar sınırlar.
    let baseSpeed = initialAlongDirection;
    let unitResponse = 0;
    let impulseLimit = Infinity;
    for (let tick = 0; !replayMotion && tick < slideTicks; tick += 1) {
      const weight = getLaunchWeight(tick);
      baseSpeed *= damping;
      unitResponse = damping * unitResponse + weight;
      if (unitResponse > 0.000001) {
        impulseLimit = Math.min(
          impulseLimit,
          (config.launchSpeed - baseSpeed) / unitResponse,
        );
      }
    }
    state.launchImpulse = Math.max(
      0,
      Number.isFinite(impulseLimit) ? impulseLimit : 0,
    );
    runAfterGameTick(() => {
      if (
        players.get(player.id) !== state ||
        state.revision !== revision ||
        state.saved !== saved ||
        !sameDisc(saved)
      )
        return;
      if (player.isKicking === false) {
        cancelHeldKick(state);
        return;
      }
      state.phase = 'sliding';
      state.requiresRelease = true;
      // Charge only committed slides, never a pending launch cancelled by a
      // successful native kick. Keep this ledger independent of restart resets.
      if (cooldownSeconds > 0)
        cooldowns.set(player.id, {
          player,
          until: now() + cooldownSeconds * 1000,
          seconds: cooldownSeconds,
          ownPenaltyArea,
          warned: false,
        });
      onSlideStart(player.id);
      if (players.get(player.id) !== state || state.saved !== saved ||
        state.revision !== revision || !sameDisc(saved)) return;
      if (replayMotion && replayLaunch) {
        room.setPlayerDiscProperties(player.id, replayLaunch);
      }
      // Replay coasting keeps native steering; recovery filters directions.
      sendInput(room, player.id, replayMotion ? state.rawInput : state.rawInput & KICK_MASK);
      if (avatars) avatars.set(player.id, 'slide', config.avatar);
      else room.setPlayerAvatar(player.id, config.avatar, true);
      // This callback runs after the first native physics step. Use its actual
      // velocity for the visual axis; keep the slide's physical axis unchanged.
      const actualSpeed = Math.hypot(saved.disc.speed.x, saved.disc.speed.y);
      const trailDirection = actualSpeed > 0.0001
        ? { x: saved.disc.speed.x / actualSpeed, y: saved.disc.speed.y / actualSpeed }
        : state.direction;
      trail.start(player.id, trailDirection, {
        pattern: config.trail.pattern === 'auto' && state.chargeDirectionChanged
          ? 'dashed' : undefined,
      });
      updateTrail(state, true);
    });
  }

  function applyLaunchImpulse(state) {
    scheduleProperties(state, (disc) => {
      if (state.collidedPlayerIds.size > 0 || state.launchTick >= slideTicks)
        return null;
      const weight = getLaunchWeight(state.launchTick);
      // Düzeltme başlayınca ilk kayma yönündeki itiş korunur.
      // Oyuncu sola kayıp son anda yukarı basınca sola gidiş zayıflatılmaz.
      const power =
        state.correctionStarted ||
        isInputAligned(
          state.rawInput,
          state.direction,
          config.strongInputMinDot,
        )
          ? 1
          : config.weakPowerMultiplier;
      const alongDirection =
        disc.speed.x * state.direction.x + disc.speed.y * state.direction.y;
      const impulse = Math.max(
        0,
        Math.min(
          state.launchImpulse * weight * power,
          config.launchSpeed - alongDirection,
        ),
      );
      if (impulse <= 0.000001) return null;
      return {
        xspeed: disc.speed.x + state.direction.x * impulse,
        yspeed: disc.speed.y + state.direction.y * impulse,
      };
    });
    state.launchTick += 1;
  }

  // Kaymanın son bölümünde yeni basılan yön, BAŞLANGIÇTAKİ kayma yönüyle
  // birleştirilir. Örn: önce sol, sonra yalnız yukarı => sol-yukarı çapraz.
  // Hız vektörünü yumuşakça çeviririz; dikey input yatay momentumu silemez.
  function applyLateSlideCorrection(state) {
    if (!config.slideCorrectionEnabled || !state.direction) return;
    if (state.collidedPlayerIds.size > 0) return;

    const progress = (slideTicks - state.remainingTicks) / slideTicks;
    if (progress < config.slideCorrectionStartRatio) return;

    // rawInput, native motora gönderilmeden önce korunur.
    const rawInput = state.rawInput;
    if (!(rawInput & KICK_MASK)) return;
    const input = getInputVector(rawInput & DIRECTION_MASK);
    if (!input) return;

    const forward = state.direction; // Kayma başladığındaki sabit yön.
    const side = { x: -forward.y, y: forward.x };
    const forwardInput = input.x * forward.x + input.y * forward.y;
    const sideInput = input.x * side.x + input.y * side.y;
    const backwardsInput = Math.max(0, -forwardInput);

    // Sadece ileriye basılıysa ikinci bir hareket eklenmez.
    if (Math.abs(sideInput) < 0.05 && backwardsInput < 0.05) return;

    if (!state.correctionStarted) {
      state.correctionStarted = true;
      state.correctionTicks = 0;
      // Otomatik modda kesik iz seçilebilir; gerçek yön değişince iz sonlanır.
      if (config.trail.pattern === 'auto') trail.setPattern(state.player.id, 'dashed');
    }

    state.correctionTicks += 1;
    const ramp = clamp(
      state.correctionTicks / Math.max(1, config.slideCorrectionRampTicks),
      0,
      1,
    );
    const easedRamp = ramp * ramp * (3 - 2 * ramp);

    // İki vektörü birleştir: kilitli başlangıç yönü + o anki yön tuşu.
    // Saf yukarı inputunda hedef asla saf yukarı olmaz; önceki sol korunur.
    const requestedAngle = Math.atan2(sideInput, 1 + Math.max(0, forwardInput));
    const maxAngle = Math.max(
      0,
      (config.slideCorrectionMaxAngleDegrees * Math.PI) / 180,
    );

    scheduleProperties(state, (disc) => {
      const vx = disc.speed.x;
      const vy = disc.speed.y;
      const speed = Math.hypot(vx, vy);
      if (speed <= 0.000001) return null;

      const forwardSpeed = vx * forward.x + vy * forward.y;
      const sideSpeed = vx * side.x + vy * side.y;
      // Çarpışmayla ters tarafa fırlatılmış oyuncunun yönüne müdahale etme.
      if (forwardSpeed <= 0) return null;

      // Toplam hız korunarak yön döndürülür, yana ayrıca hız yığılmaz.
      const currentAngle = Math.atan2(sideSpeed, forwardSpeed);
      const maxSideSpeed = Math.max(0, config.slideCorrectionMaxLateralSpeed);
      const lateralAngleLimit = Math.asin(clamp(maxSideSpeed / speed, 0, 1));
      const allowedAngle = Math.min(maxAngle, lateralAngleLimit);
      const targetAngle = clamp(requestedAngle, -allowedAngle, allowedAngle);
      // Darbe değerini açısal adım hesabında kullanıyoruz: düşük hızda ani
      // dönmeyi engellemek için paydada en az 2 hız birimi kabul edilir.
      const maxAngularStep =
        (config.slideCorrectionImpulse * easedRamp) / Math.max(2, speed);
      const angleDelta = clamp(
        targetAngle - currentAngle,
        -maxAngularStep,
        maxAngularStep,
      );
      const nextAngle = clamp(
        currentAngle + angleDelta,
        -allowedAngle,
        allowedAngle,
      );

      // Geriye basmak (tek başına) en fazla hafifçe frenler.
      const reverseBrake =
        backwardsInput *
        config.slideCorrectionImpulse *
        easedRamp *
        config.slideCorrectionReverseFactor;
      const nextSpeed = Math.max(0, speed - reverseBrake);
      const xspeed =
        nextSpeed *
        (forward.x * Math.cos(nextAngle) + side.x * Math.sin(nextAngle));
      const yspeed =
        nextSpeed *
        (forward.y * Math.cos(nextAngle) + side.y * Math.sin(nextAngle));

      if (Math.abs(xspeed - vx) < 0.000001 && Math.abs(yspeed - vy) < 0.000001)
        return null;
      return { xspeed, yspeed };
    });
  }

  function applySlideBrake(state) {
    const disc = state.saved?.disc;
    const speed = Math.hypot(disc?.speed?.x ?? 0, disc?.speed?.y ?? 0);
    if (speed > config.slideBrakeStartSpeed) {
      state.brakeTicks = 0;
      return;
    }
    state.brakeTicks += 1;
    scheduleProperties(state, (currentDisc) => {
      const currentSpeed = Math.hypot(currentDisc.speed.x, currentDisc.speed.y);
      if (currentSpeed <= config.slideEndSpeed) return null;
      const rampProgress = Math.min(
        1,
        state.brakeTicks / Math.max(1, config.slideBrakeRampTicks),
      );
      const eased = rampProgress * rampProgress * (3 - 2 * rampProgress);
      const nextSpeed = Math.max(
        config.slideEndSpeed,
        currentSpeed - config.slideBrakeImpulse * eased,
      );
      const scale = nextSpeed / currentSpeed;
      return {
        xspeed: currentDisc.speed.x * scale,
        yspeed: currentDisc.speed.y * scale,
      };
    });
  }

  function applyReplayRecovery(state) {
    const first = state.brakeTicks++ === 0;
    scheduleProperties(state, disc => recoveryVelocity(disc, state.rawInput, config, first));
  }

  function applyRecoverySteering(state) {
    scheduleProperties(state, (disc) => {
      const speed = Math.hypot(disc.speed.x, disc.speed.y);
      if (speed > config.recoverySteeringActivationSpeed) return null;
      const input = state.rawInput & DIRECTION_MASK;
      const dx = Number(Boolean(input & 8)) - Number(Boolean(input & 4));
      const dy = Number(Boolean(input & 2)) - Number(Boolean(input & 1));
      const magnitude = Math.hypot(dx, dy);
      if (magnitude === 0) return null;
      const progress = Math.min(
        1,
        Math.max(0, 1 - state.remainingTicks / recoveryTicks),
      );
      const eased = progress * progress * (3 - 2 * progress);
      const targetSpeed =
        config.recoveryMinMoveSpeed +
        (config.recoveryMaxMoveSpeed - config.recoveryMinMoveSpeed) * eased;
      const targetX = (dx / magnitude) * targetSpeed;
      const targetY = (dy / magnitude) * targetSpeed;
      const differenceX = targetX - disc.speed.x;
      const differenceY = targetY - disc.speed.y;
      const difference = Math.hypot(differenceX, differenceY);
      if (difference <= 0.000001) return null;
      const impulse = Math.min(config.recoverySteeringImpulse, difference);
      return {
        xspeed: disc.speed.x + (differenceX / difference) * impulse,
        yspeed: disc.speed.y + (differenceY / difference) * impulse,
      };
    });
  }

  function cancelHeldKick(state) {
    if (state.phase === 'pending') {
      // Başlangıç henüz uygulanmadı; normal vuruşa bir geri yükleme yazısı ekleme.
      state.revision += 1;
      state.saved = null;
      state.phase = 'idle';
      state.remainingTicks = 0;
      state.endPending = false;
      state.launchTick = 0;
      state.launchImpulse = 0;
      state.brakeTicks = 0;
      state.trailFinished = false;
      state.trailSuppressed = false;
      state.correctionStarted = false;
      state.correctionTicks = 0;
      state.chargeDirection = null;
      state.chargeDirectionChanged = false;
      state.slideInputDirection = null;
    }
    state.holdTicks = 0;
    state.requiresRelease = Boolean(state.rawInput & KICK_MASK);
    state.cooldownAttemptTicks = 0;
  }

  function handlePlayerBallKick(playerId) {
    if (!config.enabled) return;
    const room = getRoom();
    const player = room?.getPlayer?.(playerId);
    if (!player) return;
    const state = getPlayerState(player);
    const disc = getDisc(room, player);
    const ball = room?.getBall?.();
    const range =
      (Number(disc?.radius) || 0) +
      (Number(ball?.radius) || 0) +
      config.ballInterventionDistance;
    if (
      (state.phase === 'sliding' ||
        (state.phase === 'recovering' && !state.trailFinished)) &&
      disc?.pos &&
      ball?.pos &&
      Math.hypot(disc.pos.x - ball.pos.x, disc.pos.y - ball.pos.y) <= range
    ) {
      markBallIntervention(state, 'kick');
    }
    // Native olay adı BallKick olsa da başarıyla kicklenen bütün disc'lerde gelir.
    // Aynı basış tüketildi; yön değiştirmek ya da basılı tutmak yeniden kurmaz.
    cancelHeldKick(state);
  }

  function markBallIntervention(state, source, customData) {
    if (
      !state ||
      (state.phase !== 'sliding' &&
        !(state.phase === 'recovering' && !state.trailFinished)) ||
      state.ballIntervened
    )
      return false;
    state.ballIntervened = true;
    onSlideBallContact({
      slidingPlayerId: state.player.id,
      slidingPlayer: state.player,
      source,
      customData,
    });
    return true;
  }

  function handleCollisionDiscVsDisc(
    discId1,
    playerId1,
    discId2,
    playerId2,
    customData,
  ) {
    if (!config.enabled) return;
    for (const [discId, discPlayerId, otherPlayerId] of [
      [discId1, playerId1, playerId2],
      [discId2, playerId2, playerId1],
    ]) {
      if (
        discId !== config.ballDiscId ||
        discPlayerId != null ||
        otherPlayerId == null
      )
        continue;
      markBallIntervention(players.get(otherPlayerId), 'collision', customData);
    }
    if (playerId1 == null || playerId2 == null || playerId1 === playerId2)
      return;
    for (const [slidingPlayerId, otherPlayerId, slidingDiscId, otherDiscId] of [
      [playerId1, playerId2, discId1, discId2],
      [playerId2, playerId1, discId2, discId1],
    ]) {
      const state = players.get(slidingPlayerId);
      if (
        !state ||
        (state.phase !== 'sliding' &&
          !(state.phase === 'recovering' && !state.trailFinished)) ||
        state.collidedPlayerIds.has(otherPlayerId)
      )
        continue;
      state.collidedPlayerIds.add(otherPlayerId);
      onSlidePlayerCollision({
        slidingPlayerId,
        otherPlayerId,
        slidingDiscId,
        otherDiscId,
        slidingPlayer: getRoom()?.getPlayer?.(slidingPlayerId) ?? null,
        otherPlayer: getRoom()?.getPlayer?.(otherPlayerId) ?? null,
        customData,
      });
    }
  }

  function handleOperationReceived(type, message) {
    if (
      !config.enabled ||
      OperationType.SendInput === undefined ||
      type !== OperationType.SendInput
    )
      return true;
    const player = getRoom()?.getPlayer?.(message.byId);
    if (!player || syntheticInputs.has(player.id)) return true;
    const state = getPlayerState(player);
    state.rawInput = Number(message.input) & 31;
    state.hasRawInput = true;
    if (!(state.rawInput & KICK_MASK)) {
      state.cooldownAttemptTicks = 0;
      state.requiresRelease = false;
      state.holdTicks = 0;
      if (state.phase === 'idle') {
        state.chargeDirection = null;
        state.chargeDirectionChanged = false;
      }
    }
    const requestedDirection = getInputVector(state.rawInput & DIRECTION_MASK);
    if (
      state.phase === 'pending' &&
      requestedDirection &&
      directionsDiffer(state.slideInputDirection, requestedDirection)
    ) {
      // Fizik henüz başlamadı: yönü değiştirmek yerine sadece talebi kaydet.
      state.chargeDirectionChanged = true;
    }
    if (state.phase === 'sliding') {
      if (replayMotion && !state.correctionStarted && requestedDirection &&
        directionsDiffer(state.direction, requestedDirection)) {
        state.correctionStarted = true;
        if (config.trail.pattern === 'auto') trail.setPattern(player.id, 'dashed');
      }
      // Native steering stays enabled during replay coasting; smooth locks it.
      message.input = replayMotion ? state.rawInput : state.rawInput & KICK_MASK;
    } else if (state.phase === 'recovering') {
      message.input = state.rawInput & KICK_MASK;
    } else if (state.requiresRelease)
      message.input = state.rawInput & DIRECTION_MASK;
    if (
      state.phase === 'idle' &&
      !state.requiresRelease &&
      state.rawInput & KICK_MASK
    ) {
      rememberChargeDirection(state, state.rawInput);
    }
    return true;
  }

  function handleGameTick({ allowNewSlides = true } = {}) {
    trail.handleGameTick();
    if (!config.enabled || paused) return;
    const room = getRoom();
    if (!room?.gameState || room.gameState.state === 3) {
      resetAll({
        clearTrails: !room?.gameState || room.gameState.state === 3,
        restoreTrails: false,
      });
      return;
    }
    const livePlayers = Array.isArray(room.players)
      ? room.players
      : (room.getPlayerList?.() ?? []);
    for (const player of livePlayers) {
      const state = getPlayerState(player);
      const disc = getDisc(room, player);
      if (
        !isPlaying(player) ||
        isPlayerBlocked(player.id) ||
        !disc?.speed ||
        (state.saved && !sameDisc(state.saved))
      ) {
        finish(state, false);
        players.delete(player.id);
        continue;
      }
      if (isPlayerLocked(player.id)) {
        if (state.phase === 'sliding' && state.endPending) {
          // Son kayma fiziği bir önceki tick'te tam kontrollerle tamamlandı.
          // Yeni fizik adımı başlamadan toparlanmaya geçip yönleri şimdi kilitle.
          // Yön kilitlenir fakat kalan kayma momentumu doğal damping ile devam eder.
          // İzi hemen sabitlemeyiz; oyuncu gerçekten yavaşlayana kadar takip eder.
          state.phase = 'recovering';
          state.remainingTicks = recoveryTicks;
          state.endPending = false;
          state.brakeTicks = 0;
          state.revision += 1;
          sendInput(room, player.id, state.rawInput & KICK_MASK);
          if (replayMotion) applyReplayRecovery(state);
          else applySlideBrake(state);
          updateTrail(state, true);
          continue;
        }
        state.remainingTicks -= 1;
        if (state.phase === 'sliding') {
          if (replayMotion) {
            state.releaseTicks = state.rawInput & DIRECTION_MASK ? 0 : state.releaseTicks + 1;
            if (state.releaseTicks >= config.replayMotion.releaseDirectionTicks) state.remainingTicks = 0;
          } else applyLaunchImpulse(state);
          // Launch işlemi önce sıraya alınır, düzeltme en son mevcut hıza eklenir.
          if (!replayMotion) applyLateSlideCorrection(state);
        }
        if (state.phase === 'sliding' && state.remainingTicks <= 0) {
          // Bu tick son kayma fiziğidir. Yönleri şimdi kesmeyiz; toparlanma
          // kilidi bir sonraki tick'in başında uygulanır.
          state.remainingTicks = 0;
          state.endPending = true;
        } else if (state.phase === 'recovering' && state.remainingTicks <= 0) {
          finish(state, true, true);
          continue;
        }
        if (state.phase === 'recovering') {
          const speed = Math.hypot(disc.speed.x, disc.speed.y);
          if (replayMotion) {
            applyReplayRecovery(state);
            if (!state.trailFinished && speed <= config.slideEndSpeed) {
              trail.finish(player.id, { predictNextStep: true });
              state.trailFinished = true;
            } else if (!state.trailFinished) updateTrail(state, true);
            continue;
          }
          if (!state.trailFinished) {
            if (speed <= config.slideEndSpeed) {
              trail.finish(player.id, { predictNextStep: true });
              state.trailFinished = true;
              // Segment burada zemine bırakılır; ayakkabı avatarı normal
              // kontrol tamamen geri gelene kadar korunur.
            } else {
              applySlideBrake(state);
              updateTrail(state, true);
            }
          }
          if (state.trailFinished) applyRecoverySteering(state);
        }
        if (state.phase === 'sliding') updateTrail(state, true);
        continue;
      }
      if (state.phase === 'pending') continue;
      if (!allowNewSlides) {
        state.holdTicks = 0;
        state.cooldownAttemptTicks = 0;
        state.chargeDirection = null;
        continue;
      }
      const input = Number(player.input) & 31;
      if (!state.hasRawInput) state.rawInput = input;
      if (input & KICK_MASK && player.isKicking === false) {
        cancelHeldKick(state);
        continue;
      }
      if (state.requiresRelease || !(input & KICK_MASK)) {
        state.cooldownAttemptTicks = 0;
        state.holdTicks = 0;
        state.chargeDirection = null;
        state.chargeDirectionChanged = false;
        continue;
      }
      if (getCooldownRemainingSeconds(player.id) > 0) {
        state.cooldownAttemptTicks = Math.min(
          holdTicks,
          state.cooldownAttemptTicks + 1,
        );
        if (state.cooldownAttemptTicks >= holdTicks) warnCooldown(player);
        // Do not filter input: ordinary movement and ball kicks stay available.
        // A held key cannot pre-charge the next slide during its cooldown.
        state.holdTicks = 0;
        state.chargeDirection = null;
        state.chargeDirectionChanged = false;
        continue;
      }
      state.cooldownAttemptTicks = 0;
      rememberChargeDirection(state, state.rawInput);
      state.holdTicks = Math.min(holdTicks, state.holdTicks + 1);
      if (state.holdTicks >= holdTicks) begin(room, player, state, disc);
    }
  }

  function handlePlayerLeave(playerOrId, { preserveCooldown = false } = {}) {
    const playerId =
      typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    clearCooldownWarning(cooldowns.get(playerId));
    if (!preserveCooldown) cooldowns.delete(playerId);
    const state = players.get(playerId);
    if (state) {
      // Yarım kalan bir kaymanın anlık çizilmiş izi takım/oyuncu değişiminde
      // zemine bırakılmaz; önce aktif slotu temizleriz.
      trail.hide(playerId);
      finish(state, false);
      players.delete(playerId);
    }
  }

  function handlePlayerTeamChange(playerId) {
    handlePlayerLeave(playerId, { preserveCooldown: true });
  }

  function handleGamePauseChange(value) {
    paused = Boolean(value);
  }

  function resetAll({
    clearTrails = true,
    restoreTrails = true,
    clearCooldowns = false,
  } = {}) {
    for (const record of cooldowns.values()) clearCooldownWarning(record);
    for (const state of players.values()) {
      // Gol/pozisyon sıfırlamasında eski, tamamlanmış izler korunabilir; fakat
      // sıfırlama anında hâlâ hareket eden kaymanın yarım izi bırakılmaz.
      if (!clearTrails && isPlayerLocked(state.player.id)) {
        trail.hide(state.player.id);
      }
      finish(state);
    }
    players.clear();
    if (clearCooldowns) cooldowns.clear();
    if (clearTrails) trail.resetAll();
    else if (restoreTrails) trail.restoreAfterPositionsReset();
    paused = false;
  }

  function getState() {
    return {
      paused,
      players: new Map(
        [...players].map(([id, state]) => [
          id,
          {
            phase: state.phase,
            cooldownRemainingSeconds: getCooldownRemainingSeconds(id),
            holdTicks: state.holdTicks,
            remainingTicks: state.remainingTicks,
            requiresRelease: state.requiresRelease,
            rawInput: state.rawInput,
            launchTick: state.launchTick,
            launchImpulse: state.launchImpulse,
            brakeTicks: state.brakeTicks,
            trailFinished: state.trailFinished,
            trailSuppressed: state.trailSuppressed,
            correctionStarted: state.correctionStarted,
            correctionTicks: state.correctionTicks,
            direction: state.direction ? { ...state.direction } : null,
            ballIntervened: state.ballIntervened,
            collidedPlayerIds: [...state.collidedPlayerIds],
          },
        ]),
      ),
    };
  }

  return {
    getState,
    getCooldownRemainingSeconds,
    replacePlayer(oldId, newId) {
      handlePlayerLeave(oldId, { preserveCooldown: true });
      const record = cooldowns.get(oldId);
      if (record) {
        cooldowns.delete(oldId);
        record.player = getRoom()?.getPlayer?.(newId);
        cooldowns.set(newId, record);
      }
    },
    isPlayerLocked,
    handleGameTick,
    handleOperationReceived,
    handlePlayerBallKick,
    handleCollisionDiscVsDisc,
    handlePlayerLeave,
    handlePlayerTeamChange,
    handleGamePauseChange,
    resetAll,
  };
}

module.exports = { createSlideSystem };
