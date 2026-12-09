const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerAccountRepository } = require('../../src/services/supabase/player-account.repository');
const { hashBanConnection } = require('../../src/room/players/ban-connection');

const { createSupabaseFixture: createFixture } = require('../fixtures/supabase-account-backend');

test('Supabase registration, login, password change and account data', async () => {
  const { root, requests, repository, copies } = createFixture();
  const request = { displayName: 'Oyuncu', nameKey: 'oyuncu', password: 'oldpassword',
    playerAuth: 'player-auth', playerConn: 'conn-player', language: 'tr' };
  const registered = await repository.authenticateOrRegister({ ...request, mode: 'register' });
  assert.match(registered.uid, /^[a-f0-9-]{36}$/u);
  assert.equal(registered.created, true);
  assert.equal(await repository.accountExists('oyuncu', { playerAuth: 'other-auth' }), true);
  assert.equal((await repository.tryAutoLogin(request)).status, 'authenticated');
  assert.equal((await repository.tryAutoLogin({ ...request, playerAuth: 'other-auth' })).status, 'password_required');
  assert.equal(await repository.getSavedPassword({ ...request, uid: registered.uid }), 'oldpassword');
  await repository.changePassword({ ...request, uid: registered.uid }, 'newpassword');
  assert.equal(root.users[registered.uid].profile.password, undefined);
  assert.equal(copies.get(registered.uid), 'newpassword');
  const login = await repository.authenticateOrRegister({ ...request, password: 'newpassword', mode: 'login' });
  assert.equal(login.created, false);
  assert.equal(login.uid, registered.uid);
  assert.ok(requests.every(entry => entry.url.startsWith('https://example.supabase.co/')));
  assert.ok(requests.every(entry => entry.headers.apikey === 'sb_secret_test'));
  assert.ok(requests.every(entry => !('Authorization' in entry.headers)));
});

test('Supabase ban and result writes keep the existing room contract', async () => {
  const { root, repository } = createFixture();
  const { account } = await repository.tryAutoLogin({ displayName: 'Oyuncu', nameKey: 'oyuncu',
    playerAuth: 'player-auth', playerConn: 'conn-player', language: 'tr' });
  const uid = account.uid;
  await repository.saveTimedBan({ uid, auth: 'player-auth', banTime: 123456, explainBan: 'test',
    connHash: hashBanConnection('native-ip') });
  assert.equal((await repository.listTimedBans()).length, 1);
  assert.equal((await repository.listTimedBans())[0].connHash, hashBanConnection('native-ip'));
  assert.equal(JSON.stringify(root.activeBans).includes('native-ip'), false);
  const players = [{ uid, teamId: 1, time: { onFieldTicks: 100 },
    stats: { goals: 2 }, primaryPosition: 'forvet' }];
  const first = await repository.recordMatchResults(players, { matchId: 'match-1', winningTeamId: 1 });
  assert.equal(first[0].stats.goals, 2);
  await repository.recordMatchResults(players, { matchId: 'match-1', winningTeamId: 1 });
  assert.equal(root.users[uid].profile.stats.goals, 2);
  await repository.clearTimedBan({ uid, auth: 'player-auth', banTime: 123456 });
  assert.equal((await repository.listTimedBans()).length, 0);
});

test('Supabase match archives publish only after their data is written', async () => {
  const { root, repository } = createFixture();
  await repository.saveMatchArchive({ matchId: 'match-archive-1', status: 'finished',
    reason: 'ended', phase: 'match', startedAt: 1, endedAt: 2,
    score: { red: 1, blue: 0 }, winningTeamId: 1, players: [],
    telemetry: { events: [{ type: 'goal' }], frames: [] } });
  assert.equal(root.matchArchives['match-archive-1'].manifest.complete, true);
  assert.equal(root.matchArchives['match-archive-1'].events['000000'][0].type, 'goal');
  assert.equal(root.matchArchiveIndex['match-archive-1'].complete, true);
});

for (const nameKey of ['şampiyon', 'player.[]/⚽', 'Demo%2E']) {
  test(`Supabase language and font changes survive automatic login for ${nameKey}`, async () => {
    const { root, repository, claims, profiles } = createFixture();
    const account = await repository.authenticateOrRegister({ displayName: nameKey, nameKey,
      password: 'oldpassword', playerAuth: 'player-auth', playerConn: 'conn-player', language: 'tr', mode: 'register' });
    await assert.rejects(repository.setLanguagePreference({ uid: account.uid, nameKey, playerAuth: 'other-auth', language: 'en' }));
    await repository.setLanguagePreference({ uid: account.uid, nameKey, playerAuth: 'player-auth', language: 'en' });
    await repository.setFontPreference({ uid: account.uid, nameKey, playerAuth: 'player-auth', font: 'small' });
    const login = await repository.tryAutoLogin({ nameKey, playerAuth: 'player-auth', playerConn: 'conn-player' });
    assert.equal(login.account.language, 'en');
    assert.equal(login.account.font, 'small');
    assert.equal(claims.size, 1);
    assert.equal(profiles.get(account.uid).language, 'en');
    assert.equal(root.users[account.uid].profile.font, 'small');
  });
}
