const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommandSystem } = require('../../src/commands');
const { OWNER_AUTH } = require('../../config/room/owner.config');
const { clearPremiumAuth, isSharedPremiumAuth } = require('../../src/services/shared-premium');
const { t: translate } = require('../../src/i18n');
const OperationType = {SendChat:4};

function fixture(t, {auth=OWNER_AUTH, isAdmin=false, language='tr', extend, get, set,
  commandCooldownMs=0, matchFlow=null}={}) {
  const calls=[], reads=[], replacements=[], messages=[];
  const actor={id:1,name:'Owner',auth,isAdmin};
  const target={id:7,name:'Target',auth:'vip-command-target',isAdmin:false};
  const players=new Map([[1,actor],[7,target]]);
  const actorSession={uid:'owner-record',auth,login:true,language,lastCommandAt:0};
  const targetSession={uid:'target-record',auth:target.auth,login:true,language:'tr',vip:0,premiumUntil:0};
  const sessions=new Map([[1,actorSession],[7,targetSession]]);
  const room={get players(){return [...players.values()];},getPlayer:id=>players.get(id),
    sendAnnouncement:(text,id)=>messages.push({text,id})};
  let currentRoom=room;
  const system=createCommandSystem({getRoom:()=>currentRoom,OperationType,
    sessions:{get:id=>sessions.get(id)},accountRepository:{},commandCooldownMs,matchFlow,
    premiumService:{
      async get(...args){reads.push(args);return get ? get(...args) : 0;},
      async extend(...args){calls.push(args);return extend ? extend(...args) : Date.now()+86400000;},
      async set(...args){replacements.push(args);return set ? set(...args) : Date.now()+args[1]*86400000;},
    },
  });
  t.after(()=>{system.finalize();clearPremiumAuth(target.auth);});
  const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
  const chat=text=>system.handleOperationReceived(OperationType.SendChat,{byId:1,text});
  return {actor,target,actorSession,targetSession,players,sessions,room,system,calls,reads,replacements,messages,chat,settle,
    changeRoom:()=>{currentRoom={...room};}};
}

for (const alias of ['!premiumver','!grantpremium','!PREMIUMVER','!GRANTPREMIUM']) {
  for (const isAdmin of [false,true]) test(`${alias}: non-owner admin=${isAdmin} cannot grant Premium`,async t=>{
    const f=fixture(t,{auth:'other-admin-auth',isAdmin});
    f.actorSession.auth=OWNER_AUTH; // Session data must not substitute native auth.
    assert.equal(f.chat(`${alias} 7 30`),false);await f.settle();
    assert.equal(f.calls.length,0);assert.equal(f.targetSession.vip,0);
    assert.equal(f.messages.length,1);assert.equal(f.messages[0].id,1);
    assert.match(f.messages[0].text,/oda sahibi/u);
  });
}

test('owner grants without native admin; membership becomes active only after persistence',async t=>{
  let resolve;
  const f=fixture(t,{extend:()=>new Promise(r=>{resolve=r;})});
  assert.equal(f.chat('!premiumver 7 30'),false);
  await f.settle();
  assert.deepEqual(f.calls,[[f.target.auth,30]]);
  assert.equal(f.targetSession.vip,0);assert.equal(f.messages.length,0);
  const expiry=Date.now()+30*86400000;resolve(expiry);await f.settle();
  assert.equal(f.targetSession.premiumUntil,expiry);assert.equal(f.targetSession.vip,1);
  assert.equal(isSharedPremiumAuth(f.target.auth),true);
  assert.deepEqual(f.messages,[{id:1,text:translate('tr','admin.vipGranted',{
    name:f.target.name,days:30,expires:new Date(expiry).toISOString(),
  })}]);
  assert.ok(!f.messages[0].text.includes(f.target.auth));
});

test('English alias and owner denial use the actor language',async t=>{
  const owner=fixture(t,{language:'en'});owner.chat('!grantpremium 7 1');await owner.settle();
  assert.deepEqual(owner.messages,[{id:1,text:translate('en','admin.vipGranted',{
    name:owner.target.name,days:1,expires:new Date(owner.targetSession.premiumUntil).toISOString(),
  })}]);
  const other=fixture(t,{language:'en',auth:'not-owner',isAdmin:true});other.chat('!grantpremium 7 1');await other.settle();
  assert.match(other.messages.at(-1).text,/Only the room owner/u);
});

