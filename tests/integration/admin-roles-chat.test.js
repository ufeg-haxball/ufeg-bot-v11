const test = require('node:test');
const assert = require('node:assert/strict');

// Real native joins with synthetic credentials, independent of local settings.
const configured = {
  OWNER_AUTH: 'auth-1', MANAGEMENT_AUTHS: 'auth-2,auth-1',
  SENIOR_ADMIN_AUTHS: 'auth-3,auth-2', ADMIN_AUTHS: 'auth-4,auth-3,auth-1',
};
const previous = Object.fromEntries(Object.keys(configured).map(key => [key, process.env[key]]));
Object.assign(process.env, configured);
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { getConfiguredAdminRole, getPlayerAdminRole, isConfiguredAdminAuth } = require('../../config/room/admins.config');
const { isOwnerAuth } = require('../../config/room/owner.config');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
for (const [key, value] of Object.entries(previous)) {
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
}

test('auth tiers resolve by priority while ownership and temporary status remain separate', () => {
  for (const [auth, role] of [['auth-1', 'management'], ['auth-2', 'management'], ['auth-3', 'senior'], ['auth-4', 'admin']]) {
    assert.equal(getConfiguredAdminRole(auth), role);
    assert.equal(isConfiguredAdminAuth(auth), true);
    assert.equal(getPlayerAdminRole({ auth, isAdmin: true }), role);
    assert.equal(getPlayerAdminRole({ auth, isAdmin: false }), null);
    assert.equal(isOwnerAuth(auth), auth === 'auth-1');
  }
  assert.equal(getConfiguredAdminRole('auth-5'), null);
  assert.equal(isConfiguredAdminAuth('auth-5'), false);
  assert.equal(getPlayerAdminRole({ auth: 'auth-5', isAdmin: true }), 'temporary');
  assert.equal(getPlayerAdminRole({ auth: 'auth-5', isAdmin: false, uid: 'auth-1' }), null);
  assert.equal(getPlayerAdminRole(null), null);
});

test('native auto-admin joins and four localized titles use white bold public/team chat', async t => {
  const calls = [];
  let now = 0;
  const f = createFullFlowRoom({ chatNow: () => now,
    isPremiumAuth: auth => auth === 'auth-3',
    onAnnouncement: (...args) => calls.push(args),
  });
  t.after(() => f.close());
  await f.boot(6);
  for (const id of [1, 2, 3, 4]) assert.equal(f.room.getPlayer(id).isAdmin, true, `tier ${id} gets admin on join`);
  assert.equal(f.room.getPlayer(5).isAdmin, false);
  assert.equal(f.room.getPlayer(6).isAdmin, false);
  f.room.setPlayerAdmin(5, true);
  await f.settle();
  f.config.playerSessions.get(1).language = 'tr';
  f.config.playerSessions.get(2).language = 'en';
  f.config.playerSessions.get(2).font = 'small';
  for (const [id, tr, en] of [
    [1, 'Yönetim', 'Management'], [2, 'Yönetim', 'Management'],
    [3, 'Üst Yetkili', 'Senior Admin'], [4, 'Yetkili', 'Admin'], [5, 'G. Yetkili', 'Temporary Admin'],
  ]) {
    const session = f.config.playerSessions.get(id);
    session.name = `Demo${id}`;
    calls.length = 0; now += 2000;
    assert.equal(f.chat(id, 'Selam'), false);
    const delivered = calls.filter(call => call[0].endsWith(' ❯ Selam'));
    assert.equal(delivered.length, 6);
    assert.ok(delivered.every(call => call[2] === 0xffffff && call[3] === (call[1] === 2 ? 'small-bold' : 'bold')));
    assert.ok(delivered.find(call => call[1] === 1)[0].includes(`${tr} • Demo${id} ❯ Selam`));
    assert.ok(delivered.find(call => call[1] === 2)[0].includes(`${en} • Demo${id} ❯ Selam`));
    assert.ok(delivered.every(call => !call[0].includes('Premium')));
  }

  f.flow.state.phase = 'shootout';
  for (const id of [1, 2, 3, 4, 5, 6]) f.flow.state.lockedMatchTeams.set(id, id <= 2 ? 1 : 2);
  await f.settle(); calls.length = 0;
  f.chat(1, '!t Sadece takım');
  const team = calls.filter(call => call[0].includes('Sadece takım'));
  assert.deepEqual(team, [
    ['‹Takım› Yönetim • Demo1: Sadece takım', 1, 0xffffff, 'bold', 1],
    ['‹Team› Management • Demo1: Sadece takım', 2, 0xffffff, 'small-bold', 1],
  ]);
  assert.deepEqual(f.errors, []);
});

test('temporary admin ends immediately on revoke and is not restored on rejoin', async t => {
  const calls = [];
  let now = 0;
  const backend = createSupabaseFixture();
  const f = createFullFlowRoom({ chatNow: () => now, onAnnouncement: (...args) => calls.push(args),
    accountRepository: backend.repository, playerAccessConfig: { autoRegister: true },
  });
  t.after(() => f.close());
  await f.join(5);
  f.config.playerSessions.get(5).language = 'tr';
  f.room.setPlayerAdmin(5, true);
  await f.settle(); calls.length = 0;
  f.chat(5, 'Önce');
  assert.match(calls[0][0], /G\. Yetkili •/u);
  assert.equal(calls[0][2], 0xffffff); assert.equal(calls[0][3], 'bold');
  f.room.setPlayerAdmin(5, false);
  await f.settle(); now = 2000; calls.length = 0;
  f.chat(5, 'Sonra');
  assert.doesNotMatch(calls[0][0], /Yetkili/u);
  assert.equal(calls[0][3], 'normal');
  f.room.setPlayerAdmin(5, true);
  f.sandbox.playerLeave(5); await f.settle(); await f.join(5);
  assert.equal(f.room.getPlayer(5).isAdmin, false);
  assert.deepEqual(f.errors, []);
});
