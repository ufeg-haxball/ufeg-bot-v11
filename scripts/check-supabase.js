require('../config/server.config');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { sha256 } = require('../src/services/supabase/shared-account.service');
const { getPostgresDocumentStore, closePostgresDocumentStore, poolOptions } = require('../src/services/supabase/postgres-document.store');

async function main() {
  await require('../src/services/supabase/standalone-database').checkStandaloneDatabase();
  console.log('Bagimsiz futbol veritabani / API-PostgreSQL eslesmesi: OK');
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/u, '');
  const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
  if (!url || !key) throw new Error('SUPABASE_URL ve SUPABASE_SECRET_KEY gerekli.');
  const headers = { apikey: key,
    ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}),
    'Content-Type': 'application/json' };
  const documents = getPostgresDocumentStore();
  await documents.rpc('room_document_get', { p_path: 'accountIndex' });
  await documents.rpc('room_document_compare_apply', { p_expected: {}, p_changes: {} });
  console.log('PostgreSQL havuzu / dogrulanmis TLS / tek islemde calisan belge fonksiyonlari: OK');
  await require('../src/services/shared-premium').createSharedPremiumService().getMany([`check-${randomUUID()}`]);
  console.log('Bu odaya ait Premium RPC: OK');
  const identity = new (require('pg').Client)(poolOptions());
  try {
    await identity.connect();
    const { rows } = await identity.query('SELECT version,activated FROM hb_identity.credential_protocol WHERE singleton');
    assert.equal(rows[0]?.version, 2);
    assert.equal(rows[0]?.activated, true, 'Parola protokolu etkinlestirilmemis');
    const pending = await identity.query("SELECT count(*)::integer AS count FROM hb_identity.credential_operations WHERE state='manual' OR (state='auth_inflight' AND updated_at<clock_timestamp()-interval '60 seconds')");
    console.log('Parola kilidi v2: etkin; yonetici kontrolu bekleyen islem: ' + pending.rows[0].count);
  } finally { await identity.end().catch(() => {}); }
  for (const [name, path, options] of [
    ['Auth sunucu yetkisi', '/auth/v1/admin/users?page=1&per_page=1', {}],
    ['Odaya ait hesap RPC', '/rest/v1/rpc/hb_login_lookup', {
      method: 'POST', body: JSON.stringify({ p_auth_hash: sha256(`read-only-${randomUUID()}`),
        p_name_key: `read-only-${randomUUID()}` }),
    }],
  ]) {
    const response = await fetch(`${url}${path}`, { ...options, headers, signal: AbortSignal.timeout(10000) });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${name} basarisiz: HTTP ${response.status} ${payload?.code || ''}`);
    console.log(`${name}: OK`);
  }
  if (process.argv.includes('--write-test')) {
    async function rpc(name, params) {
      return documents.rpc(name, params);
    }
    // Only this invocation's random test document is written or removed.
    const path = `systemChecks/${randomUUID()}`;
    try {
      await rpc('room_document_apply', { p_changes: { [`${path}/profile/language`]: 'tr' } });
      assert.deepEqual(await rpc('room_document_get', { p_path: path }), { profile: { language: 'tr' } });
      assert.equal(await rpc('room_document_cas', {
        p_path: `${path}/profile`, p_expected: { language: 'tr' }, p_value: { language: 'en' },
      }), true);
      assert.equal(await rpc('room_document_cas', {
        p_path: `${path}/profile`, p_expected: { language: 'tr' }, p_value: { language: 'tr' },
      }), false);
      assert.equal(await rpc('room_document_cas', {
        p_path: `${path}/created`, p_expected: null, p_value: true,
      }), true);
      assert.deepEqual(await rpc('room_document_get', { p_path: path }), {
        profile: { language: 'en' }, created: true,
      });
      assert.equal(await rpc('room_document_compare_apply', {
        p_expected: { [`${path}/created`]: false },
        p_changes: { [`${path}/created`]: false, [`${path}/mustNotExist`]: true },
      }), false);
      assert.equal(await rpc('room_document_get', { p_path: `${path}/mustNotExist` }), null);
      assert.equal(await rpc('room_document_compare_apply', {
        p_expected: { [`${path}/created`]: true, [`${path}/profile/language`]: 'en' },
        p_changes: { [`${path}/created`]: false, [`${path}/profile/language`]: 'tr' },
      }), true);
      assert.deepEqual(await rpc('room_document_get', { p_path: path }), {
        profile: { language: 'tr' }, created: false,
      });
      await rpc('room_document_apply', { p_changes: { [`${path}/concurrent`]: 0 } });
      const race = await Promise.all([1, 2].map(value => rpc('room_document_cas', {
        p_path: `${path}/concurrent`, p_expected: 0, p_value: value,
      })));
      assert.deepEqual(race.sort(), [false, true]);
      console.log('Gecici kayit okuma/yazma ve eszamanli guncelleme: OK');
    } finally {
      await rpc('room_document_apply', { p_changes: { [path]: null } });
      assert.equal(await rpc('room_document_get', { p_path: path }), null);
      console.log('Gecici test kaydi temizlendi.');
    }
  }
}

main().catch(error => {
  console.error(error.cause?.code ? `Ag baglantisi basarisiz: ${error.cause.code}` : error.message);
  process.exitCode = 1;
}).finally(closePostgresDocumentStore);
