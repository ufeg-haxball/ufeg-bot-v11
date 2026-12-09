const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

function countBallRestores(room) {
  const original = room.setDiscProperties;
  let restores = 0;
  room.setDiscProperties = function(id, props) {
    if (id === 0 && ('x' in props || 'y' in props)) restores++;
    return original.call(this, id, props);
  };
  return () => restores;
}


test('match free-kick coordinates do not restore a stationary float32 ball every tick', async t => {
  const f = createFullFlowRoom({ hostOperations: true, enableFouls: false, enableSlide: false });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const taker = f.room.players.find(p => p.team.id === 1);
  const position = { x: 480.123456789, y: 200.987654321 };
  f.config.freeKickSystem.handleFoul({ id: 1, victimId: taker.id, victimTeamId: 1, position });
  assert.ok(f.config.freeKickSystem.isRestartActive());
  const spot = f.config.freeKickSystem.state.restart.spot;
  f.room.setDiscProperties(0, { x: Math.fround(spot.x), y: Math.fround(spot.y),
    xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
  const restores = countBallRestores(f.room);
  await f.steps(120);
  assert.ok(f.config.freeKickSystem.isRestartActive());
  assert.equal(restores(), 0, 'float32 rounding alone is not ball movement');
  f.room.setDiscProperties(0, { x: Math.fround(spot.x) + 0.25 });
  const afterMovement = restores();
  await f.steps(2);
  assert.ok(restores() > afterMovement, 'real ball displacement still gets restored');
  assert.equal(Math.fround(f.room.getBall().pos.x), Math.fround(spot.x));
});
