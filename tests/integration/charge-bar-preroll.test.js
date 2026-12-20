const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
const legacy=require('../fixtures/charge-bar-diagnosis');
const golden=require('../fixtures/charge-bar-preroll/golden-stage1.json');
const {configuration,createFixture,scenarios,summarize}=require('../fixtures/charge-bar-preroll');
const {configureChargeBarStadium,getChargeBarLayers}=require('../../src/football/ball/charge-bar.system');
const loaders=require('../../src/room/maps/stadium-loader');
const {createChargeBarDebug}=require('../../src/football/ball/charge-bar-debug');
const {measureContact,measureOwnership}=require('../fixtures/charge-bar-preroll-metrics');
const transcript=f=>f.writes.map(({id,properties})=>({id,properties}));
const hidden=f=>{for(const room of [f.host,f.client]){
  const s=f.sample(room);assert.equal(s.hidden,true);assert.equal(s.finite,true);assert.equal(s.motionEqual,true);
}};

for(const row of golden.scenarios)test(`preroll golden OFF ${row.map}/${row.name}`,async t=>{
  const f=legacy.createFixture(row.map,{split:true});t.after(()=>f.close());await legacy.cases[row.name](f);
  // Golden events predate map compaction; remap endpoint identities only.
  const initialIds=legacy.getBarIds((row.map==='main'?loaders.loadMatchStadium:loaders.loadLittleMatchStadium)(legacy.API.Utils));
  const expected=row.events.map(event=>({...event,id:initialIds[event.id-34]}));
  if(row.name==='player_collision'){
    // The V11 map has different native collision physics. Compare bar tracking
    // against the actual native player while preserving the historical write
    // order, width, fill and every other event property.
    const player=f.room.getPlayer(7).disc;
    const start=expected.at(-1).properties.x;
    for(const event of expected.slice(-3))event.properties={...event.properties,
      x:player.pos.x-15+(event.properties.x-start), y:player.pos.y-26,
      xspeed:player.speed.x, yspeed:player.speed.y};
  }
  if(row.name==='map_change'){
    // The historical scenario always replaces its stadium with the little map.
    const nextIds=legacy.getBarIds(loaders.loadLittleMatchStadium(legacy.API.Utils));
    for(const event of expected.slice(-3))event.id=nextIds[initialIds.indexOf(event.id)];
  }
  assert.deepEqual(transcript(f),expected);
});
test('preroll OFF real contact selector matches pre-change native event transcript',async t=>{
  const f=legacy.createFixture('little');t.after(()=>f.close());
  for(let tick=0;tick<360;tick++){
    const id=tick<180?7:8,other=id===7?8:7,x=tick<180?-250:250,y=150;
    f.player(id,{x,y,xspeed:1.1,yspeed:.2});f.player(other,{x:-x,y:-350,xspeed:0,yspeed:0});
    f.ball({x:x+20,y,xspeed:1.1,yspeed:.2});await f.step();await f.operation('contact_'+tick,()=>f.curve.handleGameTick());
  }assert.deepEqual(transcript(f),golden.contactEvents.map(event=>({...event,id:f.barIds[event.id-34]})));
});

for(const map of ['main','little'])for(const enabled of [false,true])for(const [name,run] of Object.entries(scenarios))
  test(`preroll measurements ${map}/${enabled?'ON':'OFF'}/${name}`,async t=>{
    const f=createFixture(map,{enabled,split:true});t.after(()=>f.close());await run(f);const r=summarize(f,name);
    assert.equal(r.finite,true);assert.equal(r.completedInvalid,0);
    if(!enabled)assert.equal(r.prepareEvents,0);
    if(enabled) for(const event of f.writes) for(const sample of event.samples) {
      assert.ok(Math.max(sample.track,sample.fill)<=30.0002,
        `${event.label} disc ${event.id} at ${sample.ms}ms: ${sample.track}/${sample.fill}`);
    }
    if(enabled) for(const batch of f.batches) for(const sample of batch.clientSamples) {
      assert.ok(Math.max(sample.track,sample.fill)<=30.0002,
        `split client ${batch.label} at ${sample.ms}ms: ${sample.track}/${sample.fill}`);
    }
    if(name==='goal_position_reset'){
      assert.ok(r.nativeEvents.some(e=>e.kind==='onTeamGoal'));assert.ok(r.nativeEvents.some(e=>e.kind==='onPositionsReset'));
      for(const d of r.resetDiscs)assert.deepEqual([d.x,d.y],[0,enabled?0:-2000]);
    }
    if(name==='player_collision')assert.ok(r.nativeEvents.some(e=>e.kind==='onCollisionDiscVsDisc'));
    if(name==='map_change')assert.equal(f.batches.find(b=>b.label==='queued_old_map').events.length,0);
  });

