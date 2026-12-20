// Explicit live test: creates random test-only identities, then removes only those.
require('../config/server.config');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID, randomBytes } = require('node:crypto');
const { createSharedAccountService, sha256, validateNickname } = require('../src/services/supabase/shared-account.service');
const { createPlayerAccountRepository } = require('../src/services/supabase/player-account.repository');
const { closePostgresDocumentStore } = require('../src/services/supabase/postgres-document.store');
const option = name => process.argv[process.argv.indexOf(name) + 1];

async function main() {
  if (!process.argv.includes('--run')) throw Object.assign(new Error(), { code: 'explicit_run_required' });
  const installation = await require('../src/services/supabase/standalone-database').checkStandaloneDatabase();
  const caFile = process.env.SUPABASE_DB_CA_FILE || (process.argv.includes('--ca') && option('--ca'))
    || require('node:path').join(__dirname, '../supabase/setup/certs/prod-ca-2021.crt');
  process.env.SUPABASE_DB_CA_FILE = caFile;
  const { Client } = require('pg');
  const url = process.env.SUPABASE_URL.trim().replace(/\/+$/u, '');
  const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY).trim();
  const dbUrl = new URL(process.env.SUPABASE_DB_URL);
  for (const param of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) dbUrl.searchParams.delete(param);
  const client = new Client({ connectionString: dbUrl.toString(),
    ssl: { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true },
    connectionTimeoutMillis: 10000, query_timeout: 15000,
    application_name: 'haxball-football-standalone-live-test' });
  const runId = randomUUID(), created = new Set(), contexts = [];
  const matchId = `match-live-${runId}`;
  const headers = { apikey: key, ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}),
    'Content-Type': 'application/json' };
  const journal = require('node:path').join(__dirname, '../logs/standalone-live-cleanup.json');
  fs.mkdirSync(require('node:path').dirname(journal), { recursive: true });
  if (fs.existsSync(journal)) {
    const previous = JSON.parse(fs.readFileSync(journal, 'utf8'));
    if (previous.uids?.length && !previous.cleaned) {
      await client.end();
      throw Object.assign(new Error(), { code: 'previous_test_cleanup_required' });
    }
  }
  function saveJournal() { fs.writeFileSync(journal, JSON.stringify({ runId, installationId: installation.id, uids: [...created] })); }
  async function trackedFetch(target, options) {
    if (target.includes('/rest/v1/rpc/room_document_')) {
      throw Object.assign(new Error(), { code: 'football_rest_path_not_allowed' });
    }
    const result = await fetch(target, options);
    if (target === `${url}/auth/v1/admin/users` && options.method === 'POST' && result.ok) {
      const payload = await result.clone().json();
      const uid = payload.id ?? payload.user?.id;
      if (uid) { created.add(uid); saveJournal(); }
    }
    return result;
  }
  const primaryService = createSharedAccountService({ url, key, fetchImpl: trackedFetch });
  const second = createSharedAccountService({ url, key, fetchImpl: trackedFetch });
  const repository = createPlayerAccountRepository({ config: { url, key }, sharedAccountService: primaryService,
    fetchImpl: trackedFetch });
  const nick = `Live-${runId.slice(0, 12)}`;
  const a = { auth: `live-a-${runId}`, conn: `live-ca-${runId}`, nick, flag: 'tr' };
  const b = { auth: `live-b-${runId}`, conn: `live-cb-${runId}`, nick, flag: 'tr' };
  contexts.push(a, b);
  const request = ctx => ({ playerAuth: ctx.auth, playerConn: ctx.conn, nick: ctx.nick,
    displayName: ctx.nick, flag: ctx.flag, autoRegister: true });
  let connected = false, stage = 'connect', failed = false;
  try {
    await client.connect(); connected = true;
    await client.query('BEGIN READ ONLY');
    const before = await client.query(fs.readFileSync(require('node:path').join(__dirname,
      '../supabase/setup/sql/identity-consistency-check.sql'), 'utf8'));
    assert.deepEqual(Object.values(before[0].rows[0]), [false, false, true, false]);
    assert.ok(before.slice(2).every(result => result.rowCount === 0));
    await client.query('ROLLBACK');
    console.log('SQL permissions and consistency: OK (verified TLS)');

    stage = 'standalone_join';
    const first = await primaryService.join(a), other = await second.join(a);
    assert.equal(first.status, 'authenticated'); assert.equal(first.uid, other.uid);
    assert.equal(created.size, 1);
    const { account } = await repository.tryAutoLogin(request(a));
    assert.equal(account.uid, first.uid); assert.equal(account.xp, 0);
    await client.query('UPDATE public.room_documents SET value = jsonb_set(value, \'{profile,xp}\', \'1234\') WHERE path = $1', [`users/${first.uid}`]);
    assert.equal((await repository.tryAutoLogin(request(a))).account.xp, 1234);
    console.log('Standalone auth reconnect and football career persistence: OK');

    stage = 'football_writes';
    const participant = { uid: first.uid, teamId: 1, primaryPosition: 'forward', rating: 7.5,
      stats: { goals: 2, assists: 1 }, time: { onFieldTicks: 25200, inPlayTicks: 25200 } };
    await repository.recordMatchResults([participant], { matchId, winningTeamId: 1 });
    const career = (await repository.tryAutoLogin(request(a))).account;
    assert.ok(career.xp > 1234); assert.equal(career.stats.goals, 2);
    await repository.recordMatchResults([participant], { matchId, winningTeamId: 1 });
    assert.equal((await repository.tryAutoLogin(request(a))).account.xp, career.xp);
    await repository.recordPositionAppearances([participant], { matchId });
    const ban = { uid: first.uid, auth: a.auth, banTime: Date.now() + 600000, explainBan: 'isolated-live-test' };
    await repository.saveTimedBan(ban);
    assert.ok((await repository.listTimedBans()).some(row => row.uid === first.uid));
    await repository.clearTimedBan(ban);
    assert.ok(!(await repository.listTimedBans()).some(row => row.uid === first.uid));
    await repository.saveMatchArchive({ matchId, status: 'finished', reason: 'ended', phase: 'match',
      startedAt: Date.now() - 1000, endedAt: Date.now(), score: { red: 1, blue: 0 },
      winningTeamId: 1, players: [participant], telemetry: { events: [{ type: 'test_goal' }], frames: [] } });
    const archive = await client.query('SELECT value FROM public.room_documents WHERE path = $1', [`matchArchives/${matchId}`]);
    assert.equal(archive.rows[0].value.manifest.complete, true);
    const appearance = (await repository.tryAutoLogin(request(a))).account;
    assert.equal(appearance.positionHistory.matches, 1);
    assert.equal(appearance.positionHistory.byRole.forward, 1);
    const ranking = await repository.getStatLeaderboard('goals', { uid: first.uid });
    assert.equal(ranking.self.value, 2);
    await repository.rememberIdentity({ ...request(a), uid: first.uid, displayName: nick,
      nameKey: validateNickname(nick).nameKey });
    assert.deepEqual(await repository.findPreviousNames(request(a)), { auth: nick, ip: nick });
    console.log('PostgreSQL match rewards/idempotency, positions, ban/unban and archive: OK');
    console.log('Leaderboards and auth/connection name history: OK');

    stage = 'vip';
    const vip = require('../src/services/shared-premium').createSharedPremiumService({ url, key, fetchImpl: trackedFetch });
    assert.equal(await vip.get(a.auth), 0);
    const initialExpiry = await vip.extend(a.auth, 1);
    const extensions = await Promise.all([vip.extend(a.auth, 1), vip.extend(a.auth, 1)]);
    assert.ok(Math.abs(Math.max(...extensions) - initialExpiry - 2 * 86400000) < 1000);
    assert.equal(await vip.get(a.auth), Math.max(...extensions));
    const reset = await vip.set(a.auth, 1);
    assert.ok(Math.abs(reset-Date.now()-86400000)<3000);
    await vip.revoke(a.auth); assert.equal(await vip.get(a.auth), 0);
    console.log('Local Premium grant/read, concurrent extensions and revoke: OK');

    stage = 'protect';
    const password = `Aa1!${randomBytes(18).toString('hex')}`;
    const newPassword = `Bb2!${randomBytes(18).toString('hex')}`;
    await repository.protectAccount({ ...request(a), uid: first.uid, password });
    assert.equal((await second.join(b)).status, 'password_required');
    assert.equal(created.size, 1, 'protected foreign nick must not create an account');
    console.log('Local nickname/password protection: OK');

    stage = 'password_login';
    await assert.rejects(second.loginPassword({ ...b, password: 'Wrong-Live-Password123!' }), { code: 'invalid_credentials' });
    const login = await second.loginPassword({ ...b, password });
    assert.equal(login.uid, first.uid);
    assert.equal(await vip.get(a.auth), 0);
    await assert.rejects(vip.extend(a.auth, 1), {code: 'auth_account_not_found'});
    await vip.extend(b.auth, 1);
    assert.ok(await vip.get(b.auth) > Date.now());
    assert.equal((await primaryService.lookup(a)).status, 'password_required');
    await assert.rejects(primaryService.getSavedPassword({ ...a, uid: first.uid }), { code: 'session_binding_changed' });
    console.log('Wrong password rejected; correct password replaces old auth: OK');

    stage = 'language_font_password';
    await repository.setLanguagePreference({ ...request(b), uid: first.uid, language: 'en' });
    await repository.setFontPreference({ ...request(b), uid: first.uid, font: 'small' });
    await repository.changePassword({ ...request(b), uid: first.uid }, newPassword);
    assert.equal(await repository.getSavedPassword({ ...request(b), uid: first.uid }), newPassword);
    const updated = (await repository.tryAutoLogin(request(b))).account;
    assert.equal(updated.language, 'en'); assert.equal(updated.font, 'small'); assert.equal(updated.xp, career.xp);
    assert.equal((await primaryService.join(b)).language, 'en');
    const doc = await client.query('SELECT value FROM public.room_documents WHERE path = $1', [`users/${first.uid}`]);
    assert.equal(doc.rows[0].value.profile.password, undefined);
    assert.equal(doc.rows[0].value.profile.auth, undefined);
    assert.ok(!JSON.stringify(doc.rows).includes(newPassword));
    console.log('Local language/password change/recovery; font; no password in game documents: OK');

    stage = 'local_throttle';
    const quota = { auth: `quota-a-${runId}`, conn: `quota-c-${runId}`, nick: `Quota-${runId.slice(0,12)}`, flag: 'tr' };
    contexts.push(quota);
    for (let attempt = 0; attempt < 5; attempt++) await primaryService.consumeManualAttempt(quota);
    await assert.rejects(primaryService.consumeManualAttempt(quota), { code: 'rate_limited' });
    console.log('Local five-operations/60-second throttle: OK');
  } catch (error) {
    failed = true;
    console.error(`Live test failed at ${stage}: ${error.code || 'assertion_or_request_failed'}`);
  } finally {
    if (connected) {
      try {
        await client.query('ROLLBACK');
        await client.query('BEGIN');
        const ids = [...created];
        const paths = ids.flatMap(uid => [`users/${uid}`, `accountIndex/${uid}`, `playerMatchArchives/${uid}`]);
        if (ids.length) paths.push(`matchArchives/${matchId}`, `matchArchiveIndex/${matchId}`,
          ...contexts.flatMap(ctx => [`activeBans/${sha256(ctx.auth)}`,
            `playerIdentities/auth/${sha256(ctx.auth)}`, `playerIdentities/ip/${sha256(ctx.conn)}`]));
        await client.query('DELETE FROM public.room_documents WHERE path = ANY($1::text[])', [paths]);
        if ((await client.query("SELECT to_regclass('hb_identity.credential_operations') AS present")).rows[0].present) {
          await client.query('DELETE FROM hb_identity.credential_operations WHERE uid = ANY($1::uuid[])', [ids]);
        }
        for (const table of ['premium_memberships', 'credential_copies', 'nickname_claims', 'auth_links', 'profiles']) {
          await client.query(`DELETE FROM hb_identity.${table} WHERE uid = ANY($1::uuid[])`, [ids]);
        }
        for (const ctx of contexts) {
          for (const [scope, hash] of [['auth', sha256(ctx.auth)], ['nick', sha256(validateNickname(ctx.nick).nameKey)], ['conn', sha256(ctx.conn)]]) {
            await client.query('DELETE FROM hb_identity.login_throttles WHERE scope = $1 AND scope_hash = $2', [scope, hash]);
          }
        }
        await client.query('COMMIT');
        for (const uid of ids) {
          const result = await fetch(`${url}/auth/v1/admin/users/${uid}`, {
            method: 'DELETE', headers, signal: AbortSignal.timeout(10000) });
          if (!result.ok) throw Object.assign(new Error(), { code: 'test_auth_cleanup_failed' });
          const verify = await fetch(`${url}/auth/v1/admin/users/${uid}`, {
            headers, signal: AbortSignal.timeout(10000) });
          assert.equal(verify.status, 404);
        }
        fs.writeFileSync(journal, JSON.stringify({ runId, cleaned: true, removedTestAccounts: ids.length }));
        console.log('Temporary test accounts, game documents and throttle keys removed: OK');
      } catch (error) {
        failed = true; await client.query('ROLLBACK').catch(() => {});
        console.error(`Test cleanup failed: ${error.code || 'cleanup_verification_failed'}; see local cleanup journal`);
      }
    }
    await client.end().catch(() => {});
    await closePostgresDocumentStore();
  }
  if (failed) process.exitCode = 1;
}
if (require.main === module) main().catch(error => {
  console.error(`Live test could not start: ${error.code || 'configuration_or_module_error'}`);
  process.exitCode = 1;
});
module.exports = { main };