test('invalid duration, missing target and unverified target never reach persistence',async t=>{
  const f=fixture(t);
  for(const command of ['!premiumver','!premiumver 7','!premiumver 7 0','!premiumver 7 -1','!premiumver 7 1.5',
    '!premiumver 7 3651','!premiumver 7 1e2','!premiumver 7 30 extra','!premiumver missing 30','!premiumver 99 30']) {
    f.chat(command);await f.settle();
  }
  f.targetSession.login=false;f.chat('!premiumver 7 30');await f.settle();
  f.targetSession.login=true;f.targetSession.auth='different-auth';f.chat('!premiumver 7 30');await f.settle();
  assert.equal(f.calls.length,0);assert.equal(f.targetSession.vip,0);
  assert.ok(f.messages.every(message=>message.id===1));
});

test('a repeated pending grant is blocked; failed writes do not grant privileges or leak provider text',async t=>{
  let reject;
  const f=fixture(t,{extend:()=>new Promise((_,r)=>{reject=r;})});
  f.chat('!premiumver 7 30');f.chat('!grantpremium 7 30');await f.settle();
  assert.equal(f.calls.length,1);assert.match(f.messages.at(-1).text,/zaten sürüyor/u);
  reject(new Error('private-provider-body-and-auth'));await f.settle();
  assert.equal(f.targetSession.vip,0);assert.equal(isSharedPremiumAuth(f.target.auth),false);
  assert.ok(!JSON.stringify(f.messages).includes('private-provider'));
  f.chat('!premiumver 7 30');await f.settle();assert.equal(f.calls.length,2);
  reject(new Error('failed'));await f.settle();
});

for(const change of ['target','actor','room']) test(`late grant reply is safe after ${change} replacement`,async t=>{
  let resolve;
  const f=fixture(t,{extend:()=>new Promise(r=>{resolve=r;})});
  f.chat('!premiumver 7 30');
  await f.settle();
  if(change==='target') {
    f.players.set(7,{id:7,name:'Different',auth:'different-auth'});
    f.sessions.set(7,{uid:'different-account',auth:'different-auth',login:true,vip:0});
  } else if(change==='actor') {
    f.players.set(1,{id:1,name:'Different',auth:'different-auth'});
    f.sessions.set(1,{uid:'different-account',auth:'different-auth',login:true});
  } else f.changeRoom();
  resolve(Date.now()+86400000);await f.settle();
  if(change!=='actor') {
    assert.equal(f.targetSession.vip,0);assert.equal(isSharedPremiumAuth(f.target.auth),false);
  }
  if(change==='target') assert.equal(f.sessions.get(7).vip,0);
  else assert.equal(f.messages.length,0,'late replies must not go to a recycled actor ID or another room');
});

for (const option of ['1','2']) test(`active Premium waits for option ${option} and consumes the answer privately`,async t=>{
  const oldExpiry=Date.now()+300*86400000;
  const f=fixture(t,{get:()=>oldExpiry});
  // A stale session says no Premium, but the database is authoritative.
  f.targetSession.vip=0;f.targetSession.premiumUntil=0;
  f.chat('!premiumver 7 30');await f.settle();
  assert.deepEqual(f.reads,[[f.target.auth,f.targetSession.uid]]);
  assert.equal(f.calls.length,0);assert.equal(f.replacements.length,0);
  assert.equal(f.messages.length,1);assert.equal(f.messages[0].id,1);
  assert.equal(f.messages[0].text,translate('tr','admin.vipChoice',{
    name:f.target.name,days:30,
    remaining:translate('tr','admin.vipRemaining',{days:300,hours:0,minutes:0}),
  }));
  assert.equal(f.chat(option),false);await f.settle();
  assert.equal(f.calls.length,option==='1'?1:0);
  assert.equal(f.replacements.length,option==='2'?1:0);
  assert.equal(f.targetSession.vip,1);
  assert.equal(f.messages.length,2);
  assert.deepEqual(f.messages[1],{id:1,text:translate('tr',option==='1'?'admin.vipGranted':'admin.vipSet',{
    name:f.target.name,days:30,expires:new Date(f.targetSession.premiumUntil).toISOString(),
  })});
  assert.ok(f.messages.every(message=>message.id===1));
});

