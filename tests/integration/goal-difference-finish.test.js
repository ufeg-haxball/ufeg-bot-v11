const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const { getKickoffPosition } = require('../../src/football/players/formation-layout');

async function scoreGoal(f, teamId) {
  assert.equal(f.config.isMatchFinished(), false);
  // Let a previous celebration reset naturally before the next shot.
  for (let i = 0; i < 240 && f.room.gameState?.state === 2; i++) await f.steps(1);
  const direction = teamId === 1 ? 1 : -1;
  const scorer = f.room.players.find(p => p.team.id === teamId).id;
  for (const p of f.room.players) if (p.disc) {
    f.input(p.id, 0);
    f.room.setPlayerDiscProperties(p.id, { x: 0, y: 200 + p.id * 25, xspeed: 0, yspeed: 0 });
  }
  // Leave kickoff with an actual native touch so the match clock resumes.
  if (f.room.gameState.state === 0) {
    f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(scorer, { x: -direction * 24, y: 0, xspeed: 0, yspeed: 0 });
    f.input(scorer, 16); await f.steps(2); f.input(scorer, 0);
    await f.steps(8);
  }
  f.room.setDiscProperties(0, { x: direction * 1603, y: 0, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(scorer, { x: direction * 1578, y: 0, xspeed: 0, yspeed: 0 });
  f.input(scorer, 16); await f.steps(4); f.input(scorer, 0);
}

for (const winner of [1, 2]) for (const scorelessLoser of [false, true]) test(`native ${winner === 1 ? 'red' : 'blue'} ${scorelessLoser ? '3-0' : '5-2'} lead ends the match and preserves its score and next lineup`, async t => {
  const completed = [];
  const f = createFullFlowRoom({ onMatchDataFinished: match => completed.push(match) });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  f.flow.state.winStreak = { teamId: winner, count: 6 };
  const trPlayer = f.room.players[0].id, enPlayer = f.room.players[1].id;
  f.config.playerSessions.get(trPlayer).language = 'tr';
  f.config.playerSessions.get(enPlayer).language = 'en';
  const winners = f.room.players.filter(p => p.team.id === winner).map(p => p.id);
  // Five goals total for the winner, but the game must continue at 2-0/3-1/4-2.
  for (const teamId of scorelessLoser ? [winner, winner] : [winner, winner, 3 - winner, winner, 3 - winner, winner]) {
    await scoreGoal(f, teamId);
    assert.equal(f.config.isMatchFinished(), false, 'a two-goal lead cannot end regulation');
  }
  const mirror = mirrorRoom(f, { frameOrdered: true }); t.after(() => mirror.close());
  await scoreGoal(f, winner);
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.config.shootoutSystem.isActive(), false);
  assert.equal(f.room.gameState.state, 2, 'the decisive goal keeps its native celebration');
  assert.equal(f.room.gameState.pauseGameTickCounter, 0, 'do not pause on the goal');
  assert.equal(completed.length, 0, 'result processing waits for the kickoff reset');
  assert.ok(!f.messages.some(m => /^(?:Red|Blue) team won the match$/u.test(m.text)));
  const finalScore = { ...f.config.matchDataSystem.store.getState().score };
  f.config.onTeamGoal(3 - winner, 0, {}, 0);
  f.config.onGameEnd(3 - winner);
  assert.deepEqual(f.config.matchDataSystem.store.getState().score, finalScore, 'late events cannot alter the decisive score');
  assert.equal(completed.length, 0, 'a second end event cannot bypass the pending celebration');
  for (let i = 0; i < 200 && f.room.gameState.state === 2; i++) {
    await f.steps(1); mirror.check();
  }
  assert.equal(f.room.gameState.state, 0);
  for (const a of f.flow.state.lineup.assignments) {
    const expected = getKickoffPosition(a, f.positions.config.formations[a.formationId].teams[a.teamId]);
    const actual = f.room.getPlayerDisc(a.playerId).pos;
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 0.01,
      'the chosen kickoff formation is placed before the pause');
  }
  assert.equal(completed.length, 1);
  assert.equal(completed[0].winningTeamId, winner);
  const goalsFor = scorelessLoser ? 3 : 5, goalsAgainst = scorelessLoser ? 0 : 2;
  assert.deepEqual(completed[0].score, winner === 1
    ? { red: goalsFor, blue: goalsAgainst } : { red: goalsAgainst, blue: goalsFor });
  assert.equal(completed[0].forfeit, null, 'mercy result must not become a 3-0 forfeit');
  const starters = completed[0].players.filter(player => player.time.inPlayTicks > 0);
  assert.ok(starters.length > 0);
  assert.ok(starters.every(player => player.extra.startedMatch === true && Number.isFinite(player.rating)),
    'short matches still rate everyone who started on the pitch');
  const tr = `${winner === 1 ? '🔴 Kırmızı' : '🔵 Mavi'} takım farkı 3'e çıkardığı için maç sona erdi.`;
  assert.equal(f.messages.filter(m => m.id === trPlayer && m.text === tr).length, 1);
  assert.ok(f.messages.some(m => m.id === enPlayer && m.text.includes('went 3 goals ahead')));
  const winningLines = f.messages.filter(m => /^(?:Red|Blue) team has won the match$/u.test(m.text));
  assert.equal(winningLines.length, 14);
  assert.ok(winningLines.every(m => m.text === `${winner === 1 ? 'Red' : 'Blue'} team has won the match`));
  assert.equal(f.flow.state.winStreak.count, 7);
  assert.ok(!f.messages.some(m => /maçtır kazanıyor|matches in a row/u.test(m.text)),
    'the streak waits for the post-match statistics');
  const finalGame = f.room.gameState, finalStadium = f.room.stadium;
  assert.ok(finalGame, 'the result announcement must not close the native game');
  assert.equal(finalGame.pauseGameTickCounter, 120, 'the decisive regulation goal pauses the game');
  await f.steps(280);
  assert.equal(f.room.gameState, finalGame, 'the paused game stays open during the result wait');
  assert.notEqual(f.room.gameState.state, 3, 'the game must not enter the native end screen');
  assert.equal(f.room.stadium, finalStadium);
  assert.equal(f.flow.state.phase, 'match', 'keep the existing five-second post-match delay');
  await f.steps(22);
  assert.equal(f.flow.state.phase, 'formation');
  const streakTr = `${winner === 1 ? 'Kırmızı' : 'Mavi'} takım 7 maçtır kazanıyor.`;
  const streakEn = `${winner === 1 ? 'Red' : 'Blue'} team has won 7 matches in a row.`;
  const trMessages = f.messages.filter(m => m.id === trPlayer).map(m => m.text);
  assert.equal(trMessages.filter(text => text === streakTr).length, 1);
  assert.ok(trMessages.indexOf(streakTr) > trMessages.findIndex(text => text.includes('RATING:')));
  assert.equal(f.messages.filter(m => m.id === enPlayer && m.text === streakEn).length, 1);
  for (const id of winners) assert.equal(f.flow.state.assignments.get(id), winner);
  assert.equal(completed.length, 1);
  assert.deepEqual(f.errors, []);
});

