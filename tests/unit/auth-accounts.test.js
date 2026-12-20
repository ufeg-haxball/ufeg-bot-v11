const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { sha256 } = require('../../src/services/supabase/shared-account.service');
const visitor = (auth = 'auth-first', name = 'Visitor') => ({ playerAuth: auth,
  playerConn: `conn-${auth}`, nick: name, displayName: name,
  nameKey: name.toLocaleLowerCase('tr-TR'), language: 'tr', flag: 'tr' });
const common = request => ({ auth: request.playerAuth, conn: request.playerConn, nick: request.nick, flag: request.flag });

test('first P2 join creates a shared UID and football-only profile without identity document indexes', async () => {
  const f = createSupabaseFixture(), result = await f.repository.tryAutoLogin(visitor());
  assert.equal(result.status, 'authenticated');
  const profile = f.root.users[result.account.uid].profile;
  assert.equal(profile.xp, 0); assert.equal(profile.stats.goals, 0);
  assert.equal(Object.hasOwn(profile, 'password'), false); assert.equal(Object.hasOwn(profile, 'auth'), false);
  assert.equal(f.root.authIndex, undefined); assert.equal(f.root.nicknameIndex, undefined);
  assert.equal(f.root.accountIndex[result.account.uid].authHash, undefined);
  assert.equal(f.root.accountIndex[result.account.uid].passwordProtected, undefined);
  assert.equal(f.profiles.get(result.account.uid).password_protected, false);
});

test('P1-created UID joins P2 with separate game data and preserves P2 career on later joins', async () => {
  const f = createSupabaseFixture(), otherRoom = f.createSharedService();
  const identity = await otherRoom.join(common(visitor()));
  f.root.projectOne = { [identity.uid]: { coin: 99999, xp: 99999 } };
  f.root.projectThree = { [identity.uid]: { wins: 100 } };
  const before = structuredClone({ p1: f.root.projectOne, p3: f.root.projectThree });
  const result = await f.repository.tryAutoLogin(visitor('auth-first', 'Different'));
  assert.equal(result.account.uid, identity.uid); assert.equal(result.account.xp, 0);
  f.root.users[identity.uid].profile.xp = 12345;
  f.root.users[identity.uid].profile.stats.goals = 5;
  assert.equal((await f.repository.tryAutoLogin(visitor())).account.xp, 12345);
  assert.deepEqual({ p1: f.root.projectOne, p3: f.root.projectThree }, before);
});

test('P2 protection keeps UID and XP; other rooms immediately require the shared password', async () => {
  const f = createSupabaseFixture(), request = visitor();
  const { account } = await f.repository.tryAutoLogin(request);
  f.root.users[account.uid].profile.xp = 2000;
  const result = await f.repository.protectAccount({ ...request, uid: account.uid, password: 'ChosenPass123' });
  assert.equal(result.uid, account.uid); assert.equal(result.xp, 2000); assert.equal(f.accounts.size, 1);
  assert.equal(f.root.users[account.uid].profile.password, undefined);
  assert.equal(f.copies.get(account.uid), 'ChosenPass123');
  const p3 = f.createSharedService();
  assert.equal((await p3.join(common(visitor('other')))).status, 'password_required');
  assert.equal(f.accounts.size, 1);
  const recovered = await p3.loginPassword({ ...common(visitor('other')), password: 'ChosenPass123' });
  assert.equal(recovered.uid, account.uid);
  assert.equal((await p3.lookup(common(visitor()))).status, 'password_required');
});

test('forged legacy authIndex/nicknameIndex/password cannot authorize shared identity', async () => {
  const f = createSupabaseFixture();
  f.root.authIndex = { [sha256('auth-first')]: { uid: 'FORGED' } };
  f.root.nicknameIndex = { visitor: { uid: 'FORGED', authHash: sha256('auth-first'), passwordProtected: true } };
  f.root.users = { FORGED: { profile: { password: 'OldPass123', auth: 'auth-first', xp: 99999 } } };
  const result = await f.repository.tryAutoLogin(visitor());
  assert.notEqual(result.account.uid, 'FORGED'); assert.equal(result.account.xp, 0);
  assert.equal(f.requests.some(r => /authIndex|nicknameIndex/.test(r.documentPath || '')), false);
});

