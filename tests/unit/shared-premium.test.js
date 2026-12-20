const test = require('node:test');
const assert = require('node:assert/strict');
const { createSharedPremiumService, setPremiumAuth, isSharedPremiumAuth, clearPremiumAuth } = require('../../src/services/shared-premium');
const { sha256 } = require('../../src/services/supabase/shared-account.service');
const uid = 'example-haxball-auth';
const hash = sha256(uid);

test('room clients read membership by HaxBall auth with server-only keys', async () => {
  let expiry = Date.now()+86400000;
  const fetchImpl = async (url, request) => {
    assert.equal(request.headers.apikey,'sb_secret_example');
    assert.equal(request.headers.Authorization,undefined);
    assert.equal(JSON.parse(request.body).p_auth_hash,hash);
    return { ok:true,text:async () => JSON.stringify(expiry) };
  };
  const clients = [1,2,3].map(() => createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_example',fetchImpl}));
  for (const client of clients) assert.equal(await client.get(uid),expiry);
  expiry=0;
  for (const client of clients) assert.equal(await client.get(uid),0);
  await assert.rejects(clients[0].get('has spaces'),/invalid_premium_auth/);
});


test('Premium is a login snapshot; expiration or revocation is applied on the next login', t => {
  let clock=1000;
  t.mock.method(Date,'now',()=>clock);
  setPremiumAuth('verified-auth',uid,1500);
  assert.equal(isSharedPremiumAuth('verified-auth'),true);
  clock=2000;
  assert.equal(isSharedPremiumAuth('verified-auth'),true,'open connection keeps its login snapshot');
  setPremiumAuth('verified-auth',uid,1500);
  assert.equal(isSharedPremiumAuth('verified-auth'),false,'next login checks the latest expiry');
  setPremiumAuth('verified-auth',uid,5000);
  assert.equal(isSharedPremiumAuth('verified-auth'),true);
  setPremiumAuth('verified-auth',uid,0);
  assert.equal(isSharedPremiumAuth('verified-auth'),false,'revocation is loaded at login');
  clearPremiumAuth('verified-auth');
  assert.equal(isSharedPremiumAuth('verified-auth'),false);
});

test('grant and revoke call the shared transactional RPCs using auth hashes and days', async () => {
  const calls = [];
  const service = createSharedPremiumService({ url: 'https://example.supabase.co', key: 'legacy-jwt',
    fetchImpl: async (url, request) => {
      assert.equal(request.headers.Authorization, 'Bearer legacy-jwt');
      calls.push([new URL(url).pathname, JSON.parse(request.body)]);
      return { ok: true, text: async () => JSON.stringify(1800000000000) };
    } });
  assert.equal(await service.extend(uid, 30), 1800000000000);
  await service.revoke(uid);
  await service.set(uid, 30);
  assert.deepEqual(calls, [
    ['/rest/v1/rpc/hb_premium_extend_by_auth', { p_auth_hash: hash, p_days: 30 }],
    ['/rest/v1/rpc/hb_premium_revoke_by_auth', { p_auth_hash: hash }],
    ['/rest/v1/rpc/hb_premium_set_days_by_auth', { p_auth_hash: hash, p_days: 30 }],
  ]);
  for (const days of [0, -1, 1.5, 3651, '30']) await assert.rejects(service.extend(uid, days), /invalid_premium_grant/);
  await assert.rejects(service.extend('bad auth', 30), /invalid_premium_auth/);
  await assert.rejects(service.revoke('has spaces'), /invalid_premium_auth/);
  for (const days of [0, -1, 1.5, 3651, '30']) await assert.rejects(service.set(uid, days), /invalid_premium_grant/);
  assert.equal(calls.length, 3, 'invalid grants never reach the server');
});

test('bulk reads deduplicate auths, preserve milliseconds and normalize absent rows to zero', async () => {
  const missing = '22345678-1234-4234-9234-123456789abc';
  let calls = 0;
  const service = createSharedPremiumService({ url: 'https://example.supabase.co', key: 'sb_secret_example',
    fetchImpl: async (_, request) => {
      calls++;
      assert.deepEqual(JSON.parse(request.body), { p_auth_hashes: [hash, sha256(missing)] });
      return { ok: true, text: async () => JSON.stringify({ [hash]: 1800000000123 }) };
    } });
  assert.deepEqual(await service.getMany([uid, uid, missing]), { [uid]: 1800000000123, [missing]: 0 });
  assert.deepEqual(await service.getMany([]), {});
  const tooMany = Array.from({ length: 101 }, (_, i) => `${i.toString(16).padStart(8, '0')}-1234-4234-9234-123456789abc`);
  await assert.rejects(service.getMany(tooMany), /invalid_premium_auth/);
  assert.equal(calls, 1);
});

test('provider failures and malformed replies are errors rather than non-premium memberships', async () => {
  for (const response of [
    { ok: false, text: async () => 'private provider detail' },
    { ok: true, text: async () => 'invalid-json' },
    { ok: true, text: async () => 'null' },
    { ok: true, text: async () => '[]' },
    { ok: true, text: async () => JSON.stringify({ [uid]: 'not-a-date' }) },
  ]) {
    const service = createSharedPremiumService({ url: 'https://example.supabase.co', key: 'sb_secret_example',
      fetchImpl: async () => response });
    await assert.rejects(service.get(uid), error =>
      ['premium_request_failed', 'invalid_premium_response'].includes(error.code)
      && !error.message.includes('private'));
  }
});

test('premium reads time out and abort even when the transport never settles', async () => {
  let signal;
  const service = createSharedPremiumService({ url: 'https://example.supabase.co', key: 'sb_secret_example',
    timeoutMs: 5, fetchImpl: async (_, request) => { signal = request.signal; return new Promise(() => {}); } });
  await assert.rejects(service.get(uid), /premium_timeout/);
  assert.equal(signal.aborted, true);
});
