const { config, initializeCareer } = require('../../football/match/player-career');
const { createPlayerNameKey: normalize } = require('../../room/players/player-name.validator');
const error = code => Object.assign(new Error(code),{code});
function createCareerRepository({read,rpc,view,invalidate,query,queryMarket}) {
  let cache=null,pending=null,generation=0;
  const clear=()=>{cache=null;generation++;invalidate();};
  async function accounts() {
    if(cache && cache.until>Date.now())return cache.value;
    if(!pending) {
      const revision=generation;
      pending=read('accountIndex').then(value=>{
        const rows=Object.entries(value||{}).map(([uid,p])=>({...p,uid}));
        if(revision===generation)cache={value:rows,until:Date.now()+config.leaderboards.cacheMs};
        return rows;
      }).finally(()=>{pending=null;});
    }
    return pending;
  }
  const validUid=uid=>{if(typeof uid!=='string'||!uid||uid.includes('/')||['__proto__','constructor','prototype'].includes(uid))throw error('invalid_uid');return uid;};
  const results=async options=>query?query(options):Object.values(await read('careerResults')||{});
  async function getCareerProfile(uid) {
    validUid(uid);
    const profile=await read(`users/${uid}/profile`);
    if(!profile)throw error('career_not_found');
    return {...view(uid,profile),career:initializeCareer(profile)};
  }
  async function resolveCareerPlayer(name,ownUid) {
    if(!String(name??'').trim())return getCareerProfile(ownUid);
    const rows=await accounts(), needle=normalize(name);
    const exact=rows.filter(p=>normalize(p.displayName)===needle||normalize(p.normalizedName)===needle);
    const found=exact.length?exact:rows.filter(p=>normalize(p.displayName).includes(needle));
    if(!found.length)throw error('career_not_found');
    if(found.length>1)throw error('career_ambiguous');
    return getCareerProfile(found[0].uid);
  }
  async function listCareerHistory(uid,{start=0,end=Date.now()+1,offset=0,limit=100}={}) {
    validUid(uid);
    const rows=(await results({uid,start,end})).filter(r=>r.uid===uid&&r.performance
      && r.performance.playedAt>=start&&r.performance.playedAt<end).map(r=>r.performance)
      .sort((a,b)=>a.playedAt-b.playedAt||a.matchId.localeCompare(b.matchId));
    return {total:rows.length,entries:rows.slice(Math.max(0,offset),Math.max(0,offset)+Math.min(500,Math.max(1,limit)))};
  }
  async function getMarketLeaderboard({mode='value',position=null,search='',offset=0,limit=config.leaderboards.limit,now=Date.now()}={}) {
    if(!['value','rising','falling'].includes(mode))throw error('invalid_metric');
    if(queryMarket)return queryMarket({mode,position,search,offset,limit,now});
    let list=await accounts();
    let changes=new Map();
    if(mode!=='value') {
      for(const entry of await results({start:now-config.leaderboards.changeDays*86400000,end:now+1})) {
        const r=entry.performance;
        if(!r||r.playedAt<now-config.leaderboards.changeDays*86400000||r.playedAt>now)continue;
        const value=changes.get(r.uid)??{change:0,count:0};value.change+=r.marketValueChange;value.count++;changes.set(r.uid,value);
      }
      list=list.filter(p=>(changes.get(p.uid)?.count||0)>=config.leaderboards.minimumChangeMatches
        && (mode==='rising'?changes.get(p.uid).change>0:changes.get(p.uid).change<0));
    }
    list=list.filter(p=>!search||normalize(p.displayName).includes(normalize(search))).filter(p=>{
      if(!position)return true;
      const entries=Object.entries(p.positionHistory?.bySlot||{}).sort((a,b)=>b[1]-a[1]);
      return entries[0]?.[0]===position;
    }).map(p=>({uid:p.uid,displayName:p.displayName,stats:p.stats,xp:p.xp,positionHistory:p.positionHistory,
      career:initializeCareer(p),value:mode==='value'?initializeCareer(p).marketValue:changes.get(p.uid).change}));
    list.sort((a,b)=>(mode==='falling'?a.value-b.value:b.value-a.value)||a.uid.localeCompare(b.uid));
    return {total:list.length,entries:list.slice(Math.max(0,offset),Math.max(0,offset)+Math.min(100,Math.max(1,limit)))
      .map((p,i)=>({...p,rank:Math.max(0,offset)+i+1}))};
  }
  async function getMarketRank(uid) {
    const list=(await accounts()).map(p=>({uid:p.uid,value:initializeCareer(p).marketValue}))
      .sort((a,b)=>b.value-a.value||a.uid.localeCompare(b.uid));
    const index=list.findIndex(p=>p.uid===uid);
    return {rank:index<0?null:index+1,total:list.length};
  }
  async function getSeasonBestEleven({ settings = require('../../../config/rules/season-best-eleven.config'), now = Date.now() } = {}) {
    const start = Date.parse(settings.season.start), end = Date.parse(settings.season.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw error('invalid_best_eleven_season');
    const [rows, players] = await Promise.all([results({ start, end: Math.min(end, now + 1) }), accounts()]);
    return require('../../football/match/season-best-eleven').selectSeasonBestEleven(rows, players, settings, now);
  }
  async function backfillCareer({dryRun=true}={}) {
    let changed=0;
    for(const a of await accounts()) {
      const path=`users/${validUid(a.uid)}/profile`;
      for(let attempt=0;attempt<10;attempt++) {
        const profile=await read(path);if(!profile||profile.career?.version===config.version)break;
        const next={...profile,career:initializeCareer(profile)};
        if(dryRun){changed++;break;}
        if(await rpc('room_document_compare_apply',{p_expected:{[path]:profile},p_changes:{[path]:next,[`accountIndex/${a.uid}`]:view(a.uid,next)}})){changed++;break;}
        if(attempt===9)throw error('database_conflict');
      }
    }
    clear();return {changed,dryRun};
  }
  return {getCareerProfile,resolveCareerPlayer,listCareerHistory,getMarketLeaderboard,getMarketRank,
    getSeasonBestEleven,backfillCareer,invalidateCareer:clear};
}
module.exports={createCareerRepository};
