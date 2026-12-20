const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getOffsideLineSlots } = require('../../src/football/rules/offside-line.system');

for (const pauseApi of ['explicit', 'toggle']) for (const team of [1, 2]) for (const kind of ['kick', 'contact']) {
  test(`native team ${team} offside replays the preceding ${kind}, pauses via ${pauseApi}, then restarts without divergence`, async t => {
    const f = createFullFlowRoom({ enableFouls: false });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const client = mirrorRoom(f, { frameOrdered: true });
    t.after(() => client.close());
    if (pauseApi === 'toggle') {
      // Hosted node-haxball rooms expose pauseGame()/isGamePaused(), unlike
      // the sandbox's explicit setter. Keep mirroring its native operation.
      const setPaused = f.room.setGamePaused;
      delete f.room.setGamePaused;
      f.room.isGamePaused = () => f.room.gameState.pauseGameTickCounter === 120;
      f.room.pauseGame = () => setPaused(!f.room.isGamePaused());
    }
    const steps = async count => {
      for (let i = 0; i < count; i++) { await f.steps(1); client.check(); }
    };
    const direction = team === 1 ? 1 : -1;
    const [passer, receiver] = f.room.players.filter(p => p.team.id === team);
    const defenders = f.room.players.filter(p => p.team.id === 3 - team);
    const taker = defenders[0];
    for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
      x: (p.team.id === team ? -400 : 300) * direction,
      y: -300 + (p.id % 7) * 85, xspeed: 0, yspeed: 0,
    });
    // End kickoff contacts before introducing a fresh pass/contact scenario.
    f.room.setDiscProperties(0, { x: 100 * direction, y: 0, xspeed: 0, yspeed: 0 });
    await steps(1);
    f.room.setPlayerDiscProperties(receiver.id, { x: 600 * direction, y: 0 });
    f.room.setPlayerDiscProperties(taker.id, { x: 450 * direction, y: -200 });
    if (kind === 'contact') {
      // A deflection preserves the opponent's kickoff pass. Establish deliberate
      // possession first, then separate before the new attacking contact.
      f.room.setPlayerDiscProperties(passer.id, { x: 76 * direction, y: 0 });
      f.input(passer.id, 16); await steps(1); f.input(passer.id, 0);
      f.room.setPlayerDiscProperties(passer.id, { x: -400 * direction, y: -500 });
      f.room.setDiscProperties(0, { x: 100 * direction, y: 0, xspeed: 0, yspeed: 0 });
      await steps(1);
    }
    f.room.setPlayerDiscProperties(passer.id, { x: (kind === 'kick' ? 76 : 78) * direction, y: 0 });
    f.room.setDiscProperties(0, { x: 100 * direction, y: 0, xspeed: 0, yspeed: 0 });
    f.input(passer.id, kind === 'kick' ? 16 : 0);
    await steps(1); f.input(passer.id, 0);
    const offside = f.config.offsideSystem;
    const pass = offside.state.pendingPass;
    assert.equal(pass.passerId, passer.id);
    assert.equal(offside.state.lastTouch.kind, kind);
    for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
      x: p.disc.pos.x + direction * 60, y: p.disc.pos.y + 20, xspeed: 0, yspeed: 0,
    });
    const target = { ...f.room.getPlayerDisc(receiver.id).pos };
    f.room.setDiscProperties(0, {
      x: target.x - 22 * direction, y: target.y, xspeed: direction * 0.5, yspeed: 0,
    });
    await steps(1);
    assert.equal(offside.state.active, true);
    assert.equal(offside.state.reviewing, true);
    assert.equal(offside.state.event.snapshot, pass.snapshot);
    assert.equal(f.room.gameState.pauseGameTickCounter, 120);
    for (const sample of pass.snapshot.players.values()) {
      const actual = f.room.getPlayerDisc(sample.id);
      assert.ok(Math.hypot(actual.pos.x - sample.position.x, actual.pos.y - sample.position.y) < 0.0001);
      assert.deepEqual({ ...actual.speed }, { x: 0, y: 0 });
    }
    assert.ok(Math.hypot(f.room.getBall().pos.x - pass.snapshot.ball.position.x,
      f.room.getBall().pos.y - pass.snapshot.ball.position.y) < 0.0001);
    const event = offside.state.event;
    assert.deepEqual(event.offsidePosition, pass.snapshot.players.get(receiver.id).position);
    assert.notDeepEqual(event.offsidePosition, target, 'the pass-time evidence is retained separately from the later involvement');
    assert.equal(event.restartPosition.y, event.touchPosition.y);
    const lines = getOffsideLineSlots(f.room.stadium);
    const receiverLine = team === 1 ? lines.red : lines.blue;
    assert.ok(receiverLine.discIds.every(id =>
      Math.abs(f.room.getDisc(id).pos.x - event.receiverPositionAtPass.x - direction * pass.snapshot.players.get(receiver.id).radius) < 0.0001));
    assert.equal(f.room.getDisc(event.areaDiscId).radius, 0, 'do not distort the snapshot with an exclusion circle');
    for (const p of f.room.players) f.input(p.id, 8 | 16);
    await steps(60);
    for (const sample of pass.snapshot.players.values()) {
      const actual = f.room.getPlayerDisc(sample.id);
      assert.ok(Math.hypot(actual.pos.x - sample.position.x, actual.pos.y - sample.position.y) < 0.0001,
        'movement and kick input must not move the review snapshot');
    }
    for (const p of f.room.players) f.input(p.id, 0);
    await f.advance(1800); client.check();
    assert.equal(offside.state.reviewing, true);
    assert.equal(f.room.gameState.pauseGameTickCounter, 120);
    await f.advance(201); client.check();
    assert.equal(offside.state.reviewing, false);
    assert.equal(offside.state.active, true);
    assert.ok(f.room.gameState.pauseGameTickCounter < 120);
    assert.ok(Math.hypot(f.room.getBall().pos.x - event.restartPosition.x,
      f.room.getBall().pos.y - event.restartPosition.y) < 0.0001);
    assert.equal(f.room.getDisc(event.areaDiscId).radius, offside.settings.restartArea.radius);
    assert.ok(Math.abs(f.room.getDisc(event.areaDiscId).pos.x - event.restartPosition.x) < 0.0001);
    assert.equal(offside.lines.isVisible(), false);
    await steps(120); // Standard native resume countdown, no private state writes.
    const spot = { ...f.room.getBall().pos };
    f.room.setPlayerDiscProperties(taker.id, {
      x: spot.x + direction * 24, y: spot.y, xspeed: 0, yspeed: 0,
    });
    f.input(taker.id, 16); await steps(2); f.input(taker.id, 0);
    assert.equal(offside.state.active, false);
    assert.equal(offside.state.pendingPass.passerId, taker.id);
    assert.deepEqual(f.errors, []);
  });
}

