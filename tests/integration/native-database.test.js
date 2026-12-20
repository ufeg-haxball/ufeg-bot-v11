const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync,existsSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {randomUUID}=require('node:crypto');
const {createDatabaseRuntime}=require('../../src/services/database');
const key='17'.repeat(32);
const context=(auth='native-first',nick='Native Player')=>({auth,nick,conn:'synthetic-conn',flag:'tr'});
const request=ctx=>({playerAuth:ctx.auth,playerConn:ctx.conn,nick:ctx.nick,flag:ctx.flag,uid:ctx.uid});

// External backends use isolated disposable databases only. They never borrow
// DATABASE_URL/.env, and explicitly require a database whose name starts ufeg_test.
const targets=[{name:'sqlite',env:()=>({DATABASE_PROVIDER:'sqlite',SQLITE_FILE:':memory:',DATABASE_ENCRYPTION_KEY:key})},
  ...['postgres','mysql','mongodb'].map(name=>({name,skip:!process.env[`UFEG_TEST_${name.toUpperCase()}_URL`],env(){
    const url=process.env[`UFEG_TEST_${name.toUpperCase()}_URL`];
    const database=name==='mongodb'?process.env.UFEG_TEST_MONGODB_DATABASE:new URL(url).pathname.slice(1);
    assert.equal(process.env.UFEG_DATABASE_TEST_WRITE,'true','Explicit disposable database consent is required');
    assert.match(database || '',/^ufeg_test[a-zA-Z0-9_-]*$/u);
    return {DATABASE_PROVIDER:name,DATABASE_URL:url,MONGODB_DATABASE:database,DATABASE_ENCRYPTION_KEY:key,DATABASE_TLS:'false'};
  }}))];
for(const target of targets)test(`${target.name}: real backend account, auth, VIP, career and transaction contract`,{skip:target.skip},async t=>{
  let clock=Date.now();
  const database=createDatabaseRuntime({env:target.env(),now:()=>clock});t.after(()=>database.close());
  await database.setup();await database.setup();await database.check();
  const suffix=randomUUID(),ctx=context('first-'+suffix,'Player '+suffix);
  const first=await database.repository.tryAutoLogin(request(ctx));
  assert.equal(first.status,'authenticated');ctx.uid=first.account.uid;
  await database.repository.protectAccount({...request(ctx),password:'synthetic-password'});
  assert.equal(await database.repository.getSavedPassword(request(ctx)),'synthetic-password');
  await database.repository.setFontPreference({...request(ctx),font:'small'});
  await database.repository.setLanguagePreference({...request(ctx),language:'en'});
  const expires=await database.premium.extend(ctx.auth,30);
  assert.ok(expires>Date.now()+29*86400000);
  assert.equal(await database.premium.get(ctx.auth,ctx.uid),expires);
  assert.equal(await database.premium.extend(ctx.auth,7),expires+7*86400000);
  assert.ok((await database.premium.set(ctx.auth,1))<expires);
  const other={...ctx,auth:'second-'+suffix,uid:undefined};
  assert.equal((await database.identity.join(other)).status,'password_required');
  await assert.rejects(database.identity.loginPassword({...other,password:'wrong-password'}),{code:'invalid_credentials'});
  const logged=await database.repository.authenticateOrRegister({...request(other),mode:'login',password:'synthetic-password'});
  assert.equal(logged.uid,ctx.uid);assert.equal(logged.font,'small');assert.equal(logged.language,'en');
  other.uid=logged.uid;
  assert.equal(await database.premium.get(ctx.auth),0);
  assert.ok(await database.premium.get(other.auth,other.uid));
  await assert.rejects(database.identity.verifyBinding(ctx),{code:'session_binding_changed'});
  clock+=60001;
  await database.repository.changePassword(request(other),'replacement-password');
  assert.equal(await database.repository.getSavedPassword(request(other)),'replacement-password');
  assert.equal((await database.identity.lookup(ctx)).status,'password_required');
  await database.premium.revoke(other.auth);assert.equal(await database.premium.get(other.auth),0);
  await assert.rejects(database.premium.extend(other.auth,0),{code:'invalid_premium_grant'});

  const players=[{uid:ctx.uid,teamId:1,time:{onFieldTicks:100},stats:{goals:2,assists:1},rating:8}];
  const options={matchId:'match-'+suffix,winningTeamId:1};
  await database.repository.recordMatchResults(players,options);
  await database.repository.recordMatchResults(players,options);
  const account=(await database.repository.tryAutoLogin(request(other))).account;
  assert.equal(account.stats.goals,2);assert.equal(account.stats.assists,1);assert.equal(account.stats.wins,1);
  await database.repository.rememberIdentity({...request(other),displayName:other.nick,nameKey:other.nick.toLowerCase(),uid:ctx.uid});
  assert.equal((await database.repository.findPreviousNames(request(other))).auth,other.nick);
  await database.repository.saveTimedBan({auth:other.auth,uid:other.uid,banTime:123456789,explainBan:'test'});
  assert.ok((await database.repository.listTimedBans()).some(ban=>ban.auth===other.auth));
  await database.repository.clearTimedBan({auth:other.auth,uid:other.uid,banTime:123456789});
  assert.ok(!(await database.repository.listTimedBans()).some(ban=>ban.auth===other.auth));
  await database.repository.saveMatchArchive({matchId:'match-archive-'+suffix,status:'finished',phase:'little_match',
    reason:'ended',players:[],telemetry:{events:[{type:'goal'}],frames:[{tick:1}]}});
  assert.equal((await database.documents.rpc('room_document_get',{p_path:'matchArchives/match-archive-'+suffix})).manifest.complete,true);

  const rpc=database.documents.rpc,path='contract/'+suffix;
  await rpc('room_document_apply',{p_changes:{[path]:{count:0,nested:{v:1}}}});
  const race=await Promise.all([1,2].map(count=>rpc('room_document_cas',{
    p_path:path,p_expected:{nested:{v:1},count:0},p_value:{count}})));
  assert.deepEqual(race.sort(),[false,true]);
  const before=await rpc('room_document_get',{p_path:path});
  await assert.rejects(rpc('room_document_apply',{p_changes:{[path]:{count:9},'zz/__proto__/bad':true}}),{code:'invalid_document_path'});
  assert.deepEqual(await rpc('room_document_get',{p_path:path}),before);
  assert.equal(await rpc('room_document_compare_apply',{p_expected:{[path]:{count:0}},p_changes:{[path]:null}}),false);
  await rpc('room_document_apply',{p_changes:{[path+'/x/y']:5}});
  assert.equal(await rpc('room_document_get',{p_path:path+'/x/y'}),5);
  await rpc('room_document_apply',{p_changes:{[path+'/x/y']:null}});
  assert.equal(await rpc('room_document_get',{p_path:path+'/x/y'}),null);
  await assert.rejects(database.identity.lookup(context('valid','x')),{code:'nickname_too_short'});
});

