module.exports = Object.freeze({
  enabled: true,
  ticksPerSecond: 60,
  ballDiscId: 0,
  ballInterventionDistance: 4,
  // Replay measurements: one velocity impulse, then native coasting.
  // 'smooth' retains the previous distributed-impulse profile if needed.
  motionProfile: 'replay',
  holdSeconds: 0.55,
  slideSeconds: 23 / 60,
  recoverySeconds: 2.5,
  // Match cooldowns.
  cooldownSeconds: 30,
  penaltyAreaCooldownSeconds: 10,
  penaltyAreas: require('./free-kick.config').penaltyAreas,
  launchSpeed: 6.4,
  // Approximation fitted to the two supplied replays; not their source code.
  replayMotion: Object.freeze({
    speedScale: 2.2968373651613634,
    speedOffset: 1.1150102749451263,
    // Four slow entries show +3 on a cardinal axis, or +2 on both diagonal
    // axes. The 1.5 branch boundary is an estimate between the observed groups.
    lowSpeedLimit: 1.5,
    lowCardinalBoost: 3,
    lowDiagonalBoost: 2,
    // Fixed-tick fit to 4,468 clean recovery velocity components. This replaces
    // the other bot's irregular write timing with one deterministic update.
    recoveryMultiplier: 0.8484810559508412,
    recoveryInputImpulse: 0.01865401837789375,
    firstBrakeDivisor: 1.2,
    releaseDirectionTicks: 2,
  }),
  // Kayma yönü, tetiklendiği andaki gerçek hız vektöründen alınır.
  // Böylece son anda tuş değiştirmek eski momentumu bir anda silemez.
  // The settings below describe the optional 'smooth' profile. Replay power
  // follows entry momentum; a separate binary weak/strong factor was unproven.
  weakPowerMultiplier: 0.6,
  strongInputMinDot: 0.6,
  // Eski ayar: geriye dönük uyumluluk için tutulur.
  slideSteeringImpulse: 0.009,
  // Kaymanın yaklaşık ilk %30'undan sonra kontrollü yan atılım başlar.
  // İleri momentum korunur, yan açı her kare sınırlandırılır.
  slideCorrectionEnabled: true,
  slideCorrectionStartRatio: 0.3,
  // Yön tuşu bırakılan eski kayma yönü momentum olarak korunur.
  // Son basılan yön, eski yöne eklenir ve kontrollü bir çapraz rota oluşur.
  slideCorrectionImpulse: 0.22,
  slideCorrectionMaxLateralSpeed: 2.1,
  slideCorrectionMaxAngleDegrees: 30,
  slideCorrectionReverseFactor: 0.6,
  slideCorrectionRampTicks: 4,
  minPlayerSpeed: 0.25,
  // Doğal yavaşlamanın sonundaki uzun sürünmeyi kısa, yumuşak bir fren kuyruğu
  // ile bitirir. Konum veya gravity yazılmaz; yalnız mevcut hız aynı eksende azalır.
  slideBrakeStartSpeed: 1.5,
  slideEndSpeed: 0.65,
  slideBrakeImpulse: 0.024,
  slideBrakeRampTicks: 8,
  // Toparlanma doğal damping ile yavaşlar. Hız bu sınırın altına düşünce oyuncunun
  // istediği yöne küçük, extrapolation-dostu hız darbeleriyle kalkış desteği verilir.
  recoverySteeringActivationSpeed: 1.25,
  recoverySteeringImpulse: 0.022,
  // Ayağa kalkarken yön tuşlarıyla ağır hareket; süre boyunca yumuşakça açılır.
  recoveryMinMoveSpeed: 0.28,
  recoveryMaxMoveSpeed: 0.8,
  avatar: '👟',
  trail: Object.freeze({
    enabled: true,
    // Yalnız görsel segmentleri açıp kapatır; kayma fiziği bundan etkilenmez.
    visible: true,
    // Kayıtta görülen geometri: her iz için 4 ghost disc / 2 düz joint.
    // Odanın mevcut haritalarıyla uyumluluğu ve ağ yükünü korur.
    slotCount: 18,
    segmentCount: 1,
    pattern: 'solid',
    // İSTEĞE BAĞLI kesik çizgi: segmentCount: 3, slotCount: 12,
    // pattern: 'auto' (yana dönüşte kesik) veya 'dashed' (hep kesik).
    dashDutyCycle: 0.7,
    reservedPlayerCount: 30,
    // Bu yalnızca görsel izin emniyet sınırıdır; gerçek uzunluk oyuncunun
    // kayarken aldığı mesafeyi geçmez.
    length: 120,
    widthRadiusMultiplier: 2,
    // Referans videodaki izin merkezinden örneklenen koyu yeşil (#608551).
    color: 0x608551,
    lifetimeSeconds: 30,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
  }),
});
