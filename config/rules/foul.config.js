module.exports = Object.freeze({
  enabled: true,
  trackedPhases: Object.freeze(["little_match", "match"]),
  ticksPerSecond: 60,
  // Oyunculari birlestiren eksendeki yaklasma hizi (birim / fizik tick).
  // 0 her temasi kabul eder; yuksek deger hafif surtunmeleri eler.
  minImpactSpeed: 1.5,
  victimLockSeconds: 1,
  nonAttackingVictimLockSeconds: 2,
  victimMaxMoveSpeed: 0.55,
  historyLimit: 32,
  // Kart karari daha sonra bu altyapiya baglanacak. Gecerli degerler:
  // none, warning, yellow, red
  defaultSanction: "none",
});
