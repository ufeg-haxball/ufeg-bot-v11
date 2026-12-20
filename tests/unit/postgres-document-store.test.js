const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPostgresDocumentStore, poolOptions } = require('../../src/services/supabase/postgres-document.store');

function fakePool(query = async () => ({ rows: [{ value: true }] })) {
  const pool = new EventEmitter();
  pool.query = query; pool.ends = 0;
  pool.end = async () => { pool.ends++; };
  return pool;
}

test('PostgreSQL uses a bounded TLS-verified pool even if the URL tries to disable verification', () => {
  const config = poolOptions({ dbUrl: 'postgresql://test:test@db.example.test/postgres?sslmode=disable&ssl=false' });
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.ok(config.ssl.ca.includes('BEGIN CERTIFICATE'));
  assert.equal(new URL(config.connectionString).searchParams.has('sslmode'), false);
  assert.equal(new URL(config.connectionString).searchParams.has('ssl'), false);
  assert.equal(config.max, 5); assert.equal(config.connectionTimeoutMillis, 10000);
  assert.equal(config.query_timeout, 10000); assert.equal(config.statement_timeout, 10000);
  assert.equal(config.allowExitOnIdle, true);
  assert.throws(() => poolOptions({ dbUrl: '' }), { code: 'supabase_db_url_missing' });
  assert.throws(() => poolOptions({ dbUrl: 'https://db.example.test' }), { code: 'supabase_db_url_invalid' });
  assert.throws(() => poolOptions({ dbUrl: 'postgres://db.example.test/test', caFile: 'missing-ca-file' }), { code: 'supabase_db_ca_missing' });
});

test('SQL names are allowlisted and nickname/path values cannot become SQL text', async () => {
  const calls = [];
  const store = createPostgresDocumentStore({ pool: fakePool(async q => { calls.push(q); return { rows: [{ value: { xp: 10 } }] }; }) });
  const path = "users/'; DROP TABLE room_documents;--/profile";
  assert.deepEqual(await store.rpc('room_document_get', { p_path: path }), { xp: 10 });
  assert.equal(calls[0].text, 'SELECT public.room_document_get($1::text) AS value');
  assert.deepEqual(calls[0].values, [path]);
  await assert.rejects(store.rpc('room_document_get); DROP TABLE room_documents;--', {}), { code: 'unsupported_database_operation' });
  await assert.rejects(store.rpc('room_document_get', {}), { code: 'invalid_database_parameters' });
  assert.equal(calls.length, 1);
});

test('missing-document CAS preserves SQL NULL while nested JSON null and false are preserved', async () => {
  const calls = [];
  const store = createPostgresDocumentStore({ pool: fakePool(async q => { calls.push(q); return { rows: [{ value: false }] }; }) });
  assert.equal(await store.rpc('room_document_cas', { p_path: 'systemChecks/missing', p_expected: null, p_value: { field: null } }), false);
  assert.deepEqual(calls[0].values, ['systemChecks/missing', null, '{"field":null}']);
  await store.rpc('room_document_compare_apply', { p_expected: { 'users/test/profile': null }, p_changes: { 'users/test/profile': { xp: 0 } } });
  assert.deepEqual(calls[1].values, ['{"users/test/profile":null}', '{"users/test/profile":{"xp":0}}']);
});

test('database errors redact provider text and failed writes are never retried blindly', async () => {
  let calls = 0;
  const pool = fakePool(async () => { calls++; throw Object.assign(new Error('password=PRIVATE_CREDENTIAL sql=PRIVATE_SQL'), { code: '23505' }); });
  const store = createPostgresDocumentStore({ pool });
  await assert.rejects(store.rpc('room_document_apply', { p_changes: { 'systemChecks/test': true } }), e => {
    assert.equal(e.code, 'database_error'); assert.ok(!String(e).includes('PRIVATE')); return true;
  });
  assert.equal(calls, 1);
  pool.emit('error', new Error('PRIVATE_IDLE_ERROR'));
  pool.query = async () => ({ rows: [{ value: 123 }] });
  assert.equal(await store.rpc('room_document_get', { p_path: 'systemChecks/test' }), 123);
});

test('server cancellation maps to timeout; repeated close releases a pool once and prevents new work', async () => {
  const pool = fakePool(async () => { throw Object.assign(new Error('cancelled'), { code: '57014' }); });
  const store = createPostgresDocumentStore({ pool });
  await assert.rejects(store.rpc('room_document_get', { p_path: 'systemChecks/test' }), { code: 'request_timeout' });
  await Promise.all([store.close(), store.close()]);
  assert.equal(pool.ends, 1);
  await assert.rejects(store.rpc('room_document_get', { p_path: 'systemChecks/test' }), { code: 'database_closed' });
});
