const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createDatabaseRuntime}=require('../../src/services/database');
const {createSupabaseFixture}=require('../fixtures/supabase-account-backend');
const {createMatchResultWriter}=require('../../src/football/match/match-result.writer');
const {notifyCareerResult}=require('../../src/services/career/notifications');
const {chatMarket}=require('../../src/services/career/presentation');
const createCommands=require('../../src/commands/handlers/career.commands');
const context={phase:'match',reason:'ended',winningTeamId:1,endedAt:Date.UTC(2026,10,24)};
function appearance(uid){return {uid,name:'Deniz',teamId:1,primaryPosition:'midfielder',positionSlot:'mc',rating:8,
 stats:{goals:1,assists:1,tackles:3,interceptions:2,passes:20,completedPasses:18},cards:{yellow:0,red:0},
 time:{onFieldTicks:54000,inPlayTicks:54000},extra:{positionTicks:{midfielder:54000},slotTicks:{mc:54000},positioning:{averageScore:80}}};}
for(const provider of ['json','sqlite','supabase-fixture'])test(`${provider}: atomic career results, restart and form`,async t=>{
 const directory=await fs.mkdtemp(join(tmpdir(),'v11-career-'));
 const env={DATABASE_PROVIDER:provider,DATABASE_ENCRYPTION_KEY:'83'.repeat(32),JSON_FILE:join(directory,'accounts.json'),SQLITE_FILE:join(directory,'accounts.sqlite')};
 let db,repo,documents;
 if(provider==='supabase-fixture'){
  const f=createSupabaseFixture();repo=f.repository;documents={rpc:async(name,params)=>(await f.fetchImpl(`https://example.supabase.co/rest/v1/rpc/${name}`,{method:'POST',body:JSON.stringify(params)})).json()};
 }else{db=createDatabaseRuntime({env});await db.setup();repo=db.repository;documents=db.documents;}
 t.after(async()=>{await db?.close();await fs.rm(directory,{recursive:true,force:true});});
 const request={playerAuth:'career-auth',playerConn:'career-conn',nick:'Deniz',flag:'tr'};
 const a=(await repo.tryAutoLogin(request)).account;
 assert.equal(a.career.marketValue,100000);
 const p=appearance(a.uid),path=`users/${a.uid}/profile`;
 const read=()=>documents.rpc('room_document_get',{p_path:path});
 // Same result delivered twice has one receipt, one career update and one SP/XP increment.
 const first=await repo.recordMatchResults([p],{...context,matchId:'match-career-1'});
 const duplicate=await repo.recordMatchResults([p],{...context,matchId:'match-career-1'});
 assert.equal(duplicate[0].careerUpdate,null);assert.equal(duplicate[0].rewards.xpGained,0);
 assert.equal((await read()).ratedMatchCount,1);assert.equal((await read()).career.history.length,1);
 assert.ok(first[0].career.marketValue>100000);
 for(let i=2;i<=4;i++)await repo.recordMatchResults([p],{...context,endedAt:context.endedAt+i*86400000,matchId:`match-career-${i}`});
 const profile=await repo.getCareerProfile(a.uid);
 assert.equal(profile.career.history.length,4);assert.ok(profile.career.attributes);
 assert.equal(profile.career.marketValueTrend,'up');assert.equal(profile.stats.tackles,20);
 const receiptCount=Object.keys(await documents.rpc('room_document_get',{p_path:'careerResults'})).length;assert.equal(receiptCount,4);
 await documents.rpc('room_document_apply',{p_changes:{[path]:{...await read(),career:undefined}}});
 // Backfill is idempotent and leaves existing SP/XP intact.
 const before=await read();
 assert.equal((await repo.backfillCareer({dryRun:true})).changed,1);
 assert.equal((await repo.backfillCareer({dryRun:false})).changed,1);
 assert.equal((await repo.backfillCareer({dryRun:false})).changed,0);
 assert.deepEqual((await read()).stats,before.stats);assert.equal((await read()).xp,before.xp);
 assert.deepEqual((await read()).career.history,[]);
 assert.equal(repo.setCareerBadge,undefined);
 assert.equal(repo.calculateCareerPeriods,undefined);
 assert.equal(repo.getCareerPeriods,undefined);
 const graph=await repo.listCareerHistory(a.uid);assert.equal(graph.total,4);
 const leaderboard=await repo.getMarketLeaderboard();assert.equal(leaderboard.total,1);
 if(db){await db.close();db=createDatabaseRuntime({env});await db.check();repo=db.repository;documents=db.documents;}
 assert.equal((await repo.getCareerProfile(a.uid)).career.activeBadge,undefined);
 assert.equal((await repo.listCareerHistory(a.uid)).total,4);
 const best11=await repo.getSeasonBestEleven({now:context.endedAt+10*86400000});
 assert.equal(best11.entries.find(e=>e.slotKey==='mc').player.uid,a.uid);
 assert.equal(best11.entries.find(e=>e.slotKey==='mc').player.matches,4);
});

