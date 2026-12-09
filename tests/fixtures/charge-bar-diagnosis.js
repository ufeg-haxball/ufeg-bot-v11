const API=require('node-haxball')();
const settings=require('../../config/rules/ball-curve.config');
// Stage 1 intentionally reproduces the original OFF behavior, regardless of rollout defaults.
const legacySettings={...settings,chargeBar:{...settings.chargeBar,
  preRoll:{...settings.chargeBar.preRoll,enabled:false}}};
const {createChargeBarSystem,getChargeBarLayers}=require('../../src/football/ball/charge-bar.system');
const {createBallCurveSystem}=require('../../src/football/ball/ball-curve.system');
const loaders=require('../../src/room/maps/stadium-loader');
const EXTRAPOLATIONS=[0,8,16,100,240];
const getBarIds=stadium=>getChargeBarLayers(stadium).flatMap(({startDiscId})=>[startDiscId,startDiscId+1,startDiscId+2]);
const simulationFrames=new WeakMap();
const copyDisc=d=>d?{x:d.pos.x,y:d.pos.y,xspeed:d.speed.x,yspeed:d.speed.y,
  xgravity:d.gravity.x,ygravity:d.gravity.y,damping:d.damping}:null;
function geometry(discs,width=30) {
  const [a,b,c]=discs,finite=discs.every(d=>d && Object.values(d).every(Number.isFinite));
  if(!finite)return {finite:false,valid:false,track:null,fill:null,motionEqual:false};
  const track=Math.hypot(b.x-a.x,b.y-a.y),fill=Math.hypot(c.x-a.x,c.y-a.y);
  const hidden=track<0.0002 && fill<0.0002;
  const motionEqual=discs.slice(1).every(d=>['xspeed','yspeed','xgravity','ygravity','damping'].every(k=>Math.abs(d[k]-a[k])<0.00002));
  return {finite,track,fill,hidden,motionEqual,
    valid:(hidden || Math.abs(track-width)<0.0002) && fill<=width+0.0002
      && Math.abs(b.y-a.y)<0.0002 && Math.abs(c.y-a.y)<0.0002
      && c.x>=a.x-0.0002 && c.x<=b.x+0.0002 && motionEqual};
}
function sample(native,ms=0) {
  const state=ms?native.extrapolate(ms):native.state;
  const discs=getBarIds(native.state.stadium).map(id=>copyDisc(state.gameState?.physicsState.discs[id]));
  return {frame:simulationFrames.get(native) ?? 0,apiFrame:native.currentFrameNo,ms,discs,...geometry(discs)};
}
function createFixture(map='main',{model='current',split=false,debug=false}={}) {
  const load=map==='main'?loaders.loadMatchStadium:loaders.loadLittleMatchStadium;
  function loadLegacy(loadStadium){
    let sourcePositions,sourceIds;
    const utils={...API.Utils,parseStadium(text){const s=API.Utils.parseStadium(text);
      sourceIds=getBarIds(s);sourcePositions=sourceIds.map(id=>({...s.discs[id].pos}));return s;}};
    const stadium=loadStadium(utils);
    // Fixture setup only, before native setCurrentStadium/startGame: undo the
    // production ON park so historical measurements and golden events stay meaningful.
    sourceIds.forEach((id,i)=>Object.assign(stadium.discs[id].pos,sourcePositions[i]));
    return stadium;
  }
  const options={requestAnimationFrame:()=>0,cancelAnimationFrame(){}};
  const frameEvents=[],callbacks={};let host;
  for(const kind of ['onTeamGoal','onPositionsReset','onCollisionDiscVsDisc'])callbacks[kind]=()=>frameEvents.push({kind,frame:simulationFrames.get(host) ?? 0,apiFrame:host.currentFrameNo});
  host=API.Room.sandbox(callbacks,options);const client=API.Room.sandbox({},options);
  for(const r of [host,client])r.setSimulationSpeed(0);
  simulationFrames.set(host,0);simulationFrames.set(client,0);
  host.setCurrentStadium(loadLegacy(load),0);
  for(const id of [7,8]){host.playerJoin(id,'Diagnostic '+id,'tr',null,'local','synthetic-'+id);host.setPlayerTeam(id,id===7?1:2,0);}
  host.startGame(0);client.useSnapshot(host.takeSnapshot());
  let batch=null,order=0,sequence=0;const writes=[],pending=[],batches=[];
  const room={get stadium(){return host.state.stadium;},get gameState(){return host.gameState;},
    get currentFrameNo(){return host.currentFrameNo;},get players(){return host.state.players;},
    getBall:()=>host.gameState?.physicsState.discs[0],getDisc:id=>host.gameState?.physicsState.discs[id],
    getPlayer:id=>host.state.getPlayer(id),getPlayerDisc:id=>host.state.getPlayer(id)?.disc,
    setDiscProperties(id,values){
      const properties=model==='stationary' && getBarIds(room.stadium).includes(id)?{...values,xspeed:0,yspeed:0,xgravity:0,ygravity:0,damping:1}:{...values};
      const event={sequence:++sequence,id,properties,createdFrame:host.currentFrameNo,order:++order};
      const before=copyDisc(room.getDisc(id));
      host.setDiscProperties(id,0,properties,0);
      const appliedFrame=host.currentFrameNo;
      const samples=EXTRAPOLATIONS.map(ms=>sample(host,ms));
      Object.assign(event,{before,appliedFrame,samples});writes.push(event);
      if(batch)batch.events.push(event);
      if(split)pending.push(event);else client.setDiscProperties(id,0,properties,0);
    }};
  const bar=createChargeBarSystem({getRoom:()=>room,config:legacySettings.chargeBar,
    runAfterGameTick:API.Utils.runAfterGameTick,debug:debug || null});
  const curve=createBallCurveSystem({getRoom:()=>room,config:legacySettings,runAfterGameTick:API.Utils.runAfterGameTick});
  const settle=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
  function nativeBoth(fn){for(const r of [host,client])fn(r);}
  const f={host,client,room,bar,curve,writes,batches,frameEvents,settle,
    get barIds(){return getBarIds(room.stadium);},
    loadStadium: name=>loadLegacy(name==='main'?loaders.loadMatchStadium:loaders.loadLittleMatchStadium),
    player(id,properties){nativeBoth(r=>r.setDiscProperties(id,1,properties,0));},
    ball(properties){nativeBoth(r=>r.setDiscProperties(0,0,properties,0));},
    async step(n=1){for(let i=0;i<n;i++){nativeBoth(r=>{simulationFrames.set(r,simulationFrames.get(r)+1);r.runSteps(1);});await settle();}},
    async operation(label,fn){
      batch={label,events:[],clientIntermediate:[]};order=0;batches.push(batch);
      fn();await settle();
      const queued=pending.splice(0);
      if(queued.length){
        // Deliberate adversarial schedule, using standard native disc events.
        // This is NOT a captured network delivery schedule or transport model.
        for(let i=0;i<queued.length;i++){
          if(i===queued.length-1 && i>0){simulationFrames.set(client,simulationFrames.get(client)+1);client.runSteps(1);}
          const e=queued[i];client.setDiscProperties(e.id,0,e.properties,0);
          for(const ms of EXTRAPOLATIONS)batch.clientIntermediate.push({...sample(client,ms),event:e.sequence});
        }
      }
      batch.final=sample(host);batch=null;
    },
    close(){host.destroy();client.destroy();},
  };
  return f;
}
function summarize(f,name) {
  const intermediate=f.batches.flatMap(b=>b.events.flatMap(e=>e.samples.map(s=>({...s,batch:b.label,event:e.sequence}))));
  const split=f.batches.flatMap(b=>b.clientIntermediate);
  const worst=values=>values.reduce((a,b)=>Math.max(b.track ?? 0,b.fill ?? 0)>Math.max(a?.track ?? 0,a?.fill ?? 0)?b:a,null);
  const target=f.batches.filter(b=>b.label!=='open' && b.label!=='diagonal_0');
  const targetHost=target.flatMap(b=>b.events.flatMap(e=>e.samples));
  const targetSplit=target.flatMap(b=>b.clientIntermediate);
  return {name,eventCount:f.writes.length,hostWorst:worst(intermediate),splitWorst:worst(split),
    targetHostWorst:worst(targetHost),targetSplitWorst:worst(targetSplit),nativeEvents:f.frameEvents,
    hostInvalid:intermediate.filter(s=>!s.valid).length,splitInvalid:split.filter(s=>!s.valid).length,
    allFinite:[...intermediate,...split].every(s=>s.finite),
    finalGeometry:f.batches.at(-1)?.final,
    batches:f.batches.map(b=>({label:b.label,eventCount:b.events.length,order:b.events.map(e=>e.id),
      framePairs:b.events.map(e=>[e.createdFrame,e.appliedFrame]),final:b.final}))};
}
const cases={
  async first_open(f){f.player(7,{x:500,y:250,xspeed:1.2,yspeed:-0.7});await f.operation('first_open',()=>f.bar.update(7,0.5));},
  async reopen_after_hide(f){f.player(7,{x:-500,y:-150});await f.operation('open',()=>f.bar.update(7,1));
    await f.operation('hide',()=>f.bar.hide());f.player(7,{x:700,y:350});await f.operation('reopen',()=>f.bar.update(7,0));},
  async owner_near(f){f.player(7,{x:100,y:100});f.player(8,{x:135,y:100});
    await f.operation('open',()=>f.bar.update(7,0.5));await f.operation('owner_near',()=>f.bar.update(8,0.75));},
  async owner_far(f){f.player(7,{x:-800,y:-400});f.player(8,{x:800,y:400});
    await f.operation('open',()=>f.bar.update(7,0.5));await f.operation('owner_far',()=>f.bar.update(8,1));},
  async abrupt_turn(f){f.player(7,{x:100,y:100,xspeed:3,yspeed:0});await f.operation('open',()=>f.bar.update(7,0.5));
    await f.step();f.player(7,{xspeed:-3,yspeed:0.2});await f.operation('abrupt_turn',()=>f.bar.update(7,0.7));},
  async diagonal_fast(f){for(let i=0;i<8;i++){f.player(7,{x:i*3.8,y:i*3.2,xspeed:3.8,yspeed:3.2});
    await f.operation('diagonal_'+i,()=>f.bar.update(7,0.3+i/15));await f.step();}},
  async player_collision(f){f.player(7,{x:-16,y:0,xspeed:2,yspeed:0});f.player(8,{x:16,y:0,xspeed:-2,yspeed:0});
    await f.operation('open',()=>f.bar.update(7,0.5));await f.step(3);
    await f.operation('after_native_collision',()=>f.bar.update(7,0.7));},
  async goal_position_reset(f){f.player(7,{x:450,y:250});await f.operation('open',()=>f.bar.update(7,1));
    const raw=f.host.state.stadium.goals[0],x=raw.p0?.x ?? raw.p0?.[0] ?? 1408.3;
    f.ball({x:x-5,y:0,xspeed:10,yspeed:0});
    for(let i=0;i<600 && !f.frameEvents.some(e=>e.kind==='onPositionsReset');i++)await f.step();
    await f.operation('lifecycle_reset',()=>f.bar.hide({immediate:true}));
    f.player(7,{x:-300,y:0});await f.operation('after_reset_open',()=>f.bar.update(7,0.5));},
  async pause_unpause(f){f.player(7,{x:140,y:80,xspeed:2,yspeed:1});await f.operation('open',()=>f.bar.update(7,0.5));
    for(const r of [f.host,f.client])r.setGamePaused(true,0);await f.step(3);
    await f.operation('pause_hide',()=>f.bar.hide({immediate:true}));
    for(const r of [f.host,f.client])r.setGamePaused(false,0);await f.operation('unpause_open',()=>f.bar.update(7,0.8));},
  async player_leave(f){f.player(7,{x:300,y:0});await f.operation('open',()=>f.bar.update(7,0.5));
    for(const r of [f.host,f.client])r.playerLeave(7);
    await f.operation('leave_update',()=>f.bar.update(7,0.8));},
  async team_change(f){f.player(7,{x:300,y:0});await f.operation('open',()=>f.bar.update(7,0.5));
    for(const r of [f.host,f.client])r.setPlayerTeam(7,0,0);
    await f.operation('team_change',()=>f.bar.update(7,0.8));},
  async map_change(f){f.player(7,{x:300,y:0});await f.operation('open',()=>f.bar.update(7,0.5));
    await f.operation('queued_old_map',()=>{f.bar.update(7,1);for(const r of [f.host,f.client]){
      r.stopGame(0);r.setCurrentStadium(f.loadStadium('little'),0);r.startGame(0);}});
    await f.operation('new_map',()=>f.bar.update(8,0.5));},
};
async function runScenarios(){const rows=[];for(const map of ['main','little'])for(const [name,fn] of Object.entries(cases)){
  const f=createFixture(map,{split:true});try{await fn(f);rows.push({map,...summarize(f,name)});}finally{f.close();}}
  return rows;
}
async function measureRates(){const rows=[];
  for(const map of ['main','little'])for(const hz of [60,30,20]){
    const f=createFixture(map,{split:true});const perSecond=Array(6).fill(0);let previous=0,maximum=0;
    try{for(let tick=0;tick<360;tick++){
      const owner=tick<180?7:8,x=(tick<180?-350:350)+(tick%180)*1.2,y=100+Math.sin(tick/20)*40;
      f.player(owner,{x,y,xspeed:1.2,yspeed:Math.cos(tick/20)*2});
      f.ball({x:x+20,y, xspeed:1.2,yspeed:Math.cos(tick/20)*2});
      await f.step();
      if(tick>=30 && tick%(60/hz)===0)await f.operation('tick_'+tick,()=>f.bar.update(owner,Math.min(1,(tick%180)/157)));
      const n=f.writes.length;perSecond[Math.floor(tick/60)]+=n-previous;previous=n;
    }
    for(const e of f.writes)for(const s of e.samples)maximum=Math.max(maximum,s.track ?? 0,s.fill ?? 0);
    const splitSamples=f.batches.flatMap(b=>b.clientIntermediate);
    rows.push({map,hz,seconds:6,eventCount:f.writes.length,eventsPerSecond:f.writes.length/6,perSecond,maximum,
      splitMaximum:Math.max(...splitSamples.map(s=>Math.max(s.track ?? 0,s.fill ?? 0))),
      splitInvalidSamples:splitSamples.filter(s=>!s.valid).length,
      completedHostInvalid:f.batches.filter(b=>!b.final.valid).length,
      note:'Controlled visual update rate; physics 60 Hz; contact positions supplied via native events; not a live network measurement.'});
    }finally{f.close();}
  }
  // Real contact selection + generation path at the unmodified production rate.
  const f=createFixture('little');let opens=0;
  try{for(let tick=0;tick<360;tick++){
    const id=tick<180?7:8,other=id===7?8:7,x=tick<180?-250:250,y=150;
    f.player(id,{x,y,xspeed:1.1,yspeed:0.2});f.player(other,{x:-x,y:-350,xspeed:0,yspeed:0});
    f.ball({x:x+20,y,xspeed:1.1,yspeed:0.2});await f.step();
    await f.operation('contact_tick_'+tick,()=>f.curve.handleGameTick());
    if(f.writes.length)opens++;
  }
  rows.push({map:'little',hz:60,mode:'real_contact_system',seconds:6,eventCount:f.writes.length,eventsPerSecond:f.writes.length/6,framesAfterFirstWrite:opens});
  }finally{f.close();}
  return rows;
}
async function measureModels(){const rows=[];
  for(const model of ['current','stationary']){
    const f=createFixture('little',{model});
    try{f.player(7,{x:100,y:80,xspeed:2.5,yspeed:1.4,xgravity:0.02,ygravity:-0.01,damping:0.99});
      await f.operation('model',()=>f.bar.update(7,0.5));
      for(const ms of EXTRAPOLATIONS){
        const s=sample(f.host,ms),state=ms?f.host.extrapolate(ms):f.host.state,p=state.getPlayer(7).disc;
        rows.push({model,ms,bar:s,followError:Math.hypot(s.discs[0].x-(p.pos.x-15),s.discs[0].y-(p.pos.y-26))});
      }
    }finally{f.close();}
  }
  return rows;
}
function auditMaps(){return ['main','little'].map(map=>{
  let original;
  const utils={...API.Utils,parseStadium(text){const stadium=API.Utils.parseStadium(text);original=[...stadium.discs];return stadium;}};
  const stadium=(map==='main'?loaders.loadMatchStadium:loaders.loadLittleMatchStadium)(utils);
  const IDS=getBarIds(stadium);
  const trails=require('../../src/football/players/slide-trail.system').getSlideTrailSlots(stadium);
  const lines=require('../../src/football/rules/offside-line.system').getOffsideLineSlots(stadium);
  const others={trail:trails.flatMap(slot=>slot.discIds),offside:lines?Object.values(lines).flatMap(slot=>slot.discIds):[],
    corner:[require('../../src/football/rules/corner.system').getCornerDiscId(stadium)],
    freeKick:[require('../../src/football/rules/free-kick.system').getFreeKickDiscId(stadium)],
    penaltyWaiting:[require('../../src/football/rules/penalty.system').getPenaltyDiscId(stadium)],
    penaltyCountdown:require('../../src/football/ball/penalty-countdown-bar.system').findCountdownBar(stadium) ?? []};
  return {map,sourceDiscs:original.length,preparedDiscs:stadium.discs.length,
    allOriginalReferencesAtOriginalIndices:original.every((disc,index)=>disc===stadium.discs[index]),
    barIds:IDS,barJoints:stadium.joints.filter(j=>IDS.includes(j.d0)||IDS.includes(j.d1))
      .map(j=>({d0:j.d0,d1:j.d1,strength:j.strength,minLength:j.minLength,maxLength:j.maxLength,color:j.color})),
    otherIds:others,collisions:Object.entries(others).flatMap(([system,ids])=>ids.filter(id=>IDS.includes(id)).map(id=>({system,id})))};
});}
module.exports={API,getBarIds,EXTRAPOLATIONS,settings,geometry,copyDisc,sample,createFixture,cases,summarize,runScenarios,measureModels,measureRates,auditMaps};