test('SQLite persists across reopen, checks encryption keys and refuses missing installations',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'ufeg-native-')),opened=[];
  t.after(async()=>{for(const instance of opened)await instance.close();rmSync(directory,{recursive:true,force:true});});
  const file=join(directory,'database.sqlite'),env={DATABASE_PROVIDER:'sqlite',DATABASE_ENCRYPTION_KEY:key,SQLITE_FILE:file};
  const fresh=createDatabaseRuntime({env});opened.push(fresh);
  await assert.rejects(fresh.check(),{code:'database_schema_not_installed'});assert.equal(existsSync(file),false);
  await fresh.setup();
  const ctx=context(),user=await fresh.identity.join(ctx);ctx.uid=user.uid;
  await fresh.identity.registerPassword({...ctx,password:'saved-password'});await fresh.premium.extend(ctx.auth,3);
  await fresh.close();await fresh.close();
  await assert.rejects(fresh.identity.lookup(ctx),{code:'database_closed'});
  assert.equal(readFileSync(file).includes(Buffer.from('saved-password')),false);
  const wrong=createDatabaseRuntime({env:{...env,DATABASE_ENCRYPTION_KEY:'28'.repeat(32)}});
  opened.push(wrong);
  await assert.rejects(wrong.check(),{code:'database_key_mismatch'});await wrong.close();
  const second=createDatabaseRuntime({env});opened.push(second);await second.check();
  assert.equal((await second.identity.lookup(ctx)).uid,user.uid);
  assert.equal(await second.identity.getSavedPassword(ctx),'saved-password');
  assert.ok(await second.premium.get(ctx.auth));
});

