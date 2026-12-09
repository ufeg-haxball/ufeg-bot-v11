module.exports = Object.freeze({
  // false yapilirsa oda, hesap ve takim sistemleri calismaya devam eder;
  // yalnizca futbol kurallarinin otomatik mudahaleleri kapanir.
  enabled: true,
  features: Object.freeze({
    offside: true,
    foul: true,
    slide: true,
    ballCurve: true,
    // Asagidaki anahtarlar simdiden ayrildi. Sistemleri eklendiginde ayni
    // merkezden yonetilecekler.
    throwIn: true,
    corner: true,
    goalKick: true,
    freeKick: true,
    penalty: true,
    referee: true,
  }),
});