for (const recovery of ['stop/start', 'room restart']) test(`a pending three-goal result cannot pause or end a fresh game after ${recovery}`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  for (let i = 0; i < 3; i++) await scoreGoal(f, 1);
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.room.gameState.state, 2);
  if (recovery === 'stop/start') {
    f.room.stopGame(); f.room.startGame(); await f.settle();
  } else {
    await f.config.restartRoom(); await f.settle(); await f.draft();
  }
  await f.steps(200);
  assert.equal(f.config.isMatchFinished(), false);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0);
  assert.equal(f.flow.state.phase, 'match');
  assert.deepEqual(f.config.matchDataSystem.store.getState().score, { red: 0, blue: 0 });
  assert.ok(!f.messages.some(m => /^(?:Red|Blue) team won the match$/u.test(m.text)));
  assert.deepEqual(f.errors, []);
});

for (const winner of [1, 2]) test(`team ${winner}: a vacant position cannot open a substitution pause on the decisive goal`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(24); await f.draft(); await f.kickOff();
  await scoreGoal(f, winner); await scoreGoal(f, winner);
  while (f.room.gameState.state === 2) await f.steps(1);
  await f.kickOff();
  const losingTeam = 3 - winner;
  const leaving = f.room.players.find(p => p.team.id === losingTeam
    && p.id !== f.flow.state.captains[losingTeam]);
  f.room.kickPlayer(leaving.id); await f.settle();
  assert.ok(f.flow.getMatchVacancies().includes(losingTeam));
  assert.ok(f.flow.getMatchCandidates().length > 0);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0);
  await scoreGoal(f, winner);
  assert.equal(f.room.gameState.state, 2);
  assert.equal(f.room.gameState.pauseGameTickCounter, 0,
    'the finished match must not pause to recruit a replacement');
  while (f.room.gameState.state === 2) await f.steps(1);
  assert.equal(f.room.gameState.pauseGameTickCounter, 120);
  assert.equal(f.config.matchData.getLastMatch().winningTeamId, winner);
  assert.deepEqual(f.errors, []);
});