test('SQLite independent connections serialize CAS without blocking the main event loop',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'ufeg-contention-'));
  const env={DATABASE_PROVIDER:'sqlite',DATABASE_ENCRYPTION_KEY:key,SQLITE_FILE:join(directory,'shared.sqlite')};
  const a=createDatabaseRuntime({env}),b=createDatabaseRuntime({env});
  t.after(async()=>{await a.close();await b.close();rmSync(directory,{recursive:true,force:true});});
  await a.setup();await b.check();
  await a.documents.rpc('room_document_apply',{p_changes:{'race/one':0}});
  const result=await Promise.all([a,b].map((d,i)=>d.documents.rpc('room_document_cas',{p_path:'race/one',p_expected:0,p_value:i+1})));
  assert.deepEqual(result.sort(),[false,true]);
  let release,entered;
  const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  const held=a.store.transaction(async()=>{entered();await gate;});await started;
  let mainThreadWorked=false;
  const waiting=b.store.transaction(tx=>tx.get('unused/key'));
  await new Promise(resolve=>setTimeout(()=>{mainThreadWorked=true;release();resolve();},30));
  await held;await waiting;assert.equal(mainThreadWorked,true);
});

test('native nick claims are atomic and failed password attempts persist their rate limit',async t=>{
  let clock=Date.now();
  const database=createDatabaseRuntime({env:targets[0].env(),now:()=>clock});t.after(()=>database.close());await database.setup();
  const contexts=[context('race-first','Same Nick'),context('race-second','Same Nick')];
  for(const ctx of contexts)ctx.uid=(await database.identity.join(ctx)).uid;
  const claims=await Promise.allSettled(contexts.map(ctx=>database.identity.registerPassword({...ctx,password:'same-password'})));
  assert.equal(claims.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(claims.find(result=>result.status==='rejected').reason.code,'nickname_taken');
  clock+=60001;
  const attacker=context('attacker-auth','Same Nick');
  for(let i=0;i<5;i++)await assert.rejects(database.identity.loginPassword({...attacker,password:'bad-password'}),{code:'invalid_credentials'});
  await assert.rejects(database.identity.loginPassword({...attacker,password:'same-password'}),{code:'rate_limited'});
  clock+=60001;
  assert.equal((await database.identity.loginPassword({...attacker,password:'same-password'})).status,'authenticated');
  const buckets=await database.store.transaction(tx=>tx.scan('throttle/'));
  assert.equal(buckets.length,3,'expired throttle entries are removed on the next attempt');
  await assert.rejects(database.identity.join({...context('stale-auth','Stale Nick'),isCurrent:()=>false}),{code:'stale_session'});
  assert.equal((await database.identity.lookup(context('stale-auth','Stale Nick'))).status,'unregistered');
});

test('native SQLite repository logs players into real room callbacks and loads VIP on rejoin',async t=>{
  const database=createDatabaseRuntime({env:targets[0].env()});await database.setup();
  const {createFullFlowRoom}=require('../fixtures/full-flow-room');
  const room=createFullFlowRoom({accountRepository:database.repository,sharedAccountService:database.identity,
    sharedPremium:database.premium,enableMatchFlow:false});
  t.after(async()=>{await room.close();await database.close();});
  async function waitFor(predicate) {
    const deadline=Date.now()+10000;
    while(!predicate() && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(predicate(),'room account callback completes');
  }
  async function enter(id) {
    const conn='room-conn-'+id,auth='native-room-auth',nick='Native Room Player';
    const data=room.config.modifyPlayerDataBefore(id,nick,'tr',null,conn,auth);
    room.sandbox.playerJoin(id,data[0][0],'tr',null,conn,auth);
    await waitFor(()=>room.config.playerSessions.get(id)?.login);
    return room.config.playerSessions.get(id);
  }
  const first=await enter(1);assert.ok(first.uid);assert.equal(first.vip,0);
  room.chat(1,'!register room-password');
  await waitFor(()=>room.messages.some(message=>/koruma|protect|kayded|registered/iu.test(message.text)));
  // Wait for the account operation rather than assuming four setImmediate
  // cycles are enough for worker I/O and asynchronous password derivation.
  await waitFor(()=>!room.config.playerSessions.get(1)?.pending);
  await database.premium.extend('native-room-auth',7);
  room.sandbox.playerLeave(1);
  const second=await enter(2);assert.equal(second.uid,first.uid);assert.equal(second.vip,1);
  assert.deepEqual(room.errors,[]);
});