for (const [phase, points] of [
  ['match', [[-1393, 261, -1295], [1512, -113, 1295]]],
  ['little_match', [[-960, 210, -960], [1010, -150, 1010]]],
]) for (const [x, y, restartX] of points) {
  test(`${phase} native offside at ${x},${y} restarts at ${restartX},${y} with matching barrier and client state`, async t => {
    const f = createFullFlowRoom({ enableFouls: false,
      offsideConfig: { trackedPhases: ['match', 'little_match'] } });
    t.after(() => f.close());
    await f.boot(phase === 'match' ? 14 : 8);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    assert.equal(f.config.currentMapType, phase);
    const client = mirrorRoom(f, { frameOrdered: true });
    t.after(() => client.close());
    const steps = async count => {
      for (let i = 0; i < count; i++) { await f.steps(1); client.check(); }
    };
    const direction = Math.sign(x), team = direction > 0 ? 1 : 2;
    const [passer, receiver] = f.room.players.filter(p => p.team.id === team);
    const taker = f.room.players.find(p => p.team.id === 3 - team);
    for (const [index, player] of f.room.players.entries()) {
      f.input(player.id, 0);
      f.room.setPlayerDiscProperties(player.id, {
        x: (player.team.id === team ? -400 : 300) * direction,
        y: -300 + index * 40, xspeed: 0, yspeed: 0,
      });
    }
    f.room.setPlayerDiscProperties(receiver.id, { x, y });
    f.room.setPlayerDiscProperties(passer.id, { x: 76 * direction, y: 0 });
    f.room.setDiscProperties(0, { x: 100 * direction, y: 0, xspeed: 0, yspeed: 0 });
    f.input(passer.id, 16); await steps(1); f.input(passer.id, 0);
    const offside = f.config.offsideSystem;
    assert.equal(offside.state.pendingPass.passerId, passer.id);
    f.room.setDiscProperties(0, { x: x - 22 * direction, y, xspeed: 0, yspeed: 0 });
    await steps(1);
    assert.equal(offside.state.reviewing, true);
    const event = offside.state.event;
    assert.deepEqual(event.offsidePosition, { x, y });
    assert.deepEqual(event.restartPosition, { x: restartX, y });
    assert.ok(Math.abs(f.room.getBall().pos.x - event.snapshot.ball.position.x) < 0.0001);
    await f.advance(3000); client.check();
    assert.equal(offside.state.reviewing, false);
    assert.deepEqual({ ...f.room.getBall().pos }, { x: restartX, y });
    const area = f.room.getDisc(event.areaDiscId);
    assert.deepEqual({ ...area.pos }, { x: restartX, y });
    assert.equal(area.radius, offside.settings.restartArea.radius);
    for (const player of f.room.players.filter(p => p.team.id === team)) {
      assert.ok(Math.hypot(player.disc.pos.x - restartX, player.disc.pos.y - y)
        >= area.radius + player.disc.radius + 0.49, 'opponents must be outside the relocated barrier');
    }
    await steps(120);
    f.room.setPlayerDiscProperties(taker.id, {
      x: restartX + 24 * direction, y, xspeed: 0, yspeed: 0,
    });
    f.input(taker.id, 16); await steps(2); f.input(taker.id, 0);
    assert.equal(offside.state.active, false);
    assert.deepEqual(f.errors, []);
  });
}
