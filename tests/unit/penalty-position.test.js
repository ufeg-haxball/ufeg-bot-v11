const test = require('node:test');
const assert = require('node:assert/strict');
const { isInPenaltyStartZone } = require('../../src/football/rules/penalty-position');

test('deadline zone is inclusive plus/minus thirty x units around each original penalty spot', () => {
  for (const x of [-1295, 1295, 140]) {
    const spot = { x, y: 0 };
    for (const dx of [-30, 0, 30]) assert.equal(isInPenaltyStartZone({ x: x + dx, y: 500 }, spot), true);
    for (const dx of [-30.001, 30.001]) assert.equal(isInPenaltyStartZone({ x: x + dx, y: 0 }, spot), false);
  }
  assert.equal(isInPenaltyStartZone(null, { x: 140 }), true);
});
