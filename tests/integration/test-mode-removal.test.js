const test = require('node:test');
const assert = require('node:assert/strict');
process.env.OWNER_AUTH = 'auth-1';
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('removed test commands cannot switch maps or start a special session, even for the owner', async t => {
  const f = createFullFlowRoom();
  t.after(() => f.close());
  await f.boot(2);
  const phase = f.flow.state.phase, stadium = f.room.stadium;
  for (const command of ['!1', '!2', '!3', '!4', '!test aut', '!test baraj',
    '!test oyunpenalti', '!test seri', '!test rating', '!test kapat']) {
    f.chat(1, command); await f.settle();
    assert.equal(f.flow.state.phase, phase, command);
    assert.equal(f.room.stadium, stadium, command);
  }
  assert.equal(typeof f.flow.openTestPhase, 'undefined');
  assert.equal(typeof f.flow.endTestMode, 'undefined');
  assert.equal(Object.hasOwn(f.flow.state, 'testMode'), false);
  assert.equal(f.config.manualRestartTests, undefined);
  assert.deepEqual(f.errors, []);
});
