const {announce,translate}=require('../helpers');
const {formatCareer,identity}=require('../../services/career/presentation');
const {fullEuro}=require('../../football/match/player-career');
const {createRankCard}=require('../rank-card');
module.exports=function createCareerCommands(){
  const execute=kind=>async context=>{
    const {player,session,sessions,room,accountRepository:repo,args}=context;
    const current=()=>sessions.get(player.id)===session&&session.login&&session.uid===uid
      && (!context.isCurrent || context.isCurrent());
    const uid=session.uid;
    const send=lines=>{if(current())for(const line of lines)announce(room,line,player.id,{color:0xd1ca9d,style:'normal',sound:0});};
    const tr=(key,params)=>translate(context,`career.${key}`,params);
    const name=args.join(' ');
    try{
      if(!repo?.getCareerProfile)throw Object.assign(new Error(),{code:'career_unavailable'});
      if(['market','yukselenler','dusenler'].includes(kind)){
        const result=await repo.getMarketLeaderboard({mode:kind==='market'?'value':kind==='yukselenler'?'rising':'falling'});
        return send([tr('title',{title:tr(`title.${kind}`)}),...result.entries.map(e=>tr('leaderboard.row',{
          rank:e.rank,name:e.displayName,value:`${e.value<0?'-':''}${fullEuro(Math.abs(e.value),session.language)}`})),
          ...(!result.entries.length?[tr('empty')]:[])]);
      }
      if(kind==='karsilastir'){
        // Supports names containing spaces using NAME | NAME as well as two tokens.
        const targets=name.includes('|')?name.split('|').map(s=>s.trim()):args;
        if(targets.length!==2)return send([tr('compare.usage')]);
        const a=await repo.resolveCareerPlayer(targets[0],uid),b=await repo.resolveCareerPlayer(targets[1],uid);
        return send([tr('title',{title:tr('title.karsilastir')}),...([a,b].map(p=>tr('compare.row',{
          name:p.displayName,position:identity(p,session.language).position,rating:Number(p.stats?.averageRating||0).toFixed(1),
          value:fullEuro(p.career.marketValue,session.language),ovr:p.career.attributes?.overall??'-'})))]);
      }
      const account=await repo.resolveCareerPlayer(name,uid);
      let extras={};
      if(kind==='bonservis'){
        extras=await repo.getMarketRank(account.uid);
      }
      const lines=formatCareer(account,kind,session.language,extras);
      if(kind==='kariyer')lines.push(...createRankCard({...account,name:account.displayName},session.language).lines);
      send(lines);
    }catch(error){
      const known=['career_not_found','career_ambiguous','career_unavailable'];
      send([tr(known.includes(error.code)?error.code:'error')]);
    }
  };
  return ['bonservis','market','yukselenler','dusenler','rekor','karsilastir','form','kart','kariyer'].map(name=>({
    name,aliases:({market:['topbonservis'],yukselenler:['yükselenler'],dusenler:['düşenler'],karsilastir:['karşılaştır']})[name]||[],
    category:'stats',description:`Career: ${name}`,usage:`!${name}`,execute:execute(name),
  }));
};
