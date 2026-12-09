const { Client } = require('pg');
const { poolOptions } = require('./postgres-document.store');
const { fetchJson } = require('./fetch-json');

const failure = code => Object.assign(new Error(code), { code });
function connectionSettings(env = process.env) {
  let url, db;
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  try { url = new URL(env.SUPABASE_URL?.trim()); db = new URL(env.SUPABASE_DB_URL?.trim()); }
  catch { throw failure('standalone_configuration_missing'); }
  const ref = url.hostname.split('.')[0];
  if (url.protocol !== 'https:' || !key || !['postgres:', 'postgresql:'].includes(db.protocol)) {
    throw failure('standalone_configuration_invalid');
  }
  if (url.hostname.endsWith('.supabase.co') && db.hostname !== `db.${ref}.supabase.co`
    && decodeURIComponent(db.username) !== `postgres.${ref}`) throw failure('supabase_project_mismatch');
  return { url: url.origin, key, dbUrl: env.SUPABASE_DB_URL,
    caFile: env.SUPABASE_DB_CA_FILE,
    headers: { apikey: key, ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json', Accept: 'application/json' } };
}
async function apiRequest(settings, endpoint, { fetchImpl = globalThis.fetch, timeoutMs = 10000, ...options } = {}) {
  let result;
  try {
    result = await fetchJson(fetchImpl, settings.url + endpoint,
      { ...options, headers: settings.headers }, { timeoutMs, errorFactory: failure });
  } catch { throw failure('supabase_api_unavailable'); }
  if (!result.response.ok) throw failure([401, 403].includes(result.response.status)
    ? 'service_credentials_invalid' : 'standalone_api_not_ready');
  return result.payload;
}
async function checkStandaloneDatabase({ env = process.env, client, fetchImpl = globalThis.fetch,
  requireAuthIdentity = true } = {}) {
  const settings = connectionSettings(env);
  const owned = !client;
  client ??= new Client(poolOptions({ dbUrl: settings.dbUrl, caFile: settings.caFile }));
  try {
    if (owned) await client.connect();
    const installed = await client.query('SELECT public.football_installation_info() AS value');
    const sql = installed.rows[0]?.value;
    if (!sql?.id || sql.mode !== 'football-standalone' || sql.version !== 1) throw failure('standalone_installation_invalid');
    const api = await apiRequest(settings, '/rest/v1/rpc/football_installation_info',
      { fetchImpl, method: 'POST', body: '{}' });
    if (api?.id !== sql.id || api?.mode !== sql.mode || api?.version !== sql.version) {
      throw failure('supabase_project_mismatch');
    }
    await apiRequest(settings, '/auth/v1/admin/users?page=1&per_page=1', { fetchImpl });
    const protocol = await client.query('SELECT version,activated FROM hb_identity.credential_protocol WHERE singleton');
    if (protocol.rows[0]?.version !== 2 || protocol.rows[0]?.activated !== true) throw failure('credential_protocol_not_activated');
    if (requireAuthIdentity) {
      const identity = await client.query(`SELECT
        to_regprocedure('public.hb_premium_get_by_auth(text[])') IS NOT NULL
        AND to_regprocedure('public.hb_premium_get_for_auth(text,uuid)') IS NOT NULL
        AND to_regprocedure('public.hb_premium_extend_by_auth(text,integer)') IS NOT NULL
        AND to_regprocedure('public.hb_premium_revoke_by_auth(text)') IS NOT NULL
        AND to_regprocedure('public.hb_premium_set_days_by_auth(text,integer)') IS NOT NULL AS ready`);
      if (identity.rows[0]?.ready !== true) throw failure('auth_identity_upgrade_required');
      const premium = await apiRequest(settings, '/rest/v1/rpc/hb_premium_get_by_auth',
        { fetchImpl, method: 'POST', body: '{"p_auth_hashes":[]}' });
      if (!premium || typeof premium !== 'object' || Array.isArray(premium)
        || Object.keys(premium).length) throw failure('standalone_api_not_ready');
    }
    return { id: sql.id, mode: sql.mode, version: sql.version };
  } catch (error) {
    if (['42883', '42P01', '3F000'].includes(error.code)) throw failure('standalone_schema_not_installed');
    const safe = ['standalone_installation_invalid', 'supabase_project_mismatch', 'supabase_api_unavailable',
      'service_credentials_invalid', 'standalone_api_not_ready', 'credential_protocol_not_activated',
      'auth_identity_upgrade_required'];
    throw safe.includes(error.code) ? error : failure('standalone_database_unavailable');
  } finally { if (owned) await client.end().catch(() => {}); }
}
module.exports = { connectionSettings, apiRequest, checkStandaloneDatabase };
