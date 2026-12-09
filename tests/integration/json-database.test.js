const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createDatabaseRuntime}=require('../../src/services/database');

function fixture(t) {
  const directory=fs.mkdtempSync(join(tmpdir(),'ufeg-json-')),file=join(directory,'players.json'),instances=[];
  const env={DATABASE_PROVIDER:'json',JSON_FILE:file},beforeCleanup=[];
  t.after(async()=>{for(const cleanup of beforeCleanup)await cleanup();for(const instance of instances)await instance.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {file,env,beforeCleanup,open(extra={}){const value=createDatabaseRuntime({env:{...env,...extra}});instances.push(value);return value;}};
}
const ctx={auth:'json-first-auth',conn:'json-test-connection',nick:'Json Player',flag:'tr'};
const request=value=>({playerAuth:value.auth,playerConn:value.conn,nick:value.nick,flag:value.flag,uid:value.uid});

test('JSON starts without DB credentials/setup/key, persists football accounts and retains them across reopen',async t=>{
  const f=fixture(t),first=f.open();
  await first.check();await first.setup();
  assert.equal(fs.existsSync(f.file),true);assert.equal(fs.existsSync(f.file+'.key'),true);
  const owner={...ctx},registered=await first.repository.tryAutoLogin(request(owner));owner.uid=registered.account.uid;
  await first.repository.protectAccount({...request(owner),password:'json-test-password'});
  assert.equal(await first.repository.getSavedPassword(request(owner)),'json-test-password');
  const expiry=await first.premium.extend(owner.auth,30);
  const players=[{uid:owner.uid,teamId:1,time:{onFieldTicks:100},stats:{goals:2},primaryPosition:'forvet'}];
  await first.repository.recordMatchResults(players,{matchId:'match-json-one',winningTeamId:1});
  await first.repository.recordMatchResults(players,{matchId:'match-json-one',winningTeamId:1});
  await first.repository.saveTimedBan({auth:owner.auth,uid:owner.uid,banTime:Date.now()+60000,explainBan:'synthetic-ban'});
  await first.repository.saveMatchArchive({matchId:'match-json-archive',status:'finished',phase:'little_match',reason:'ended',players:[],telemetry:{events:[{type:'goal'}],frames:[{tick:1}]}});
  await first.close();await first.close();
  const saved=JSON.parse(fs.readFileSync(f.file,'utf8'));assert.equal(saved.format,'ufeg-json');
  assert.equal(fs.readFileSync(f.file,'utf8').includes('json-test-password'),false);
  assert.equal(fs.readFileSync(f.file+'.bak','utf8').includes('json-test-password'),false);
  const key=fs.readFileSync(f.file+'.key','utf8');assert.match(key.trim(),/^[a-f0-9]{64}$/u);
  const second=f.open();await second.check();
  assert.equal(fs.readFileSync(f.file+'.key','utf8'),key);
  const account=(await second.repository.tryAutoLogin(request(owner))).account;
  assert.equal(account.uid,owner.uid);assert.equal(account.stats.goals,2);assert.equal(await second.premium.get(owner.auth),expiry);
  assert.equal((await second.repository.listTimedBans()).length,1);
  assert.equal((await second.documents.rpc('room_document_get',{p_path:'matchArchives/match-json-archive'})).manifest.complete,true);
  const replacement={...owner,auth:'json-new-auth',conn:'json-new-connection'};
  assert.equal((await second.identity.lookup(replacement)).status,'password_required');
  assert.equal((await second.repository.authenticateOrRegister({...request(replacement),mode:'login',password:'json-test-password'})).uid,owner.uid);
  assert.equal(await second.premium.get(owner.auth),0);assert.equal(await second.premium.get(replacement.auth),expiry);
});

test('JSON transactions roll back invalid changes and serialize concurrent CAS; reads do not rewrite files',async t=>{
  const f=fixture(t),db=f.open();await db.check();const rpc=db.documents.rpc;
  await rpc('room_document_apply',{p_changes:{'test/counter':{count:0}}});
  const race=await Promise.all([1,2].map(count=>rpc('room_document_cas',{p_path:'test/counter',p_expected:{count:0},p_value:{count}})));
  assert.deepEqual(race.sort(),[false,true]);
  const previous=fs.readFileSync(f.file,'utf8'),backup=fs.readFileSync(f.file+'.bak','utf8'),mtime=fs.statSync(f.file).mtimeMs;
  await assert.rejects(rpc('room_document_apply',{p_changes:{'test/counter':{count:99},'zz/__proto__/polluted':1}}),{code:'invalid_document_path'});
  assert.equal(fs.readFileSync(f.file,'utf8'),previous);assert.equal(fs.readFileSync(f.file+'.bak','utf8'),backup);
  assert.equal((await rpc('room_document_get',{p_path:'test/counter'})).count,1);
  assert.equal(fs.statSync(f.file).mtimeMs,mtime);
});

test('a second JSON writer is rejected; closing the first immediately releases its lock',async t=>{
  const f=fixture(t),first=f.open(),second=f.open();await first.check();
  await assert.rejects(second.check(),{code:'database_in_use'});await second.close();
  await first.close();const next=f.open();await next.check();
});

test('corrupt JSON, missing main file, lost keys and wrong keys never silently replace existing data',async t=>{
  for(const scenario of ['corrupt','missing','key-missing','key-wrong']) {
    const f=fixture(t),first=f.open();await first.check();await first.close();
    const original=fs.readFileSync(f.file,'utf8'),backup=fs.readFileSync(f.file+'.bak','utf8');
    if(scenario==='corrupt')fs.writeFileSync(f.file,'{"truncated":');
    if(scenario==='missing')fs.unlinkSync(f.file);
    if(scenario==='key-missing')fs.unlinkSync(f.file+'.key');
    const before=fs.existsSync(f.file)?fs.readFileSync(f.file,'utf8'):null;
    const db=f.open(scenario==='key-wrong'?{DATABASE_ENCRYPTION_KEY:'13'.repeat(32)}:{});
    const code={corrupt:'database_file_corrupt',missing:'database_file_missing','key-missing':'database_key_missing','key-wrong':'database_key_mismatch'}[scenario];
    await assert.rejects(db.check(),{code});await db.close();
    assert.equal(fs.existsSync(f.file)?fs.readFileSync(f.file,'utf8'):null,before);
    assert.equal(fs.readFileSync(f.file+'.bak','utf8'),backup);assert.ok(original.length);
  }
});

test('JSON disk failure leaves the last committed file intact and refuses further writes until restart',async t=>{
  const f=fixture(t),db=f.open();await db.check();const previous=fs.readFileSync(f.file,'utf8');
  fs.unlinkSync(f.file+'.bak');fs.mkdirSync(f.file+'.bak');
  await assert.rejects(db.documents.rpc('room_document_apply',{p_changes:{'test/failure':1}}),{code:'database_write_failed'});
  assert.equal(fs.readFileSync(f.file,'utf8'),previous);
  await assert.rejects(db.documents.rpc('room_document_get',{p_path:'test/failure'}),{code:'database_write_failed'});
});

test('OS releases the JSON writer lock when its process is killed; committed data can be reopened',{timeout:10000},async t=>{
  const f=fixture(t),modulePath=resolve(__dirname,'../../src/services/database');
  const source=`const {createDatabaseRuntime}=require(process.argv[1]);const db=createDatabaseRuntime();db.check().then(()=>{process.send('ready');}).catch(()=>process.exit(1));`;
  const child=spawn(process.execPath,['-e',source,modulePath],{env:{...process.env,...f.env},stdio:['ignore','ignore','pipe','ipc']});
  f.beforeCleanup.push(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill();await once(child,'exit');}});
  const message=await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('child did not start');})]);
  assert.equal(message[0],'ready');
  const duplicate=f.open();await assert.rejects(duplicate.check(),{code:'database_in_use'});await duplicate.close();
  child.kill('SIGKILL');await once(child,'exit');
  const reopened=f.open();await reopened.check();assert.equal(JSON.parse(fs.readFileSync(f.file,'utf8')).format,'ufeg-json');
});

