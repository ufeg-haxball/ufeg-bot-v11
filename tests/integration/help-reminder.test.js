const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('manual registration schedules a private help reminder and reads the current language when it fires', async t => {
  const timers = new Set();
  const f = createFullFlowRoom({
    playerAccessConfig: { autoRegister: false },
    playerAccessScheduleTimeout(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    playerAccessCancelTimeout: timer => timers.delete(timer),
  });
  t.after(() => f.close());
  await f.boot(1);
  const welcomeIndex = f.messages.findIndex(m => m.text === '✔ Aramıza hoş geldin, @Player1');
  assert.ok(welcomeIndex >= 0);
  assert.equal(f.messages[welcomeIndex].id, 1);
  assert.equal(f.messages[welcomeIndex + 1].id, 1);
  assert.equal(f.messages[welcomeIndex + 1].text,
    `▸ Seviye 0  ${'▱'.repeat(20)}  %0  (0/1000 DP)`);
  assert.equal(timers.size, 1);
  const timer = [...timers][0]; assert.equal(timer.delay, 10000);
  assert.ok(!f.messages.some(m => /^▸ .*!(?:help|komutlar)/u.test(m.text)));
  f.config.playerSessions.get(1).language = 'en';
  timer.fn(); timer.fn();
  assert.deepEqual(f.messages.filter(m => /^▸ .*!(?:help|komutlar)/u.test(m.text)), [
    { id: 1, text: '▸ Type !help for commands.' },
  ]);
  assert.equal(f.config.playerSessions.get(1).helpMenuActive, false);
  assert.deepEqual(f.errors, []);
});
