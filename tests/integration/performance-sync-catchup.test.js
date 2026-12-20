const test=require('node:test'),assert=require('node:assert/strict');
const {createFullFlowRoom}=require('../fixtures/full-flow-room');
const {mirrorRoom}=require('../fixtures/mirror-room');

for(const monitoring of [false,true])test(`batched native frames preserve curve/goal/reset synchronization (monitor=${monitoring})`,async t=>{
  const f=createFullFlowRoom({hostOperations:true,enableSyncDiagnostics:true,
    syncDiagnosticsOptions:{logger:{warn(){}}},
    performanceConfig:{enabled:monitoring,sampleSeconds:300,writeSample(){}}});
  t.after(()=>f.close());await f.boot(14);await f.draft();await f.kickOff();
  const c=mirrorRoom(f,{frameOrdered:true});t.after(()=>c.close());
  for(const [i,p] of f.room.players.entries()){
    f.input(p.id,0);f.room.setPlayerDiscProperties(p.id,{x:-700+i*90,y:500,xspeed:0,yspeed:0});
  }
  const actor=f.room.players.find(p=>p.team.id===1).id;
  f.input(actor,8);
  const gap=f.room.getPlayer(actor).disc.radius+f.room.getBall().radius+2;
  for(let i=0;i<65;i++){
    const angle=i*.008;
    f.room.setDiscProperties(0,{x:0,y:0,xspeed:0,yspeed:0,xgravity:0,ygravity:0});
    f.room.setPlayerDiscProperties(actor,{x:-gap*Math.cos(angle),y:-gap*Math.sin(angle),
      xspeed:Math.sin(angle),yspeed:-Math.cos(angle)});
    await f.steps(1);c.check();
  }
  f.input(actor,24);await f.steps(3);f.input(actor,0);
  assert.ok(f.config.ballCurveSystem.getState().activeSpin);
  f.room.setDiscProperties(0,{x:1606,y:0,xspeed:4,yspeed:0});
  let goal=false,reset=false;
  for(const count of [2,5,8,60,120,180]){
    // Deliberately don't flush microtasks between native frames. Installed
    // runAfterGameTick uses Promises, so catch-up batches exercise a different
    // scheduling path from the ordinary one-frame fixture helper.
    f.sandbox.runSteps(count);await f.settle();await f.advance(count*1000/60);c.check();
    goal ||= f.room.gameState.state===2;reset ||= goal&&f.room.gameState.state===0;
  }
  assert.ok(goal);assert.ok(reset);assert.deepEqual(f.errors,[]);
});
