const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createDatabaseRuntime } = require('../../src/services/database');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { createMatchResultWriter } = require('../../src/football/match/match-result.writer');
const { createRankCard } = require('../../src/commands/rank-card');

const roles = { gk: 'goalkeeper', dl: 'defender', dr: 'defender', dcl: 'defender', dcr: 'defender',
  dml: 'midfielder', dmr: 'midfielder', ml: 'midfielder', mc: 'midfielder', mr: 'midfielder', st: 'forward' };
const codes = { gk: 'GK', dl: 'LB', dr: 'RB', dcl: 'LCB', dcr: 'RCB',
  dml: 'LDM', dmr: 'RDM', ml: 'LM', mc: 'CAM', mr: 'RM', st: 'ST' };

for (const provider of ['json', 'sqlite', 'supabase-fixture']) {
  test(`${provider}: V11 stores all 22 players and 11 slots, preserves V7 accounts and replays once`, async t => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'ufeg-v11-db-'));
    const env = { DATABASE_PROVIDER: provider, DATABASE_ENCRYPTION_KEY: '83'.repeat(32),
      JSON_FILE: join(directory, 'accounts.json'), SQLITE_FILE: join(directory, 'accounts.sqlite') };
    let db, repository, documents, writer;
    t.after(async () => {
      await writer?.finalize(); await db?.close();
      // directory is the exact disposable path returned by mkdtemp above.
      await fs.rm(directory, { recursive: true, force: true });
    });
    if (provider === 'supabase-fixture') {
      const fixture = createSupabaseFixture();
      repository = fixture.repository;
      documents = { rpc: async (name, params) => {
        const response = await fixture.fetchImpl(`https://example.supabase.co/rest/v1/rpc/${name}`,
          { method: 'POST', body: JSON.stringify(params) });
        return response.json();
      } };
    } else {
      db = createDatabaseRuntime({ env });
      await db.setup(); repository = db.repository; documents = db.documents;
    }
    const read = path => documents.rpc('room_document_get', { p_path: path });
    const requests = [], players = [];
    for (const teamId of [1, 2]) for (const [slot, role] of Object.entries(roles)) {
      const request = { playerAuth: `v11-${teamId}-${slot}`, playerConn: `v11-conn-${teamId}-${slot}`,
        nick: `V11 ${teamId} ${slot}`, flag: 'tr' };
      const { account } = await repository.tryAutoLogin(request);
      requests.push(request);
      players.push({ uid: account.uid, name: request.nick, teamId, primaryPosition: role, positionSlot: slot,
        rating: 8, time: { onFieldTicks: 54000, inPlayTicks: 54000 },
        stats: { goals: slot === 'st' ? 1 : 0 },
        extra: { positionTicks: { [role]: 54000 }, slotTicks: { [slot]: 54000 } } });
    }
    const legacy = players.find(p => p.teamId === 1 && p.positionSlot === 'dml');
    const legacyPath = `users/${legacy.uid}/profile`;
    await documents.rpc('room_document_apply', { p_changes: { [legacyPath]: {
      ...await read(legacyPath), xp: 1234, font: 'small',
      stats: { seasonPoints: 120, goals: 7, wins: 3 },
      positionHistory: { matches: 10, byRole: { midfielder: 10 } },
    } } });
    // The final slot is ST, but most of this match was played at LDM.
    legacy.primaryPosition = 'forward'; legacy.positionSlot = 'st';
    legacy.extra = { positionTicks: { midfielder: 48000, forward: 6000 },
      slotTicks: { dml: 48000, st: 6000 } };
    const benchRequest = { playerAuth: 'v11-bench', playerConn: 'v11-bench', nick: 'V11 Bench', flag: 'tr' };
    const bench = (await repository.tryAutoLogin(benchRequest)).account;
    const waiting = { uid: bench.uid, teamId: 1, primaryPosition: 'forward', positionSlot: 'st',
      rating: 8, time: { onFieldTicks: 0, inPlayTicks: 0 }, stats: { goals: 0 } };
    const match = { matchId: 'match-v11-database-contract', status: 'finished', phase: 'match', reason: 'ended',
      winningTeamId: 1, score: { red: 1, blue: 1 }, shootout: { score: { red: 11, blue: 10 },
        attempts: Array.from({ length: 22 }, (_, index) => ({ teamId: index % 2 + 1, scored: index !== 21 })) },
      startedAt: 1000, endedAt: 901000, players: [...players, waiting] };
    writer = createMatchResultWriter({ directory: join(directory, 'outbox'), getRepository: () => repository });
    await writer.enqueue(match); await writer.enqueue(match); await writer.flush();
    await repository.saveMatchArchive(match); await repository.saveMatchArchive(match);
    assert.deepEqual(await fs.readdir(join(directory, 'outbox')), []);
    const snapshot = await read('users');

    if (db) {
      await writer.finalize(); await db.close();
      db = createDatabaseRuntime({ env }); await db.check();
      repository = db.repository; documents = db.documents;
    }
    assert.deepEqual(await read('users'), snapshot, 'reopening preserves every committed account');
    for (let index = 0; index < players.length; index++) {
      const p = players[index], originalSlot = Object.keys(roles)[index % 11];
      const profile = await read(`users/${p.uid}/profile`), listing = await read(`accountIndex/${p.uid}`);
      const login = (await repository.tryAutoLogin(requests[index])).account;
      assert.equal(login.uid, p.uid);
      assert.equal(profile.ratedMatchCount, 1);
      assert.equal(profile.stats.goals, p === legacy ? 7 : originalSlot === 'st' ? 1 : 0,
        'shootout goals never enter normal goal totals');
      assert.equal(profile.stats.wins, p === legacy ? 4 : p.teamId === 1 ? 1 : 0);
      assert.equal(profile.stats.losses, p.teamId === 2 ? 1 : 0);
      assert.equal(profile.xp, p === legacy ? 1774 : p.teamId === 1 ? 540 : 440,
        '900 live seconds earn full V11 match XP');
      assert.equal(profile.stats.rankPoints, p === legacy ? 153 : p.teamId === 1 ? 33 : 0);
      assert.equal(profile.positionHistory.matches, p === legacy ? 11 : 1);
      assert.deepEqual(profile.positionHistory.bySlot, { [originalSlot]: 1 });
      assert.deepEqual(profile.positionHistory.byRole, { [roles[originalSlot]]: p === legacy ? 11 : 1 });
      assert.deepEqual(listing.positionHistory, profile.positionHistory);
      assert.deepEqual(login.positionHistory, profile.positionHistory);
      assert.deepEqual(login.stats, listing.stats);
      if (p === legacy) assert.equal(login.font, 'small');
      const card = createRankCard({ ...login, positionHistory: { ...login.positionHistory, matches: 10 } }, 'en');
      assert.ok(card.lines[1].endsWith(`POSITION ${codes[originalSlot]}`));
    }
    const benchLogin = (await repository.tryAutoLogin(benchRequest)).account;
    assert.equal(benchLogin.xp, 0); assert.equal(benchLogin.positionHistory.matches, 0);
    assert.equal(benchLogin.stats.wins, 0);
    const archive = await read(`matchArchives/${match.matchId}`);
    assert.equal(archive.manifest.complete, true);
    assert.equal(archive.summary.players.length, 23);
    assert.deepEqual(archive.summary.shootout.score, { red: 11, blue: 10 });
    assert.equal(archive.summary.shootout.attempts.length, 22);
    assert.equal((await read(`matchArchiveIndex/${match.matchId}`)).playerCount, 23);
    t.diagnostic('22 active players, all 11 V11 slots, 900-second rewards, legacy profile retention, bench exclusion, shootout archive and duplicate delivery verified.');
  });
}
