const {config,shortEuro,fullEuro,slots,initializeCareer,formStatus,weightedRating} = require('../../football/match/player-career');
const {t}=require('../../i18n');
const {getMostPlayedPosition,getRankProgress}=require('../../commands/rank-card');
const {getLevelFromXP}=require('../../room/players/player-progression');
const info = account => account.career || initializeCareer(account);
const arrow = value => ({up:'↑',down:'↓',stable:'→'})[value]||'';
function chatMarket(account) {
  const career=info(account), suffix=config.trend.enabled?arrow(career.marketValueTrend):'';
  return shortEuro(career.marketValue)+(suffix?` ${suffix}`:'');
}
function identity(account,language) {
  const slot=getMostPlayedPosition(account.positionHistory);
  return {name:account.displayName||account.name,position:slots[slot]||({goalkeeper:'GK',defender:'CB',midfielder:'CM',forward:'ST'})[slot]||'-',
    rank:t(language,`rank.${getRankProgress(account.stats?.rankPoints||0).currentRank.key}`),level:getLevelFromXP(account.xp)};
}
function formatCareer(account,kind,language='tr',extras={}) {
  const c=info(account), id=identity(account,language), tr=(key,params)=>t(language,`career.${key}`,params);
  const eur=v=>fullEuro(v,language), change=v=>`${v>0?'+':v<0?'-':''}${eur(Math.abs(v))}`;
  const header=tr('title',{title:tr(`title.${kind}`)}), lines=[header,tr('identity',id)];
  const recent=(c.history||[]).slice(-config.market.formWindow);
  const change5=recent.reduce((n,r)=>n+r.marketValueChange,0);
  if(['bonservis','rekor','kariyer','kart'].includes(kind)) {
    lines.push(tr('value',{value:eur(c.marketValue)}),tr('peak',{value:eur(c.peakMarketValue)}));
    if(kind!=='rekor')lines.push(tr('change',{value:change(c.lastMarketValueChange),percent:(c.lastMarketValueChange/Math.max(1,c.previousMarketValue)*100).toLocaleString(language,{maximumFractionDigits:2})}),
      tr('change5',{value:change(change5)}));
    if(kind!=='rekor'&&config.trend.enabled)lines.push(tr('trend',{value:tr(`trend.${c.marketValueTrend||'insufficient'}`)}));
    if(extras.rank)lines.push(tr('ranking',{rank:extras.rank,total:extras.total}));
  }
  if(['form','kariyer'].includes(kind)) {
    lines.push(tr('form.results',{value:recent.map(r=>tr(`result.${r.result}`)).join(' ')||tr('empty')}),
      tr('form.ratings',{value:recent.map(r=>r.matchRating.toFixed(1)).join(' | ')||tr('empty')}),
      tr('form.average',{value:recent.length?weightedRating(recent).toFixed(2):'-'}),
      tr('form.status',{value:tr(`form.${formStatus(recent)}`)}),tr('sample',{count:recent.length,target:config.market.formWindow}));
    if(kind==='form')lines.push(tr('change5',{value:change(change5)}));
  }
  if(['kart','kariyer'].includes(kind)) {
    const a=c.attributes;
    lines.push(tr('ovr',{value:a?.overall??'-',status:!a?tr('empty'):a.provisional?tr('provisional'):tr('established')}));
    for(const key of ['shooting','passing','defending','goalkeeping','positioning','discipline','consistency'])
      lines.push(tr('attribute',{name:tr(`attribute.${key}`),value:a?.[key]??'-'}));
    lines.push(tr('level',{value:id.level}),tr('average',{value:Number(account.stats?.averageRating||0).toFixed(1)}));
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');return lines;
}
module.exports={chatMarket,identity,formatCareer,info,arrow};
