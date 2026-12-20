const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getBarIds, copyDisc, geometry } = require('../fixtures/charge-bar-diagnosis');
const { createFixture } = require('../fixtures/charge-bar-preroll');

async function runRoom(count, run) {
  const f = createFullFlowRoom({ hostOperations: true });
  let client;
  try {
    await f.boot(count);
    if (count > 8) await f.draft();
    await f.kickOff();
    client = mirrorRoom(f, { frameOrdered: true });
    const room = f.room;
    const players = room.players.filter(p => p.disc && !f.config.substitutionSystem.isWaiting(p.id));
    assert.equal(players.length, Math.min(22, count));
    for (const [i, p] of players.entries()) {
      f.input(p.id, 0);
      room.setPlayerDiscProperties(p.id, { x: -800 + i * 70, y: 420, xspeed: 0, yspeed: 0 });
    }
    const ids = getBarIds(room.stadium);
    assert.equal(ids.length, 3);
    const read = room.getDisc, write = room.setDiscProperties;
    const shape = () => geometry(ids.map(id => copyDisc(read(id))));
    const costs = { reads: 0, writes: 0 };
    room.getDisc = id => {
      if (ids.includes(id)) costs.reads++;
      return read(id);
    };
    room.setDiscProperties = (id, props) => {
      const result = write(id, props);
      if (ids.includes(id)) {
        costs.writes++;
        const g = shape();
        assert.ok(g.finite && Math.max(g.track, g.fill) <= 30.0002, JSON.stringify(g));
      }
      return result;
    };
    async function batch(n) {
      f.sandbox.runSteps(n);
      await f.settle();
      client.check();
      assert.ok(shape().valid);
      assert.deepEqual(f.errors, []);
    }
    return await run({ f, room, actor: players.find(p => p.team.id === 1), batch, shape, costs });
  } finally {
    client?.close();
    await f.close();
  }
}

for (const count of [8, 22]) {
  test(`native charged shot and far opening are independent of catch-up size (${count})`, async () => {
    let reference;
    for (const group of [1, 2, 3, 6, 12]) {
      const outcome = await runRoom(count, async ({ f, room, actor, batch, shape, costs }) => {
        const [x, y] = count === 8 ? [920, 450] : [1300, 700];
        const setBall = (x,y) => room.setDiscProperties(0, { x,y,xspeed:0,yspeed:0,xgravity:0,ygravity:0 });
        room.setPlayerDiscProperties(actor.id, { x, y, xspeed: 0, yspeed: 0 });
        setBall(x + 24, y);
        for (let t = 0; t < 30; t += group) {
          await batch(Math.min(group, 30 - t));
          assert.equal(shape().hidden, t + group < 30);
        }
        const openingWrites = costs.writes;
        assert.ok(openingWrites > 0 && openingWrites <= 90);
        f.input(actor.id, 8);
        const gap = actor.disc.radius + room.getBall().radius + 2;
        for (let i = 0; i < 65; i++) {
          const angle = i * 0.008;
          setBall(0, 0);
          room.setPlayerDiscProperties(actor.id, {
            x: -gap * Math.cos(angle), y: -gap * Math.sin(angle),
            xspeed: Math.sin(angle), yspeed: -Math.cos(angle),
          });
          await batch(1);
        }
        const write = room.setDiscProperties;
        const launches = [];
        room.setDiscProperties = (id, props) => {
          if (id === 0 && props.xspeed != null) launches.push(props);
          return write(id, props);
        };
        f.input(actor.id, 24);
        for (let i = 0; i < 12; i += group) await batch(group);
        assert.equal(launches.length, 1);
        assert.equal(f.config.ballCurveSystem.getState().activeSpin.elapsedTicks, 11);
        assert.ok(Math.abs(room.getBall().gravity.y) > 0);
        return { openingWrites, launches, ball: copyDisc(room.getBall()) };
      });
      reference ??= outcome;
      assert.deepEqual(outcome, reference, `catch-up group ${group}`);
    }
  });
}

test('33 players, brief touch, moving charge and same-frame client physics', async () => {
  await runRoom(33, async ({ f, room, actor, batch, shape, costs }) => {
    room.setPlayerDiscProperties(actor.id, { x: 1300, y: 700 });
    room.setDiscProperties(0, { x: 1324, y: 700, xspeed: 0, yspeed: 0 });
    await batch(4);
    room.setDiscProperties(0, { x: 10, y: 10 });
    await batch(10);
    assert.deepEqual(costs, { reads: 0, writes: 0 });
    room.setPlayerDiscProperties(actor.id, { x: -500, y: 0, xspeed: 0, yspeed: 0 });
    room.setDiscProperties(0, { x: -476, y: 0 });
    f.input(actor.id, 8);
    for (let i = 0; i < 65; i++) await batch(1);
    costs.writes = costs.reads = 0;
    for (let i = 0; i < 240; i++) {
      await batch(1);
      const g = shape();
      assert.ok(!g.hidden && g.motionEqual);
      const hub = room.getDisc(getBarIds(room.stadium)[0]);
      assert.ok(Math.hypot(hub.pos.x + 15 - actor.disc.pos.x, hub.pos.y + 26 - actor.disc.pos.y) <= 0.101);
    }
    assert.ok(costs.writes > 0 && costs.writes < 720);
    assert.ok(costs.reads - 240 <= 720);
  });
});

for (const map of ['main', 'little']) test(`${map} closing at speed 3 keeps both joints bounded after every write`, async t => {
  const f = createFixture(map, { enabled: true });
  t.after(() => f.close());
  f.player(7, { x: 100, y: 100, xspeed: 3, yspeed: 0 });
  await f.open(7, 0.05);
  await f.operation('hide', () => f.bar.hide());
  const { events, final } = f.batches.at(-1);
  assert.ok(events.length && final.hidden && final.motionEqual);
  for (const event of events) for (const sample of event.samples) {
    assert.ok(sample.finite && Math.max(sample.track, sample.fill) <= 30.0002);
  }
});

test('mixed endpoints stay within width under native single-step extrapolation', async t => {
  // Reproducible reversals include cases where integrating damping repeatedly
  // would incorrectly classify a stretched, extrapolated joint as safe.
  let seed = 19;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
  for (const map of ['main', 'little']) {
    const f = createFixture(map, { enabled: true });
    t.after(() => f.close());
    let x = 0, y = 0;
    for (let frame = 0; frame < 220; frame++) {
      const id = frame % 7 ? 7 : 8;
      x += (random() - 0.5) * 15;
      y += (random() - 0.5) * 15;
      f.player(id, { x, y, xspeed: 8 * (random() - 0.5), yspeed: 8 * (random() - 0.5),
        xgravity: 0.08 * (random() - 0.5), ygravity: 0.08 * (random() - 0.5),
        damping: 0.95 + 0.05 * random() });
      await f.step();
      const hide = frame % 35 === 34;
      await f.operation('sweep', () => hide ? f.bar.hide() : f.bar.update(id, random()));
      const { events, final } = f.batches.at(-1);
      assert.ok(final.valid);
      assert.equal(final.hidden, hide);
      for (const event of events) for (const sample of event.samples) {
        assert.ok(sample.finite && Math.max(sample.track, sample.fill) <= 30.0002,
          `${map} frame ${frame}, disc ${event.id}, ${sample.ms}ms`);
      }
    }
  }
});
