const fs=require('node:fs');
const {performance}=require('node:perf_hooks');
const {applyCareerMatch,config}=require('../src/football/match/player-career');
const profiles=[
 ['new','forward',6.5,1,0],['average','midfielder',6.5,200,0],
 ['many-poor','forward',4.5,200,-1],['few-elite','forward',9,5,1],
 ['elite-forward','forward',9,400,1],['elite-midfield','midfielder',9,400,1],
 ['elite-defense','defender',9,400,1],['elite-keeper','goalkeeper',9,400,1],
 ['win-streak','midfielder',7.5,100,1],['loss-streak','midfielder',5.5,100,-1],
];
function simulate(){
 const start=performance.now(),results=[];
 for(const [name,role,rating,matches,outcome] of profiles){
  let profile={},min=Infinity,max=0;const snapshots=[];
  for(let i=0;i<matches;i++){
   const slot={forward:'st',midfielder:'mc',defender:'dcl',goalkeeper:'gk'}[role];
   const player={uid:name,teamId:1,rating,primaryPosition:role,positionSlot:slot,cards:{yellow:0,red:0},
    time:{inPlayTicks:54000,onFieldTicks:54000,goalkeeperInPlayTicks:role==='goalkeeper'?54000:0},
    stats:{goals:role==='forward'?2:0,assists:role==='midfielder'?1:0,completedPasses:role==='midfielder'?25:8,passes:30,
     saves:role==='goalkeeper'?6:0,tackles:role==='defender'?6:2,interceptions:role==='defender'?3:1,
     cleanSheets:['defender','goalkeeper'].includes(role)?1:0,shots:role==='forward'?5:0,shotsOnTarget:role==='forward'?3:0},
    extra:{positioning:{averageScore:80},slotTicks:{[slot]:54000}}};
   const update=applyCareerMatch(profile,player,{phase:'match',reason:'ended',matchId:`match-${name}-${i}`,
    winningTeamId:outcome>0?1:outcome<0?2:null,endedAt:Date.UTC(2026,0,1)+i*86400000},{averageRating:rating});
   if(!update.row)throw new Error('simulation_missing_row');
   const before=update.row.marketValueBefore,after=update.row.marketValueAfter;
   if(after>config.market.maximum||after<config.market.minimum||after>before*1.08+1||after<before*.95-1)throw new Error('market_bounds');
   min=Math.min(min,after);max=Math.max(max,after);profile={career:update.career};
   if([1,5,20,50,100,200,400].includes(i+1))snapshots.push({matches:i+1,value:after});
  }
  results.push({name,role,rating,matches,value:profile.career.marketValue,min,max,overall:profile.career.attributes?.overall??null,snapshots});
 }
 const elites=results.filter(r=>r.name.startsWith('elite-')).map(r=>r.value);
 const spread=Math.max(...elites)/Math.min(...elites);
 if(spread>1.20)throw new Error('role_imbalance');
 if(results.filter(r=>r.name.startsWith('elite-')).some(r=>r.value>=config.market.maximum))throw new Error('unbounded_match_count_inflation');
 return {profiles:results,roleValueRatio:spread,durationMs:performance.now()-start,checks:'bounds, per-match limits and elite role spread <=20%'};
}
if(require.main===module){
 const result=simulate();fs.mkdirSync('output',{recursive:true});
 fs.writeFileSync('output/v11-career-simulation.json',JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result,null,2));
}
module.exports={simulate};
