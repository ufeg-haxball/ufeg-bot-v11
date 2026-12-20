const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createPerformanceMonitor}=require('../../src/room/diagnostics/performance-monitor');

test('disabled tracking creates no interval, reads no room and preserves exceptions/results',async()=>{
  const m=createPerformanceMonitor({getRoom(){throw Error('must not read');},scheduleInterval(){throw Error('must not schedule');}});
  m.attach();assert.equal(m.measureTick(()=>42),42);const error=Error('original');
  assert.throws(()=>m.measureTick(()=>{throw error;}),e=>e===error);assert.equal(m.sample(),null);await m.finalize();
});
test('tracking measures callback CPU/time, physics API calls and sync transitions without changing native values',async()=>{
  let time=0,user=0,cancelled=0,listener;
  const writes=[],samples=[],room={password:'private-password',players:[{auth:'private-auth'}],
    setDiscProperties(id,p){assert.equal(this,room);writes.push(p);return id;},setPlayerDiscProperties(){return 'player';}};
  const original=room.setDiscProperties;
  const m=createPerformanceMonitor({enabled:true,getRoom:()=>room,now:()=>time,trackTimers:false,
    cpuUsage:prev=>({user:prev?user-prev.user:user,system:0}),memoryUsage:()=>({rss:100,heapUsed:50}),
    scheduleInterval(fn){listener=fn;return {unref(){}};},cancelInterval(){cancelled++;},writeSample:r=>samples.push(r)});
  m.attach();m.attach();
  time=20;assert.equal(m.measureTick(()=>{time+=2;return room.setDiscProperties(7,{x:4});}),7);
  assert.equal(room.setPlayerDiscProperties(2,{}),'player');m.syncChange(true);m.syncChange(false);
  time=1000;user=100000;const sample=m.sample();await m.flush();
  assert.equal(sample.cpuPercentOneCore,10);assert.equal(sample.ticks.callbackMeanMs,2);
  assert.equal(sample.physicsUpdates.disc,1);assert.equal(sample.physicsUpdates.playerDisc,1);
  assert.equal(sample.sync.desync,1);assert.equal(sample.sync.resync,1);
  assert.equal(sample.pendingNetworkMessages,null);assert.ok(!JSON.stringify(samples).includes('private-'));
  assert.equal(typeof listener,'function');await m.finalize();await m.finalize();
  assert.equal(cancelled,1);assert.equal(room.setDiscProperties,original);
});
test('paused/stopped time is not reported as a tick stall',async()=>{
  let time=0;const m=createPerformanceMonitor({enabled:true,getRoom:()=>null,now:()=>time,trackTimers:false,
    scheduleInterval(){return {};},cancelInterval(){},writeSample(){}});
  m.measureTick(()=>{});time=100000;m.resetCadence();m.measureTick(()=>{});
  assert.equal(m.sample().ticks.gapDelayMaxMs,0);await m.finalize();
});
test('a blocked log sink never accumulates queued records or unhandled failures',async()=>{
  let done,calls=0,time=0;
  const m=createPerformanceMonitor({enabled:true,getRoom:()=>null,trackTimers:false,now:()=>++time,
    scheduleInterval(){return {};},cancelInterval(){},writeSample(){calls++;return new Promise(r=>done=r);}});
  for(let i=0;i<1000;i++)m.sample();await Promise.resolve();
  assert.equal(calls,1);assert.equal(m.getState().skippedLogs,999);done();await m.finalize();
});
test('timer census sees native Timeout/Interval resources and releases all tracked IDs on finalize',async()=>{
  const m=createPerformanceMonitor({enabled:true,getRoom:()=>null,writeSample(){}});
  const before=m.getState().timers;
  const timeout=setTimeout(()=>{},60000),interval=setInterval(()=>{},60000);timeout.unref();interval.unref();
  try {
    const counts=m.getState().timers;
    assert.ok(counts.timeouts>=before.timeouts+1);assert.ok(counts.intervals>=before.intervals+1);
  } finally {clearTimeout(timeout);clearInterval(interval);await m.finalize();}
  assert.equal(m.getState().timers.total,0);
});
test('performance JSONL output rotates within two capped files',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'football-performance-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const m=createPerformanceMonitor({enabled:true,getRoom:()=>null,directory,maxLogBytes:4096,trackTimers:false,
    scheduleInterval(){return {};},cancelInterval(){}});
  for(let i=0;i<20;i++){m.sample();await m.flush();}await m.finalize();
  const files=await fs.readdir(directory);assert.equal(files.length,2);
  for(const file of files){const text=await fs.readFile(path.join(directory,file),'utf8');
    assert.ok(Buffer.byteLength(text)<=4096);for(const line of text.trim().split('\n'))assert.equal(JSON.parse(line).version,1);}
});
