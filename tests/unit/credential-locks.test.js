const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { sha256 } = require('../../src/services/supabase/shared-account.service');
const context = { auth: 'lock-test-owner', conn: 'lock-test-conn', nick: 'LockTestOwner', flag: 'tr' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function setup(options) {
  const f = createSupabaseFixture(options), shared = f.createSharedService();
  const identity = await shared.join(context), request = { ...context, uid: identity.uid };
  await shared.registerPassword({ ...request, password: 'InitialPass123!' });
  return { ...f, shared, request };
}
async function rpc(f, name, params) {
  const result = await f.fetchImpl(`https://example.supabase.co/rest/v1/rpc/${name}`, {
    method: 'POST', headers: {}, body: JSON.stringify(params) });
  const payload = await result.json();
  if (!result.ok) throw Object.assign(new Error(payload.message), { code: payload.message });
  return payload;
}

test('different room clients cannot interleave password writes or password recovery', async () => {
  const ready = deferred(), resume = deferred(); let pause = false;
  const f = await setup({ beforeRequest: async ({ url, options }) => {
    if (pause && options.method === 'PUT' && url.includes('/auth/v1/admin/users/')) { ready.resolve(); await resume.promise; }
  } });
  const other = f.createSharedService(); pause = true;
  const first = f.shared.changePassword({ ...f.request, newPassword: 'NewPassFromA123!' });
  await ready.promise;
  await assert.rejects(other.changePassword({ ...f.request, newPassword: 'NewPassFromB123!' }), { code: 'credential_operation_busy' });
  await assert.rejects(other.getSavedPassword(f.request), { code: 'credential_operation_busy' });
  pause = false; resume.resolve(); await first;
  assert.equal(await other.getSavedPassword(f.request), 'NewPassFromA123!');
  assert.equal([...f.accounts.values()].find(a => a.uid === f.request.uid).password, f.copies.get(f.request.uid));
  assert.equal(f.operations.get(f.request.uid).state, 'idle');
});

test('an in-flight Auth write is never stolen after lease time passes', async () => {
  const ready = deferred(), resume = deferred(); let pause = false;
  const f = await setup({ beforeRequest: async ({ url, options }) => {
    if (pause && options.method === 'PUT' && url.includes('/auth/v1/admin/users/')) { ready.resolve(); await resume.promise; }
  } });
  pause = true;
  const first = f.shared.changePassword({ ...f.request, newPassword: 'SlowNewPass123!' });
  await ready.promise; f.advance(3600000);
  await assert.rejects(f.createSharedService().changePassword({ ...f.request, newPassword: 'LaterNewPass123!' }), { code: 'credential_manual_repair_required' });
  pause = false; resume.resolve(); await first;
  assert.equal(await f.shared.getSavedPassword(f.request), 'SlowNewPass123!');
});

test('fencing rejects a delayed prepared operation and its cleanup cannot release the new owner', async () => {
  const f = await setup();
  const begin = () => rpc(f, 'hb_credential_begin', { p_uid: f.request.uid,
    p_auth_hash: sha256(context.auth), p_kind: 'read', p_name_key: '', p_display_name: '' });
  const old = await begin(); f.advance(60001); const current = await begin();
  assert.ok(BigInt(current.fence) > BigInt(old.fence));
  const scope = lease => ({ p_uid: f.request.uid, p_token: lease.token, p_fence: lease.fence });
  await assert.rejects(rpc(f, 'hb_credential_read_finish', scope(old)), { code: 'credential_operation_stale' });
  assert.deepEqual(await rpc(f, 'hb_credential_release', { ...scope(old), p_auth_rejected: false }), { status: 'stale' });
  assert.equal(f.operations.get(f.request.uid).token, current.token);
  assert.equal(await rpc(f, 'hb_credential_read_finish', scope(current)), true);
});

test('an uncertain finish leaves manual state and never rolls Auth back or silently repairs it', async () => {
  let fail = false;
  const f = await setup({ beforeRequest: ({ url }) => fail && url.endsWith('/hb_credential_finish')
    ? { ok: false, status: 500, json: async () => ({}) } : null });
  fail = true;
  const before = f.requests.filter(r => r.method === 'PUT').length;
  await assert.rejects(f.shared.changePassword({ ...f.request, newPassword: 'ActualNewPass123!' }), { code: 'backend_request_failed' });
  assert.equal(f.operations.get(f.request.uid).state, 'manual');
  assert.equal(f.requests.filter(r => r.method === 'PUT').length, before + 1, 'no rollback Auth request');
  f.advance(3600000);
  await assert.rejects(f.createSharedService().getSavedPassword(f.request), { code: 'credential_manual_repair_required' });
});

test('definitive Auth policy rejection releases the registration reservation without protecting the nick', async () => {
  const f = createSupabaseFixture({ beforeRequest: ({ url, options }) => url.includes('/auth/v1/admin/users/') && options.method === 'PUT'
    ? { ok: false, status: 422, json: async () => ({ code: 'weak_password' }) } : null });
  const shared = f.createSharedService(), account = await shared.join(context);
  await assert.rejects(shared.registerPassword({ ...context, uid: account.uid, password: 'RejectedPass123!' }), { code: 'WEAK_PASSWORD' });
  assert.equal(f.operations.get(account.uid).state, 'idle'); assert.equal(f.claims.size, 0);
  assert.equal((await shared.join(context)).status, 'authenticated');
});

test('partial registration is explicitly held for manual repair without a recovery worker', async () => {
  const f = createSupabaseFixture({ beforeRequest: ({ url }) => url.endsWith('/hb_credential_finish')
    ? { ok: false, status: 500, json: async () => ({}) } : null });
  const shared = f.createSharedService(), account = await shared.join(context);
  await assert.rejects(shared.registerPassword({ ...context, uid: account.uid, password: 'PartialNewPass123!' }));
  f.advance(3600000);
  assert.equal(f.operations.get(account.uid).state, 'manual');
  assert.equal((await shared.join(context)).status, 'pending');
});

test('unactivated protocol fails closed before any Auth password write; no v1 fallback', async () => {
  const f = createSupabaseFixture({ credentialProtocolActivated: false });
  const shared = f.createSharedService(), account = await shared.join(context);
  await assert.rejects(shared.registerPassword({ ...context, uid: account.uid, password: 'ActivationPass123!' }), { code: 'credential_protocol_not_activated' });
  assert.equal(f.requests.filter(r => r.method === 'PUT').length, 0);
  assert.ok(f.requests.every(r => !/\/hb_password_/u.test(r.url)));
});

test('v1 credential RPCs cannot bypass the activated protocol', async () => {
  const f = await setup();
  await assert.rejects(rpc(f, 'hb_password_copy_set', { p_uid: f.request.uid,
    p_auth_hash: sha256(context.auth), p_copy: 'UnauthorizedOldWrite123!' }), { code: 'credential_protocol_upgrade_required' });
  assert.equal(await f.shared.getSavedPassword(f.request), 'InitialPass123!');
});
