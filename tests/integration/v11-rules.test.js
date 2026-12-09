const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

async function match(t, options = {}) {
  const f = createFullFlowRoom({ enableFouls: false,
    refereeConfig: { positions: { enabled: false } }, ...options });
  t.after(() => f.close()); await f.boot(22); await f.draft(); await f.kickOff();
  return f;
}

for (const teamId of [1, 2]) {
  for (const receiverX of [600, 1480]) test(`V11 team ${teamId}: native offside at X=${receiverX} applies the penalty-spot restart limit and stays synchronized`, async t => {
    const f = await match(t);
    const direction = teamId === 1 ? 1 : -1;
    const [passer, receiver] = f.room.players.filter(p => p.team.id === teamId);
    const defenders = f.room.players.filter(p => p.team.id !== teamId);
    for (const [index, player] of f.room.players.entries()) f.room.setPlayerDiscProperties(player.id, {
      x: (player.team.id === teamId ? -400 : 300) * direction,
      y: -700 + index * 60, xspeed: 0, yspeed: 0,
    });
    f.room.setPlayerDiscProperties(defenders[0].id, { x: 1500 * direction, y: 0 });
    f.room.setPlayerDiscProperties(defenders[1].id, { x: 400 * direction, y: -200 });
    f.room.setPlayerDiscProperties(receiver.id, { x: receiverX * direction, y: 0 });
    f.room.setPlayerDiscProperties(passer.id, { x: 76 * direction, y: 0 });
    f.room.setDiscProperties(0, { x: 100 * direction, y: 0, xspeed: 0, yspeed: 0 });
    const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
    f.input(passer.id, 16); await f.steps(1); f.input(passer.id, 0); peer.check();
    assert.equal(f.config.offsideSystem.state.pendingPass.passerId, passer.id);
    f.room.setDiscProperties(0, { x: (receiverX - 22) * direction, y: 0, xspeed: direction * 0.5, yspeed: 0 });
    await f.steps(1); peer.check();
    const event = f.config.offsideSystem.state.event;
    assert.equal(event.receiverId, receiver.id);
    assert.equal(event.defenderId, defenders[1].id);
    assert.deepEqual(event.restartPosition, { x: Math.min(receiverX, 1295) * direction, y: 0 });
    await f.advance(3001); peer.check();
    assert.deepEqual({ ...f.room.getBall().pos }, event.restartPosition);
    assert.deepEqual(f.errors, []);
  });

  test(`V11 team ${teamId}: crowded penalty uses the new spot and exits the native restart`, async t => {
    const f = await match(t, { enableSlide: false });
    const taker = f.room.players.find(p => p.team.id === teamId), direction = teamId === 1 ? 1 : -1;
    const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
    assert.ok(f.config.penaltySystem.awardPenalty({ teamId, victimId: taker.id }));
    assert.equal(f.room.getBall().pos.x, direction * 1295);
    await f.steps(301); peer.check();
    const ball = f.room.getBall();
    f.room.setPlayerDiscProperties(taker.id, { x: ball.pos.x - direction * 22, y: 0, xspeed: 0, yspeed: 0 });
    f.input(taker.id, 16); await f.steps(2); f.input(taker.id, 0); peer.check();
    assert.equal(f.config.penaltySystem.state.restart, null);
    assert.ok(Math.abs(ball.speed.x) > 0);
    assert.deepEqual(f.errors, []);
  });
}

for (const side of ['top', 'bottom']) test(`V11 ${side} touchline uses the new field and stable native throw-in position`, async t => {
  const f = await match(t);
  const taker = f.room.players.find(p => p.team.id === 1);
  const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
  f.config.throwInSystem.awardThrowIn({ teamId: 1, side, x: 0, lastTouch: { playerId: taker.id, teamId: 2 } });
  const expected = { ...f.room.getBall().pos };
  assert.ok(Math.abs(expected.y) > 900);
  await f.steps(10); peer.check();
  assert.deepEqual({ ...f.room.getBall().pos }, expected);
  assert.deepEqual(f.errors, []);
});

test('V11 positional discipline uses the new role region and the existing warning/expulsion lifecycle', async t => {
  const decisions = [], samples = [];
  const f = await match(t, {
    refereeConfig: { positions: { enabled: true, outsideSeconds: 0.2, returnSeconds: 0.2 } },
    onRefereeDecision: event => decisions.push(event), onPositionSample: event => samples.push(event),
  });
  const attacker = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.slotKey === 'st');
  f.room.setPlayerDiscProperties(attacker.playerId, { x: -1500, y: -700, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, { x: 500, y: 0, xspeed: 0, yspeed: 0 });
  await f.steps(13);
  assert.ok(samples.some(s => s.playerId === attacker.playerId && s.warnings === 1));
  assert.ok(f.room.getPlayer(attacker.playerId), 'the warning must allow time to return');
  await f.steps(13);
  assert.ok(decisions.some(d => d.type === 'position_expelled' && d.playerId === attacker.playerId));
  assert.equal(Boolean(f.room.getPlayer(attacker.playerId)), false);
  assert.deepEqual(f.errors, []);
});
