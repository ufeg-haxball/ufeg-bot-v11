// Offline native-engine benchmark. No live room or database connections.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createFullFlowRoom } = require('../tests/fixtures/full-flow-room');

async function scenario(kind, frames, diagnostics, monitoring=false) {
  const f = createFullFlowRoom({ hostOperations: true, enableSyncDiagnostics: diagnostics,
    syncDiagnosticsOptions: { logger: {warn() {}} },
    performanceConfig:{enabled:monitoring,sampleSeconds:300,writeSample(){}} });
  try {
    await f.boot(14); await f.draft(); await f.kickOff();
    const actor = f.room.players.find(p => p.disc && p.team.id === 1 && Math.abs(p.disc.pos.y) < 200);
    if (kind === 'charged') f.room.setDiscProperties(0, {x:actor.disc.pos.x+23,y:actor.disc.pos.y,xspeed:0,yspeed:0});
    else f.room.setDiscProperties(0,{x:0,y:450,xspeed:0,yspeed:0});
    await f.steps(180);
    let discWrites=0, playerWrites=0, tickMs=0, stepMs=0;
    const tickSamples=[], stepSamples=[];
    for (const [key,count] of [['setDiscProperties',()=>discWrites++],['setPlayerDiscProperties',()=>playerWrites++]]) {
      const original=f.room[key];f.room[key]=(...args)=>{count();return original(...args);};
    }
    const original=f.config.onGameTick;
    f.config.onGameTick=(...args)=>{const before=performance.now();try{return original(...args);}finally{
      const elapsed=performance.now()-before;tickMs+=elapsed;tickSamples.push(elapsed);
    }};
    const run=f.sandbox.runSteps.bind(f.sandbox);
    f.sandbox.runSteps=count=>{const start=performance.now();try{return run(count);}finally{
      const elapsed=performance.now()-start;stepMs+=elapsed;stepSamples.push(elapsed);
    }};
    global.gc?.();const memoryBefore=process.memoryUsage(),cpuStart=process.cpuUsage(),start=performance.now();
    // Real users change input. Keep the inactivity rule enabled, but issue
    // press/release pairs between native frames so the steady-state scene
    // does not lose its roster to the legitimate 30-second AFK kick.
    for(let offset=0;offset<frames;offset+=300) {
      for(const player of f.room.players) {f.input(player.id,8);f.input(player.id,0);}
      await f.steps(Math.min(300,frames-offset));
    }
    const wallMs=performance.now()-start,cpu=process.cpuUsage(cpuStart),memoryAfter=process.memoryUsage();
    tickSamples.sort((a,b)=>a-b);stepSamples.sort((a,b)=>a-b);
    if(f.room.players.length!==14||f.flow.state.phase!=='match'||f.errors.length)throw Error('benchmark_scene_changed');
    return {kind,diagnostics,monitoring,frames,simulatedSeconds:frames/60,wallMs,cpuMs:(cpu.user+cpu.system)/1000,
      tickMeanMs:tickMs/tickSamples.length,tickP95Ms:tickSamples[Math.floor(tickSamples.length*.95)],
      stepMeanMs:stepMs/frames,stepP95Ms:stepSamples[Math.floor(stepSamples.length*.95)],
      discWrites,playerWrites,writesPerSimulatedSecond:(discWrites+playerWrites)/(frames/60),
      heapDeltaBytes:memoryAfter.heapUsed-memoryBefore.heapUsed, errors:f.errors.length,players:f.room.players.length};
  } finally {await f.close();}
}
async function main() {
  const option=(key,fallback)=>{const index=process.argv.indexOf(key);return index<0?fallback:process.argv[index+1];};
  const frames=Number(option('--frames',1800));
  if(!Number.isInteger(frames)||frames<60||frames>100000)throw Error('invalid_benchmark_frames');
  const repeats=Number(option('--repeats',3));
  const results=[];
  for(let repeat=0;repeat<repeats;repeat++)for(const diagnostics of [false,true])for(const kind of ['idle','charged']) {
    results.push({...await scenario(kind,frames,diagnostics,process.argv.includes('--monitor')),repeat});
  }
  const report={node:process.version,nodeHaxball:require('node-haxball/package.json').version,
    methodology:'Offline native sandbox, fixture persistence, 14 players; accelerated 60Hz simulation, not a live network benchmark.',results};
  const output=path.resolve(option('--output','logs/room-benchmark.json'));fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,JSON.stringify(report,null,2));
  console.log(JSON.stringify({output,scenarios:results.length,results:results.map(r=>({kind:r.kind,diagnostics:r.diagnostics,
    writes:r.discWrites+r.playerWrites,tickMeanMs:r.tickMeanMs,stepMeanMs:r.stepMeanMs,errors:r.errors}))}));
}
if(require.main===module)main().catch(error=>{console.error(error.code||error.message);process.exitCode=1;});
module.exports={scenario};