for (const language of ['tr','en']) for (const seconds of [21,22])
test(`expired persisted Premium grants directly even when the old session is marked Premium (${language}, seconds=${seconds})`,async t=>{
  const clock=Date.UTC(2030,11,9,12,34,seconds,123);
  t.mock.method(Date,'now',()=>clock);
  const expiry=clock+30*86400000;
  const f=fixture(t,{language,get:()=>clock-1000,extend:()=>expiry});
  f.targetSession.vip=1;f.targetSession.premiumUntil=clock+300*86400000;
  f.chat('!premiumver 7 30');await f.settle();
  assert.equal(f.calls.length,1);assert.equal(f.replacements.length,0);
  assert.equal(f.targetSession.premiumUntil,expiry);
  assert.deepEqual(f.messages,[{id:1,text:translate(language,'admin.vipGranted',{
    name:f.target.name,days:30,expires:new Date(expiry).toISOString(),
  })}],'only the persisted grant confirmation is sent; no choice prompt');
});

test('invalid choice writes nothing; confirmation bypasses mute, cooldown, help and roster selection',async t=>{
  const f=fixture(t,{get:()=>Date.now()+86400000,commandCooldownMs:60000,
    matchFlow:{canSelectPlayer:()=>true}});
  f.actorSession.helpMenuActive=true;
  f.chat('!premiumver 7 30');await f.settle();
  assert.equal(f.actorSession.helpMenuActive,false);
  f.system.state.globalMute=true;f.actorSession.mutedUntil=Date.now()+60000;
  const commandAt=f.actorSession.lastCommandAt;
  assert.equal(f.chat('3'),false);await f.settle();
  assert.equal(f.calls.length,0);assert.equal(f.replacements.length,0);
  assert.equal(f.chat('2'),false);await f.settle();
  assert.equal(f.replacements.length,1);assert.equal(f.actorSession.lastCommandAt,commandAt);
  assert.ok(f.messages.every(message=>message.id===1));
});

for(const change of ['target','actor','auth','timeout','room','finalize']) test(`unconfirmed choice never writes after ${change}`,async t=>{
  let clock=Date.now();t.mock.method(Date,'now',()=>clock);
  const f=fixture(t,{get:()=>clock+300*86400000});
  f.chat('!premiumver 7 30');await f.settle();
  if(change==='target') {
    f.players.set(7,{id:7,name:'Other',auth:'other-auth'});
    f.sessions.set(7,{uid:'other-account',auth:'other-auth',login:true,vip:0});
  } else if(change==='actor') {
    f.sessions.set(1,{...f.actorSession});
  } else if(change==='auth') f.actor.auth='not-owner';
  else if(change==='timeout')clock+=60001;
  else if(change==='room')f.changeRoom();
  else f.system.finalize();
  f.chat('2');await f.settle();
  assert.equal(f.calls.length,0);assert.equal(f.replacements.length,0);
  assert.equal(f.targetSession.vip,0);
});

test('a second Premium command replaces a waiting choice; repeated answers cannot double-write',async t=>{
  let resolve;
  const f=fixture(t,{get:()=>Date.now()+86400000,set:()=>new Promise(r=>{resolve=r;})});
  f.chat('!premiumver 7 300');await f.settle();
  f.chat('!premiumver 7 30');await f.settle();
  f.chat('2');f.chat('2');await f.settle();
  assert.deepEqual(f.replacements,[[f.target.auth,30]]);
  resolve(Date.now()+30*86400000);await f.settle();
  assert.equal(f.targetSession.vip,1);
});

test('a failed membership read cannot grant Premium or reveal provider data',async t=>{
  const f=fixture(t,{get:()=>{throw new Error('private-auth-and-provider-data');}});
  f.chat('!premiumver 7 30');await f.settle();
  assert.equal(f.calls.length,0);assert.equal(f.replacements.length,0);
  assert.equal(f.targetSession.vip,0);assert.equal(f.messages.length,1);
  assert.ok(!f.messages[0].text.includes('private-auth'));
});
