const test = require('node:test');
const assert = require('node:assert/strict');
const API = require('node-haxball')();
const { catalog, createTeamColorCatalog, createTeamColorSystem } = require('../../src/room/players/team-colors.system');
const maps = require('../../src/room/maps/stadium-loader');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');

function nativeColors(room, teamId) {
  const color = room.state.teamColors[teamId];
  return { angle: color.angleDeg, textColor: color.text, colors: [...color.inner] };
}
function assertPreset(room, teamId, id) {
  const preset = catalog.find(id);
  assert.deepEqual(nativeColors(room, teamId), {
    angle: preset.angle, textColor: preset.textColor, colors: [...preset.colors],
  });
}

test('native lettering follows light and dark kit changes, preserves avatars and rotation, and reaches clients', async t => {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(8);
  f.room.setPlayerAvatar(1, '11', true);
  const avatars = f.room.players.map(p => [p.id, p.headlessAvatar, p.avatar]);
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  for (const [background, supplied, expected] of [
    [0xffff00, 0xffffff, 0x000000], [0xffffff, 0xffffff, 0x000000],
    [0x000080, 0x000000, 0xffffff], [0x000000, 0x000000, 0xffffff],
  ]) {
    f.room.setTeamColors(1, -17, supplied, background);
    const rotation = f.sandbox.state.teamColors[1].angle;
    await f.settle(); await f.steps(2); mirror.check();
    for (const native of [f.sandbox, mirror.native]) {
      assert.equal(native.state.teamColors[1].text, expected);
      assert.equal(native.state.teamColors[1].angle, rotation);
      assert.deepEqual([...native.state.teamColors[1].inner], [background]);
    }
    assert.deepEqual(f.room.players.map(p => [p.id, p.headlessAvatar, p.avatar]), avatars);
  }
  // A late correction for yellow must not overwrite a newer blue kit.
  f.room.setTeamColors(1, 0, 0xffffff, 0xffff00);
  f.room.setTeamColors(1, 0, 0xffffff, 0x0000ff);
  await f.settle(); mirror.check();
  assert.equal(f.sandbox.state.teamColors[1].text, 0xffffff);
  assert.deepEqual([...f.sandbox.state.teamColors[1].inner], [0x0000ff]);
  f.room.stopGame(); f.room.startGame(); await f.steps(2); mirror.check();
  assert.equal(f.sandbox.state.teamColors[1].text, 0xffffff);
  assert.deepEqual(f.errors, []);
});

