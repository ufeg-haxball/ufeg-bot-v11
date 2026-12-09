module.exports = Object.freeze({
  enabled: true,
  ticksPerSecond: 60,
  takeTimeoutSeconds: 20,
  takeWarningSeconds: 5,
  trackedPhases: Object.freeze(["match"]),
  ballDiscId: 0,
  field: require('./pitch.config').field,
  spots: Object.freeze({
    leftTop: Object.freeze({ x: -1450, y: -200 }),
    leftBottom: Object.freeze({ x: -1450, y: 200 }),
    rightTop: Object.freeze({ x: 1450, y: -200 }),
    rightBottom: Object.freeze({ x: 1450, y: 200 }),
  }),
  areas: require('./pitch.config').penaltyAreas,
  kickDistance: 4,
  kickMask: 16,
  chargedKick: Object.freeze({
    enabled: true,
    // Only goal kicks with an open charge bar use this range profile.
    // Field progress: own goal = 0, halfway = 0.5, opposite goal = 1.
    // Hedef ilerleme şarj oranına doğrusal bağlı:
    // p = 0.5651 + 0.2678 * r (r = 0 -> 0.5651, 1 -> 0.8329).
    // r < 0 (bar açılmadan vuruş) aynı doğruyla aşağı uzar: ct=0 -> ~12.5.
    minTargetProgress: 0.5651,
    halfTargetProgress: 0.6990,
    fullTargetProgress: 0.8329,
    // A small bar must not become weaker than the native uncharged kick.
    minSpeedMultiplier: 1.25,
    // V11 replay'inde 10 kale vuruşunun 6'sı tam 23.48 hızında doygunlaşıyor.
    maxBallSpeed: 23.48,
    // Serbest vuruş = kale vuruşu aralık hızı x 0.818; normal şarjlı hız alt sınırdır.
    // Replay doğrulaması (yaklaşık): düşük şarjda 16.68 x 0.818 = 13.65 (13.53–13.73).
    // Tam şarjda 23.48 x 0.818 = 19.21; replay'de 20 vuruşun 9'u tam 19.21.
    freeKickScale: 0.818,
  }),
  defenderBarrier: Object.freeze({
    enabled: true,
    redSegmentColors: Object.freeze([0x100000, 0x200000, 0x300000]),
    blueSegmentColors: Object.freeze([0x500000, 0x600000, 0x700000]),
    redFlag: 2,
    blueFlag: 4,
    // Sol kale bariyeri c2, sag kale bariyeri c3 ile ayrilir. Boylece gecici
    // oyuncu biti yalnizca aktif kale alanindaki segmentlerle carpisir.
    redGoalDefenderFlag: 1073741824,
    blueGoalDefenderFlag: -2147483648,
  }),
  announcementColor: 0xd7d7d7,
  historyLimit: 32,
});
