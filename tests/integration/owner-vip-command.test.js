const test=require('node:test');
const assert=require('node:assert/strict');
const {createFullFlowRoom}=require('../fixtures/full-flow-room');
const {createSupabaseFixture}=require('../fixtures/supabase-account-backend');
const {createSharedPremiumService}=require('../../src/services/shared-premium');
const {OWNER_AUTH}=require('../../config/room/owner.config');
const {t:translate}=require('../../src/i18n');

test('only owner grants persisted Premium in the room; chat benefits apply immediately and days extend',async t=>{
  const clock=Date.UTC(2030,11,9,12,34,21,123);
  t.mock.method(Date,'now',()=>clock);
  const backend=createSupabaseFixture();
  const premium=createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_test',fetchImpl:backend.fetchImpl});
  const f=createFullFlowRoom({accountRepository:backend.repository,sharedPremium:premium,enableMatchFlow:false});
  t.after(()=>f.close());
  async function enter(id,name,auth) {
    const data=f.config.modifyPlayerDataBefore(id,name,'tr',null,`conn-${id}`,auth);
    f.sandbox.playerJoin(id,data[0][0],'tr',null,`conn-${id}`,auth);await f.settle();
    return f.config.playerSessions.get(id);
  }
  await enter(1,'Owner',OWNER_AUTH);
  const target=await enter(7,'Recipient','vip-grant-recipient');
  await enter(8,'OtherAdmin','vip-grant-other-admin');
  // Drain delayed welcome messages before checking private command responses.
  await new Promise(resolve=>setTimeout(resolve,120));
  f.room.setPlayerAdmin(8,true);await f.settle();
  f.messages.length=0;
  f.chat(8,'!premiumver 7 30');await f.settle();
  assert.equal(backend.memberships.size,0);assert.equal(target.vip,0);
  assert.ok(f.messages.every(message=>message.id===8));
  f.messages.length=0;
  f.chat(1,'!premiumver 7 30');await f.settle();
  const expiry=await premium.get('vip-grant-recipient');
  assert.ok(expiry>Date.now());assert.equal(target.premiumUntil,expiry);assert.equal(target.vip,1);
  assert.deepEqual(f.messages,[{id:1,text:translate('tr','admin.vipGranted',{
    name:'Recipient',days:30,expires:new Date(expiry).toISOString(),
  })}]);
  f.chat(7,'Premium now');
  assert.ok(f.messages.some(message=>message.text.includes('Premium ▪ Recipient:')));
  f.messages.length=0;
  f.chat(1,'!grantpremium 7 1');await f.settle();
  assert.equal(await premium.get('vip-grant-recipient'),expiry,'a choice must not write membership');
  const minutes=Math.ceil((expiry-clock)/60000);
  assert.deepEqual(f.messages,[{id:1,text:translate('tr','admin.vipChoice',{
    name:'Recipient',days:1,remaining:translate('tr','admin.vipRemaining',{
      days:Math.floor(minutes/1440),hours:Math.floor(minutes%1440/60),minutes:minutes%60,
    }),
  })}]);
  f.chat(8,'2');await f.settle();
  assert.equal(await premium.get('vip-grant-recipient'),expiry,'a different admin cannot answer the owner selection');
  assert.equal(f.chat(1,'1'),false);await f.settle();
  assert.equal(await premium.get('vip-grant-recipient'),expiry+86400000);
  assert.equal(target.premiumUntil,expiry+86400000);
  assert.deepEqual(f.messages.at(-1),{id:1,text:translate('tr','admin.vipGranted',{
    name:'Recipient',days:1,expires:new Date(target.premiumUntil).toISOString(),
  })});
  f.messages.length=0;
  f.chat(1,'!premiumver 7 30');await f.settle();
  assert.equal(f.chat(1,'2'),false);await f.settle();
  const reset=await premium.get('vip-grant-recipient');
  assert.ok(Math.abs(reset-Date.now()-30*86400000)<3000);
  assert.equal(target.premiumUntil,reset);
  assert.deepEqual(f.messages.at(-1),{id:1,text:translate('tr','admin.vipSet',{
    name:'Recipient',days:30,expires:new Date(reset).toISOString(),
  })});
  assert.ok(f.messages.every(message=>message.id===1),'confirmation must stay private');
  assert.deepEqual(f.errors,[]);
});