for(const map of ['main','little'])test(`preroll ${map} load/start/map reset preserve park, signatures and indices`,async t=>{
  const f=createFixture(map,{enabled:true,extra:{parkPosition:{x:17,y:-19}}});t.after(()=>f.close());
  assert.equal(f.indicesPreserved,true);assert.equal(getChargeBarLayers(f.room.stadium,f.config.chargeBar).length,1);
  const check=()=>{for(const id of f.barIds)assert.deepEqual({...f.room.getDisc(id).pos},{x:17,y:-19});};
  check();f.player(7,{x:500,y:250});await f.operation('prepare',()=>f.bar.prepare(7));hidden(f);
  for(const room of [f.host,f.client]){room.stopGame(0);room.startGame(0);}check();
  f.changeMap(map==='main'?'little':'main');await f.settle();check();hidden(f);
});
test('preroll approved default frozen ON; non-bar stadiums and visual writer unchanged',()=>{
  const config=require('../../config/rules/ball-curve.config');assert.equal(config.chargeBar.preRoll.enabled,true);
  assert.equal(config.chargeBar.preRoll.maxHop,40);
  assert.deepEqual(config.chargeBar.preRoll.parkPosition,{x:0,y:0});
  assert.equal(Object.isFrozen(config.chargeBar.preRoll),true);assert.equal(Object.isFrozen(config.chargeBar.preRoll.parkPosition),true);
  for(const load of [loaders.loadFormationStadium,loaders.loadPenaltyStadium,loaders.loadWarmupStadium]){
    const s=load(legacy.API.Utils),before=JSON.stringify(s);assert.deepEqual(getChargeBarLayers(s),[]);
    configureChargeBarStadium(s,configuration(true).chargeBar);assert.equal(JSON.stringify(s),before);
  }
  // Map contents intentionally change with V11 geometry; their structure and
  // native physics are checked by the map and gameplay regression suites.
  for(const [file,hash] of Object.entries(golden.sha256))if(file.endsWith('visual-disc-write.js'))
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash,file);
});

test('preroll leaves visible tracking, fill and physics identical to OFF at the same step',async t=>{
  const off=createFixture('little'),on=createFixture('little',{enabled:true});t.after(()=>{off.close();on.close();});
  for(const f of [off,on]){f.player(7,{x:500,y:250,xspeed:1.2,yspeed:-.7});await f.open(7,0);}
  for(let tick=0;tick<90;tick++){
    for(const f of [off,on]){
      f.player(7,{x:500+tick*1.2,y:250-tick*.7,xspeed:tick<45?1.2:-1.2,yspeed:-.7,
        xgravity:tick%2?.01:0,ygravity:0,damping:tick<45?.99:.96});await f.step();
      const count=f.writes.length;await f.operation('visible',()=>{f.bar.prepare?.(7);f.bar.update(7,tick/89);});
      // A damping change may need a protective intermediate tip write.
      assert.ok(f.writes.length-count <= (f===on ? 4 : 3));
    }
    const expected=off.sample(off.host).discs;
    for(const [i,disc] of on.sample(on.host).discs.entries()) {
      for(const key of Object.keys(disc)) assert.ok(Math.abs(disc[key]-expected[i][key])<0.0002, key);
    }
    assert.deepEqual(legacy.copyDisc(on.room.getPlayer(7).disc),legacy.copyDisc(off.room.getPlayer(7).disc));
    assert.deepEqual(legacy.copyDisc(on.room.getBall()),legacy.copyDisc(off.room.getBall()));
  }
});

