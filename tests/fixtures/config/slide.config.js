module.exports = Object.freeze({
  enabled: true,
  motionProfile: 'smooth',
  ticksPerSecond: 60,
  ballDiscId: 0,
  ballInterventionDistance: 4,
  holdSeconds: 0.75,
  slideSeconds: 0.2,
  recoverySeconds: 2.5,
  // Kısa kaymayı ağır hissettirmeden başlatan kontrollü tepe hız.
  launchSpeed: 5,
  // Kayma yönü başladığı anda kilitlenir. Oyuncu aynı yönü tutarsa tam,
  // bırakır veya başka yöne basarsa daha zayıf bir kayma darbesi alır.
  weakPowerMultiplier: 0.65,
  strongInputMinDot: 0.5,
  // Kayma eksenini bozmadan yön tuşlarına çok küçük bir yanal düzeltme payı verir.
  slideSteeringImpulse: 0.012,
  minPlayerSpeed: 0.25,
  // Doğal yavaşlamanın sonundaki uzun sürünmeyi kısa, yumuşak bir fren kuyruğu
  // ile bitirir. Konum veya gravity yazılmaz; yalnız mevcut hız aynı eksende azalır.
  slideBrakeStartSpeed: 1.4,
  slideEndSpeed: 0.6,
  slideBrakeImpulse: 0.02,
  slideBrakeRampTicks: 6,
  // Toparlanma doğal damping ile yavaşlar. Hız bu sınırın altına düşünce oyuncunun
  // istediği yöne küçük, extrapolation-dostu hız darbeleriyle kalkış desteği verilir.
  recoverySteeringActivationSpeed: 1.2,
  recoverySteeringImpulse: 0.02,
  // Ayağa kalkarken yön tuşlarıyla ağır hareket; süre boyunca yumuşakça açılır.
  recoveryMinMoveSpeed: 0.25,
  recoveryMaxMoveSpeed: 0.75,
  avatar: '👟',
  trail: Object.freeze({
    enabled: true,
    // Yalnız görsel segmentleri açıp kapatır; kayma fiziği bundan etkilenmez.
    visible: true,
    // 37 mevcut + 18*4 iz disc'i + 21 oyuncu = 130; native 255 sınırının altında.
    // Dolu havuzda eski iz erken silinmez; süresi bitince yuva yeniden kullanılır.
    slotCount: 18,
    reservedPlayerCount: 21,
    // Bu yalnızca görsel izin emniyet sınırıdır; gerçek uzunluk oyuncunun
    // kayarken aldığı mesafeyi geçmez.
    length: 140,
    widthRadiusMultiplier: 2,
    // Referans videodaki izin merkezinden örneklenen koyu yeşil (#608551).
    color: 0x608551,
    lifetimeSeconds: 30,
    hiddenPosition: Object.freeze({ x: 0, y: -2000 }),
  }),
});
