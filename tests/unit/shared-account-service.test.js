const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { createSharedAccountService } = require('../../src/services/supabase/shared-account.service');
const req = { auth: 'trusted-auth', conn: 'trusted-conn', nick: 'Owner', flag: 'tr' };

test('Auth token UID must match the protected nick UID before any shared rebind', async () => {
  let wrong = false;
  const f = createSupabaseFixture({ beforeRequest({ url }) {
    if (wrong && url.includes('/auth/v1/token')) return { ok: true, json: async () => ({ user: { id: 'wrong-uid' } }) };
  } });
  const shared = f.createSharedService(), identity = await shared.join(req);
  await shared.registerPassword({ ...req, uid: identity.uid, password: 'Original123' });
  wrong = true;
  await assert.rejects(shared.loginPassword({ ...req, auth: 'other', password: 'Original123' }), { code: 'invalid_credentials' });
  assert.equal(f.requests.filter(r => r.url.endsWith('/hb_password_rebind')).length, 0);
});
test('database errors fail closed and never include backend credential bodies in public errors', async () => {
  const shared = createSharedAccountService({ url: 'https://test.invalid', key: 'sb_secret_test',
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ message: 'SENSITIVE_PASS123', details: 'private' }) }) });
  await assert.rejects(shared.join(req), error => {
    assert.equal(error.code, 'backend_request_failed'); assert.ok(!JSON.stringify(error).includes('SENSITIVE_PASS123'));
    assert.ok(!error.message.includes('SENSITIVE_PASS123')); return true;
  });
});
test('request timeout covers adapters ignoring abort and never creates an Auth account', async () => {
  const calls = [];
  const shared = createSharedAccountService({ url: 'https://test.invalid', key: 'sb_secret_test', timeoutMs: 5,
    fetchImpl: url => { calls.push(url); return new Promise(() => {}); } });
  await assert.rejects(shared.join(req), { code: 'request_timeout' });
  assert.equal(calls.length, 1);
});
test('leaving during lookup stops the remaining account-creation requests', async () => {
  let valid = true, resolve;
  const calls = [];
  const shared = createSharedAccountService({ url: 'https://test.invalid', key: 'sb_secret_test',
    fetchImpl: async url => { calls.push(url); return new Promise(r => { resolve = r; }); } });
  const pending = shared.join({ ...req, isCurrent: () => valid });
  valid = false; resolve({ ok: true, json: async () => ({ status: 'unregistered' }) });
  await assert.rejects(pending, { code: 'stale_session' }); assert.equal(calls.length, 1);
});
test('new sb_secret uses only apikey while legacy JWT also uses Bearer', async () => {
  for (const key of ['sb_secret_test', 'legacy.jwt.key']) {
    let headers;
    const shared = createSharedAccountService({ url: 'https://test.invalid', key,
      fetchImpl: async (_, options) => { headers = options.headers; return { ok: true, json: async () => ({ status: 'unregistered' }) }; } });
    await shared.lookup(req);
    assert.equal(headers.apikey, key);
    assert.equal(headers.Authorization, key.startsWith('sb_') ? undefined : `Bearer ${key}`);
  }
});


test('committed login survives a failed following lookup and can be retried', async () => {
  let armed = false, lost = false;
  const f = createSupabaseFixture({beforeRequest({url}) {
    if (url.endsWith('/hb_credential_login_finish')) armed = true;
    if (armed && !lost && url.endsWith('/hb_login_lookup')) {
      lost = true;
      return {ok:false,status:504,json:async()=>({code:'request_timeout'})};
    }
  }});
  const shared = f.createSharedService(), owner = await shared.join(req);
  await shared.registerPassword({...req,uid:owner.uid,password:'Password123'});
  const request = {playerAuth:'replacement-auth',playerConn:'replacement-conn',
    nick:'Owner',displayName:'Owner',password:'Password123',mode:'login'};
  await assert.rejects(f.repository.authenticateOrRegister(request));
  const account = await f.repository.authenticateOrRegister(request);
  assert.equal(account.uid,owner.uid);
  const current = await shared.lookup({ ...req, auth: request.playerAuth });
  assert.equal(current.status, 'authenticated');
  assert.equal(current.uid, owner.uid);
  assert.equal((await shared.lookup(req)).status, 'password_required');
});
