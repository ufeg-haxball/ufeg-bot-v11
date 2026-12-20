const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {createDatabaseRuntime}=require('../../src/services/database');
const {createSharedPremiumService}=require('../../src/services/shared-premium');
const {createSupabaseFixture}=require('../fixtures/supabase-account-backend');

// The same application-level expectations run against real local storage and
// Supabase's simulated HTTP/SQL boundary. The latter is not a live server test.
async function open(t,provider) {
  if(provider==='supabase-fixture') {
    const fixture=createSupabaseFixture();
    return {repository:fixture.repository,identity:fixture.createSharedService(),
      premium:createSharedPremiumService({url:'https://example.supabase.co',key:'sb_secret_test',fetchImpl:fixture.fetchImpl}),
      read:path=>Promise.resolve(structuredClone(fixture.read(path))),advance:ms=>fixture.advance(ms)};
  }
  const directory=mkdtempSync(join(tmpdir(),'ufeg-contract-'));let clock=Date.now();
  const db=createDatabaseRuntime({env:{DATABASE_PROVIDER:provider,DATABASE_ENCRYPTION_KEY:'62'.repeat(32),
    JSON_FILE:join(directory,'accounts.json'),SQLITE_FILE:join(directory,'accounts.sqlite')},now:()=>clock});
  t.after(async()=>{await db.close();rmSync(directory,{recursive:true,force:true});});
  if(provider==='json')await db.check();else await db.setup();
  return {...db,read:path=>db.documents.rpc('room_document_get',{p_path:path}),advance:ms=>{clock+=ms;}};
}
const request=ctx=>({playerAuth:ctx.auth,playerConn:ctx.conn,nick:ctx.nick,flag:'tr',uid:ctx.uid});
const player=(ctx,goals=2)=>({uid:ctx.uid,name:ctx.nick,teamId:1,primaryPosition:'goalkeeper',rating:8,
  extra:{positionTicks:{forward:24000,goalkeeper:1200}},time:{onFieldTicks:25200,inPlayTicks:25200},stats:{goals,assists:1}});

