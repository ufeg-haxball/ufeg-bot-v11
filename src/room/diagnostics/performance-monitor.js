const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const { createHook } = require('node:async_hooks');
const fs = require('node:fs/promises');
const path = require('node:path');

const limits=[.01,.02,.05,.1,.2,.5,1,2,4,8,16,32,64,128,256,Infinity];
const windowState=()=>({ticks:0,totalMs:0,maxMs:0,gapMaxMs:0,lateTicks:0,disc:0,playerDisc:0,
  syncChanges:0,desync:0,resync:0,buckets:limits.map(()=>0)});
function createPerformanceMonitor({ getRoom, enabled=false, sampleSeconds=15, maxLogBytes=524288,
  directory=path.resolve(__dirname,'../../../logs/performance'), getResources=()=>({}),
  now=()=>performance.now(), cpuUsage=previous=>process.cpuUsage(previous), memoryUsage=()=>process.memoryUsage(),
  scheduleInterval=setInterval,cancelInterval=clearInterval,trackTimers=true,
  writeSample=null }={}) {
  if(!enabled) return {enabled:false,attach(){},measureTick:fn=>fn(),resetCadence(){},syncChange(){},
    sample:()=>null,getState:()=>({enabled:false}),finalize:async()=>{}};
  let closed=false,attached=null,timer=null,lastTick=null,lastTime=now(),cpu=cpuUsage();
  let state=windowState(),lastSample=null,totalTicks=0,totalWrites=0,totalSync=0,skippedLogs=0,writeFailures=0;
  let writing=null,fileIndex=0,bytes=null;
  const timers=new Map(),restores=[];
  const histogram=monitorEventLoopDelay({resolution:20});histogram.enable();
  // Node exposes Timeout resources through async_hooks, but has no public
  // interval-vs-timeout query. _repeat is READ ONLY, optional diagnostic
  // metadata on the installed Node runtime. Unknown layouts stay unclassified.
  const hook=trackTimers?createHook({init(id,type,_trigger,resource){
    if(type==='Timeout')timers.set(id,typeof resource?._repeat==='number'?resource._repeat>0
      :resource?._repeat===null?false:null);
  },destroy(id){timers.delete(id);}}):null;
  hook?.enable();
  async function writeRotating(record) {
    const line=JSON.stringify(record)+'\n';
    await fs.mkdir(directory,{recursive:true});
    if(bytes===null) {try{bytes=(await fs.stat(path.join(directory,`performance-${fileIndex}.jsonl`))).size;}catch{bytes=0;}}
    let rotate=false;
    if(bytes+Buffer.byteLength(line)>maxLogBytes){fileIndex=1-fileIndex;bytes=0;rotate=true;}
    await fs.writeFile(path.join(directory,`performance-${fileIndex}.jsonl`),line,{flag:rotate?'w':'a',mode:0o600});
    bytes+=Buffer.byteLength(line);
  }
  function timerCounts(){
    let timeouts=0,intervals=0,unclassified=0;
    for(const interval of timers.values())if(interval===true)intervals++;else if(interval===false)timeouts++;else unclassified++;
    return {timeouts,intervals,unclassified,total:timers.size,scope:'Timeout resources created since monitor enabled; destroy may be deferred',
      referencedTimeoutResources:process.getActiveResourcesInfo?.().filter(type=>type==='Timeout').length??null};
  }
  function sample(){
    if(closed)return null;
    const stamp=now(),seconds=Math.max(.000001,(stamp-lastTime)/1000),usage=cpuUsage(cpu);cpu=cpuUsage();
    let count=0,p95=null;for(let i=0;i<limits.length;i++){count+=state.buckets[i];if(count>=state.ticks*.95&&state.ticks){p95=Number.isFinite(limits[i])?limits[i]:null;break;}}
    let resources;try{resources=getResources();}catch{resources={unavailable:true};}
    const loop=histogram.count?{meanMs:histogram.mean/1e6,p95Ms:histogram.percentile(95)/1e6,maxMs:histogram.max/1e6}
      :{meanMs:null,p95Ms:null,maxMs:null};histogram.reset();
    lastSample={version:1,at:new Date().toISOString(),windowSeconds:seconds,
      cpuPercentOneCore:(usage.user+usage.system)/(seconds*1e6)*100,memory:memoryUsage(),eventLoop:loop,
      ticks:{count:state.ticks,perSecond:state.ticks/seconds,callbackMeanMs:state.ticks?state.totalMs/state.ticks:null,
        callbackP95UpperMs:p95,callbackMaxMs:state.maxMs,gapDelayMaxMs:state.gapMaxMs,lateGaps:state.lateTicks},
      physicsUpdates:{disc:state.disc,playerDisc:state.playerDisc,perSecond:(state.disc+state.playerDisc)/seconds},
      timers:timerCounts(),sync:{changes:state.syncChanges,desync:state.desync,resync:state.resync},
      resources,pendingNetworkMessages:null,
      logging:{skipped:skippedLogs,writeFailures},total:{ticks:totalTicks,physicsUpdates:totalWrites,syncChanges:totalSync}};
    state=windowState();lastTime=stamp;
    if(writing)skippedLogs++;
    else {
      const record=lastSample;
      writing=Promise.resolve().then(()=> (writeSample??writeRotating)(record))
        .catch(()=>{writeFailures++;}).finally(()=>{writing=null;});
    }
    return lastSample;
  }
  function attach(){
    const room=getRoom();if(closed||!room||attached===room)return;
    for(const restore of restores.splice(0))restore();attached=room;
    for(const [key,counter] of [['setDiscProperties','disc'],['setPlayerDiscProperties','playerDisc']]) {
      const original=room[key];if(typeof original!=='function')continue;
      const wrapped=function(...args){state[counter]++;totalWrites++;return original.apply(this,args);};
      room[key]=wrapped;restores.push(()=>{if(room[key]===wrapped)room[key]=original;});
    }
  }
  timer=scheduleInterval(sample,Math.max(5,sampleSeconds)*1000);timer?.unref?.();
  return {enabled:true,attach,sample,flush:()=>writing??Promise.resolve(),
    measureTick(fn){
      if(closed)return fn();const start=now();
      if(lastTick!==null){const gap=Math.max(0,start-lastTick-1000/60);state.gapMaxMs=Math.max(state.gapMaxMs,gap);if(gap>1000/60)state.lateTicks++;}
      lastTick=start;
      try{return fn();}finally{
        const elapsed=Math.max(0,now()-start);state.ticks++;totalTicks++;state.totalMs+=elapsed;state.maxMs=Math.max(state.maxMs,elapsed);
        const bucket=limits.findIndex(limit=>elapsed<=limit);state.buckets[bucket]++;
      }
    },
    resetCadence(){lastTick=null;},
    syncChange(desynchronized){state.syncChanges++;totalSync++;if(desynchronized)state.desync++;else state.resync++;},
    getState:()=>({enabled:true,closed,totalTicks,totalWrites,totalSync,timers:timerCounts(),skippedLogs,writeFailures,lastSample}),
    async finalize(){
      if(closed)return writing;closed=true;cancelInterval(timer);histogram.disable();hook?.disable();timers.clear();
      for(const restore of restores.splice(0).reverse())restore();attached=null;await writing;
    },
  };
}
module.exports={createPerformanceMonitor};
