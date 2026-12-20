module.exports = Object.freeze({
  enabled: true,
  // Falso kararını test ederken yalnız vuruş yapan oyuncuya sonuç gösterir.
  debugAnnouncements: false,
  // Salt okunur bar teşhisi; kapalıyken gözlemci ve log kancaları kurulmaz.
  chargeBarDebug: false,
  chargeBarDebugOptions: Object.freeze({
    traceIntermediate: false,
    jumpThreshold: 40,
    minReportIntervalMs: 1000,
    maxReports: 120,
  }),
  ballDiscId: 0,
  // false: falsosuz serbest vuruş normal vuruş sayılır (eski davranış: true).
  freeKickBoostWithoutSpin: false,
  ticksPerSecond: 60,
  contact: Object.freeze({
    minSeconds: 0.50,
    maxSeconds: 3.12,
    // Oyuncu ile top arasındaki çok küçük boşluk teması bozmaz.
    tolerance: 6,
    graceTicks: 6,
    // false: kale/serbest vuruş/korner da 0,50 sn temas ister (normal vuruşla aynı).
    waiveBarForSetPieces: false,
  }),
  chargeBar: Object.freeze({
    enabled: true,
    // Varsayılan sol uç; sıkıştırılmış haritalarda bar indeksleri jointlerden bulunur.
    startDiscId: 34,
    // Referans görsel: oyuncu çapında kısa bar, siyah zemin ve düz kırmızı dolgu.
    width: 30,
    offsetY: 26,
    backgroundColor: 0x000000,
    fillColor: 0xff0000,
    // Uyumluluk alanları: bar tek katmandır; ek disc oluşturulmaz.
    layerCount: 1,
    layerSpacing: 0.5,
    // Uyumluluk alanı: açılış ve kapanış anlıktır, animasyon uygulanmaz.
    transitionTicks: 0,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
    // Canlı denemede onaylanan varsayılan: açılış öncesi kısa adımlarla hazırlık.
    preRoll: Object.freeze({
      enabled: true,
      maxHop: 40,
      parkPosition: Object.freeze({ x: 0, y: 0 }),
    }),
  }),
  chargedKick: Object.freeze({
    // Çıkış hızı yalnız vuruş anında belirlenir; sonrası doğal damping'dir.
    // Referans replay (2800 birimlik saha) ölçümü: şarj oranı r=0..1 için
    //   hız çarpanı = min + (max - min) * r^powerExponent
    // (açık oyun, 38 falsolu vuruş, RMSE 0.06). Eski değerler: 1.15 / 1.8 / üs 2.
    minSpeedMultiplier: 1.06,
    maxSpeedMultiplier: 1.58,
    powerExponent: 0.85,
    maxBallSpeed: 16,
    // Korner (replay: 8 vuruş, RMSE 0.013). Aynı formül, daha yüksek çarpan.
    // Korner, 0,65 sn barı beklemeden de güçlü ve falsolu çıkar.
    corner: Object.freeze({
      minSpeedMultiplier: 1.535,
      maxSpeedMultiplier: 2.29,
      powerExponent: 0.8,
      // V11 replay'inde 17 kornerin 5'i tam 17.61 hızında doygunlaşıyor.
      maxBallSpeed: 17.61,
    }),
  }),
  turn: Object.freeze({
    // Contact-angle tracking remains gated by actual player movement.
    minPlayerSpeed: 0.1,
  }),
  slowdown: Object.freeze({
    sampleTicks: 12,
    // Topa çarpmanın doğal hız kaybını yavaşlama sanmamak için yalnız sert fren iptal eder.
    speedRatio: 0.45,
    minSpeedDrop: 0.65,
  }),
  spin: Object.freeze({
    // Fixed world-space lateral gravity, calibrated against 57 replay events.
    gravityPerDegree: 0.00463,
    turnWindowTicks: 3,
    minTurnDegrees: 0.25,
    maxGravity: 0.056,
    goalKickGravityScale: 0.57,
    minForwardSpeed: 3.05,
    maxDurationSeconds: 3.2,
    endOnCollision: true,
    kickerCollisionGraceTicks: 2,
  }),
});