for(const provider of ['json','sqlite','supabase-fixture']) {
  test(`${provider}: preferences, Premium choices and auth replacement preserve one account`,async t=>{
    const db=await open(t,provider),ctx={auth:'contract-original',conn:'contract-connection',nick:'Çağrı İleri'};
    const first=await db.repository.tryAutoLogin(request(ctx));ctx.uid=first.account.uid;
    assert.equal(first.status,'authenticated');assert.equal(first.account.language,'tr');
    await db.repository.protectAccount({...request(ctx),password:'contract-password'});
    await db.repository.setFontPreference({...request(ctx),font:'small'});
    await db.repository.setLanguagePreference({...request(ctx),language:'en'});
    assert.equal((await db.repository.setFontPreference({...request(ctx),font:'invalid'})).success,false);
    const month=await db.premium.extend(ctx.auth,30);
    assert.equal(await db.premium.extend(ctx.auth,7),month+7*86400000);
    const reset=await db.premium.set(ctx.auth,1);assert.ok(reset<month);
    assert.deepEqual(await db.premium.getMany([ctx.auth,ctx.auth,'unknown-auth']),{[ctx.auth]:reset,'unknown-auth':0});
    await assert.rejects(db.premium.get(ctx.auth,'00000000-0000-4000-8000-000000000000'),{code:'session_binding_changed'});
    const replacement={...ctx,auth:'contract-replacement',conn:'contract-new-connection',uid:undefined};
    assert.equal((await db.repository.tryAutoLogin(request(replacement))).status,'password_required');
    await assert.rejects(db.repository.authenticateOrRegister({...request(replacement),mode:'login',password:'wrong-password'}),{code:'invalid_credentials'});
    const account=await db.repository.authenticateOrRegister({...request(replacement),mode:'login',password:'contract-password'});
    replacement.uid=account.uid;
    assert.equal(account.uid,ctx.uid);assert.equal(account.font,'small');assert.equal(account.language,'en');
    assert.equal(await db.premium.get(replacement.auth,replacement.uid),reset);
    assert.equal(await db.premium.get(ctx.auth),0);
    await assert.rejects(db.repository.setFontPreference({...request(ctx),font:'normal'}),{code:'session_binding_changed'});
    db.advance(60001);
    await db.repository.changePassword(request(replacement),'changed-password');
    assert.equal(await db.repository.getSavedPassword(request(replacement)),'changed-password');
    await db.premium.revoke(replacement.auth);assert.equal(await db.premium.get(replacement.auth),0);
    for(const days of [0,-1,1.5,3651])await assert.rejects(db.premium.extend(replacement.auth,days),{code:'invalid_premium_grant'});
    await assert.rejects(db.repository.tryAutoLogin({...request(replacement),isCurrent:()=>false}),{code:'stale_session'});
  });

  test(`${provider}: concurrent match retries, rankings, positions, bans and archive chunks`,async t=>{
    const db=await open(t,provider),ctx={auth:'contract-career',conn:'contract-career-conn',nick:'Career Player'};
    ctx.uid=(await db.repository.tryAutoLogin(request(ctx))).account.uid;
    const p=player(ctx),options={matchId:'match-contract-first',winningTeamId:1};
    await db.repository.getStatLeaderboard('goals',{uid:ctx.uid}); // Prime the old ranking cache.
    await Promise.all([1,2].map(()=>db.repository.recordMatchResults([p],options)));
    const after=await db.read(`users/${ctx.uid}/profile`);
    assert.equal(after.stats.goals,2);assert.equal(after.stats.wins,1);assert.equal(after.ratedMatchCount,1);
    assert.ok(after.xp>0);
    const ranking=await db.repository.getStatLeaderboard('goals',{uid:ctx.uid});
    assert.equal(ranking.self.value,2);assert.equal(ranking.self.rank,1);
    const more=await db.repository.getStatLeaderboards(['goals','assists'],{uid:ctx.uid});
    assert.equal(more.assists.self.value,1);
    await Promise.all([1,2].map(()=>db.repository.recordPositionAppearances([p],{matchId:options.matchId})));
    assert.deepEqual((await db.read(`users/${ctx.uid}/profile`)).positionHistory,{matches:1,byRole:{forward:1}});
    const ban={uid:ctx.uid,auth:ctx.auth,banTime:20000,explainBan:'synthetic',explainBanKey:'test'};
    await db.repository.saveTimedBan(ban);
    assert.equal(await db.repository.clearTimedBan({...ban,banTime:10000}),false);
    assert.equal((await db.repository.listTimedBans()).length,1);
    assert.equal(await db.repository.clearTimedBan(ban),true);
    assert.equal((await db.repository.listTimedBans()).length,0);
    assert.equal((await db.read(`users/${ctx.uid}/profile`)).stats.goals,2);
    const events=Array.from({length:205},(_,tick)=>({type:'tick',tick}));
    const match={matchId:'match-contract-archive',status:'finished',phase:'little_match',reason:'ended',
      startedAt:1,endedAt:10000,score:{red:2,blue:0},winningTeamId:1,players:[p],telemetry:{events,frames:[{tick:1}]}};
    await db.repository.saveMatchArchive(match);await db.repository.saveMatchArchive(match);
    const saved=await db.read(`matchArchives/${match.matchId}`);
    assert.equal(saved.manifest.complete,true);assert.equal(saved.manifest.eventChunks,3);
    assert.equal(saved.manifest.eventCount,205);
    assert.deepEqual(Object.keys(saved.events).sort().flatMap(key=>saved.events[key]),events);
    assert.equal((await db.read(`matchArchiveIndex/${match.matchId}`)).complete,true);
    assert.equal((await db.read(`playerMatchArchives/${ctx.uid}/${match.matchId}`)).phase,'little_match');
    const profile=await db.read(`users/${ctx.uid}/profile`);
    assert.equal(profile.positionHistory.matches,2);assert.equal(profile.xp,after.xp);
    await db.repository.rememberIdentity({...request(ctx),displayName:ctx.nick,nameKey:'career player'});
    assert.deepEqual(await db.repository.findPreviousNames(request(ctx)),{auth:ctx.nick,ip:ctx.nick});
  });
}

for(const provider of ['json','sqlite'])test(`${provider}: setup/check/smoke and Premium CLI retain data across processes`,async t=>{
  const directory=mkdtempSync(join(tmpdir(),'ufeg-cli-contract-'));
  const env={...process.env,DATABASE_PROVIDER:provider,DATABASE_ENCRYPTION_KEY:'73'.repeat(32),
    JSON_FILE:join(directory,'accounts.json'),SQLITE_FILE:join(directory,'accounts.sqlite')};
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  function cli(script,...args) {
    const result=spawnSync(process.execPath,[join(__dirname,'../../scripts',script),...args],{env,encoding:'utf8',timeout:30000});
    assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);return result.stdout;
  }
  cli('database.js','setup');cli('database.js','check');cli('database.js','smoke');
  const database=createDatabaseRuntime({env});
  try {await database.check();await database.identity.join({auth:'cli-auth',conn:'cli-conn',nick:'CLI Player',flag:'tr'});}
  finally {await database.close();}
  assert.match(cli('manage-premium.js','grant','cli-auth','7'),/Premium active until/u);
  assert.match(cli('manage-premium.js','get','cli-auth'),/Premium active until/u);
  assert.match(cli('manage-premium.js','revoke','cli-auth'),/Premium inactive/u);
  assert.match(cli('manage-premium.js','get','cli-auth'),/Premium inactive/u);
});
