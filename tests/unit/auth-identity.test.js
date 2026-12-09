const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { createSharedPremiumService } = require('../../src/services/shared-premium');
const { sha256 } = require('../../src/services/supabase/shared-account.service');

test('password login replaces auth repeatedly, keeps VIP/career and invalidates all earlier auths', async () => {
  const f = createSupabaseFixture(), shared = f.createSharedService();
  const vip = createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_test',fetchImpl:f.fetchImpl});
  const context = auth => ({auth,conn:`conn-${auth}`,nick:'Protected',flag:'tr'});
  const request = auth => ({playerAuth:auth,playerConn:`conn-${auth}`,nick:'Protected',flag:'tr'});
  const account = (await f.repository.tryAutoLogin(request('original'))).account;
  await shared.registerPassword({...context('original'),uid:account.uid,password:'OwnerPass123'});
  f.root.users[account.uid].profile.xp = 3456;
  f.root.users[account.uid].profile.stats.goals = 12;
  const expiry = await vip.extend('original',30);
  await assert.rejects(shared.loginPassword({...context('replacement'),password:'WrongPass123'}), {code:'invalid_credentials'});
  assert.equal(await vip.get('original'),expiry);
  assert.equal(f.authLinks.get(sha256('original')).revoked,false);
  for (const [oldAuth,newAuth] of [['original','replacement'],['replacement','third-auth']]) {
    const result = await f.repository.authenticateOrRegister({...request(newAuth),mode:'login',password:'OwnerPass123'});
    assert.equal(result.uid,account.uid);
    assert.equal(result.xp,3456);
    assert.equal(result.stats.goals,12);
    assert.equal(await vip.get(newAuth,account.uid),expiry);
    assert.equal(await vip.get(oldAuth),0);
    await assert.rejects(vip.extend(oldAuth,1), {code:'auth_account_not_found'});
    await assert.rejects(vip.revoke(oldAuth), {code:'auth_account_not_found'});
    await assert.rejects(shared.getSavedPassword({...context(oldAuth),uid:account.uid}), {code:'session_binding_changed'});
    assert.equal((await shared.lookup(context(oldAuth))).status,'password_required');
    assert.equal([...f.authLinks.values()].filter(link => link.uid===account.uid && !link.revoked).length,1);
  }
  assert.equal(f.accounts.size,1);
  assert.equal(await vip.get('original'),0);
  await vip.set('third-auth',30);
  const resetExpiry=await vip.get('third-auth');
  await vip.extend('third-auth',300);
  await vip.set('third-auth',30);
  assert.equal(await vip.get('third-auth'),resetExpiry,'replacement discards the extra 300 days');
  await assert.rejects(vip.set('original',30),{code:'auth_account_not_found'});
  await vip.revoke('third-auth');
  assert.equal(await vip.get('third-auth'),0);
});

test('a membership read rejects an auth now bound to a different account', async () => {
  const f = createSupabaseFixture();
  const vip = createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_test',fetchImpl:f.fetchImpl});
  const identity = await f.createSharedService().join({auth:'current',conn:'conn',nick:'Player',flag:'tr'});
  await assert.rejects(vip.get('current','12345678-1234-4234-9234-123456789abc'), {code:'session_binding_changed'});
  assert.equal(await vip.get('current',identity.uid),0);
  await assert.rejects(vip.extend('never-joined',30), {code:'auth_account_not_found'});
  assert.equal(f.memberships.size,0);
});
