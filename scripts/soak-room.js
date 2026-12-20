// Accelerated native-engine soak; fixture accounts only, no live network/DB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFullFlowRoom } = require('../tests/fixtures/full-flow-room');
const { mirrorRoom } = require('../tests/fixtures/mirror-room');

async function run({frames=36000,cycles=10}={}) {
  const samples=[], phases=new Set(), checkpointCounts=[];
  let mirrors=0, joins=0, leaves=0, attempts=0, simulatedFrames=0, nextPlayerId=15;
  const f=createFullFlowRoom({hostOperations:true, enableSyncDiagnostics:true,
    syncDiagnosticsOptions:{logger:{warn(){}}}, matchClockConfig:{durationSeconds:7200},
    shootoutConfig:{startDelayMs:0,mapTransitionMs:0},
    performanceConfig:{enabled:true,sampleSeconds:300,writeSample:s=>samples.push(s)},
  });
  const monitor=f.config.performanceMonitor;
  const step=async n=>{await f.steps(n);simulatedFrames+=n;phases.add(f.flow.state.phase);};
  const liveInput=()=>{for(const p of f.room.players){f.input(p.id,8);f.input(p.id,0);}};
  let closed=false;
  try {
    await f.boot(14);joins+=14;await f.draft();
    const positions=new Map(f.room.players.filter(p=>p.disc).map(p=>[p.id,{...p.disc.pos}]));
    await f.kickOff();
    for(const [id,pos] of positions)f.room.setPlayerDiscProperties(id,{...pos,xspeed:0,yspeed:0});
    const mirror=mirrorRoom(f,{frameOrdered:true});
    try {
      for(let offset=0;offset<frames;offset+=60){
        if(offset%300===0){
          liveInput();
          const actor=f.room.players.find(p=>p.disc&&p.team.id===1&&Math.abs(p.disc.pos.y)<200);
          const charged=Math.floor(offset/300)%2===1;
          f.room.setDiscProperties(0,{x:charged?actor.disc.pos.x+23:0,
            y:charged?actor.disc.pos.y:450,xspeed:0,yspeed:0,xgravity:0,ygravity:0});
        }
        await step(Math.min(60,frames-offset));mirror.check();mirrors++;
        assert.equal(f.room.players.length,14,'legitimate AFK/position rules must retain the active roster');
        assert.equal(f.flow.state.phase,'match');
        // Fixture announcements are a test observer, not a production queue.
        f.messages.length=0;
      }
    } finally {mirror.close();}
    for(let cycle=0;cycle<cycles;cycle++){
      f.room.setGamePaused(true);await step(60);f.room.setGamePaused(false);await step(181);
      // Exercise real stop/start and formation rebuilding without recreating
      // the room/config object, so leaked per-room resources remain visible.
      await f.config.restartRoom();await f.settle();await f.draft();await f.kickOff();
      const c=mirrorRoom(f,{frameOrdered:true});
      try {
        const taker=f.room.players.find(p=>p.team.id===1).id;
        f.config.freeKickSystem.handleFoul({victimId:taker,victimTeamId:1,position:{x:880,y:0}});
        await step(30);c.check();mirrors++;
        f.room.setGamePaused(true);await step(30);c.check();mirrors++;
        f.room.setGamePaused(false);await step(181);c.check();mirrors++;
        f.config.freeKickSystem.resetAll();
        f.config.matchClockSystem.finish('full_time');
        await f.advance(1001);await step(1);
        const sh=f.config.shootoutSystem;
        assert.equal(sh.state.status,'playing');
        for(let n=0;n<6&&sh.isActive();n++){
          const a=sh.state.current,scored=a.teamId===1;
          f.room.setPlayerDiscProperties(a.keeper.playerId,{x:455,y:300,xspeed:0,yspeed:0});
          f.room.setDiscProperties(0,scored?{x:445,y:0,xspeed:7,yspeed:0}:{x:330,y:-70,xspeed:0,yspeed:-5});
          for(let i=0;i<30&&a.status==='playing';i++)await step(1);
          assert.equal(a.status,'resolved');attempts++;c.check();mirrors++;
          await f.advance(2001);await f.advance(1001);await step(2);c.check();mirrors++;
        }
        assert.equal(sh.isActive(),false);
      } finally {c.close();}
      // Churn all real players through warmup, little match and formation.
      for(const p of [...f.room.players]){f.room.kickPlayer(p.id);leaves++;await f.settle();}
      await f.advance(6001);await f.advance(1001);await step(3);
      assert.equal(f.config.playerSessions.sessions.size,0);
      for(let index=1;index<=14;index++){
        await f.join(nextPlayerId++);joins++;await f.advance(1001);await step(2);
        if(index===3){await step(10);assert.equal(f.flow.state.phase,'warmup');}
        if(index===6)assert.equal(f.flow.state.phase,'little_match');
      }
      await f.draft();await f.kickOff();
      liveInput();await step(3);
      // Diagnostic runner only; production never forces a GC. Compare live
      // retained heaps after collection instead of counting uncollected junk.
      global.gc?.();await f.settle();
      const counts=monitor.sample().resources;checkpointCounts.push({...counts,timers:f.timers.size});
      assert.equal(counts.sessions,14);assert.equal(counts.joinIdentities,14);assert.equal(counts.pendingCareerResults,0);
      assert.equal(counts.unsynchronizedPlayers,0);assert.ok(f.timers.size<80,'phase timers are bounded');
      f.messages.length=0;assert.deepEqual(f.errors,[]);
    }
    await monitor.flush();
    const before=monitor.getState();await f.close();closed=true;await f.config.finalize();
    assert.equal(f.timers.size,0);assert.equal(f.config.playerSessions.sessions.size,0);
    assert.equal(monitor.getState().timers.total,0);
    return {node:process.version,nodeHaxball:require('node-haxball/package.json').version,
      method:'Accelerated native sandbox + second native engine, fixture persistence. Not real network or wall-clock soak.',
      requestedContinuousFrames:frames,simulatedFrames,simulatedSeconds:simulatedFrames/60,
      cycles,postGcSamples:typeof global.gc==='function',phases:[...phases],joins,leaves,shootoutAttempts:attempts,mirrorChecks:mirrors,
      errors:f.errors.length,checkpointCounts,
      final:{sessions:f.config.playerSessions.sessions.size,phaseTimers:f.timers.size,
        monitorTimerIds:monitor.getState().timers.total},
      measurements:samples,totals:{ticks:before.totalTicks,physicsUpdates:before.totalWrites}};
  } finally {if(!closed)await f.close();}
}
if(require.main===module){
  const option=(key,fallback)=>{const at=process.argv.indexOf(key);return at<0?fallback:process.argv[at+1];};
  const frames=Number(option('--frames',36000)),cycles=Number(option('--cycles',10));
  if(!Number.isInteger(frames)||frames<60||frames>500000||!Number.isInteger(cycles)||cycles<1||cycles>100)throw Error('invalid_soak_limits');
  run({frames,cycles}).then(report=>{
    const file=path.resolve(option('--output','logs/room-soak.json'));fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,measurements:undefined,checkpointCounts:undefined}));
  }).catch(error=>{console.error(error.stack);process.exitCode=1;});
}
module.exports={run};
