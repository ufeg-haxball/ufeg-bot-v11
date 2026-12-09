const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { Pool } = require('pg');

class PostgresDocumentError extends Error {
  constructor(code) { super(code); this.code = code; this.name = 'PostgresDocumentError'; }
}
const fail = code => { throw new PostgresDocumentError(code); };
const queries = Object.freeze({
  room_document_get: ['SELECT public.room_document_get($1::text) AS value', ['p_path']],
  room_document_apply: ['SELECT public.room_document_apply($1::jsonb) AS value', ['p_changes']],
  room_document_cas: ['SELECT public.room_document_cas($1::text, $2::jsonb, $3::jsonb) AS value', ['p_path', 'p_expected', 'p_value']],
  room_document_compare_apply: ['SELECT public.room_document_compare_apply($1::jsonb, $2::jsonb) AS value', ['p_expected', 'p_changes']],
});

function poolOptions({ dbUrl = process.env.SUPABASE_DB_URL,
  caFile = process.env.SUPABASE_DB_CA_FILE || resolve(__dirname, '../../../supabase/setup/certs/prod-ca-2021.crt'),
  timeoutMs = 10000 } = {}) {
  if (!dbUrl) fail('supabase_db_url_missing');
  let connection;
  try { connection = new URL(dbUrl.trim()); } catch { fail('supabase_db_url_invalid'); }
  if (!['postgres:', 'postgresql:'].includes(connection.protocol)) fail('supabase_db_url_invalid');
  // pg connection-string SSL options override the explicit SSL object. Only the
  // configured CA is authoritative; never let sslmode=disable/no-verify bypass it.
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl']) connection.searchParams.delete(key);
  let ca;
  try { ca = readFileSync(caFile, 'utf8'); } catch { fail('supabase_db_ca_missing'); }
  return { connectionString: connection.toString(), ssl: { ca, rejectUnauthorized: true },
    max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs, statement_timeout: timeoutMs,
    idle_in_transaction_session_timeout: timeoutMs, keepAlive: true,
    allowExitOnIdle: true, application_name: 'ufeg-bot' };
}

function createPostgresDocumentStore({ pool, ...options } = {}) {
  const ownedPool = pool ?? new Pool(poolOptions(options));
  let closed = false, closePromise;
  // Idle connection failures must not crash Node or expose connection credentials.
  ownedPool.on('error', () => {});
  return {
    async queryMarket({mode='value',position=null,search='',offset=0,limit=10,now=Date.now()}={}) {
      if(closed)fail('database_closed');
      if(!['value','rising','falling'].includes(mode))fail('invalid_metric');
      const cfg=require('../../../config/rules/player-career.config');
      try {
        const result=await ownedPool.query({text:`WITH gains AS (
          SELECT value->>'uid' uid, SUM((value->'performance'->>'marketValueChange')::numeric) change,
            COUNT(*) matches FROM public.room_documents WHERE path LIKE 'careerResults/%' AND $3 <> 'value'
            AND (value->'performance'->>'playedAt')::numeric >= $1
            AND (value->'performance'->>'playedAt')::numeric <= $2 GROUP BY value->>'uid'
        ), candidates AS (
          SELECT d.value, CASE WHEN $3='value' THEN COALESCE((d.value->'career'->>'marketValue')::numeric,100000)
            ELSE g.change END metric FROM public.room_documents d LEFT JOIN gains g ON g.uid=d.value->>'uid'
          WHERE d.path LIKE 'accountIndex/%'
            AND ($4::text IS NULL OR (SELECT key FROM jsonb_each_text(COALESCE(d.value->'positionHistory'->'bySlot','{}'::jsonb)) ORDER BY value::numeric DESC,key LIMIT 1)=$4)
            AND ($5='' OR strpos(lower(d.value->>'displayName'),lower($5))>0)
            AND ($3='value' OR (g.matches >= $6 AND (($3='rising' AND g.change>0) OR ($3='falling' AND g.change<0))))
        ), ranked AS (SELECT value,metric,ROW_NUMBER() OVER (ORDER BY
           CASE WHEN $3='falling' THEN -metric ELSE metric END DESC,value->>'uid') rank FROM candidates)
        SELECT (SELECT COUNT(*) FROM candidates) total, COALESCE(jsonb_agg(value || jsonb_build_object('value',metric,'rank',rank)) FILTER (WHERE rank IS NOT NULL),'[]'::jsonb) entries
        FROM (SELECT * FROM ranked ORDER BY rank OFFSET $7 LIMIT $8) page`,
        values:[now-cfg.leaderboards.changeDays*86400000,now,mode,position,search,cfg.leaderboards.minimumChangeMatches,
          Math.max(0,offset),Math.min(100,Math.max(1,limit))]});
        return {total:Number(result.rows[0].total),entries:result.rows[0].entries.map(p=>({uid:p.uid,displayName:p.displayName,
          stats:p.stats,xp:p.xp,positionHistory:p.positionHistory,career:p.career,value:Number(p.value),rank:Number(p.rank)}))};
      }catch {fail('database_error');}
    },
    async queryCareer({uid=null,start=0,end=8640000000000000}={}) {
      if(closed)fail('database_closed');
      try {
        const result=await ownedPool.query({text:`SELECT value FROM public.room_documents
          WHERE path LIKE 'careerResults/%' AND value->'performance' <> 'null'::jsonb
          AND ($1::text IS NULL OR value->>'uid'=$1)
          AND (value->'performance'->>'playedAt')::numeric >= $2::numeric
          AND (value->'performance'->>'playedAt')::numeric < $3::numeric
          ORDER BY (value->'performance'->>'playedAt')::numeric, path`,values:[uid,start,end]});
        return result.rows.map(row=>row.value);
      }catch {fail('database_error');}
    },
    async rpc(name, params) {
      if (closed) fail('database_closed');
      if (!Object.hasOwn(queries, name)) fail('unsupported_database_operation');
      const [text, keys] = queries[name];
      const values = keys.map(key => {
        if (!Object.hasOwn(params, key)) fail('invalid_database_parameters');
        // A null top-level RPC argument is SQL NULL, not the jsonb literal null.
        // Preserve this distinction for CAS on a missing document.
        return key === 'p_path' || params[key] == null ? params[key] : JSON.stringify(params[key]);
      });
      try {
        // Each function invocation is one PostgreSQL transaction. Existing
        // advisory locks and CAS semantics run unchanged inside the database.
        const result = await ownedPool.query({ text, values });
        return result.rows[0]?.value ?? null;
      } catch (error) {
        if (error?.code === '57014' || /query read timeout|timeout exceeded/iu.test(error?.message || '')) fail('request_timeout');
        fail('database_error'); // no SQL detail, password, host or connection URL
      }
    },
    close() {
      if (!closePromise) { closed = true; closePromise = ownedPool.end(); }
      return closePromise;
    },
  };
}

// All lazily created room repositories share one bounded pool per process.
let defaultStore;
function getPostgresDocumentStore() { return defaultStore ??= createPostgresDocumentStore(); }
async function closePostgresDocumentStore() {
  if (!defaultStore) return;
  const store = defaultStore; defaultStore = undefined;
  await store.close();
}
module.exports = { createPostgresDocumentStore, getPostgresDocumentStore,
  closePostgresDocumentStore, poolOptions, PostgresDocumentError };
