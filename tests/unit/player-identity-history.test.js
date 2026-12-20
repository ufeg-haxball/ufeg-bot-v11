const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { createPlayerAuthHash } = require('../../src/services/supabase/player-account.repository');

test('identity history uses hashed auth/IP keys without consulting legacy identity indexes', async () => {
  const f = createSupabaseFixture();
  f.write('nicknameIndex/forged', { uid: 'untrusted', displayName: 'Forged' });
  assert.deepEqual(await f.repository.findPreviousNames({ playerAuth: 'a1', playerConn: 'c1' }),
    { auth: null, ip: null });
  await f.repository.rememberIdentity({ playerAuth: 'a1', playerConn: 'c1',
    displayName: 'HistoryName', nameKey: 'historyname', uid: 'test-uid' });
  assert.deepEqual(await f.repository.findPreviousNames({ playerAuth: 'a1', playerConn: 'c1' }),
    { auth: 'HistoryName', ip: 'HistoryName' });
  assert.ok(f.root.playerIdentities.auth[createPlayerAuthHash('a1')]);
  assert.ok(f.root.playerIdentities.ip[createPlayerAuthHash('c1')]);
  assert.ok(!JSON.stringify(f.root.playerIdentities).includes('"a1"'));
  assert.ok(!JSON.stringify(f.root.playerIdentities).includes('"c1"'));
  assert.ok(f.requests.every(r => r.documentPath !== 'nicknameIndex'));
});
