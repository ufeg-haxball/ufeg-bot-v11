const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connectionSettings, checkStandaloneDatabase } = require('../../src/services/supabase/standalone-database');
const { buildStandaloneSql } = require('../../scripts/build-standalone-sql');
const env = { SUPABASE_URL: 'https://unit.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test',
  SUPABASE_DB_URL: 'postgresql://postgres.unit:private@aws-0-test.pooler.supabase.com/postgres' };
const installation = { id: '11111111-1111-4111-8111-111111111111', mode: 'football-standalone', version: 1 };
function fixture({ remote = installation, activated = true, identityReady = true, status = 200, dbError = null } = {}) {
  const calls = [];
  const client = { async query(sql) {
    calls.push(sql);
    if (dbError) throw dbError;
    return { rows: sql.includes('installation_info') ? [{value: installation}]
      : sql.includes('to_regprocedure') ? [{ready: identityReady}] : [{version: 2, activated}] };
  } };
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return { ok: status === 200, status, json: async () => url.endsWith('/hb_premium_get_by_auth') ? {}
      : url.includes('/rpc/') ? remote : {users: []} };
  };
  return { calls, client, fetchImpl };
}
test('API and PostgreSQL project mismatches are rejected without displaying credentials', () => {
  assert.throws(() => connectionSettings({...env, SUPABASE_DB_URL: env.SUPABASE_DB_URL.replace('postgres.unit', 'postgres.other')}),
    {code: 'supabase_project_mismatch'});
  assert.throws(() => connectionSettings({...env, SUPABASE_DB_URL: ''}), {code: 'standalone_configuration_missing'});
});
test('a matching installation checks Auth Admin permission and credential protocol using only reads', async () => {
  const f = fixture();
  assert.deepEqual(await checkStandaloneDatabase({env, ...f}), installation);
  assert.ok(f.calls.filter(c => typeof c === 'string').every(sql => sql.startsWith('SELECT')));
  assert.equal(f.calls.filter(c => typeof c !== 'string').length, 3);
});
test('even matching hostname strings cannot bypass a different API installation ID', async () => {
  const f = fixture({ remote: {...installation, id: 'other'} });
  await assert.rejects(checkStandaloneDatabase({env, ...f}), {code: 'supabase_project_mismatch'});
});
test('an inactive credential protocol or an invalid secret key blocks room startup', async () => {
  for (const [options, code] of [[{activated:false},'credential_protocol_not_activated'],
    [{status:401},'service_credentials_invalid'], [{dbError:{code:'42883'}},'standalone_schema_not_installed']]) {
    await assert.rejects(checkStandaloneDatabase({env, ...fixture(options)}), {code});
  }
});
test('raw database errors and secrets never escape the public startup check', async () => {
  const f = fixture({dbError:new Error('private password and host')});
  await assert.rejects(checkStandaloneDatabase({env, ...f}), error => {
    assert.equal(error.code,'standalone_database_unavailable');
    assert.ok(!error.message.includes('private')); return true;
  });
});

test('old installations require the additive auth upgrade before room startup', async () => {
  await assert.rejects(checkStandaloneDatabase({env, ...fixture({identityReady: false})}),
    {code: 'auth_identity_upgrade_required'});
  assert.deepEqual(await checkStandaloneDatabase({env, ...fixture({identityReady: false}), requireAuthIdentity: false}), installation);
});
test('the complete SQL bundle stays transactional, refuses nonempty targets and includes activated password v2', () => {
  const sql = buildStandaloneSql();
  assert.equal(sql, fs.readFileSync(path.join(__dirname,'../../supabase/setup/sql/standalone.sql'),'utf8').replace(/\r\n/g, '\n'));
  assert.equal((sql.match(/^BEGIN;$/gm)||[]).length,1);
  assert.equal((sql.match(/^COMMIT;$/gm)||[]).length,1);
  assert.ok(sql.indexOf('standalone_requires_empty_project') < sql.indexOf('CREATE SCHEMA'));
  assert.ok(sql.indexOf('SET activated=true') < sql.indexOf('CREATE TABLE hb_identity.football_installation'));
  assert.ok(!/ENABLE ROW LEVEL SECURITY/u.test(sql));
  assert.ok(!/hb_import_existing/u.test(sql));
});
