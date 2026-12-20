'use strict';

/*
 * Falso modeli (referans replay'lerdeki 57 falso olayından kalibre edildi).
 *
 * Referansta falso şöyle çalışıyor:
 *  1. Vuruş anında bir kez, topa SABİT bir yanal gravity vektörü verilir.
 *     Vektör vuruş yönüne 90 derece diktir, büyüklüğü ve yönü uçuş boyunca değişmez.
 *     (57 olayın hepsinde yön değişimi 0.000 derece, ilk hızla açı 90 +- 5 derece.)
 *  2. Büyüklük G, oyuncunun vuruştan hemen önceki son 3 tick'te top çevresinde
 *     döndüğü açıyla doğrusal orantılıdır: G = 0.00463 * derece (R2 = 0.98, medyan hata %4.5).
 *     Şarj oranından (r = 0.05) ve top hızından (r = -0.04) bağımsızdır.
 *  3. Yön, aynı 3 tick'lik dönüşün işaretidir (57/57 uyuşma).
 *  4. Top yavaşladıkça aynı G daha çok açı döndürür; bu yüzden kavis uçuşun sonuna
 *     doğru artar. Taper veya çan eğrisi yoktur.
 *  5. Falso şu durumlarda biter: top ilk atış yönünde ~3.05 hızın altına düşerse
 *     (doğal bitiş, gerçek süreye ortalama 4 tick hata), ya da çarpışma/başka vuruşta
 *     gravity ANINDA sıfırlanır (48 olayın 48'inde sönümleme yok).
 *
 * Bu modül saf fonksiyonlardır; oda, disc veya zamanlayıcı bilmez.
 */

const DEFAULTS = Object.freeze({
  ticksPerSecond: 60,
  // G = gravityPerDegree * (son turnWindowTicks tick'teki net temas açısı değişimi, derece)
  gravityPerDegree: 0.00463,
  turnWindowTicks: 3,
  // Referansta en küçük anlamlı falso 0.5 derece (G ~ 0.002) idi; bunun altı gürültüdür.
  minTurnDegrees: 0.25,
  // Referansta (normal/korner/serbest vuruş) gözlenen en büyük G 0.056 idi.
  maxGravity: 0.056,
  // Kale vuruşlarında katsayı 0.57 kat daha küçük (0.00264 / 0.00463).
  goalKickGravityScale: 0.57,
  // İlk atış yönündeki hız bileşeni bunun altına inince falso biter.
  minForwardSpeed: 3.05,
  // Güvenlik sınırı; referansta en uzun doğal falso 2.98 sn sürdü.
  maxDurationSeconds: 3.2,
});

function normalizeVector(vector) {
  const length = Math.hypot(vector?.x ?? 0, vector?.y ?? 0);
  if (!(length > 1e-9)) return null;
  return { x: vector.x / length, y: vector.y / length };
}

/**
 * Vuruş anında bir kez çağrılır.
 *
 * @param {object} input
 * @param {number[]} input.turnDeltasRad  Son tick'lerdeki işaretli temas açısı değişimleri (radyan).
 * @param {{x:number,y:number}} input.launchVelocity  Vuruş sonrası top hızı (yönü yeter).
 * @param {boolean} [input.isGoalKick]
 * @returns {null | {gravity:{x:number,y:number}, magnitude:number, direction:1|-1,
 *                   turnDegrees:number, launchDirection:{x:number,y:number}}}
 */
function computeFalso(input, config = DEFAULTS) {
  const cfg = { ...DEFAULTS, ...config };
  const launchDirection = normalizeVector(input.launchVelocity);
  if (!launchDirection) return null;

  const window = (input.turnDeltasRad ?? []).slice(-cfg.turnWindowTicks);
  const net = window.reduce((sum, delta) => sum + delta, 0);
  const turnDegrees = (Math.abs(net) * 180) / Math.PI;
  if (turnDegrees < cfg.minTurnDegrees) return null;

  const direction = net > 0 ? 1 : -1;
  const scale = input.isGoalKick ? cfg.goalKickGravityScale : 1;
  const magnitude = Math.min(cfg.maxGravity, cfg.gravityPerDegree * turnDegrees * scale);

  // Dönüş işareti + ise hız vektörünün +90 derece döndürülmüşü (-uy, ux) yönünde.
  const gravity = {
    x: -launchDirection.y * direction * magnitude,
    y: launchDirection.x * direction * magnitude,
  };
  return { gravity, magnitude, direction, turnDegrees, launchDirection };
}

/**
 * Her tick çağrılır. Doğal bitişi söyler; çarpışma/vuruş bitişini oda kodu ayrıca,
 * sönümlemesiz (anında) uygulamalıdır.
 */
function shouldEndFalso({ velocity, launchDirection, elapsedTicks }, config = DEFAULTS) {
  const cfg = { ...DEFAULTS, ...config };
  const forwardSpeed = velocity.x * launchDirection.x + velocity.y * launchDirection.y;
  return (
    forwardSpeed < cfg.minForwardSpeed ||
    elapsedTicks >= Math.round(cfg.maxDurationSeconds * cfg.ticksPerSecond)
  );
}

module.exports = { DEFAULTS, computeFalso, shouldEndFalso };
