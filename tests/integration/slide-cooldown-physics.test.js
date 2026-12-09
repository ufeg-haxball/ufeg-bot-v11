const assert = require('node:assert/strict');
const test = require('node:test');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const slideConfig = require('../../config/rules/slide.config');
const holdTicks = Math.round(slideConfig.holdSeconds * slideConfig.ticksPerSecond);

test('native goal celebration allows slides, then kickoff resets every player cooldown', async t => {
  let clock = 1000;
  const f = createFullFlowRoom({ slideNow: () => clock,
    slideConfig: { cooldownSeconds: 30, penaltyAreaCooldownSeconds: 10 } });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const red = f.room.players.filter(p => p.team.id === 1).map(p => p.id);
  const blue = f.room.players.filter(p => p.team.id === 2).map(p => p.id);
  for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
    x: 0, y: 200 + p.id * 20, xspeed: 0, yspeed: 0,
  });
  f.room.setDiscProperties(0, { x: -600, y: -400, xspeed: 0, yspeed: 0 });
  for (const [id, y] of [[red[0], 0], [blue[0], 100]]) {
    f.room.setPlayerDiscProperties(id, { x: 0, y, xspeed: 1, yspeed: 0 });
    f.input(id, 24);
  }
  await f.steps(holdTicks);
  assert.equal(f.config.slideSystem.isPlayerLocked(red[0]), true);
  assert.equal(f.config.slideSystem.isPlayerLocked(blue[0]), true);
  // Score during a live slide: scoring must not cancel it.
  const scorer = red[1];
  f.room.setDiscProperties(0, { x: 1603, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(scorer, { x: 1578, y: 0, xspeed: 0, yspeed: 0 });
  f.input(scorer, 16); await f.steps(4); f.input(scorer, 0);
  assert.equal(f.room.gameState.state, 2);
  assert.equal(f.config.slideSystem.getState().players.get(red[0]).phase, 'sliding');
  assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(blue[0]), 30);
  const celebrant = blue[1];
  const slidesBefore = f.config.matchData.get(celebrant)?.stats?.slides;
  f.room.setPlayerDiscProperties(celebrant, { x: -200, y: 0, xspeed: 1, yspeed: 0 });
  f.input(celebrant, 24); await f.steps(holdTicks);
  assert.equal(f.room.gameState.state, 2);
  assert.equal(f.config.slideSystem.isPlayerLocked(celebrant), true);
  assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(celebrant), 30);
  assert.equal(f.config.matchData.get(celebrant)?.stats?.slides, slidesBefore);
  for (const id of [red[0], blue[0], celebrant]) f.input(id, 0);
  for (let i = 0; i < 300 && f.room.gameState.state === 2; i++) await f.steps(1);
  assert.equal(f.room.gameState.state, 0, 'native positions reset returns players to kickoff');
  for (const p of f.room.players) assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(p.id), 0);
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) for (const x of [0, -1300, 1300]) {
  const seconds = (teamId === 1 ? x === -1300 : x === 1300) ? 10 : 30;
  test(`native team ${teamId} slide at x=${x} blocks only further slides for ${seconds} real seconds`, async t => {
    let clock = 1000;
    const f = createFullFlowRoom({ slideNow: () => clock,
      slideConfig: { cooldownSeconds: 30, penaltyAreaCooldownSeconds: 10 } });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const id = f.room.players.find(p => p.team.id === teamId).id;
    f.config.playerSessions.get(id).language = teamId === 1 ? 'tr' : 'en';
    for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
      x: p.team.id === 1 ? -700 : 700, y: 300 + p.id * 10, xspeed: 0, yspeed: 0,
    });
    function prepareSlide() {
      f.input(id, 0);
      f.room.setDiscProperties(0, { x: -600, y: -400, xspeed: 0, yspeed: 0 });
      f.room.setPlayerDiscProperties(id, { x, y: 0, xspeed: 1, yspeed: 0 });
      f.input(id, 24);
    }
    prepareSlide(); await f.steps(holdTicks);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), true);
    assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(id), seconds);
    await f.steps(Math.ceil((slideConfig.slideSeconds + slideConfig.recoverySeconds) * 60) + 5);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), false);
    prepareSlide(); await f.steps(holdTicks + 1);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), false);
    assert.equal(f.room.getPlayer(id).input, 24);
    const warnings = () => f.messages.filter(m => m.id === id && m.text.startsWith('⏳ @'));
    assert.equal(warnings().length, 1);
    assert.ok(warnings()[0].text.startsWith(`⏳ @${f.config.playerSessions.get(id).name},`));
    assert.ok(!warnings()[0].text.includes(`@[${id}] `));
    assert.ok(warnings()[0].text.includes(`${seconds}`));
    assert.ok(warnings()[0].text.includes(teamId === 1 ? 'kullanılabilir' : 'is limited'));
    // A real touchline restart cancels slide physics but not its cooldown.
    f.config.throwInSystem.awardThrowIn({ teamId, side: 'top', x: 0, reason: 'cooldown-test' });
    assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(id), seconds);
    const spot = { ...f.room.getBall().pos };
    f.input(id, 0);
    f.room.setPlayerDiscProperties(id, { x: spot.x, y: spot.y - 24, xspeed: 0, yspeed: 0 });
    f.input(id, 16); await f.steps(8); f.input(id, 0);
    assert.equal(f.config.throwInSystem.isRestartActive(), false, 'ordinary kicks work during slide cooldown');
    assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(id), seconds);
    clock += seconds * 1000 - 1;
    prepareSlide(); await f.steps(holdTicks);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), false);
    assert.equal(warnings().length, 1, 'a restart and repeated attempt must not repeat the warning');
    clock++;
    prepareSlide(); await f.steps(holdTicks);
    assert.equal(f.config.slideSystem.isPlayerLocked(id), true);
    assert.deepEqual(f.errors, []);
  });
}
