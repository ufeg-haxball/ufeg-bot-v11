const assert = require('node:assert/strict');
const test = require('node:test');
const API = require('node-haxball')();
const settings = require('../../config/rules/ball-curve.config').chargeBar;
const { createChargeBarSystem, getChargeBarLayers } = require('../../src/football/ball/charge-bar.system');
const { loadLittleMatchStadium, loadMatchStadium } = require('../../src/room/maps/stadium-loader');
const { comparePhysics } = require('../../src/room/diagnostics/desync-diagnostics');

const physicsOf = disc => Object.fromEntries(
  ['pos', 'speed', 'gravity', 'damping', 'radius', 'invMass', 'bCoef', 'cMask', 'cGroup']
    .map(key => [key, typeof disc[key] === 'object' ? { ...disc[key] } : disc[key]]));

function fixture(load) {
  const options = { requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
  const host = API.Room.sandbox({}, options), client = API.Room.sandbox({}, options);
  host.setSimulationSpeed(0); client.setSimulationSpeed(0);
  host.setCurrentStadium(load(API.Utils), 0);
  for (const id of [7, 8]) {
    host.playerJoin(id, `Bar ${id}`, 'tr', null, 'local', `bar-${id}`);
    host.setPlayerTeam(id, id === 7 ? 1 : 2, 0);
  }
  host.startGame(0); client.useSnapshot(host.takeSnapshot());
  const writes = [];
  const room = {
    get stadium() { return host.state.stadium; },
    get gameState() { return host.gameState; },
    getBall: () => host.gameState?.physicsState.discs[0],
    getDisc: id => host.gameState?.physicsState.discs[id],
    getPlayer: id => host.state.getPlayer(id),
    setDiscProperties(id, properties) {
      writes.push({ id, properties });
      host.setDiscProperties(id, 0, properties, 0);
      client.setDiscProperties(id, 0, properties, 0);
    },
  };
  const bar = createChargeBarSystem({ getRoom: () => room, runAfterGameTick: API.Utils.runAfterGameTick });
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
  return { host, client, room, bar, writes, settle,
    player(id, props) {
      host.setDiscProperties(id, 1, props, 0);
      client.setDiscProperties(id, 1, props, 0);
    },
    async step() { host.runSteps(1); client.runSteps(1); await settle(); },
    check() { assert.deepEqual(comparePhysics(host.state, client.state), []); },
    close() { host.destroy(); client.destroy(); },
  };
}

function assertShape(f, hidden = false) {
  for (const ms of [0, 8, 16, 100, 240]) {
    const state = ms ? f.host.extrapolate(ms).gameState : f.room.gameState;
    const [{ startDiscId }] = getChargeBarLayers(f.room.stadium);
    const [hub, track, fill] = [0, 1, 2].map(offset => state.physicsState.discs[startDiscId + offset]);
    assert.ok(Math.abs(track.pos.x - hub.pos.x - (hidden ? 0 : settings.width)) < 0.0002,
      `track width at extrapolation ${ms}ms`);
    assert.equal(track.pos.y, hub.pos.y, `track y at ${ms}ms`);
    assert.equal(fill.pos.y, hub.pos.y, `fill y at ${ms}ms`);
    assert.ok(fill.pos.x >= hub.pos.x - 0.0002 && fill.pos.x <= track.pos.x + 0.0002);
    for (const tip of [track, fill]) {
      assert.deepEqual({ ...tip.speed }, { ...hub.speed });
      assert.deepEqual({ ...tip.gravity }, { ...hub.gravity });
      assert.equal(tip.damping, hub.damping);
    }
  }
}

test('little bar fill keeps identical endpoint motion through native render extrapolation', async t => {
  const f = fixture(loadLittleMatchStadium); t.after(() => f.close());
  f.player(7, { x: -375, y: 350, xspeed: 0, yspeed: 0 });
  f.bar.update(7, 0.5); await f.settle();
  f.writes.length = 0;
  f.bar.update(7, 0.501); await f.settle();
  assert.equal(f.writes.length, 0, 'quantized stationary fill still skips no-ops');
  const ballBefore = physicsOf(f.room.getBall());
  f.player(7, { xspeed: 0.004, yspeed: -0.004, xgravity: 0.002, ygravity: -0.001, damping: 0.99 });
  const playerBefore = physicsOf(f.room.getPlayer(7).disc);
  f.bar.update(7, 0.75); await f.settle();
  assertShape(f); f.check();
  assert.deepEqual(physicsOf(f.room.getBall()), ballBefore);
  assert.deepEqual(physicsOf(f.room.getPlayer(7).disc), playerBefore);
});

for (const [name, load] of [['little', loadLittleMatchStadium], ['main', loadMatchStadium]]) {
  test(`${name} bar stays intact during motion, owner changes, pause, collapse and map changes`, async t => {
    const f = fixture(load); t.after(() => f.close());
    for (let frame = 0; frame < 600; frame++) {
      const id = frame % 100 < 50 ? 7 : 8;
      f.player(id, { x: Math.sin(frame / 9) * 650, y: Math.cos(frame / 13) * 300,
        xspeed: Math.sin(frame / 3) * 3, yspeed: Math.cos(frame / 5) * 2,
        xgravity: frame % 60 < 30 ? 0.02 : 0, ygravity: 0,
        damping: frame % 60 < 30 ? 0.99 : 0.96 });
      await f.step();
      f.bar.update(id, frame % 188 / 187); await f.settle();
      assertShape(f); f.check();
      if (frame % 50 === 49) {
        f.bar.hide(); await f.settle(); assertShape(f, true); f.check();
      }
    }
    for (const room of [f.host, f.client]) room.setGamePaused(true, 0);
    f.bar.update(7, 0.5); await f.settle(); assertShape(f); f.check();
    const count = f.writes.length;
    for (let i = 0; i < 120; i++) await f.step();
    assert.equal(f.writes.length, count, 'paused ticks do not generate bar writes');
    f.bar.hide({ immediate: true }); await f.settle(); assertShape(f, true); f.check();
    // A queued write must never apply to a new game's discs at the same indices.
    f.bar.update(7, 1);
    for (const room of [f.host, f.client]) {
      room.stopGame(0); room.setCurrentStadium(load(API.Utils), 0); room.startGame(0);
    }
    const before = f.writes.length;
    await f.settle(); assert.equal(f.writes.length, before); f.check();
    f.bar.update(8, 0.5); await f.settle(); assertShape(f); f.check();
  });
}