test('the default configured repository logs a player into real room callbacks using only JSON',async t=>{
  const f=fixture(t),{createFullFlowRoom}=require('../fixtures/full-flow-room');
  const saved={DATABASE_PROVIDER:process.env.DATABASE_PROVIDER,JSON_FILE:process.env.JSON_FILE,DATABASE_ENCRYPTION_KEY:process.env.DATABASE_ENCRYPTION_KEY};
  const {closeDatabase}=require('../../src/services/database');
  process.env.DATABASE_PROVIDER='';process.env.JSON_FILE=f.file;process.env.DATABASE_ENCRYPTION_KEY='';
  let room;
  f.beforeCleanup.push(async()=>{
    try{await room?.close();await closeDatabase();}
    finally{for(const [name,value] of Object.entries(saved)){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
  });
  // Leave the repository uninjected: the production access fallback itself
  // must select the configured provider, with no Supabase-specific factory.
  room=createFullFlowRoom({accountRepository:undefined,enableMatchFlow:false,enableTimedBans:false});
  const auth='default-json-room-auth',conn='default-json-room-conn';
  const data=room.config.modifyPlayerDataBefore(1,'Json Room Player','tr',null,conn,auth);
  room.sandbox.playerJoin(1,data[0][0],'tr',null,conn,auth);
  const deadline=Date.now()+10000;
  while(!room.config.playerSessions.get(1)?.login && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(room.config.playerSessions.get(1)?.login,true);
  assert.equal(JSON.parse(fs.readFileSync(f.file,'utf8')).format,'ufeg-json');
  assert.deepEqual(room.errors,[]);
});
