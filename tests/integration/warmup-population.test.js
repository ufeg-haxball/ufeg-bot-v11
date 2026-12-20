const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { WARMUP_MAP_PATH } = require('../../src/room/maps/stadium-loader');

test('restored warmup retains the original small field and Ufeg name', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  const source = JSON.parse(fs.readFileSync(WARMUP_MAP_PATH, 'utf8'));
  assert.equal(source.name, 'UFEG | ISINMA');
  assert.equal(source.width, 1140);
  assert.equal(source.height, 637.5);
  assert.equal(f.flow.state.phase, 'warmup');
  assert.equal(f.room.players.length, 0);
  await f.steps(180);
  assert.equal(f.room.players.length, 0);
});

for (const paused of [false, true]) {
  test(`native population cycle 3 -> 4 -> 3 -> 2 -> 1 -> 4 -> 14, paused=${paused}`, async t => {
    const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
    await f.boot(3);
    assert.equal(f.flow.state.phase, 'warmup');
    assert.deepEqual(f.room.players.map(p => p.id), [1, 2, 3]);
    if (paused) f.room.setGamePaused(true);
    await f.join(4); await f.advance(1001); await f.steps(3);
    assert.equal(f.flow.state.phase, 'little_match');
    assert.equal(f.room.players.filter(p => p.team.id === 1).length, 2);
    assert.equal(f.room.players.filter(p => p.team.id === 2).length, 2);
    const client = mirrorRoom(f, { frameOrdered: true }); t.after(() => client.close());
    for (const id of [4, 3]) {
      f.room.kickPlayer(id); await f.settle(); await f.advance(1001); await f.steps(3);
      assert.equal(f.flow.state.phase, 'little_match'); client.check();
      assert.ok(f.room.players.some(p => p.team.id === 1));
      assert.ok(f.room.players.some(p => p.team.id === 2));
    }
    client.close();
    f.room.kickPlayer(2); await f.settle(); await f.advance(1001); await f.steps(3);
    assert.equal(f.flow.state.phase, 'warmup');
    assert.equal(f.room.players.length, 1);
    for (let id = 5; id <= 17; id++) {
      await f.join(id); await f.advance(1001); await f.steps(2);
      const count = f.room.players.length;
      assert.equal(f.flow.state.phase, count < 4 ? 'warmup' : count < 14 ? 'little_match' : 'formation');
      assert.equal(f.config.playerSessions.sessions.size, count);
    }
    await f.draft(); await f.kickOff();
    assert.equal(f.flow.state.phase, 'match');
    assert.equal(f.room.players.length, 14);
    assert.deepEqual(f.errors, []);
  });
}