test('preroll never cancels pending hide/update; duplicate prepares coalesce and cannot exceed one hop/frame',async t=>{
  const queue=[],f=createFixture('main',{enabled:true,scheduler:fn=>queue.push(fn)});t.after(()=>f.close());
  const flush=()=>{while(queue.length)queue.shift()();};f.player(7,{x:600,y:200});
  await f.operation('open',()=>{f.bar.update(7,.5);flush();});
  await f.operation('hide_race',()=>{f.bar.hide();f.bar.prepare(8);assert.equal(queue.length,1);flush();});hidden(f);
  await f.operation('prepare_cancel',()=>{f.bar.prepare(8);f.bar.hide();flush();});
  assert.equal(f.batches.at(-1).events.length,0);hidden(f);
  await f.operation('update_race',()=>{f.bar.update(7,.6);f.bar.prepare(8);flush();});
  assert.equal(f.batches.at(-1).events.length,3);assert.equal(f.sample(f.host).track,30);
  await f.operation('hide',()=>{f.bar.hide();flush();});await f.step();
  const before={...f.room.getDisc(f.barIds[0]).pos};
  await f.operation('duplicate',()=>{f.bar.prepare(8);f.bar.prepare(8);f.bar.prepare(8);flush();});
  const after=f.room.getDisc(f.barIds[0]).pos;assert.ok(Math.hypot(after.x-before.x,after.y-before.y)<=40.0002);
  assert.equal(f.batches.at(-1).events.length,3);hidden(f);
  await f.operation('same_frame',()=>{f.bar.prepare(8);flush();});assert.equal(f.batches.at(-1).events.length,0);
});

for(const interruption of ['leave','team','pause','goal','reset','map'])test(`preroll interrupted by ${interruption} remains collapsed and rejects obsolete callbacks`,async t=>{
  const queue=[],f=createFixture('main',{enabled:true,scheduler:fn=>queue.push(fn)});t.after(()=>f.close());
  const flush=()=>{while(queue.length)queue.shift()();};f.player(7,{x:900,y:250});
  await f.operation('first_hop',()=>{f.bar.prepare(7);flush();});hidden(f);await f.step();
  await f.operation('interrupt',()=>{
    f.bar.prepare(7);
    if(interruption==='leave')for(const r of [f.host,f.client])r.playerLeave(7);
    if(interruption==='team')for(const r of [f.host,f.client])r.setPlayerTeam(7,0,0);
    if(interruption==='pause')for(const r of [f.host,f.client])r.setGamePaused(true,0);
    if(interruption==='goal'){
      const x=f.host.state.stadium.goals[0].p0.x;f.ball({x:x-1,y:0,xspeed:10,yspeed:0});
      for(let i=0;i<600&&!f.nativeEvents.some(e=>e.kind==='onTeamGoal');i++){f.host.runSteps(1);f.client.runSteps(1);}
      assert.ok(f.nativeEvents.some(e=>e.kind==='onTeamGoal'));
    }
    if(interruption==='reset')for(const r of [f.host,f.client]){r.stopGame(0);r.startGame(0);}
    if(interruption==='map')f.changeMap('little');flush();
  });assert.equal(f.batches.at(-1).events.length,0);hidden(f);
  if(interruption==='pause'){
    for(const r of [f.host,f.client])r.setGamePaused(false,0);await f.step(121);
    await f.operation('resume',()=>{f.bar.prepare(7);flush();});hidden(f);
  }
});

