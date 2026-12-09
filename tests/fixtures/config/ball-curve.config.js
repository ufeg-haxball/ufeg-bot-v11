module.exports = Object.freeze({
  enabled: true,
  // Falso kararını test ederken yalnız vuruş yapan oyuncuya sonuç gösterir.
  debugAnnouncements: true,
  ballDiscId: 0,
  ticksPerSecond: 60,
  contact: Object.freeze({
    minSeconds: 0.75,
    maxSeconds: 3,
    // Oyuncu ile top arasındaki çok küçük boşluk teması bozmaz.
    tolerance: 6,
    graceTicks: 6,
  }),
  chargeBar: Object.freeze({
    enabled: true,
    // Match ve warmup haritalarında: sol uç, sağ uç, doluluk ucu.
    startDiscId: 34,
    // Referans görsel: oyuncu çapında kısa bar, siyah zemin ve düz kırmızı dolgu.
    width: 30,
    offsetY: 26,
    backgroundColor: 0x000000,
    fillColor: 0xff0000,
    // Eski ince bar: ek katman veya ek disc güncellemesi oluşturulmaz.
    layerCount: 1,
    layerSpacing: 0.5,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
  }),
  chargedKick: Object.freeze({
    // Çıkış hızı yalnız vuruş anında belirlenir; sonrası doğal damping'dir.
    minSpeedMultiplier: 1.575,
    maxSpeedMultiplier: 2.1,
    maxBallSpeed: 18,
  }),
  turn: Object.freeze({
    // Çok düşük hızda oyuncu-top temas açısındaki değişim dönüş sayılmaz.
    minPlayerSpeed: 0.08,
    // Çok küçük yön değişimleri fizik gürültüsü sayılır.
    minAngle: 0.0015,
    // Son dönüş parçası yaklaşık 2 dereceyi aşmadan falso tetiklenmez.
    triggerAngle: 0.035,
    // Oyuncunun top çevresindeki 90 derecelik birikmiş dönüşü tam güce ulaşır.
    fullAngle: Math.PI / 2,
    // Anons gerçek açıyı gösterir; yalnız aşırı fizik sapmaları burada kesilir.
    maxTrackedAngle: Math.PI,
    // Son dönüşten sonra yaklaşık 0,4 sn içinde vurulmazsa kayıt silinir.
    memoryTicks: 24,
    neutralTicksToClear: 24,
  }),
  slowdown: Object.freeze({
    sampleTicks: 12,
    // Topa çarpmanın doğal hız kaybını yavaşlama sanmamak için yalnız sert fren iptal eder.
    speedRatio: 0.45,
    minSpeedDrop: 0.65,
  }),
  spin: Object.freeze({
    // Topun toplam yön değişimi bütün süreye tek bir C2 eğrisiyle yayılır.
    // Toplam kavis bir önceki ayara göre %10 daha fazla: 15,84–79,2 derece.
    minCurveAngle: (15.84 * Math.PI) / 180,
    maxCurveAngle: (79.2 * Math.PI) / 180,
    // 0: simetrik kavis, 1: daha erken belirginleşen kavis. İki uç da C2 kalır.
    onsetBias: 0.5,
    // Bu sınır vuruşta toplam açı bütçesine uygulanır; uçuşta keskin kırpma yoktur.
    maxTurnRadiansPerTick: Math.PI / 180,
    minDurationSeconds: 2.6,
    maxDurationSeconds: 4.6,
    stopBallSpeed: 0.05,
    endOnCollision: true,
    // Pasif temas eski kuvveti bir karede kesmez; yeni vuruş ise temizler.
    collisionFadeOutSeconds: 0.35,
    // Vuruş karesindeki oyuncu-top çakışması yeni falsoyu iptal etmesin.
    kickerCollisionGraceTicks: 2,
  }),
});
