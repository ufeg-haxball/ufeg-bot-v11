require('../config/server.config');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { poolOptions } = require('../src/services/supabase/postgres-document.store');
const { connectionSettings, apiRequest, checkStandaloneDatabase } = require('../src/services/supabase/standalone-database');
const { buildStandaloneSql } = require('./build-standalone-sql');

async function main() {
  const settings = connectionSettings();
  await apiRequest(settings, '/auth/v1/admin/users?page=1&per_page=1');
  const client = new Client(poolOptions({ timeoutMs: 60000 }));
  try {
    await client.connect();
    const exists = await client.query("SELECT to_regclass('hb_identity.football_installation') IS NOT NULL AS present");
    if (exists.rows[0].present) {
      await checkStandaloneDatabase({ client, requireAuthIdentity: false });
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('football-standalone-setup',0))");
      await client.query(fs.readFileSync(path.join(__dirname, '../supabase/setup/sql/auth-identity.sql'), 'utf8'));
      await client.query('COMMIT');
      await client.query(fs.readFileSync(path.join(__dirname, '../supabase/setup/sql/career-v1.sql'), 'utf8'));
      console.log('Auth identity functions installed; existing passwords, accounts and memberships preserved.');
    } else {
      const sql = buildStandaloneSql();
      fs.writeFileSync(path.join(__dirname, '../supabase/setup/sql/standalone.sql'), sql);
      await client.query(sql);
      console.log('Football standalone schema installed; credential v2 active; career documents protected with RLS.');
    }
    // PostgREST reloads its schema asynchronously after the commit.
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try { await checkStandaloneDatabase({ client }); lastError = null; break; }
      catch (error) {
        lastError = error;
        if (error.code !== 'standalone_api_not_ready') throw error;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    if (lastError) throw lastError;
    console.log('API, secret key and PostgreSQL installation match: OK');
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { await client.end().catch(() => {}); }
}
if (require.main === module) main().catch(error => {
  console.error('Standalone setup failed: ' + (/^[a-zA-Z0-9_]+$/u.test(error.code || '') ? error.code : 'setup_failed'));
  process.exitCode = 1;
});
module.exports = { main };