test('preroll reads live position in callback and preserves player/ball physics; debug marks prepare',async t=>{
  let f;const queue=[],logs=[];
  const debug=createChargeBarDebug({getRoom:()=>f.room,logger:{warn:s=>logs.push(JSON.parse(s.slice('[CHARGE_BAR_DEBUG] '.length)))},
    options:{minReportIntervalMs:0,maxReports:10,traceIntermediate:true}});
  f=createFixture('main',{enabled:true,scheduler:fn=>queue.push(fn),debug});t.after(()=>f.close());
  f.player(7,{x:900,y:0});f.bar.prepare(7);f.player(7,{x:15,y:926,xspeed:2,ygravity:.01,damping:.99});
  const p=legacy.copyDisc(f.room.getPlayer(7).disc),b=legacy.copyDisc(f.room.getBall());
  await f.operation('flush',()=>{while(queue.length)queue.shift()();});
  assert.deepEqual({...f.room.getDisc(f.barIds[0]).pos},{x:0,y:Math.fround(29.99)});hidden(f);
  assert.deepEqual(legacy.copyDisc(f.room.getPlayer(7).disc),p);assert.deepEqual(legacy.copyDisc(f.room.getBall()),b);
  assert.equal(logs[0].kind,'prepare');assert.equal(logs[0].lastTransition,null);
});

test('preroll real contact timing still opens exactly at 30 ticks; dribbling adds zero events',async()=>{
  const off=await measureContact(false,'dribble'),on=await measureContact(true,'dribble');
  assert.equal(on.extraEvents,0);assert.ok(on.totalEvents<off.totalEvents);assert.equal(on.firstVisibleTick,30);
  assert.equal(on.allCompletedValid,true);
});
test('preroll real full charge and opening step are identical with the flag ON/OFF',async t=>{
  const off=createFixture('little'),on=createFixture('little',{enabled:true});t.after(()=>{off.close();on.close();});
  const defaults=require('../../config/rules/ball-curve.config');
  const full=Math.round(defaults.contact.maxSeconds*defaults.ticksPerSecond);
  for(let tick=1;tick<=full+2;tick++){
    for(const f of [off,on]){
      const place=()=>{f.player(7,{x:30,y:0,xspeed:0,yspeed:0});f.player(8,{x:-400,y:-300,xspeed:0,yspeed:0});
        f.ball({x:50,y:0,xspeed:0,yspeed:0});};
      place();await f.step();place();await f.operation('charge_'+tick,()=>f.curve.handleGameTick());
      assert.equal(f.sample(f.host).hidden,tick<30);
      assert.equal(f.curve.getState().players.get(7).contactTicks,Math.min(tick,full));
    }
    if(tick>=30)assert.deepEqual(on.sample(on.host).discs,off.sample(off.host).discs);
    if(tick===full)assert.equal(on.sample(on.host).fill,30);
  }
});
test('preroll real selection chooses longest subthreshold contact, then nearest on a tie',async t=>{
  for(const tie of [false,true]){
    const f=createFixture('main',{enabled:true,extra:{parkPosition:{x:0,y:500}}});t.after(()=>f.close());
    const count=5;
    for(let i=0;i<count;i++){
      f.player(7,{x:895,y:0});f.player(8,{x:tie||i===count-1?940:400,y:0});f.ball({x:920,y:0});
      await f.step();f.player(7,{x:895,y:0});f.player(8,{x:tie||i===count-1?940:400,y:0});f.ball({x:920,y:0});
      const before={...f.room.getDisc(f.barIds[0]).pos};await f.operation('selection',()=>f.curve.handleGameTick());
      const target={x:(tie?940:895)-15,y:-26},delta={x:target.x-before.x,y:target.y-before.y};
      const length=Math.hypot(delta.x,delta.y),actual=f.room.getDisc(f.barIds[0]).pos;
      if(i<4) assert.deepEqual({...actual},before);
      else {
        const step=Math.hypot(actual.x-before.x,actual.y-before.y);
        assert.ok(step>0 && step<length);
        assert.ok(Math.abs(actual.x-(before.x+delta.x/length*step))<.0002);
      }
    }
  }
});
test('preroll contact event costs are bounded and realistic ownership remains local',async()=>{
  const row=await measureContact(true,'worst');assert.ok(row.extraEvents>0 && row.extraEvents<87);assert.equal(row.firstVisibleTick,30);
  const grace=await measureContact(true,'grace_worst');assert.ok(grace.extraEvents<609);
  const rows=await measureOwnership();assert.equal(rows.length,6);
  assert.ok(rows.every(r=>r.transferDistance<70&&r.oldContact===0&&r.newContact>=30));
});
