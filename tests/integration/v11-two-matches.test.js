const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { getJerseyNumber } = require('../../src/football/players/jersey-numbers');
const { getMostPlayedSlot } = require('../../src/football/match/played-position');
const { createRankCard } = require('../../src/commands/rank-card');
const { calculateMatchRewards } = require('../../src/room/players/player-progression');
const { t: translate } = require('../../src/i18n');
const profiles = require('../../config/rules/position-profiles.config');

// Two complete, consecutive native games using the configured match duration. Accounts use the real
// repository/reward code against an isolated document backend; no live DB.
test('V11: two full matches preserve roles through departures, substitutions, Premium and career writes', async t => {
  const backend = createSupabaseFixture();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'v11-two-matches-'));
  const finished = [], premium = new Set();
  const duration = require('../../config/rules/match-flow.config').matchDurationMinutes * 60;
  const f = createFullFlowRoom({
    accountRepository: backend.repository, enableMatchResults: true,
    matchResultDirectory: directory, hostOperations: true,
    isPremiumAuth: auth => premium.has(auth),
    onMatchDataFinished: match => { if (match.reason === 'ended') finished.push(match); },
  });
  t.after(async () => {
    await f.config.matchResultWriter.flush(); await f.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const assignment = id => f.flow.state.lineup.assignments.find(a => a.playerId === id);
  const role = (teamId, slotKey) => f.flow.state.lineup.assignments.find(a => a.teamId === teamId && a.slotKey === slotKey);
  const checkRoster = () => {
    for (const teamId of [1, 2]) {
      const roster = f.flow.state.lineup.assignments.filter(a => a.teamId === teamId);
      assert.equal(roster.length, 11);
      assert.equal(new Set(roster.map(a => a.slotKey)).size, 11);
      assert.equal(new Set(roster.map(a => getJerseyNumber(a.slotKey))).size, 11);
      for (const a of roster) {
        assert.equal(f.room.getPlayer(a.playerId).team.id, teamId);
        assert.equal(f.config.playerSessions.get(a.playerId).originalJerseyNumber, getJerseyNumber(a.slotKey));
        assert.equal(f.config.matchDataSystem.store.get(a.playerId).positionSlot, a.slotKey);
      }
    }
  };
  // Keep scripted players active and in their lanes. All referee, inactivity,
  // physics, clock and statistics callbacks remain enabled throughout.
  let pulse = 0;
  function arrange() {
    for (const a of f.flow.state.lineup.assignments) {
      if (f.config.substitutionSystem.isWaiting(a.playerId)) continue;
      const p = profiles[a.slotKey], direction = a.teamId === 1 ? 1 : -1;
      const offset = a.slotKey === 'dcl' ? -140 : a.slotKey === 'dcr' ? 140 : 0;
      f.room.setPlayerDiscProperties(a.playerId, {
        x: direction * p.x * 1600, y: direction * p.lane * 900 + offset, xspeed: 0, yspeed: 0,
      });
      f.input(a.playerId, pulse % 2 ? 16 : 0);
    }
    pulse++;
    f.room.setDiscProperties(0, { x: 0, y: -100, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
  }
  async function play(ticks) {
    for (let left = ticks; left > 0;) {
      arrange(); const batch = Math.min(left, 300); await f.steps(batch); left -= batch;
    }
  }
  async function score(teamId) {
    const a = role(teamId, 'st'), direction = teamId === 1 ? 1 : -1;
    f.room.setPlayerDiscProperties(a.playerId, { x: direction * 1552, y: 0, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, { x: direction * 1577, y: 0, xspeed: 0, yspeed: 0 });
    f.input(a.playerId, 0); await f.steps(1);
    f.input(a.playerId, 16); await f.steps(20); f.input(a.playerId, 0);
    assert.equal(f.room.gameState.state, 2, 'native shot must produce a real goal');
    await f.steps(190); await f.kickOff();
  }
  await f.boot(22);
  let nextId = 23;
  const expectedCareer = new Map();
  for (const round of [1, 2]) {
    f.messages.length = 0;
    await f.draft();
    assert.equal(f.config.matchClockSystem.settings.durationSeconds, duration);
    const starters = structuredClone(f.flow.state.lineup.assignments);
    for (const a of starters) {
      const language = f.config.playerSessions.get(a.playerId).language;
      const text = translate(language, 'formation.role.' + a.slotKey);
      assert.ok(f.messages.some(m => m.id === a.playerId && m.text.includes(text)), `start notice: ${a.slotKey}`);
    }
    checkRoster(); await f.kickOff(); await play(Math.round(duration * 60 / 4));
    const teamId = round === 1 ? 1 : 2;
    const departingSlots = round === 1 ? ['st', 'mc', 'dml', 'gk'] : ['mr', 'dmr', 'st', 'ml'];
    for (const slotKey of departingSlots) {
      f.sandbox.playerLeave(role(teamId, slotKey).playerId); await f.settle();
    }
    await f.advance(10001); // Complete captain re-election when the captain left.
    assert.equal(f.flow.state.vacantSlots.filter(a => a.teamId === teamId).length, 4);
    const mover = role(teamId, 'dr');
    if (round === 1) {
      // Non-Premium and occupied/opponent-only positions cannot be claimed.
      f.chat(mover.playerId, '!mevki 9'); await f.settle();
      assert.equal(assignment(mover.playerId).slotKey, 'dr');
      premium.add(f.room.getPlayer(mover.playerId).auth);
      f.chat(mover.playerId, '!mevki 5'); await f.settle();
      assert.equal(assignment(mover.playerId).slotKey, 'dr');
      f.chat(mover.playerId, '!mevki 9'); await f.settle();
      assert.equal(assignment(mover.playerId).slotKey, 'st');
      f.chat(mover.playerId, '!mevki 1'); await f.settle();
      assert.equal(assignment(mover.playerId).slotKey, 'st', 'one successful switch per match');
    }
    const expected = round === 1 ? ['gk', 'dr', 'dml', 'mc'] : ['dmr', 'mr', 'ml', 'st'];
    const entrants = [];
    for (const slotKey of expected) {
      const id = nextId++; await f.join(id);
      f.chat(f.flow.state.captains[teamId], String(id)); await f.settle();
      assert.equal(assignment(id)?.slotKey, slotKey, `round ${round}: vacancy priority`);
      assert.equal(f.config.substitutionSystem.isWaiting(id), true);
      const before = f.config.matchDataSystem.store.get(id).time.onFieldTicks;
      await f.steps(2);
      assert.equal(f.config.matchDataSystem.store.get(id).time.onFieldTicks, before, 'bench time is excluded');
      entrants.push(id);
    }
    // A real stoppage releases the waiting entrants and announces their roles.
    f.config.throwInSystem.awardThrowIn({ teamId, side: 'top', x: 0, reason: 'simulation' });
    for (const id of entrants) {
      assert.equal(f.config.substitutionSystem.isWaiting(id), false);
      const text = translate(f.config.playerSessions.get(id).language, 'gameplay.sub.enterPosition', {
        position: translate('tr', 'formation.role.' + assignment(id).slotKey),
      });
      assert.ok(f.messages.some(m => m.id === id && m.text === text), `entry notice: ${assignment(id).slotKey}`);
    }
    // Take the throw-in with a native kick from outside the touchline.
    const takerId = entrants[0], ball = f.room.getBall().pos;
    f.room.setPlayerDiscProperties(takerId, { x: ball.x, y: ball.y - 24, xspeed: 0, yspeed: 0 });
    f.input(takerId, 0); await f.steps(1);
    f.input(takerId, 16); await f.steps(30); f.input(takerId, 0);
    assert.equal(f.config.throwInSystem.isRestartActive(), false, 'native throw-in returns the ball to play');
    checkRoster(); await play(Math.round(duration * 60 * 7 / 12));
    if (round === 2) {
      const previousMover = starters.find(a => premium.has(f.room.getPlayer(a.playerId)?.auth));
      assert.ok(previousMover, 'Premium player survives into the next match');
    }
    await score(round === 1 ? 1 : 2);
    // Play to the regulation whistle through the real match clock.
    for (let i = 0; i < Math.ceil(duration / 30) + 10 && !f.config.isMatchFinished(); i++) await play(300);
    assert.equal(f.config.isMatchFinished(), true);
    assert.equal(finished.length, round);
    const match = finished.at(-1);
    assert.deepEqual(match.score, round === 1 ? { red: 1, blue: 0 } : { red: 0, blue: 1 });
    assert.equal(match.winningTeamId, round === 1 ? 1 : 2);
    assert.ok(f.config.matchClockSystem.state.realTicks >= duration * 60);
    assert.equal(match.players.filter(p => p.time.inPlayTicks > 0).length, 26);
    assert.ok(match.players.filter(p => p.time.inPlayTicks > 0).every(p => Number.isFinite(p.rating)));
    assert.equal(match.players.filter(p => p.stats.playerOfTheMatch === 1).length, 1);
    for (const p of match.players.filter(p => p.time.inPlayTicks > 0)) {
      const slot = getMostPlayedSlot(p);
      assert.ok(slot);
      assert.equal(Object.values(p.extra.slotTicks).reduce((a, b) => a + b, 0), p.time.onFieldTicks);
      const expectedReward = calculateMatchRewards(p, match.winningTeamId);
      const old = expectedCareer.get(p.uid) ?? { rank: 0, xp: 0, matches: 0 };
      expectedCareer.set(p.uid, { rank: Math.max(0, old.rank + expectedReward.rankDelta),
        xp: old.xp + expectedReward.xpGained, matches: old.matches + 1 });
    }
    await f.config.matchResultWriter.flush();
    for (const [uid, expectedAccount] of expectedCareer) {
      const profile = backend.root.users[uid].profile;
      assert.equal(profile.stats.rankPoints, expectedAccount.rank);
      assert.equal(profile.xp, expectedAccount.xp);
      assert.equal(profile.positionHistory.matches, expectedAccount.matches);
      assert.equal(Object.values(profile.positionHistory.bySlot).reduce((a, b) => a + b, 0), expectedAccount.matches);
    }
    // A repeated delivery must not duplicate positions, results, XP or rank.
    const saved = structuredClone(backend.root.users);
    await f.config.matchResultWriter.enqueue(match);
    assert.deepEqual(backend.root.users, saved);
    await f.advance(5001); await f.advance(1001); await f.settle();
    for (const p of match.players.filter(p => f.room.getPlayer(p.playerId) && p.time.inPlayTicks > 0)) {
      assert.ok(f.messages.some(m => m.id === p.playerId && m.text.includes('RATING:')
        && m.text.includes(translate(f.config.playerSessions.get(p.playerId).language, 'formation.role.' + getMostPlayedSlot(p)))));
    }
    assert.deepEqual(f.errors, []);
    t.diagnostic(`Match ${round}: 11v11, ${duration} live seconds, score ${match.score.red}-${match.score.blue}; `
      + `4 departures + 4 replacements (${expected.join(' > ')}), 26 rated participants, career writes and duplicate delivery verified.`);
  }
  const survivor = f.room.players.find(p => expectedCareer.get(f.config.playerSessions.get(p.id).uid)?.matches === 2);
  const session = f.config.playerSessions.get(survivor.id);
  assert.equal(session.positionHistory.matches, 2);
  // The existing ten-match display threshold stays intact; detailed history
  // already accumulates from match one and survives account reloads.
  const login = await backend.repository.tryAutoLogin({ playerAuth: survivor.auth, playerConn: survivor.conn, nameKey: session.name.toLowerCase() });
  assert.deepEqual(login.account.positionHistory, session.positionHistory);
  const card = createRankCard({ ...session, positionHistory: { ...session.positionHistory, matches: 10 } }, 'en');
  assert.doesNotMatch(card.lines[1], /POSITION -$/);
});
