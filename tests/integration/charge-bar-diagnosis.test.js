const test=require('node:test');
const assert=require('node:assert/strict');
const {API,createFixture,cases,summarize,sample,measureModels,measureRates,auditMaps}=require('../fixtures/charge-bar-diagnosis');

test('diagnosis: prepared main/little stadiums preserve original disc references and other selectors exclude bar IDs',()=>{
  for(const row of auditMaps()){
    assert.equal(row.allOriginalReferencesAtOriginalIndices,true);assert.deepEqual(row.collisions,[]);
    assert.equal(row.barJoints.length,2);
    const [hub,track,fill]=row.barIds;
    assert.deepEqual(row.barJoints.map(j=>[j.d0,j.d1,j.strength,j.maxLength]),[[hub,track,0,30],[hub,fill,0,30]]);
  }
});

for(const map of ['main','little'])for(const [name,run] of Object.entries(cases))
  test(`diagnosis ${map}/${name}: inspect every native event and adversarial split frame`,async t=>{
    const f=createFixture(map,{split:true});t.after(()=>f.close());await run(f);
    const result=summarize(f,name);
    assert.equal(result.allFinite,true);
    assert.equal(result.finalGeometry.valid,true,'complete host batches retain normal bar geometry');
    if(name==='first_open'){
      assert.ok(result.hostWorst.track>1000 || result.hostWorst.fill>1000);
      assert.ok(result.splitWorst.track>1000 || result.splitWorst.fill>1000);
      assert.ok(f.batches[0].events.every(e=>e.createdFrame===e.appliedFrame));
    }
    if(name==='owner_far')assert.ok(Math.max(result.targetHostWorst.track,result.targetHostWorst.fill)>1000);
    if(name==='map_change')assert.equal(f.batches.find(b=>b.label==='queued_old_map').events.length,0);
    if(name==='player_leave'||name==='team_change')assert.equal(result.finalGeometry.hidden,true);
    if(name==='player_collision')assert.ok(result.nativeEvents.some(e=>e.kind==='onCollisionDiscVsDisc'));
    if(name==='goal_position_reset'){
      assert.ok(result.nativeEvents.some(e=>e.kind==='onTeamGoal'),'a real native goal must occur');
      assert.ok(result.nativeEvents.some(e=>e.kind==='onPositionsReset'),'the engine must perform the goal reset');
    }
  });

test('diagnosis: strength zero and two zero-inverse-mass endpoints do not enforce the 30-unit limit or create non-finite values',async t=>{
  const f=createFixture();t.after(()=>f.close());f.player(7,{x:100,y:100,xspeed:0,yspeed:0});
  await f.operation('open',()=>f.bar.update(7,0.5));
  f.room.setDiscProperties(f.barIds[0],{x:-500,y:74,xspeed:0,yspeed:0});
  const before=sample(f.host);assert.ok(before.track>600);
  await f.step(5);const after=sample(f.host);
  assert.ok(Math.abs(before.track-after.track)<0.00001);assert.equal(after.finite,true);
  // Equal positions exercise the solver's distance-zero early return as well.
  for(const id of f.barIds)f.room.setDiscProperties(id,{x:100,y:100});
  await f.step();assert.equal(sample(f.host).finite,true);assert.equal(sample(f.host).hidden,true);
});

test('diagnosis: runAfterGameTick is a microtask; same-frame generations can cancel each other',async t=>{
  const f=createFixture();t.after(()=>f.close());const frame=f.host.currentFrameNo;
  let called=false;API.Utils.runAfterGameTick(()=>{called=true;});assert.equal(called,false);
  await f.settle();assert.equal(called,true);assert.equal(f.host.currentFrameNo,frame);
  await f.operation('last_request_wins',()=>{f.bar.update(7,0.3);f.bar.hide();f.bar.update(8,0.7);});
  assert.equal(f.writes.length,3);assert.equal(f.batches[0].final.valid,true);
});

test('diagnosis: stationary A/B preserves endpoint shape but loses fluid player tracking under extrapolation',async()=>{
  const rows=await measureModels();
  assert.ok(rows.every(row=>row.bar.valid));
  assert.ok(rows.filter(row=>row.model==='current').every(row=>row.followError<0.0002));
  assert.ok(rows.find(row=>row.model==='stationary' && row.ms===240).followError>30);
});

test('diagnosis: 60/30/20 Hz reduce actual API events but do not remove intermediate long spans',async()=>{
  const rows=await measureRates();
  for(const map of ['main','little']){
    const a=rows.find(r=>r.map===map && r.hz===60 && !r.mode),
      b=rows.find(r=>r.map===map && r.hz===30),c=rows.find(r=>r.map===map && r.hz===20);
    assert.equal(a.eventCount,b.eventCount*2);assert.equal(a.eventCount,c.eventCount*3);
    for(const r of [a,b,c]){assert.ok(r.maximum>1000);assert.ok(r.splitMaximum>1000);assert.equal(r.completedHostInvalid,0);}
  }
  const contact=rows.find(r=>r.mode==='real_contact_system');assert.ok(contact.eventCount>500);
});
