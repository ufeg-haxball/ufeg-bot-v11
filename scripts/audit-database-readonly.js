// Metadata and aggregate counts only. Never emit player IDs, passwords or URLs.
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const { poolOptions } = require('../src/services/supabase/postgres-document.store');

async function main() {
  const client = new Client(poolOptions());
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const checks = {
      duplicate_active_auth_per_uid: `SELECT count(*)::integer AS count FROM (
        SELECT uid FROM hb_identity.auth_links WHERE revoked=false GROUP BY uid HAVING count(*)>1) q`,
      duplicate_nickname_per_uid: `SELECT count(*)::integer AS count FROM (
        SELECT uid FROM hb_identity.nickname_claims GROUP BY uid HAVING count(*)>1) q`,
      protected_without_active_nickname: `SELECT count(*)::integer AS count FROM hb_identity.profiles p
        WHERE p.password_protected AND NOT EXISTS (
          SELECT 1 FROM hb_identity.nickname_claims n WHERE n.uid=p.uid AND n.state='active')`,
      pending_nickname_claims: `SELECT count(*)::integer AS count FROM hb_identity.nickname_claims WHERE state='pending'`,
      profiles_without_auth_account: `SELECT count(*)::integer AS count FROM hb_identity.profiles p
        WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=p.uid)`,
      manual_or_uncertain_credentials: `SELECT count(*)::integer AS count FROM hb_identity.credential_operations
        WHERE state='manual' OR (state='auth_inflight' AND updated_at<clock_timestamp()-interval '60 seconds')`,
      football_profiles_without_shared_account: `SELECT count(*)::integer AS count FROM public.room_documents d
        WHERE split_part(d.path,'/',1)='users' AND NOT EXISTS (
          SELECT 1 FROM hb_identity.profiles p WHERE p.uid::text=split_part(d.path,'/',2))`,
      malformed_football_profile: `SELECT count(*)::integer AS count FROM public.room_documents
        WHERE split_part(path,'/',1)='users' AND jsonb_typeof(value->'profile') IS DISTINCT FROM 'object'`,
      invalid_document_path: `SELECT count(*)::integer AS count FROM public.room_documents
        WHERE path='' OR path LIKE '/%' OR path LIKE '%/' OR path LIKE '%//%'`,
    };
    let issues = 0;
    for (const [name, sql] of Object.entries(checks)) {
      const { rows } = await client.query(sql);
      console.log(`${name}: ${rows[0].count}`);
      issues += rows[0].count;
    }
    const { rows } = await client.query(`SELECT
      has_function_privilege('anon','public.hb_login_lookup(text,text)','EXECUTE') AS anon_login,
      has_function_privilege('authenticated','public.hb_password_copy_get(uuid,text)','EXECUTE') AS player_password,
      has_function_privilege('service_role','public.hb_login_lookup(text,text)','EXECUTE') AS server_login,
      has_table_privilege('anon','hb_identity.credential_copies','SELECT') AS anon_password,
      has_function_privilege('anon','public.room_document_get(text)','EXECUTE') AS anon_game_data,
      has_function_privilege('authenticated','public.room_document_compare_apply(jsonb,jsonb)','EXECUTE') AS player_game_write`);
    const p = rows[0];
    if (p.anon_login || p.player_password || !p.server_login || p.anon_password || p.anon_game_data || p.player_game_write) {
      throw new Error('database_role_permissions_failed');
    }
    console.log('Database role permissions: OK');
    await client.query('ROLLBACK');
    console.log(`Read-only integrity check complete; aggregate findings: ${issues}`);
    if (issues) process.exitCode = 1;
  } finally { await client.end().catch(() => {}); }
}
if (require.main === module) main().catch(() => {
  console.error('Read-only database audit failed; no user data printed or changed.');
  process.exitCode = 1;
});
module.exports = { main };
