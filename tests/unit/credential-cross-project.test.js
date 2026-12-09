const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const parent = path.resolve(__dirname, '../../..');
const modules = [
  ['P1', path.join(parent, 'example-project-one/src/services/sharedAccountService.js')],
  ['P2', path.resolve(__dirname, '../../src/services/supabase/shared-account.service.js')],
  ['P3', path.join(parent, 'example-project-three/src/infrastructure/database/shared-account-service.js')],
];
const available = modules.every(([, file]) => fs.existsSync(file));
for (const [writerName, writerFile] of modules) {
  test(`${writerName} releases a definite policy rejection but keeps an uncertain Auth write blocked`, { skip: !available }, async () => {
    let status = 422;
    const f = createSupabaseFixture({ beforeRequest: ({ url, options }) =>
      url.includes('/auth/v1/admin/users/') && options.method === 'PUT'
        ? { status, json: async () => ({ code: 'weak_password' }) } : undefined });
    const fetchImpl = async (...args) => {
      const response = await f.fetchImpl(...args);
      return new Response(JSON.stringify(await response.json()), { status: response.status });
    };
    const shared = require(writerFile).createSharedAccountService({ url: 'https://example.supabase.co', key: 'test-key', fetchImpl });
    const identity = { auth: 'rejection-owner', conn: 'rejection-conn', nick: 'RejectionOwner', flag: 'tr' };
    const joined = await shared.join(identity), request = { ...identity, uid: joined.uid, password: 'RejectedPass123!' };
    await assert.rejects(shared.registerPassword(request), error => ['weak_password', 'WEAK_PASSWORD'].includes(error.code));
    assert.equal(f.operations.get(joined.uid).state, 'idle');
    assert.equal(f.claims.size, 0);
    status = 500;
    await assert.rejects(shared.registerPassword(request));
    assert.equal(f.operations.get(joined.uid).state, 'manual');
    assert.equal(f.requests.filter(r => r.method === 'PUT').length, 2, 'no automatic Auth rollback');
  });
  test(`${writerName} holds the credential lock against all three project clients`, { skip: !available }, async () => {
    let release, reached;
    const paused = new Promise(resolve => { release = resolve; });
    const ready = new Promise(resolve => { reached = resolve; });
    let block = false;
    const f = createSupabaseFixture({ beforeRequest: async ({ url, options }) => {
      if (block && url.includes('/auth/v1/admin/users/') && options.method === 'PUT') { reached(); await paused; }
    } });
    const fetchImpl = async (...args) => {
      const response = await f.fetchImpl(...args);
      return new Response(JSON.stringify(await response.json()), { status: response.status });
    };
    const clients = modules.map(([, file]) => require(file).createSharedAccountService({ url: 'https://example.supabase.co', key: 'test-key', fetchImpl }));
    const writer = clients[modules.findIndex(([, file]) => file === writerFile)];
    const identity = { auth: 'cross-room-auth', conn: 'cross-room-conn', nick: 'CrossRoomUser', flag: 'tr' };
    const joined = await writer.join(identity), context = { ...identity, uid: joined.uid };
    await writer.registerPassword({ ...context, password: 'InitialPass123!' });
    block = true;
    const changing = writer.changePassword({ ...context, newPassword: 'ChangedPass123!' });
    await ready;
    try {
      for (const client of clients) {
        await assert.rejects(client.changePassword({ ...context, newPassword: 'CompetingPass123!' }), { code: 'credential_operation_busy' });
        await assert.rejects(client.getSavedPassword(context), { code: 'credential_operation_busy' });
      }
    } finally { release(); }
    await changing;
    for (const client of clients) assert.equal(await client.getSavedPassword(context), 'ChangedPass123!');
    const login = await clients[2].loginPassword({ ...identity, auth: 'cross-room-rebound', password: 'ChangedPass123!' });
    assert.equal(login.uid, joined.uid);
    assert.equal(login.status, 'authenticated');
    assert.equal((await clients[0].join({ ...identity, auth: 'cross-room-rebound' })).uid, joined.uid);
  });
}
