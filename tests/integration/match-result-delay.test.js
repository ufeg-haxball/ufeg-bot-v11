const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('a drawn match keeps its result stadium for three seconds before the first penalty', async t => {
  const announcements = [];
  const f = createFullFlowRoom({ shootoutConfig: { startDelayMs: 3000 },
    onAnnouncement: (...args) => announcements.push(args) });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.config.playerSessions.get(1).language = 'tr';
  f.config.playerSessions.get(2).language = 'en';
  const stadium = f.room.stadium, messagesBefore = f.messages.length;
  f.config.matchClockSystem.finish('time');
  const series = f.config.shootoutSystem;
  assert.equal(f.flow.state.phase, 'shootout');
  assert.equal(series.state.status, 'intro');
  assert.equal(series.state.current, null);
  assert.equal(f.room.stadium, stadium);
  const resultMessages = f.messages.slice(messagesBefore);
  assert.equal(resultMessages.filter(m => /🟥 (?:Kırmızı|Red) 0 – 0 (?:Mavi|Blue) 🟦/.test(m.text)).length, 14);
  assert.equal(resultMessages.some(m => /berabere|ended level/.test(m.text)), false);
  const intros = announcements.filter(([text]) => text.startsWith('▶️'));
  assert.equal(intros.length, 14, 'each player receives the shootout introduction once');
  assert.deepEqual(intros.find(([, id]) => id === 1),
    ['▶️ Maçın sonucunu seri penaltılar belirleyecek.', 1, 0xffffff, 'bold', 1]);
  assert.deepEqual(intros.find(([, id]) => id === 2),
    ['▶️ A penalty shootout will decide the match.', 2, 0xffffff, 'bold', 1]);
  const firstTaker = series.state.orders.red[0].playerId;
  f.sandbox.playerLeave(firstTaker); await f.settle();
  await f.advance(2999);
  assert.equal(f.room.stadium, stadium);
  assert.equal(series.state.current, null);
  await f.advance(1);
  assert.notEqual(f.room.stadium, stadium);
  assert.equal(series.state.status, 'playing');
  assert.notEqual(series.state.current.taker.playerId, firstTaker);
  assert.equal(series.state.current.elapsedTicks, 0);
  assert.equal(announcements.filter(([text]) => text.startsWith('▶️')).length, 14);
  assert.deepEqual(f.errors, []);
});

for (const pauseApi of ['setter', 'toggle', 'already_paused_toggle'])
for (const delay of [0, 8000]) test(`a decisive result pauses for at least five seconds with configured delay ${delay} and ${pauseApi}`, async t => {
  const f = createFullFlowRoom({ matchFlowConfig: { postMatchDelayMs: delay } });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const stadium = f.room.stadium;
  f.config.onTeamGoal(1, 0, {}, 0);
  if (pauseApi === 'already_paused_toggle') f.room.setGamePaused(true);
  if (pauseApi !== 'setter') {
    delete f.room.setGamePaused;
    f.room.isGamePaused = () => f.room.gameState?.pauseGameTickCounter === 120;
    f.room.pauseGame = () => f.sandbox.setGamePaused(!f.room.isGamePaused(), 0);
  }
  f.config.matchClockSystem.finish('time');
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.config.shootoutSystem.isActive(), false);
  const game = f.room.gameState;
  assert.ok(game, 'the result wait must keep the native game open');
  assert.equal(game.pauseGameTickCounter, 120);
  const player = f.room.players.find(p => p.team.id === 1);
  f.input(player.id, 0);
  f.room.setPlayerDiscProperties(player.id, { x: 0, y: 300, xspeed: 0, yspeed: 0 });
  f.input(player.id, 8);
  await f.steps(10);
  assert.equal(player.disc.pos.x, 0, 'players cannot move during the result wait');
  f.input(player.id, 0);
  assert.equal(f.room.gameState, game);
  const wait = Math.max(5000, delay);
  await f.advance(wait - 1 - 10 * 1000 / 60);
  assert.equal(f.room.stadium, stadium);
  assert.equal(f.flow.state.phase, 'match');
  await f.advance(1);
  assert.notEqual(f.room.stadium, stadium);
  assert.equal(f.flow.state.phase, 'formation');
  assert.equal(f.room.gameState.pauseGameTickCounter, 0, 'the next map starts unpaused');
  assert.deepEqual(f.errors, []);
});

for (const reason of ['decisive_penalty', 'forfeit']) test(`shootout ${reason} keeps the final game visible for five seconds after announcements`, async t => {
  const f = createFullFlowRoom({ shootoutConfig: { startDelayMs: 0, mapTransitionMs: 0,
    initialAttempts: 1, betweenAttemptsMs: 0 } });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.config.matchClockSystem.finish('time');
  const series = f.config.shootoutSystem;
  if (reason === 'decisive_penalty') {
    series.handleTeamGoal(1, 0, {}, 1);
    await f.advance(1);
    series.handleTeamGoal(1, 0, {}, 1);
    await f.advance(1);
  } else series.forfeit(1);
  assert.equal(f.config.isMatchFinished(), true);
  assert.ok(f.messages.some(m => m.text.startsWith('🏁')));
  const game = f.room.gameState, stadium = f.room.stadium;
  assert.ok(game, 'a winner must not send players to the lobby');
  assert.equal(game.pauseGameTickCounter, 0, 'shootout results must not receive the regulation pause');
  await f.advance(4998);
  assert.equal(f.room.gameState, game);
  assert.equal(f.room.stadium, stadium);
  await f.advance(2);
  assert.equal(f.flow.state.phase, 'formation');
  assert.notEqual(f.room.stadium, stadium);
  assert.deepEqual(f.errors, []);
});
