const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

for (const phase of ['match', 'little_match']) for (const color of [0x111111, 0x111112, 0x111113, 0x111114]) {
  test(`${phase} spring post ${color.toString(16)} moves and settles without host post writes`, async t => {
    // Players stand clear while three native springs settle; do not let the
    // separate AFK/position policies remove the stationary test squad during
    // that wait. Position-expulsion synchronization has its own V11 test.
    const f = createFullFlowRoom({ hostOperations: true,
      refereeConfig: { positions: { enabled: false } },
      inactivityConfig: { warningSeconds: 3590, kickSeconds: 3600 } });
    t.after(() => f.close());
    await f.boot(phase === 'match' ? 14 : 6);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    assert.equal(f.flow.state.phase, phase);
    for (const p of f.room.players) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: 0, y: 300 + p.id * 20, xspeed: 0, yspeed: 0 });
    }
    const id = f.room.stadium.discs.findIndex(d => d.radius === (phase === 'match' ? 5 : 4.5) && d.color === color);
    assert.ok(id >= 0);
    const post = f.room.getDisc(id), origin = { ...post.pos }, direction = Math.sign(origin.x);
    assert.equal(post.invMass, 0.04);
    const joint = f.room.stadium.joints.find(j => j.d1 === id && j.strength === 0.99);
    assert.ok(joint);
    assert.equal(joint.minLength, 0); assert.equal(joint.maxLength, 0);
    assert.equal(f.room.getDisc(joint.d0).invMass, 0);
    const peer = mirrorRoom(f, { frameOrdered: true });
    t.after(() => peer.close());
    let impacts = 0;
    const collision = f.config.onCollisionDiscVsDisc;
    f.config.onCollisionDiscVsDisc = (...args) => {
      if ((args[0] === 0 && args[2] === id) || (args[0] === id && args[2] === 0)) impacts++;
      return collision(...args);
    };
    const originalWrite = f.room.setDiscProperties, postWrites = [];
    const postJoints = f.room.stadium.joints.filter(j => j.strength === 0.99);
    const postIds = postJoints.flatMap(j => [j.d0, j.d1]);
    f.room.setDiscProperties = (discId, props) => {
      if (postIds.includes(discId)) postWrites.push({ discId, props });
      return originalWrite(discId, props);
    };
    const amplitudes = [];
    for (const speed of [2, 8, 13]) {
      const previousImpacts = impacts;
      f.room.setDiscProperties(0, { x: origin.x - direction * 38, y: origin.y,
        xspeed: direction * speed, yspeed: 0 });
      for (let i = 0; i < 120 && impacts === previousImpacts; i++) {
        await f.steps(1); peer.check();
      }
      assert.ok(impacts > previousImpacts, 'shot hits the post');
      f.room.setDiscProperties(0, { x: -300, y: 0, xspeed: 0, yspeed: 0 });
      let maximum = 0, positive = false, negative = false;
      for (let i = 0; i < 900; i++) {
        await f.steps(1);
        const dx = post.pos.x - origin.x;
        maximum = Math.max(maximum, Math.hypot(dx, post.pos.y - origin.y));
        positive ||= dx > 0.001; negative ||= dx < -0.001;
        if (i % 30 === 0) peer.check();
      }
      assert.ok(positive && negative, 'spring swings to both sides of its anchor');
      assert.ok(Math.hypot(post.pos.x - origin.x, post.pos.y - origin.y) < 0.03,
        'post returns to its anchor instead of sticking against the net');
      amplitudes.push(maximum);
    }
    assert.ok(amplitudes[0] < amplitudes[1] && amplitudes[1] < amplitudes[2],
      `stronger shots give larger swings: ${amplitudes}`);
    const previousImpacts = impacts;
    f.room.setDiscProperties(0, { x: origin.x - direction * 38, y: origin.y, xspeed: direction * 8, yspeed: 0 });
    for (let i = 0; i < 60 && impacts === previousImpacts; i++) await f.steps(1);
    assert.ok(impacts > previousImpacts);
    f.room.setGamePaused(true);
    const paused = { pos: { ...post.pos }, speed: { ...post.speed } };
    await f.steps(120); peer.check();
    assert.deepEqual({ pos: { ...post.pos }, speed: { ...post.speed } }, paused);
    f.room.setGamePaused(false); await f.steps(220); peer.check();
    assert.ok(Math.abs(post.pos.x - paused.pos.x) > 0.00001, 'spring resumes after pause');
    assert.deepEqual(postWrites, [], 'production callbacks never position or stop spring posts');
    assert.deepEqual(f.errors, []);
  });
}
