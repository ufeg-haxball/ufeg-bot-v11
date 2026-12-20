const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const profiles = require('../../config/rules/position-profiles.config');

test('V11 position expulsion that forfeits a seven-player side completes the same native frame on both peers', async t => {
  const decisions = [];
  const f = createFullFlowRoom({ hostOperations: true,
    refereeConfig: { positions: { outsideSeconds: .05, returnSeconds: .05 } },
    onRefereeDecision: event => decisions.push(event),
  });
  t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const offender = f.flow.state.lineup.assignments.find(a => a.teamId === 1 && a.role === 'goalkeeper');
  for (const a of f.flow.state.lineup.assignments) {
    const p = profiles[a.slotKey], sign = a.teamId === 1 ? 1 : -1;
    f.input(a.playerId, 0);
    f.room.setPlayerDiscProperties(a.playerId, {
      x: sign * p.x * 1600, y: sign * p.lane * 900, xspeed: 0, yspeed: 0,
    });
  }
  f.room.setPlayerDiscProperties(offender.playerId, { x: 0, y: 600 });
  f.room.setDiscProperties(0, { x: -300, y: 0, xspeed: 0, yspeed: 0 });
  const peer = mirrorRoom(f, { frameOrdered: true });
  t.after(() => peer.close());
  let checked = 0;
  for (; checked < 120 && !f.config.isMatchFinished(); checked++) {
    await f.steps(1); peer.check();
  }
  assert.ok(checked > 0);
  assert.ok(decisions.some(e => e.type === 'position_expelled' && e.playerId === offender.playerId));
  assert.equal(f.config.isMatchFinished(), true);
  assert.equal(f.config.matchData.getState().winningTeamId, 2);
  assert.equal(f.room.getPlayer(offender.playerId), undefined);
  assert.deepEqual(f.errors, []);
});