test('all presets including solid colours are valid native team colours on every stadium and survive stop/start and pause', t => {
  let colors;
  const sandbox = API.Room.sandbox({ onTeamColorsChange: (...args) => colors?.handleTeamColorsChange(...args) },
    { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0);
  // Keep the room adapter identity stable, as it is for the hosted API.
  const room = { setTeamColors: (team, angle, ...values) => sandbox.setTeamColors(team, angle, values, 0) };
  colors = createTeamColorSystem({ getRoom: () => room });
  t.after(() => { colors.finalize(); sandbox.destroy(); });
  colors.initialize();
  assertPreset(sandbox, 1, 'red-default'); assertPreset(sandbox, 2, 'blue-default');
  for (const [name, stadium] of [
    ['warmup', maps.loadWarmupStadium(API.Utils)], ['formation', maps.loadFormationStadium(API.Utils)],
    ['little_match', maps.loadLittleMatchStadium(API.Utils)], ['match', maps.loadMatchStadium(API.Utils)],
    ['penalty_red', maps.loadPenaltyStadium(API.Utils, 'red')], ['penalty_blue', maps.loadPenaltyStadium(API.Utils, 'blue')],
  ]) {
    sandbox.stopGame(0); sandbox.setCurrentStadium(stadium, 0); sandbox.startGame(0);
    for (const preset of catalog.presets) {
      colors.apply(1, preset); colors.apply(2, preset); sandbox.runSteps(1);
      assertPreset(sandbox, 1, preset.id); assertPreset(sandbox, 2, preset.id);
      assert.equal(colors.get(1).id, preset.id, name);
    }
    sandbox.setGamePaused(true, 0); sandbox.runSteps(3);
    colors.apply(1, catalog.find('gs')); colors.apply(2, catalog.find('fb'));
    sandbox.setGamePaused(false, 0);
    sandbox.stopGame(0); sandbox.startGame(0); sandbox.runSteps(3);
    assertPreset(sandbox, 1, 'gs'); assertPreset(sandbox, 2, 'fb');
    for (const disc of sandbox.gameState.physicsState.discs) {
      assert.ok(Number.isFinite(disc.pos.x) && Number.isFinite(disc.pos.y), name);
    }
  }
});

test('editable arbitrary stripe angles retain their preset after native angle quantization', t => {
  let colors, writes = 0;
  const sandbox = API.Room.sandbox({ onTeamColorsChange: (...args) => colors?.handleTeamColorsChange(...args) },
    { requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  sandbox.setSimulationSpeed(0); t.after(() => sandbox.destroy());
  const room = { setTeamColors: (team, angle, ...values) => { writes++; sandbox.setTeamColors(team, angle, values, 0); } };
  for (const angle of [-180, -17, -1, 1, 10, 17, 179]) {
    const config = structuredClone(require('../../config/team-colors.json'));
    config.presets.find(preset => preset.id === 'rm').angle = angle;
    const presets = createTeamColorCatalog(config);
    colors = createTeamColorSystem({ getRoom: () => room, presets });
    const before = writes;
    colors.apply(1, presets.find('rm'));
    assert.equal(colors.get(1).id, 'rm', `angle ${angle}`);
    assert.equal(colors.apply(1, presets.find('rm')), false);
    assert.equal(writes, before + 1);
    colors.finalize();
  }
});

test('real admin chat changes native kit colours privately, preserves avatars and kickoff roles, and mirrors to a client', async t => {
  const f = createFullFlowRoom({ hostOperations: true }); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.room.setPlayerAdmin(1, true); f.config.playerSessions.get(1).language = 'en';
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  const avatars = f.room.players.map(p => [p.id, p.avatar]);
  const assignments = structuredClone(f.flow.state.lineup.assignments);
  f.messages.length = 0;
  f.chat(1, '!kit red Boca Juniors'); f.chat(1, '!forma mavi fb');
  await f.steps(5); mirror.check();
  for (const native of [f.sandbox, mirror.native]) {
    assertPreset(native, 1, 'boca'); assertPreset(native, 2, 'fb');
  }
  assert.deepEqual(f.room.players.map(p => [p.id, p.avatar]), avatars);
  assert.deepEqual(f.flow.state.lineup.assignments, assignments);
  assert.ok(f.messages.filter(m => m.text.startsWith('👕')).every(m => m.id === 1));
  assert.ok(f.messages.some(m => m.text.includes("Red team's kit: Boca Juniors")));
  f.room.setGamePaused(true); f.chat(1, '!kit blue original');
  assertPreset(f.sandbox, 2, 'blue-default');
  f.chat(1, '!forma sifirla'); await f.steps(2); mirror.check();
  assertPreset(f.sandbox, 1, 'red-default');
  assert.deepEqual(f.errors, []);
});

test('room operations reject non-admin colour packets and native manual admin changes update kit status', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(2);
  assert.equal(f.config.onOperationReceived(API.OperationType.SetTeamColors, { byId: 2, teamId: 1 }), false);
  f.chat(2, '!forma kirmizi gs'); assertPreset(f.sandbox, 1, 'red-default');
  f.room.setPlayerAdmin(1, true);
  assert.notEqual(f.config.onOperationReceived(API.OperationType.SetTeamColors, { byId: 1, teamId: 1 }), false);
  f.sandbox.setTeamColors(1, 90, [0xffffff, 0x123456], 1);
  assert.equal(f.config.teamColorSystem.get(1).id, 'custom');
  f.chat(1, '!forma durum'); assert.ok(f.messages.at(-1).text.includes('Özel renkler'));
  f.chat(1, '!forma kirmizi gs'); assertPreset(f.sandbox, 1, 'gs');
  await f.config.restartRoom(); await f.settle();
  assertPreset(f.sandbox, 1, 'gs');
  assert.deepEqual(f.errors, []);
});
