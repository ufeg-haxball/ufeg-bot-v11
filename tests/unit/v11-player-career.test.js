const test=require('node:test');
const assert=require('node:assert/strict');
const career=require('../../src/football/match/player-career');
const {calculateMatchRewards}=require('../../src/room/players/player-progression');
function player(role='forward',rating=8,seconds=900){return {uid:'u1',teamId:1,rating,primaryPosition:role,positionSlot:role==='goalkeeper'?'gk':role==='defender'?'dcl':role==='midfielder'?'mc':'st',
 time:{onFieldTicks:seconds*60,inPlayTicks:seconds*60,goalkeeperInPlayTicks:role==='goalkeeper'?seconds*60:0},
 stats:{goals:1,assists:1,tackles:3,interceptions:2,saves:5,cleanSheets:1,passes:20,completedPasses:18,shots:4,shotsOnTarget:3},
 cards:{yellow:0,red:0},extra:{positioning:{averageScore:80},slotTicks:{st:54000}}};}
const context={phase:'match',reason:'ended',matchId:'match-a',winningTeamId:1,endedAt:Date.UTC(2026,10,24)};
test('new and legacy baselines preserve career, never invent form',()=>{
 const fresh=career.initializeCareer();assert.equal(fresh.marketValue,100000);assert.equal(fresh.marketValueTrend,null);assert.equal(fresh.attributes,null);
 const profile={ratedMatchCount:100,stats:{averageRating:9,goals:100,tackles:600}};
 const c=career.initializeCareer(profile);assert.deepEqual(c.history,[]);assert.equal(c.baseline.kind,'backfill');assert.equal(c.achievements,undefined);
 assert.deepEqual(career.initializeCareer({career:c}),c);assert.equal(profile.stats.goals,100);
 const legacy={...c,activeBadge:'goals100',achievements:{goals100:1}};
 assert.deepEqual(career.initializeCareer({career:legacy}),c);
 assert.equal(legacy.activeBadge,'goals100');
});
for(const role of ['forward','midfielder','defender','goalkeeper'])test(`${role}: strong play gains value; prestige ignores premium/admin`,()=>{
 const p=player(role),profile={};
 const a=career.applyCareerMatch(profile,p,context,{averageRating:8});
 const b=career.applyCareerMatch(profile,{...p,premium:true,isAdmin:true},context,{averageRating:8});
 assert.ok(a.career.marketValue>100000);assert.deepEqual(a,b);assert.equal(a.career.attributes,null);
});
for(const phase of ['warmup','little_match','formation'])test(`${phase} excluded`,()=>assert.equal(career.applyCareerMatch({},player(),{...context,phase},{}).row,null));
for(const [title,p,c] of [ ['cancelled',player(),{...context,reason:'restarted'}],['short',player('forward',8,119),context],
 ['no rating',{...player(),rating:null},context],['no UID',{...player(),uid:null},context],['spectator',{...player(),teamId:0},context]])
test(`${title} excluded`,()=>assert.equal(career.applyCareerMatch({},p,c,{}).row,null));
test('bad play declines, limits hold, high values resist inflation',()=>{
 const base=career.initializeCareer();const poor=career.applyCareerMatch({career:base},player('forward',3),{...context,winningTeamId:2},{averageRating:3});
 assert.ok(poor.career.marketValue<base.marketValue);
 for(const value of [50000,100000,999999999,1000000000]) {
  const c={...base,marketValue:value};
  const a=career.applyCareerMatch({career:c},player('forward',10),context,{averageRating:10}).career.marketValue;
  const b=career.applyCareerMatch({career:c},player('forward',1),context,{averageRating:1}).career.marketValue;
  assert.ok(a<=1000000000&&b>=50000);assert.ok(a<=value*1.08+1&&b>=value*.95-1);
 }
});
test('form window, OVR, peaks and trend persist independently',()=>{
 let profile={};
 for(let i=0;i<25;i++){
  const r=career.applyCareerMatch(profile,player(),{...context,matchId:`match-${i}`,endedAt:context.endedAt+i},{averageRating:8,goals:100});
  profile={career:r.career};
 }
 assert.equal(profile.career.history.length,20);assert.equal(profile.career.history[0].matchId,'match-5');
 assert.equal(profile.career.marketValueTrend,'up');assert.equal(profile.career.achievements,undefined);
 const peak=profile.career.peakMarketValue;
 const result=career.applyCareerMatch(profile,player('forward',1),context,{averageRating:1});
 assert.ok(result.career.peakMarketValue>=peak);assert.equal(result.career.achievements,undefined);
 for(const key of ['overall','shooting','passing','defending','positioning','discipline','consistency'])assert.ok(result.career.attributes[key]>=0&&result.career.attributes[key]<=99);
 assert.equal(result.career.attributes.goalkeeping,null);
 assert.equal(career.trend([],career.config.trend),null);
});
test('K/M/B carry rounding and full localized Euro',()=>{
 for(const [value,expected] of [[50000,'€50K'],[100000,'€100K'],[750000,'€750K'],[1250000,'€1.25M'],[4500000,'€4.5M'],[15500000,'€15.5M'],[100000000,'€100M'],[1000000000,'€1B'],[999999,'€1M'],[999999999,'€1B']])assert.equal(career.shortEuro(value),expected);
 assert.equal(career.fullEuro(4500000),'€4.500.000');
});
test('prestige calculation does not mutate SP/XP rewards or input',()=>{
 const p=player(),copy=structuredClone(p),before=calculateMatchRewards(p,1);
 career.applyCareerMatch({},p,context,{averageRating:8});
 assert.deepEqual(p,copy);assert.deepEqual(calculateMatchRewards(p,1),before);
});
module.exports={player,context};
