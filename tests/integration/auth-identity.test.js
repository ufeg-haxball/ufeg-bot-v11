const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { createSharedPremiumService, isSharedPremiumAuth } = require('../../src/services/shared-premium');
function fixture() {
  const backend = createSupabaseFixture();
  const premium = createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_test',fetchImpl:backend.fetchImpl});
  const f = createFullFlowRoom({enableMatchFlow:false,accountRepository:backend.repository,sharedPremium:premium});
  async function enter(id, name, auth) {
    const data = f.config.modifyPlayerDataBefore(id,name,'tr',null,`conn-${id}`,auth);
    f.sandbox.playerJoin(id,data[0][0],'tr',null,`conn-${id}`,auth);
    await f.settle();
    return f.config.playerSessions.get(id);
  }
  return {...f,backend,premium,enter};
}

test('auth command is private and replaces account ID commands', async t => {
  const f = fixture(); t.after(() => f.close());
  const session = await f.enter(1,'Player','visible-auth');
  await f.enter(2,'Observer','observer-auth');
  f.messages.length=0;
  f.chat(1,'!auth'); await f.settle();
  const replies = f.messages.filter(message => message.text.includes('visible-auth'));
  assert.equal(replies.length,1);
  assert.equal(replies[0].id,1);
  assert.ok(!f.messages.some(message => message.text.includes(session.uid)));
  const registry = require('../../src/commands/registry').createDefaultCommandRegistry();
  for (const name of ['hesap','hesapid','account']) assert.equal(registry.find(name),null);
  assert.equal(registry.find('kimlik'),registry.find('auth'));
});

test('verified password auth rotation closes an online old-auth session and preserves VIP and career', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1,'Protected','original-auth');
  f.chat(1,'!register OwnerPass123'); await f.settle();
  f.backend.root.users[owner.uid].profile.xp=5678;
  await f.premium.extend('original-auth',30);
  f.sandbox.playerLeave(1); await f.settle();
  // The owner may have changed their displayed nickname since protecting it.
  const online = await f.enter(2,'CurrentNickname','original-auth');
  assert.equal(online.vip,1);
  const incoming = await f.enter(3,'Protected','replacement-auth');
  assert.equal(incoming.login,false);
  f.chat(3,'!login WrongPass123'); await f.settle();
  assert.ok(f.room.getPlayer(2));
  f.chat(3,'!login OwnerPass123'); await f.settle();
  assert.equal(incoming.login,true);
  assert.equal(incoming.xp,5678);
  assert.equal(incoming.vip,1);
  assert.equal(incoming.uid,owner.uid);
  assert.equal(f.room.getPlayer(2),undefined);
  assert.equal(isSharedPremiumAuth('original-auth'),false);
  assert.equal(isSharedPremiumAuth('replacement-auth'),true);
  assert.equal(await f.premium.get('original-auth'),0);
  assert.deepEqual(f.errors,[]);
});
