const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { mirrorRoom } = require('../fixtures/mirror-room');
const profiles = require('../../config/rules/position-profiles.config');

test('V11: full regulation draw, all 22 takers, sudden death and exactly one persisted result', async t => {
  const backend = createSupabaseFixture();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'v11-shootout-'));
  const finished = [], victories = [];
  const f = createFullFlowRoom({ hostOperations: true, accountRepository: backend.repository,
    enableMatchResults: true, matchResultDirectory: directory,
    onMatchDataFinished: match => { if (match.reason === 'ended') finished.push(match); },
  });
  let client;
  t.after(async () => {
    client?.close(); await f.config.matchResultWriter.flush(); await f.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  await f.boot(22); await f.draft(); await f.kickOff();
  const duration = require('../../config/rules/match-flow.config').matchDurationMinutes * 60;
  assert.equal(f.config.matchClockSystem.settings.durationSeconds, duration);
  let pulse = 0;
  for (let batch = 0; batch < Math.ceil(duration / 5) + 5 && !f.config.matchClockSystem.state.finished; batch++) {
    for (const a of f.flow.state.lineup.assignments) {
      const profile = profiles[a.slotKey], sign = a.teamId === 1 ? 1 : -1;
      const offset = a.slotKey === 'dcl' ? -140 : a.slotKey === 'dcr' ? 140 : 0;
      f.room.setPlayerDiscProperties(a.playerId, { x: sign * profile.x * 1600,
        y: sign * profile.lane * 900 + offset, xspeed: 0, yspeed: 0 });
      f.input(a.playerId, pulse % 2 ? 16 : 0);
    }
    pulse++;
    // Red's last touch is in its own half: no pending final attack.
    f.room.setDiscProperties(0, { x: -100, y: -100, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
    await f.steps(300);
  }
  assert.ok(f.config.matchClockSystem.state.realTicks >= duration * 60);
  await f.advance(1001);
  const series = f.config.shootoutSystem;
  assert.equal(series.isActive(), true);
  assert.deepEqual(series.state.score, { red: 0, blue: 0 });
  assert.equal(finished.length, 0, 'regulation draw is not saved as a separate result');
  const frozen = new Map(f.config.matchData.list().map(p => [p.playerId,
    { time: structuredClone(p.time), slots: structuredClone(p.extra.slotTicks), goals: p.stats.goals }]));
  for (const side of ['red', 'blue']) {
    assert.equal(series.state.orders[side].length, 11);
    assert.equal(series.state.orders[side].at(-1).role, 'goalkeeper');
  }
  client = mirrorRoom(f, { frameOrdered: true });
  const end = f.config.onGameEnd;
  f.config.onGameEnd = (...args) => { victories.push(args[0]); return end(...args); };
  const used = { 1: new Set(), 2: new Set() };
  for (let round = 1; round <= 11; round++) {
    for (const teamId of [1, 2]) {
      const attempt = series.state.current;
      assert.equal(attempt.teamId, teamId);
      assert.equal(attempt.number, round);
      assert.equal(used[teamId].has(attempt.taker.playerId), false);
      used[teamId].add(attempt.taker.playerId);
      if (round === 11) assert.equal(attempt.taker.role, 'goalkeeper');
      const scored = round < 11 || teamId === 1;
      f.room.setPlayerDiscProperties(attempt.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
      // Cross the actual goal/miss trigger in native physics, not handleTeamGoal().
      f.room.setDiscProperties(0, scored ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
        : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
      await f.steps(10); client.check();
      assert.equal(attempt.status, 'resolved');
      assert.equal(series.state.history.at(-1).scored, scored);
      if (round === 11 && teamId === 2) {
        await f.steps(220); client.check();
      } else {
        await f.advance(2001); await f.advance(1001); client.check();
      }
    }
  }
  assert.deepEqual(series.state.score, { red: 11, blue: 10 });
  assert.deepEqual(series.state.attempts, { red: 11, blue: 11 });
  assert.equal(series.state.history.length, 22);
  assert.equal(series.state.markerStart, 10);
  assert.equal(series.state.status, 'finished');
  assert.deepEqual(victories, [1]);
  assert.equal(finished.length, 1);
  const match = finished[0];
  assert.deepEqual(match.score, { red: 0, blue: 0 });
  assert.equal(match.winningTeamId, 1);
  assert.equal(match.shootout.attempts.length, 22);
  assert.deepEqual(match.shootout.score, { red: 11, blue: 10 });
  for (const p of match.players) {
    const before = frozen.get(p.playerId);
    assert.deepEqual(p.time, before.time, 'shootout never inflates regulation minutes');
    assert.deepEqual(p.extra.slotTicks, before.slots);
    assert.equal(p.stats.goals, before.goals, 'shootout goals stay out of regulation statistics');
    assert.ok(Number.isFinite(p.rating));
  }
  await f.config.matchResultWriter.flush();
  assert.equal(Object.keys(backend.root.users).length, 22);
  for (const user of Object.values(backend.root.users)) assert.equal(user.profile.positionHistory.matches, 1);
  const saved = structuredClone(backend.root.users);
  await f.config.matchResultWriter.enqueue(match);
  assert.deepEqual(backend.root.users, saved);
  assert.deepEqual(f.errors, []);
  t.diagnostic(`11v11, ${duration} live seconds, 0-0; 22 native attempts, 11-10 sudden death, both GKs took kick 11; client replay and single career write verified.`);
});
