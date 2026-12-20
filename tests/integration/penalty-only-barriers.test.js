const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { loadMatchStadium, loadLittleMatchStadium } = require('../../src/room/maps/stadium-loader');
const { configurePenaltyStadium, createPenaltySystem } = require('../../src/football/rules/penalty.system');
const { flags } = require('../../config/rules/penalty.config');
const littleMatch = require('../../config/rules/little-match.config');

for (const map of ['match', 'little_match']) for (const side of ['left', 'right']) {
  for (const entry of ['front', 'top', 'bottom']) {
    test(`${map} ${side} penalty blocks ${entry} entry through native segments without tick teleports`, () => {
      let system;
      const native = API.Room.sandbox({ onGameTick: () => system?.handleGameTick() },
        { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
      native.setSimulationSpeed(0);
      const writes = [];
      const room = {
        get players() { return native.state.players; },
        get stadium() { return native.state.stadium; },
        get gameState() { return native.gameState; },
        getPlayer: id => native.state.getPlayer(id),
        getBall: () => native.gameState?.physicsState.discs[0],
        setPlayerDiscProperties(id, props) { writes.push({ id, props }); native.setDiscProperties(id, 1, props, 0); },
        setDiscProperties: (id, props) => native.setDiscProperties(id, 0, props, 0),
        sendAnnouncement() {},
      };
      const defending = side === 'left' ? 1 : 2;
      const sign = side === 'left' ? -1 : 1;
      try {
        native.setCurrentStadium((map === 'match' ? loadMatchStadium : loadLittleMatchStadium)(API.Utils), 0);
        for (const id of [1, 2, 3]) {
          native.playerJoin(id, `P${id}`, 'tr', null, `ip${id}`, `auth${id}`);
          native.setPlayerTeam(id, id === 1 ? 3 - defending : defending, 0);
        }
        native.startGame(0);
        native.gameState.state = 1;
        system = createPenaltySystem({ getRoom: () => room, getCurrentMapType: () => map,
          getGoalkeeper: () => 2, config: map === 'little_match' ? littleMatch.penalty : {} });
        assert.equal(system.awardPenalty({ side, teamId: 3 - defending, victimId: 1 }), true);
        const front = map === 'match' ? 1120 : 720;
        const edge = map === 'match' ? 550 : 340;
        const depth = map === 'match' ? 1400 : 900;
        const approaches = {
          front: { x: sign * (front - 60), y: 250, xspeed: sign * 4, yspeed: 0, input: sign < 0 ? 4 : 8 },
          top: { x: sign * depth, y: -edge - 60, xspeed: 0, yspeed: 4, input: 2 },
          bottom: { x: sign * depth, y: edge + 60, xspeed: 0, yspeed: -4, input: 1 },
        };
        const { input, ...spawn } = approaches[entry];
        room.setPlayerDiscProperties(3, spawn);
        native.playerInput(input, 3);
        writes.length = 0;
        for (let tick = 0; tick < 120; tick++) native.runSteps(1);
        const p = native.state.getPlayer(3).disc;
        if (entry === 'front') assert.ok(sign * p.pos.x <= front - p.radius + 0.2);
        else assert.ok((entry === 'top' ? -1 : 1) * p.pos.y >= edge + p.radius - 0.2);
        assert.equal(writes.filter(w => w.id === 3).length, 0, 'native collisions need no player writes');
        system.resetAll();
        for (let tick = 0; tick < 60; tick++) native.runSteps(1);
        if (entry === 'front') assert.ok(sign * p.pos.x > front + p.radius);
        else assert.ok((entry === 'top' ? -1 : 1) * p.pos.y < edge - p.radius);
      } finally { system?.resetAll(); native.destroy(); }
    });
  }
}

for (const [color, x, takerFlag] of [[0x400002, -1325, flags.leftTaker], [0x800002, 1325, flags.rightTaker]]) {
  test(`${color.toString(16)} segment and endpoints contain only the penalty taker mask after serialization`, () => {
    const stadium = loadMatchStadium(API.Utils);
    configurePenaltyStadium(stadium);
    const native = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
    native.setSimulationSpeed(0);
    try {
      native.setCurrentStadium(stadium, 0);
      const segment = native.state.stadium.segments.find(s => s.color === color);
      assert.ok(segment);
      assert.equal(segment.cMask, takerFlag);
      for (const vertex of [segment.v0, segment.v1]) {
        assert.equal(vertex.cMask, takerFlag);
        assert.equal(vertex.cGroup & 6, 6);
      }
    } finally { native.destroy(); }
  });

  for (const collisionFlag of [API.CollisionFlags.c2, API.CollisionFlags.c3, takerFlag]) {
    test(`${color.toString(16)} native crossing with ${collisionFlag === takerFlag ? 'penalty taker blocked then released' : 'goal-kick player allowed'}`, () => {
      const native = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
      native.setSimulationSpeed(0);
      try {
        native.setCurrentStadium(loadMatchStadium(API.Utils), 0);
        native.playerJoin(1, 'Barrier test', 'tr', null, 'local', 'barrier-test');
        native.setPlayerTeam(1, 1, 0); native.startGame(0);
        native.gameState.state = 1;
        const direction = Math.sign(x);
        const start = () => native.setDiscProperties(1, 1, {
          x: x - direction * 50, y: 0, xspeed: direction * 4, yspeed: 0,
          cGroup: flags.red | collisionFlag,
        }, 0);
        start();
        for (let tick = 0; tick < 40; tick++) native.runSteps(1);
        const player = native.state.getPlayer(1).disc;
        if (collisionFlag === takerFlag) {
          assert.ok((player.pos.x - x) * direction <= -player.radius + 0.2);
          native.setDiscProperties(1, 1, { cGroup: flags.red, xspeed: direction * 4, yspeed: 0 }, 0);
          for (let tick = 0; tick < 25; tick++) native.runSteps(1);
          assert.ok((player.pos.x - x) * direction > player.radius, 'release removes the barrier');
        } else assert.ok((player.pos.x - x) * direction > player.radius, 'goal-kick flag must not activate this segment');
      } finally { native.destroy(); }
    });
  }
}
