const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { getPlayerDisplayName } = require('../../src/room/players/player-display-name');

for (const scope of ['general', 1, 2]) test(`native captain signup ${scope}: private first confirmation and public repeated plus`, async t => {
  let chatTime = 100000;
  const calls = [];
  const f = createFullFlowRoom({ chatNow: () => chatTime,
    onAnnouncement: (...args) => calls.push(args) });
  t.after(() => f.close());
  await f.boot(scope === 'general' ? 14 : 33);
  let playerId = 1;
  if (scope !== 'general') {
    await f.draft(); await f.kickOff();
    f.config.onGameEnd(3 - scope);
    await f.advance(5001);
    playerId = [...f.flow.state.assignments].find(([, teamId]) => teamId === scope)[0];
  }
  assert.equal(f.flow.state.captainStage, 'signup');
  const name = getPlayerDisplayName(f.room.getPlayer(playerId), f.config.playerSessions.get(playerId));
  const confirmation = `@${name}, kaptanlık için aday oldun.`;
  calls.length = 0;
  f.chat(playerId, '+');
  assert.deepEqual(calls.map(([text, id, color]) => [text, id, color]), [[confirmation, playerId,
    scope === 'general' ? 0xffffff : scope === 1 ? 0xe74c3c : 0x3498db]]);
  assert.deepEqual([...f.flow.state.captainCandidates], [playerId]);
  chatTime += 1100;
  f.chat(playerId, '+');
  assert.equal(calls.filter(([text]) => text === confirmation).length, 1);
  const publicMessages = calls.filter(([text]) => /(?::|❯) \+$/u.test(text));
  assert.equal(publicMessages.length, f.room.players.length);
  assert.deepEqual(new Set(publicMessages.map(([, id]) => id)), new Set(f.room.players.map(p => p.id)));
  assert.deepEqual([...f.flow.state.captainCandidates], [playerId]);
  assert.deepEqual(f.errors, []);
});

test('native team election: only the first plus bypasses mute, repeated plus follows ordinary chat rules', async t => {
  let chatTime = 100000;
  const calls = [];
  const f = createFullFlowRoom({ chatNow: () => chatTime,
    onAnnouncement: (...args) => calls.push(args) });
  t.after(() => f.close());
  await f.boot(16); await f.draft(); await f.kickOff();
  f.sandbox.playerLeave(f.flow.state.captains[2]); await f.settle();
  const playerId = [...f.flow.state.lockedMatchTeams].find(([, teamId]) => teamId === 2)[0];
  const name = getPlayerDisplayName(f.room.getPlayer(playerId), f.config.playerSessions.get(playerId));
  const confirmation = `@${name}, kaptanlık için aday oldun.`;
  f.config.commandSystem.state.globalMute = true;
  calls.length = 0;
  f.chat(playerId, '+');
  assert.deepEqual(calls.map(([text, id, color]) => [text, id, color]), [[confirmation, playerId, 0x3498db]]);
  f.chat(playerId, '+');
  assert.equal(calls.filter(([text]) => text === confirmation).length, 1);
  assert.ok(!calls.some(([text]) => /(?::|❯) \+$/u.test(text)));
  f.config.commandSystem.state.globalMute = false;
  chatTime += 1100;
  f.chat(playerId, '+');
  assert.equal(calls.filter(([text]) => /(?::|❯) \+$/u.test(text)).length, f.room.players.length);
  assert.equal(calls.filter(([text]) => text === confirmation).length, 1);
  assert.deepEqual([...f.flow.state.matchCaptainElections.get(2).candidates], [playerId]);
  assert.deepEqual(f.errors, []);
});
