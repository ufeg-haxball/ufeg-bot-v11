const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

for (const teamId of [1, 2]) for (const secondYellow of [false, true]) for (const penalty of [false, true]) {
  test(`native team ${teamId} ${secondYellow ? 'second yellow' : 'red'} immediately awards ${penalty ? 'a penalty' : 'a free kick'} despite possession`, async t => {
    const decisions = [];
    const f = createFullFlowRoom({
      decideFoul: () => ({ isFoul: true, sanction: secondYellow ? 'yellow' : 'red' }),
      onRefereeDecision: event => decisions.push(event),
    });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const offender = f.room.players.find(p => p.team.id === 3 - teamId).id;
    const victim = f.room.players.find(p => p.team.id === teamId).id;
    if (secondYellow) {
      f.config.refereeSystem.handleFoul({ offenderId: offender, offenderTeamId: 3 - teamId,
        victimId: victim, victimTeamId: teamId, position: { x: 0, y: 0 }, decision: { sanction: 'yellow' } });
      f.config.refereeSystem.handleAction('out');
      f.config.freeKickSystem.resetAll();
    }
    const direction = teamId === 1 ? 1 : -1;
    const x = (penalty ? 1300 : 600) * direction;
    for (const player of f.room.players) f.room.setPlayerDiscProperties(player.id,
      { x: 0, y: 400 + player.id * 10, xspeed: 0, yspeed: 0 });
    f.room.setPlayerDiscProperties(victim, { x, y: 0, xspeed: direction, yspeed: 0 });
    f.room.setPlayerDiscProperties(offender,
      { x: x - 20 * direction, y: 0, xspeed: 5 * direction, yspeed: 0 });
    f.room.setDiscProperties(0, { x: x + 10 * direction, y: 0, xspeed: direction, yspeed: 0 });
    decisions.length = 0; f.messages.length = 0;
    f.config.foulSystem.handleSlideStart(offender);
    f.config.foulSystem.handleSlidePlayerCollision({ slidingPlayerId: offender, otherPlayerId: victim });
    await f.settle();
    assert.equal(f.config.refereeSystem.getPendingFoul(), null);
    assert.equal(f.config.freeKickSystem.isRestartActive(), !penalty);
    assert.equal(f.config.penaltySystem.isRestartActive(), penalty);
    assert.ok(!decisions.some(event => event.type === 'advantage_started'));
    assert.ok(!f.messages.some(message => message.text.includes('avantaja')));
    const cards = decisions.filter(event => event.type === 'card_awarded');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].sanction, 'red');
    assert.equal(cards[0].secondYellow, secondYellow);
    assert.equal(cards[0].playerId, offender);
    assert.deepEqual(f.errors, []);
  });
}

test('native exclusive free kick shows distance after the team line, but a penalty does not', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const victim = f.room.players.find(p => p.team.id === 1).id;
  f.config.playerSessions.get(victim).language = 'tr';
  f.messages.length = 0;
  const event = f.config.freeKickSystem.handleFoul({ victimId: victim, victimTeamId: 1,
    position: { x: 720, y: 500 } });
  assert.equal(event.exclusiveToVictim, true);
  const lines = f.messages.filter(m => m.id === victim).map(m => m.text);
  assert.deepEqual(lines.slice(-2), ['🔴 Kırmızı takım serbest vuruş kullanacak.', '🥅 Kaleye 33 m']);
  f.config.freeKickSystem.resetAll();
  f.messages.length = 0;
  const penalty = f.config.freeKickSystem.handleFoul({ victimId: victim, victimTeamId: 1,
    position: { x: 1300, y: 0 } });
  assert.equal(penalty.type, 'penalty_candidate');
  assert.equal(f.config.penaltySystem.isRestartActive(), true);
  assert.ok(!f.messages.some(m => m.text.startsWith('🥅')));
  assert.deepEqual(f.errors, []);
});

for (const teamId of [1, 2]) for (const advantage of [false, true]) {
  test(`team ${teamId} foul/card/free-kick announcements are ordered and localized (${advantage ? 'recalled advantage' : 'immediate restart'})`, async t => {
    const f = createFullFlowRoom({ decideFoul: () => ({ isFoul: true, sanction: 'yellow' }) });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const offender = f.room.players.find(p => p.team.id === 3 - teamId).id;
    const victim = f.room.players.find(p => p.team.id === teamId).id;
    f.config.playerSessions.get(offender).language = 'tr';
    f.config.playerSessions.get(victim).language = 'en';
    for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, {
      x: 700, y: 400 + p.id * 10, xspeed: 0, yspeed: 0,
    });
    f.room.setPlayerDiscProperties(offender, { x: 0, y: 0, xspeed: 5, yspeed: 0 });
    f.room.setPlayerDiscProperties(victim, { x: 10, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, { x: 10, y: advantage ? 0 : 400, xspeed: 0, yspeed: 0 });
    const calls = [], original = f.room.sendAnnouncement;
    f.room.sendAnnouncement = function (...args) { calls.push(args); return original.apply(this, args); };
    f.config.foulSystem.handleSlideStart(offender);
    f.config.foulSystem.handleSlidePlayerCollision({ slidingPlayerId: offender, otherPlayerId: victim });
    await f.settle();
    if (advantage) {
      assert.ok(f.config.refereeSystem.getPendingFoul());
      assert.equal(f.config.freeKickSystem.isRestartActive(), false);
      assert.ok(!calls.some(call => call[0].startsWith('🟨') || call[0].includes('serbest vuruş')));
      assert.equal(f.config.refereeSystem.handleKick(offender), true);
    }
    assert.equal(f.config.freeKickSystem.isRestartActive(), true);
    const name = f.config.playerSessions.get(offender).name;
    const trTeam = teamId === 1 ? 'Kırmızı' : 'Mavi';
    const enTeam = teamId === 1 ? 'Red' : 'Blue';
    const icon = teamId === 1 ? '🔴' : '🔵';
    for (const [recipient, expected] of [
      [offender, [`🚫 ${trTeam} takım için faul.`, `🟨 @${name}, sarı kart.`, `${icon} ${trTeam} takım serbest vuruş kullanacak.`]],
      [victim, [`🚫 Foul for the ${enTeam} team.`, `🟨 @${name}, yellow card.`, `${icon} ${enTeam} team will take a free kick.`]],
    ]) {
      if (advantage) {
        assert.ok(!calls.some(call => call[1] === recipient && call[0] === expected[0]));
        expected[0] = recipient === offender ? '▶️ Faul avantaja bırakıldı.' : '▶️ Foul: advantage played.';
      }
      const relevant = calls.filter(call => call[1] === recipient && expected.includes(call[0]));
      assert.deepEqual(relevant.map(call => call[0]), expected);
      assert.ok(relevant.every(call => call[3] === 'normal'));
      assert.equal(relevant[0][2], advantage ? 0xfefefe : 0xff4242);
      assert.equal(relevant[1][2], 0xedca2d);
      assert.equal(relevant[2][2], 0xfefefe);
    }
    assert.deepEqual(f.errors, []);
  });
}
