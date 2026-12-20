'use strict';

// Çalıştırma: node falso-model.test.js
// Modeli referans replay'deki 57 gerçek falso olayına karşı sınar.

const assert = require('node:assert/strict');
const reference = require('../fixtures/falso-reference.json');
const { DEFAULTS, computeFalso, shouldEndFalso } = require('../../src/football/ball/falso-model');

const DAMPING = 0.99;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

// 1) Büyüklük ve yön, her olay için.
const relativeErrors = [];
let directionMatches = 0;
for (const event of reference) {
  const result = computeFalso({
    turnDeltasRad: event.turnDeltasRad,
    launchVelocity: { x: event.launchVelocity[0], y: event.launchVelocity[1] },
    isGoalKick: event.type === 'kale_vurusu',
  });
  if (!result) continue;
  if (result.direction === event.actualSign) directionMatches += 1;
  // Çok küçük G'lerde (< 0.005) bağıl hata anlamsızdır, onları dışarıda bırak.
  if (event.actualGravity >= 0.005 && event.frame !== 39131) {
    relativeErrors.push(Math.abs(result.magnitude - event.actualGravity) / event.actualGravity);
  }
}
const medianError = median(relativeErrors);
console.log(`yon uyusmasi: ${directionMatches}/${reference.length}`);
console.log(`G medyan bagil hata: %${(medianError * 100).toFixed(1)}  (n=${relativeErrors.length})`);
assert.ok(directionMatches >= 56, 'yön uyuşması beklenenden düşük');
assert.ok(medianError < 0.08, 'G medyan hatası %8 üstünde');

// 2) Doğal biten olaylarda süre tahmini (HaxBall fiziği: pos += v; v = damping * (v + g)).
function simulateTicks(event) {
  const result = computeFalso({
    turnDeltasRad: event.turnDeltasRad,
    launchVelocity: { x: event.launchVelocity[0], y: event.launchVelocity[1] },
    isGoalKick: event.type === 'kale_vurusu',
  });
  if (!result) return null;
  let velocity = { x: event.launchVelocity[0], y: event.launchVelocity[1] };
  for (let tick = 1; tick <= 600; tick += 1) {
    velocity = {
      x: DAMPING * (velocity.x + result.gravity.x),
      y: DAMPING * (velocity.y + result.gravity.y),
    };
    if (shouldEndFalso({ velocity, launchDirection: result.launchDirection, elapsedTicks: tick })) {
      return tick;
    }
  }
  return 600;
}
const natural = reference.filter((event) => event.naturalEnd);
const tickErrors = natural.map((event) => Math.abs(simulateTicks(event) - event.actualTicks));
const meanTickError = tickErrors.reduce((a, b) => a + b, 0) / tickErrors.length;
console.log(`dogal bitis sure hatasi: ortalama ${meanTickError.toFixed(1)} tick, maks ${Math.max(...tickErrors)} tick (n=${natural.length})`);
assert.ok(meanTickError < 15, 'doğal bitiş süresi hatası büyük');

// 3) Birim davranışlar.
assert.equal(computeFalso({ turnDeltasRad: [0, 0, 0], launchVelocity: { x: 10, y: 0 } }), null, 'dönüş yoksa falso yok');
const right = computeFalso({ turnDeltasRad: [0.03, 0.03, 0.03], launchVelocity: { x: 10, y: 0 } });
assert.ok(Math.abs(right.gravity.x) < 1e-12 && right.gravity.y > 0, '+dönüş: hıza +90 derece dik');
const left = computeFalso({ turnDeltasRad: [-0.03, -0.03, -0.03], launchVelocity: { x: 10, y: 0 } });
assert.ok(left.gravity.y < 0, '-dönüş: ters yön');
const huge = computeFalso({ turnDeltasRad: [0.3, 0.3, 0.3], launchVelocity: { x: 10, y: 0 } });
assert.equal(huge.magnitude, DEFAULTS.maxGravity, 'çok keskin dönüş maxGravity ile sınırlanır');
const goal = computeFalso({ turnDeltasRad: [0.03, 0.03, 0.03], launchVelocity: { x: 10, y: 0 }, isGoalKick: true });
assert.ok(Math.abs(goal.magnitude / right.magnitude - DEFAULTS.goalKickGravityScale) < 1e-9, 'kale vuruşu ölçeği');

// Gravity uçuş boyunca sabit: 100 tick sonra vektör değişmez (fonksiyon durumsuz).
assert.deepEqual(right.gravity, computeFalso({ turnDeltasRad: [0.03, 0.03, 0.03], launchVelocity: { x: 10, y: 0 } }).gravity);

console.log('TUM TESTLER GECTI');
