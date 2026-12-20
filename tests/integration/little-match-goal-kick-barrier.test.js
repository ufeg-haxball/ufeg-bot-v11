const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

const areas = {
  left: { minX: -1160, maxX: -720, minY: -340, maxY: 340 },
  right: { minX: 720, maxX: 1160, minY: -340, maxY: 340 },
};
const inside = (pos, area) => pos.x >= area.minX && pos.x <= area.maxX
  && pos.y >= area.minY && pos.y <= area.maxY;

async function fixture(t, side) {
  const f = createFullFlowRoom({ hostOperations: true });
  t.after(() => f.close());
  await f.boot(6); await f.kickOff();
  assert.equal(f.config.currentMapType, 'little_match');
  for (const [index, p] of f.room.players.entries()) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: -200 + index * 100, y: 450, xspeed: 0, yspeed: 0 });
  }
  const team = side === 'left' ? 1 : 2;
  const opponent = f.room.players.find(p => p.team.id !== team).id;
  const taker = f.room.players.find(p => p.team.id === team).id;
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  return { ...f, side, sign: side === 'left' ? -1 : 1, opponent, taker, mirror,
    rule: f.config.goalKickSystem, area: areas[side] };
}

for (const side of ['left', 'right']) {
  for (const y of [-330, 0, 330]) {
    test(`${side} little goal kick removes an opponent behind the goal line at y=${y}`, async t => {
      const f = await fixture(t, side);
      const pos = { x: f.sign * 1110, y };
      f.room.setPlayerDiscProperties(f.opponent, pos);
      f.room.setPlayerDiscProperties(f.taker, { x: f.sign * 900, y: 50 });
      f.rule.awardGoalKick({ side, vertical: 'top' });
      assert.deepEqual(f.rule.settings.areas[side], f.area);
      assert.equal(inside(f.room.getPlayerDisc(f.opponent).pos, f.area), false);
      assert.deepEqual({ ...f.room.getPlayerDisc(f.taker).pos }, { x: f.sign * 900, y: 50 });
      await f.steps(2); f.mirror.check();
      assert.equal(inside(f.room.getPlayerDisc(f.opponent).pos, f.area), false);
      assert.ok(f.rule.isRestartActive());
      assert.deepEqual(f.errors, []);
    });
  }

  for (const entry of ['front', 'top', 'bottom', 'corner']) {
    test(`${side} little goal-kick native barrier blocks entry from ${entry}`, async t => {
      const f = await fixture(t, side);
      f.rule.awardGoalKick({ side, vertical: 'top' });
      const entries = {
        front: { x: f.sign * 660, y: 0, xspeed: f.sign * 4, yspeed: 0, input: f.sign < 0 ? 4 : 8 },
        top: { x: f.sign * 900, y: -400, xspeed: 0, yspeed: 4, input: 2 },
        bottom: { x: f.sign * 900, y: 400, xspeed: 0, yspeed: -4, input: 1 },
        corner: { x: f.sign * 680, y: -380, xspeed: f.sign * 3, yspeed: 3,
          input: (f.sign < 0 ? 4 : 8) | 2 },
      };
      const { input, ...spawn } = entries[entry];
      f.room.setPlayerDiscProperties(f.opponent, spawn); f.input(f.opponent, input);
      for (let i = 0; i < 60; i++) {
        await f.steps(1); f.mirror.check();
        assert.equal(inside(f.room.getPlayerDisc(f.opponent).pos, f.area), false);
      }
      assert.ok(f.rule.isRestartActive());
      assert.deepEqual(f.errors, []);
    });
  }

  test(`${side} little goal kick does not repeatedly project an already tracked opponent`, async t => {
    const f = await fixture(t, side);
    f.rule.awardGoalKick({ side, vertical: 'top' }); await f.steps(2);
    // Another player-placement system can move an already tracked defender.
    f.room.setPlayerDiscProperties(f.opponent, { x: f.sign * 1110, y: 0, xspeed: 0, yspeed: 0 });
    let positionWrites = 0;
    const original = f.room.setPlayerDiscProperties;
    f.room.setPlayerDiscProperties = (id, props) => {
      if (id === f.opponent && ('x' in props || 'y' in props)) positionWrites++;
      return original(id, props);
    };
    await f.steps(60); f.mirror.check();
    assert.equal(positionWrites, 0, 'only native segments control entry after placement');
    assert.equal(inside(f.room.getPlayerDisc(f.opponent).pos, f.area), true);
    assert.ok(f.rule.isRestartActive());
    assert.deepEqual(f.errors, []);
  });

  for (const end of ['kick', 'timeout']) {
    test(`${side} little goal-kick barrier releases after ${end}`, async t => {
      const f = await fixture(t, side);
      const group = f.room.getPlayerDisc(f.opponent).cGroup;
      f.rule.awardGoalKick({ side, vertical: 'top' });
      if (end === 'kick') {
        const ball = f.room.getBall();
        f.room.setPlayerDiscProperties(f.taker, { x: ball.pos.x, y: ball.pos.y + 25 });
        f.input(f.taker, 16); await f.steps(2); f.input(f.taker, 0);
      } else {
        f.rule.state.restart.elapsedTicks = f.rule.settings.takeTimeoutSeconds * 60 - 1;
        await f.steps(1);
      }
      f.mirror.check();
      assert.equal(f.rule.isRestartActive(), false);
      assert.equal(f.room.getPlayerDisc(f.opponent).cGroup, group);
      f.room.setPlayerDiscProperties(f.opponent, { x: f.sign * 660, y: 0,
        xspeed: f.sign * 4, yspeed: 0 });
      f.input(f.opponent, f.sign < 0 ? 4 : 8);
      await f.steps(40); f.mirror.check();
      assert.equal(inside(f.room.getPlayerDisc(f.opponent).pos, f.area), true);
      assert.deepEqual(f.errors, []);
    });
  }
}

test('little goal-kick bounds are independent from foul geometry and full-match settings', async t => {
  const f = await fixture(t, 'left');
  assert.deepEqual(f.rule.settings.areas, areas);
  assert.equal(f.config.freeKickSystem.settings.penaltyAreas.left.minX, -1040);
  assert.equal(f.config.freeKickSystem.settings.penaltyAreas.right.maxX, 1040);
  f.config.currentMapType = 'match';
  assert.deepEqual(f.rule.settings.areas, {
    left: { minX: -1740, maxX: -1120, minY: -550, maxY: 550 },
    right: { minX: 1120, maxX: 1740, minY: -550, maxY: 550 },
  });
});
