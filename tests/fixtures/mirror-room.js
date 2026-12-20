const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { comparePhysics } = require('../../src/room/diagnostics/desync-diagnostics');

// Replay only native operations on a second engine, without the host systems.
// Operations emitted from a collision cannot interrupt a client's solver.
function mirrorRoom(f, { frameOrdered = false } = {}) {
  const mirror = API.Room.sandbox({}, { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  mirror.setSimulationSpeed(0);
  mirror.useSnapshot(f.sandbox.takeSnapshot());
  let stepping = false, inTick = false, frame = 0;
  const after = [], restores = [];
  function wrap(object, key, replacement) {
    const original = object[key]; restores.push(() => { object[key] = original; });
    object[key] = replacement(original);
  }
  const emit = cb => stepping && !inTick ? after.push(cb) : cb();
  for (const [key, apply] of [
    ['setDiscProperties', (id, props) => mirror.setDiscProperties(id, 0, props, 0)],
    ['setPlayerDiscProperties', (id, props) => mirror.setDiscProperties(id, 1, props, 0)],
    ['setPlayerAvatar', (id, avatar, headless = false) => mirror.setPlayerAvatar(headless, avatar, id)],
    ['setGamePaused', value => mirror.setGamePaused(value, 0)],
    ['setScoreLimit', value => mirror.setScoreLimit(value, 0)],
    ['setTimeLimit', value => mirror.setTimeLimit(value, 0)],
    ['setTeamColors', (teamId, angle, ...colors) => mirror.setTeamColors(teamId, angle, colors, 0)],
    ['setPlayerTeam', (id, team) => mirror.setPlayerTeam(id, team, 0)],
    ['setPlayerAdmin', (id, admin) => mirror.setPlayerAdmin(id, admin, 0)],
  ]) wrap(f.room, key, original => (...args) => {
    const result = original(...args); emit(() => apply(...args)); return result;
  });
  // The native leave packet is applied before host onPlayerLeave callbacks
  // can rebalance teams or assign avatars. Replaying their writes first can
  // assign different automatic jersey numbers to the remaining players.
  wrap(f.room, 'kickPlayer', original => (...args) => {
    emit(() => mirror.playerLeave(args[0]));
    return original(...args);
  });
  if (typeof f.room.fakePlayerLeave === 'function') wrap(f.room, 'fakePlayerLeave', original => (...args) => {
    emit(() => mirror.playerLeave(args[0]));
    return original(...args);
  });
  // Join must exist on the client before host join callbacks can emit team,
  // avatar or physics updates for that player. Do not resnapshot after churn:
  // that would hide divergence caused by the entry itself.
  wrap(f.sandbox, 'playerJoin', original => (...args) => {
    mirror.playerJoin(...args);
    return original(...args);
  });
  for (const [key, apply] of [
    ['stopGame', () => mirror.stopGame(0)], ['startGame', () => mirror.startGame(0)],
    ['setCurrentStadium', stadium => mirror.setCurrentStadium(stadium, 0)],
  ]) wrap(f.room, key, original => (...args) => {
    apply(...args); return original(...args);
  });
  wrap(f.sandbox, 'playerInput', original => (input, id) => {
    const result = original(input, id), filtered = f.room.getPlayer(id)?.input;
    if (filtered != null) emit(() => mirror.playerInput(filtered, id));
    return result;
  });
  wrap(f.config, 'onGameTick', original => (...args) => {
    inTick = true;
    try { return original(...args); } finally { inTick = false; }
  });
  wrap(f.sandbox, 'runSteps', original => count => {
    for (let i = 0; i < count; i++) {
      stepping = true;
      try {
        original(1);
        // Hosted AW() stamps events emitted inside physics with the current
        // frame. A buffered network client replays them BEFORE that frame's
        // physics, not after its goal/reset callbacks. Keep both orderings
        // available: legacy local-step replay alone can hide reset races.
        if (frameOrdered) for (const cb of after.splice(0)) cb();
        mirror.runSteps(1);
        for (const cb of after.splice(0)) cb();
      }
      finally { stepping = false; }
      frame++;
    }
  });
  return { native: mirror, check() {
    const host = f.room.gameState, client = mirror.gameState;
    assert.deepEqual(comparePhysics(f.sandbox.state, mirror.state), [], `frame ${frame}, complete native state`);
    assert.equal(Boolean(host), Boolean(client));
    if (!host) return;
    assert.equal(host.physicsState.discs.length, client.physicsState.discs.length);
    for (let id = 0; id < host.physicsState.discs.length; id++) {
      const a = host.physicsState.discs[id], b = client.physicsState.discs[id];
      for (const field of ['pos', 'speed', 'gravity']) {
        assert.deepEqual({ ...a[field] }, { ...b[field] }, `frame ${frame}, disc ${id}, ${field}`);
        assert.ok(Number.isFinite(a[field].x) && Number.isFinite(a[field].y), 'finite physics');
      }
      for (const field of ['radius', 'invMass', 'bCoef', 'damping', 'cGroup', 'cMask', 'color']) {
        assert.equal(a[field], b[field], `frame ${frame}, disc ${id}, ${field}`);
      }
    }
  }, close() { for (const restore of restores.reverse()) restore(); mirror.destroy(); } };
}
module.exports = { mirrorRoom };