test('password login refuses an auth bound to another protected UID and never merges guest career', async () => {
  const f = createSupabaseFixture(), a = visitor('a', 'Alice'), b = visitor('b', 'Betty');
  const one = (await f.repository.tryAutoLogin(a)).account, two = (await f.repository.tryAutoLogin(b)).account;
  await f.repository.protectAccount({ ...a, uid: one.uid, password: 'AlicePass123' });
  await f.repository.protectAccount({ ...b, uid: two.uid, password: 'BettyPass123' });
  await assert.rejects(f.repository.authenticateOrRegister({ ...visitor('b', 'Alice'), mode: 'login', password: 'AlicePass123' }),
    { code: 'auth_bound_to_other_protected_account' });
  assert.equal(f.authLinks.get(sha256('b')).uid, two.uid);
  const guest = (await f.repository.tryAutoLogin(visitor('c', 'Guest'))).account;
  f.root.users[guest.uid].profile.xp = 9000;
  const login = await f.repository.authenticateOrRegister({ ...visitor('c', 'Alice'), mode: 'login', password: 'AlicePass123' });
  assert.equal(login.uid, one.uid); assert.equal(login.xp, 0);
  assert.equal(f.root.users[guest.uid].profile.xp, 9000);
  assert.equal(f.authLinks.get(sha256('a')).revoked, true);
});

test('shared language is authoritative; P2 font stays local without stale language writes', async () => {
  const f = createSupabaseFixture(), req = visitor(), account = (await f.repository.tryAutoLogin(req)).account;
  f.root.users[account.uid].profile.language = 'tr';
  await f.createSharedService().setLanguage({ auth: req.playerAuth, uid: account.uid, language: 'en' });
  assert.equal((await f.repository.tryAutoLogin(req)).account.language, 'en');
  await f.repository.setFontPreference({ ...req, uid: account.uid, font: 'small' });
  assert.equal((await f.repository.tryAutoLogin(req)).account.font, 'small');
  await f.repository.setLanguagePreference({ ...req, uid: account.uid, language: 'tr' });
  assert.equal(f.profiles.get(account.uid).language, 'tr'); assert.equal(f.root.nicknameIndex, undefined);
});

test('password changes and recovery never copy credentials into football documents', async () => {
  const f = createSupabaseFixture(), req = visitor(), account = (await f.repository.tryAutoLogin(req)).account;
  const request = { ...req, uid: account.uid };
  await f.repository.protectAccount({ ...request, password: 'OldPass123' });
  assert.equal(await f.repository.getSavedPassword(request), 'OldPass123');
  await f.repository.changePassword(request, 'UpdatedPass123');
  assert.equal(await f.repository.getSavedPassword(request), 'UpdatedPass123');
  assert.ok(!JSON.stringify(f.root).includes('UpdatedPass123'));
  await assert.rejects(f.repository.getSavedPassword({ ...request, playerAuth: 'not-owner' }), { code: 'session_binding_changed' });
});

test('manual rate limit is global across room clients and auth/nick/conn scopes', async () => {
  const f = createSupabaseFixture(), req = common(visitor());
  for (let i = 0; i < 5; i++) await f.createSharedService().consumeManualAttempt(req);
  await assert.rejects(f.createSharedService().consumeManualAttempt(req), { code: 'rate_limited' });
  await assert.rejects(f.createSharedService().consumeManualAttempt({ ...req, auth: 'new-auth' }), { code: 'rate_limited' });
  f.advance(60001); await f.createSharedService().consumeManualAttempt(req);
});

test('parallel room joins converge on one shared UID and one P2 football profile', async () => {
  const f = createSupabaseFixture();
  const result = await Promise.all([f.repository.tryAutoLogin(visitor()), f.createRepository().tryAutoLogin(visitor())]);
  assert.equal(result[0].account.uid, result[1].account.uid);
  assert.equal(f.accounts.size, 1); assert.equal(f.profiles.size, 1); assert.equal(Object.keys(f.root.users).length, 1);
});

test('native nick and shared service have identical NFKC, Turkish I, emoji and hidden-character rules', () => {
  const { validateNickname } = require('../../src/services/supabase/shared-account.service');
  const { validatePlayerName } = require('../../src/room/players/player-name.validator');
  for (const nick of ['Ｄemo', 'Demo™', 'De\u0301mo', 'İI  Oyuncu', 'Demo👨‍👩‍👧‍👦', 'a'.repeat(40)]) {
    assert.deepEqual(validatePlayerName(nick), { valid: true, ...validateNickname(nick) });
  }
  for (const nick of ['o', 'Demo\u00A0TR', 'De\u200Dmo', '\u0301ab', 'Demo\u2800']) {
    assert.throws(() => validateNickname(nick)); assert.equal(validatePlayerName(nick).valid, false);
  }
  assert.equal(validateNickname('İI').nameKey, 'iı');
});
