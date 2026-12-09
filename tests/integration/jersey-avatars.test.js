const test = require('node:test');
const assert = require('node:assert/strict');
const { OperationType } = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createPlayerAvatarSystem } = require('../../src/football/players/player-avatar.system');

test('jersey numbers remain under temporary card, positioning and slide avatars', () => {
  const p = { id: 1, avatar: 'A' };
  const room = { players: [p], setPlayerAvatar(id, value) { assert.equal(id, 1); p.headlessAvatar = value; } };
  const avatars = createPlayerAvatarSystem({ getRoom: () => room });
  avatars.syncJerseys([{ playerId: 1, slotKey: 'mr' }]);
  assert.equal(p.headlessAvatar, '11');
  assert.equal(avatars.getOriginalNumber(1), '11');
  for (const [layer, value] of [['slide', 'S'], ['position', 'P'], ['card', 'C']]) {
    avatars.set(1, layer, value);
    avatars.syncJerseys([{ playerId: 1, slotKey: 'mr' }]);
    assert.equal(p.headlessAvatar, value);
    assert.equal(avatars.getOriginalNumber(1), '11');
    avatars.clear(1, layer);
    assert.equal(p.headlessAvatar, '11');
  }
  avatars.syncJerseys([]);
  assert.equal(p.headlessAvatar, 'A');
  assert.equal(avatars.getOriginalNumber(1), null);
});

test('both teams get their position numbers and client avatar operations are rejected', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot();
  if (f.flow.state.captainStage === 'signup') await f.advance(10001);
  const first = f.flow.state.assignments.keys().next().value;
  await f.select(first);
  const selected = f.positions.state.assignments.get(first);
  const expected = { gk: '1', dl: '2', dr: '3', ml: '7', mc: '10', mr: '11', st: '9' };
  assert.equal(f.room.getPlayer(first).headlessAvatar, expected[selected.slotKey], 'number appears during formation');
  await f.draft(); await f.kickOff();
  for (const assignment of f.flow.state.lineup.assignments) {
    const p = f.room.getPlayer(assignment.playerId);
    assert.equal(p.headlessAvatar, expected[assignment.slotKey]);
    assert.equal(f.config.playerSessions.get(p.id).originalJerseyNumber, expected[assignment.slotKey]);
    assert.equal(f.config.onOperationReceived(OperationType.SetAvatar, { byId: p.id, value: 'X' }), false);
    assert.equal(f.config.onOperationReceived(OperationType.SetHeadlessAvatar, { byId: p.id, value: 'X' }), false);
    assert.equal(p.headlessAvatar, expected[assignment.slotKey]);
  }
  assert.deepEqual(f.errors, []);
});
