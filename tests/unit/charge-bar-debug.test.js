const test=require('node:test');
const assert=require('node:assert/strict');
const {createChargeBarDebug,inspect}=require('../../src/football/ball/charge-bar-debug');
const {createFixture}=require('../fixtures/charge-bar-diagnosis');

test('bar diagnostics default off; enabling observation preserves native write values and order',async t=>{
  assert.equal(require('../../config/rules/ball-curve.config').chargeBarDebug,false);
  let observed;const logs=[];
  const debug=createChargeBarDebug({getRoom:()=>observed.room,logger:{warn:value=>logs.push(value)},
    options:{width:30,minReportIntervalMs:0,maxReports:3,traceIntermediate:true}});
  const plain=createFixture(),withDebug=observed=createFixture('main',{debug});
  t.after(()=>{plain.close();withDebug.close();});
  for(const f of [plain,withDebug]){
    f.player(7,{x:500,y:250,xspeed:2,yspeed:-1});
    await f.operation('open',()=>f.bar.update(7,0.5));await f.operation('hide',()=>f.bar.hide());
  }
  const transcript=f=>f.writes.map(({id,properties})=>({id,properties}));
  assert.deepEqual(transcript(plain),transcript(withDebug));
  assert.ok(logs.length>0);const report=JSON.parse(logs[0].slice('[CHARGE_BAR_DEBUG] '.length));
  assert.equal(report.sent,3);assert.equal(report.finalGeometry.valid,true);
  assert.ok(report.writes.some(w=>w.bigJump));assert.equal(report.eventFrame,null);
  assert.doesNotMatch(logs.join(''),/synthetic-|Diagnostic 7|conn|password/iu);
});
test('bar diagnostic logs are bounded, carry observed frame metadata and cannot interrupt gameplay',async t=>{
  let f,stamp=0;const logs=[];
  const debug=createChargeBarDebug({getRoom:()=>f.room,now:()=>stamp,
    logger:{warn:value=>logs.push(value)},options:{width:30,maxReports:1,minReportIntervalMs:1000}});
  f=createFixture('little',{debug});t.after(()=>f.close());
  debug.observeEvent(23,{id:f.barIds[0],type:false},125,122);
  f.player(7,{x:500,y:250});await f.operation('one',()=>f.bar.update(7,1));
  for(let i=0;i<4;i++){stamp+=1100;f.player(7,{x:i*300,y:250});await f.operation('again',()=>f.bar.update(7,1));}
  assert.equal(logs.length,1);assert.ok(debug.getState().suppressed>0);
  const report=JSON.parse(logs[0].slice('[CHARGE_BAR_DEBUG] '.length));assert.equal(report.events[0].eventFrame,125);
  assert.equal(report.events[0].clientFrame,122);
  const bad=createChargeBarDebug({getRoom:()=>f.room,logger:{warn(){throw Error('logger failure');}}});
  bad.request({generation:1});bad.begin({room:f.room,discIds:f.barIds},{kind:'update',generation:1,visible:false});
  bad.end(f.room);assert.equal(f.batches.at(-1).final.valid,true);
});
test('geometry diagnostics detect non-finite values without trying to repair state',()=>{
  const discs=[0,30,15].map(x=>({x,y:0,xspeed:0,yspeed:0,xgravity:0,ygravity:0,damping:1}));
  assert.equal(inspect(discs).valid,true);discs[1].x=Infinity;
  assert.equal(inspect(discs).finite,false);assert.equal(discs[1].x,Infinity);
});