test('durable receipt survives the old 64-match window and concurrent distinct results do not lose updates',async t=>{
 const f=createSupabaseFixture(),repo=f.repository;
 const a=(await repo.tryAutoLogin({playerAuth:'long-auth',playerConn:'long-conn',nick:'Long Career',flag:'tr'})).account;
 const p=appearance(a.uid);
 await repo.recordMatchResults([p],{...context,matchId:'match-first'});
 for(let i=0;i<66;i++)await repo.recordMatchResults([p],{...context,matchId:`match-later-${i}`});
 const before=await repo.getCareerProfile(a.uid);
 await repo.recordMatchResults([p],{...context,matchId:'match-first'});
 assert.deepEqual(await repo.getCareerProfile(a.uid),before);
 await Promise.all(['a','b'].map(id=>repo.recordMatchResults([p],{...context,matchId:`match-concurrent-${id}`})));
 assert.equal((await repo.getCareerProfile(a.uid)).stats.goals,before.stats.goals+2);
});

test('failed result delivery produces no committed-career notification; outbox retry sends once',async t=>{
 const f=createSupabaseFixture(),repo=f.repository;
 const a=(await repo.tryAutoLogin({playerAuth:'retry-auth',playerConn:'retry-conn',nick:'Retry Career',flag:'tr'})).account;
 const directory=await fs.mkdtemp(join(tmpdir(),'v11-career-outbox-'));
 let failed=true;const messages=[];
 const session={id:1,uid:a.uid,login:true,language:'tr'};
 const writer=createMatchResultWriter({directory,getRepository:()=>({recordMatchResults:(...args)=>{if(failed)throw new Error('offline');return repo.recordMatchResults(...args);}}),
   scheduleTimeout:()=>({unref(){}}),cancelTimeout(){},onRecorded:({results})=>results.forEach(r=>notifyCareerResult({sendAnnouncement:(...a)=>messages.push(a)},session,r))});
 t.after(async()=>{await writer.finalize();await fs.rm(directory,{recursive:true,force:true});});
 const match={...context,matchId:'match-retry-career',players:[appearance(a.uid)]};
 await writer.enqueue(match);assert.equal(messages.length,0);
 failed=false;await writer.start();assert.ok(messages.length>=1);assert.ok(messages.every(m=>m[1]===1));
 const count=messages.length;await writer.enqueue(match);assert.equal(messages.length,count);
 assert.deepEqual(await fs.readdir(directory),[]);
});

test('new commands do not collide; all profile views use real repository data',async()=>{
 const registry=require('../../src/commands/registry').createDefaultCommandRegistry();
 for(const name of ['bonservis','market','topbonservis','form','kart','kariyer','karsilastir'])assert.ok(registry.find(name));
 for(const name of ['rozetler','totw','oduller'])assert.equal(registry.find(name),null);
 const f=createSupabaseFixture(),repo=f.repository;
 const account=(await repo.tryAutoLogin({playerAuth:'cmd-auth',playerConn:'cmd-conn',nick:'Komut Test',flag:'tr'})).account;
 const player={id:1},session={...account,id:1,name:account.displayName,login:true,language:'tr'},sessions=new Map([[1,session]]);
 const messages=[],room={sendAnnouncement:(...args)=>messages.push(args)};
 for(const command of createCommands().filter(c=>!['karsilastir'].includes(c.name)))await command.execute({player,session,sessions,room,args:[],accountRepository:repo});
 assert.ok(messages.some(m=>m[0].includes('€100.000')));assert.ok(messages.every(m=>m[1]===1));
 assert.equal(chatMarket(session),'€100K');
});

test('search reports missing or ambiguous names instead of inventing a player',async()=>{
 const f=createSupabaseFixture();
 for(const name of ['Deniz One','Deniz Two'])await f.repository.tryAutoLogin({playerAuth:name,playerConn:name,nick:name,flag:'tr'});
 await assert.rejects(f.repository.resolveCareerPlayer('Deniz'),{code:'career_ambiguous'});
 await assert.rejects(f.repository.resolveCareerPlayer('Missing Person'),{code:'career_not_found'});
 assert.equal((await f.repository.resolveCareerPlayer('Deniz One')).displayName,'Deniz One');
});
