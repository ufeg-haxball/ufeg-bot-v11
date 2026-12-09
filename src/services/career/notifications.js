const {t}=require('../../i18n');
const {fullEuro}=require('../../football/match/player-career');
function notifyCareerResult(room,session,result) {
  if(!session?.login||!result.careerUpdate?.row)return;
  // At-most-once within this live session; replayed DB receipts carry no update.
  const update=result.careerUpdate,row=update.row;
  if(session.lastCareerNotice===row.matchId)return;
  session.lastCareerNotice=row.matchId;
  const language=session.language,eur=n=>fullEuro(n,language);
  const send=(key,params,color)=>room.sendAnnouncement?.(t(language,`career.${key}`,params),session.id,color,'normal',0);
  send(row.marketValueChange>0?'notice.change':row.marketValueChange<0?'notice.down':'notice.same',{
    before:eur(row.marketValueBefore),after:eur(row.marketValueAfter),
    change:`${row.marketValueChange>0?'+':'-'}${eur(Math.abs(row.marketValueChange))}`,
  },row.marketValueChange>0?0x83d99a:row.marketValueChange<0?0xef8585:0xb0b0b0);
  if(update.newRecord)send('notice.record',{value:eur(update.career.peakMarketValue)},0xebcb72);
}
module.exports={notifyCareerResult};
