const test = require('node:test');
const assert = require('node:assert/strict');
const { createPenaltyRunupMonitor } = require('../../src/football/rules/penalty-runup');
const config = require('../../config/rules/penalty.config').runup;
test('runup ignores slow initial walking, small speed changes, brief dips and far braking', () => {
  const monitor = createPenaltyRunupMonitor(config);
  let tick = 0;
  const sample = (speed, x = 60) => monitor.sample({ position: { x, y: 0 },
    velocity: { x: -speed, y: 0 }, ballPosition: { x: 0, y: 0 }, tick: ++tick });
  for (let i = 0; i < 60; i++) assert.equal(sample(0.4), false);
  sample(2);
  for (let i = 0; i < 6; i++) assert.equal(sample(1.6), false);
  for (let i = 0; i < 3; i++) assert.equal(sample(0.5), false);
  assert.equal(sample(2), false);
  for (let i = 0; i < 12; i++) assert.equal(sample(0.2, 80), false);
  monitor.reset();
  for (let i = 0; i < 60; i++) assert.equal(sample(0), false);
});
