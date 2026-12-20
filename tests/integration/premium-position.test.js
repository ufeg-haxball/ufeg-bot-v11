const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { getJerseyNumber } = require('../../src/football/players/jersey-numbers');

for (const [teamId, slotKey] of [[1, 'dl'], [2, 'gk']]) {
  test(`native team ${teamId}: premium claim of ${slotKey} preserves statistics and changes live role`, async t => {
    const f = createFullFlowRoom({ isPremiumAuth: () => true });
    t.after(() => f.close()); await f.boot(22); await f.draft(); await f.kickOff();
    const vacant = f.flow.state.lineup.assignments.find(a => a.teamId === teamId && a.slotKey === slotKey);
    const previous = f.flow.state.lineup.assignments.find(a => a.teamId === teamId && a.slotKey === 'st');
    const id = previous.playerId, session = f.config.playerSessions.get(id), record = f.config.matchData.get(id);
    f.config.matchData.increment(id, 'goals', 2); f.config.matchData.increment(id, 'assists', 1);
    f.config.matchData.recordCard(id, 'yellow');
    const stats = structuredClone(record.stats), cards = structuredClone(record.cards), time = structuredClone(record.time);
    const uid = session.uid;
    f.messages.length = 0; f.sandbox.playerLeave(vacant.playerId); await f.settle();
    const number = getJerseyNumber(slotKey);
    const messages = f.messages.filter(m => m.text.startsWith('!mevki '));
    const teamPlayers = f.room.players.filter(p => p.team.id === teamId).map(p => p.id).sort((a,b) => a-b);
    assert.deepEqual(messages.map(m => m.id).sort((a,b) => a-b), teamPlayers);
    assert.ok(messages.every(m => m.text === `!mevki ${number} yazarak boşalan mevkiye geçebilirsiniz`));
    const disc = f.room.getPlayerDisc(id), pos = { ...disc.pos }, speed = { ...disc.speed };
    const waiting = f.config.substitutionSystem.getState().waiting.size;
    assert.equal(f.chat(id, `!mevki ${number}`), false);
    assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === id).slotKey, slotKey);
    assert.equal(f.config.matchData.get(id), record); assert.equal(session.uid, uid);
    assert.equal(record.primaryPosition, vacant.role); assert.equal(session.primaryPosition, vacant.role);
    assert.equal(record.isGoalkeeper, slotKey === 'gk');
    assert.equal(session.originalJerseyNumber, number);
    assert.deepEqual(record.stats, stats); assert.deepEqual(record.cards, cards); assert.deepEqual(record.time, time);
    assert.deepEqual({ ...disc.pos }, pos); assert.deepEqual({ ...disc.speed }, speed);
    assert.equal(f.config.substitutionSystem.getState().waiting.size, waiting);
    assert.equal(f.room.getPlayer(id).headlessAvatar, number);
    await f.steps(1);
    assert.equal(record.extra.positioning.role, vacant.role);
    assert.equal(record.extra.positioning.slotKey, slotKey);
    assert.ok(record.time.onFieldTicks >= time.onFieldTicks);
    assert.equal(record.stats.goals, 2); assert.equal(record.cards.yellow, 1);
    assert.ok(f.flow.state.vacantSlots.some(s => s.teamId === teamId && s.slotKey === 'st'));
    f.messages.length = 0;
    const other = f.room.players.find(p => p.team.id === teamId && p.id !== id).id;
    assert.equal(f.chat(other, `!mevki ${number}`), false);
    assert.equal(f.messages.length, 0, 'filled slot produces no error or repeat announcement');
    assert.deepEqual(f.errors, []);
  });
}
