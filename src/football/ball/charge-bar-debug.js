// Read-only diagnostics. Loaded only when chargeBarDebug is enabled.
const {getChargeBarLayers}=require('./charge-bar.system');
const fields=['x','y','xspeed','yspeed','xgravity','ygravity','damping'];
const scalar=v=>typeof v==='number' && !Number.isFinite(v)?String(v):v ?? null;
function snapshot(room,ids){return ids.map(id=>{
  const d=room?.getDisc?.(id);
  return {id,x:d?.pos?.x,y:d?.pos?.y,xspeed:d?.speed?.x,yspeed:d?.speed?.y,
    xgravity:d?.gravity?.x,ygravity:d?.gravity?.y,damping:d?.damping};
});}
function inspect(discs,width=30){
  const finite=discs.length===3 && discs.every(d=>fields.every(k=>Number.isFinite(d[k])));
  if(!finite)return {finite:false,valid:false,reasons:['non_finite_or_missing_disc']};
  const [a,b,c]=discs,track=Math.hypot(b.x-a.x,b.y-a.y),fill=Math.hypot(c.x-a.x,c.y-a.y),epsilon=0.0002;
  const hidden=track<=epsilon && fill<=epsilon;
  const reasons=[];
  if(!hidden && Math.abs(track-width)>epsilon)reasons.push('track_length');
  if(fill>width+epsilon)reasons.push('fill_length');
  if(Math.abs(a.y-b.y)>epsilon || Math.abs(a.y-c.y)>epsilon)reasons.push('different_y');
  if(c.x<a.x-epsilon || c.x>b.x+epsilon)reasons.push('fill_outside_track');
  if(discs.slice(1).some(d=>['xspeed','yspeed','xgravity','ygravity','damping'].some(k=>Math.abs(d[k]-a[k])>0.00002)))reasons.push('different_motion');
  return {finite,valid:!reasons.length,hidden,track,fill,reasons};
}
function createChargeBarDebug({getRoom,options={},now=Date.now,logger=console}={}){
  const settings={traceIntermediate:false,jumpThreshold:40,minReportIntervalMs:1000,maxReports:120,...options};
  let sequence=0,batch=null,lastTransition=null,lastRequest=null,reports=0,suppressed=0,lastReportAt=-Infinity;
  const events=[],requests=[],cancellations=[];
  const frame=room=>Number.isInteger(room?.currentFrameNo)?room.currentFrameNo:null;
  function safe(fn){try{return fn();}catch{return undefined;}}
  function begin(context,details){return safe(()=>{
    const room=context.room,ids=context.discIds;
    const kind=details.kind;
    if(kind!=='prepare' && (kind!=='update' || !details.visible || details.owner!==details.playerId))
      lastTransition={kind:kind==='update'?(details.visible?'owner_change':'open'):'hide',simulationFrame:frame(room),at:now(),owner:details.playerId ?? details.owner};
    batch={sequence:++sequence,...details,simulationFrame:frame(room),
      eventFrame:null,eventFrameNote:'Not exposed by the disc write API; callback observations are listed separately.',
      discIds:[...ids],before:snapshot(room,ids),writes:[],sent:0,
      game:{state:room.gameState?.state ?? null,paused:room.gameState?.pauseGameTickCounter ?? null,
        timeElapsed:room.gameState?.timeElapsed ?? null},
      map:{name:room.stadium?.name ?? null,discCount:room.stadium?.discs?.length ?? null},
      previousRequest:lastRequest,lastTransition,recentRequests:[...requests],cancellations:[...cancellations]};
  });}
  function request(details){safe(()=>{lastRequest={...details,simulationFrame:frame(getRoom())};requests.push(lastRequest);if(requests.length>12)requests.shift();});}
  function cancel(details){safe(()=>{cancellations.push({...details,simulationFrame:frame(getRoom())});if(cancellations.length>12)cancellations.shift();});}
  function beforeWrite(room,id,properties){return safe(()=>({id,properties:{...properties},before:snapshot(room,batch?.discIds ?? [id]),simulationFrame:frame(room)}));}
  function afterWrite(room,entry,sent){safe(()=>{
    if(!batch || !entry)return;
    const after=snapshot(room,batch.discIds),geometry=inspect(after,settings.width);
    const a=entry.before.find(d=>d.id===idOfHub()),b=after[0];
    const hubJump=a && b?Math.hypot(a.x-b.x,a.y-b.y):0;
    batch.sent+=sent?1:0;
    batch.writes.push({...entry,sent,after,geometry,hubJump,
      bigJump:hubJump>settings.jumpThreshold,appliedOrSubmittedFrame:frame(room)});
  });}
  function idOfHub(){return batch?.discIds?.[0];}
  function end(room){safe(()=>{
    if(!batch)return;
    const report=batch;batch=null;report.after=snapshot(room,report.discIds);
    report.finalGeometry=inspect(report.after,settings.width);
    report.events=events.slice(-12);report.suppressed=suppressed;
    const anomalous=!report.finalGeometry.valid || report.writes.some(w=>!w.geometry.valid || w.bigJump);
    if(!anomalous)return;
    if(!settings.traceIntermediate)report.writes=report.writes.filter(w=>!w.geometry.valid || w.bigJump);
    const stamp=now();
    if(reports>=settings.maxReports || stamp-lastReportAt<settings.minReportIntervalMs){suppressed++;return;}
    reports++;lastReportAt=stamp;
    // No auth, conn, chat or player names. Never allow logger failures to escape.
    logger.warn?.('[CHARGE_BAR_DEBUG] '+JSON.stringify(report,(_,v)=>typeof v==='number'?scalar(v):v));
  });}
  function observeEvent(type,event,globalFrameNo,clientFrameNo){safe(()=>{
    if(type!==23 || event?.type)return;
    const ids=getChargeBarLayers(getRoom()?.stadium).flatMap(({startDiscId})=>[startDiscId,startDiscId+1,startDiscId+2]);
    if(!ids.includes(event?.id))return;
    events.push({discId:event.id,simulationFrame:frame(getRoom()),
      eventFrame:Number.isInteger(globalFrameNo)?globalFrameNo:null,
      clientFrame:Number.isInteger(clientFrameNo)?clientFrameNo:null});
    if(events.length>12)events.shift();
  });}
  return {begin,request,cancel,beforeWrite,afterWrite,end,observeEvent,
    getState:()=>({reports,suppressed,sequence,lastRequest,lastTransition})};
}
module.exports={createChargeBarDebug,inspect,snapshot};
