const {API,getBarIds,EXTRAPOLATIONS,copyDisc,geometry}=require('./charge-bar-diagnosis');
const defaults=require('../../config/rules/ball-curve.config');
const loaders=require('../../src/room/maps/stadium-loader');
const {createChargeBarSystem,configureChargeBarStadium}=require('../../src/football/ball/charge-bar.system');
const {createBallCurveSystem}=require('../../src/football/ball/ball-curve.system');

function configuration(enabled,extra={}) {
  return {...defaults,chargeBar:{...defaults.chargeBar,
    preRoll:{...defaults.chargeBar.preRoll,enabled,...extra}}};
}
function createFixture(map='main',{enabled=false,split=false,debug=null,extra={},scheduler=API.Utils.runAfterGameTick}={}) {
  const config=configuration(enabled,extra),options={requestAnimationFrame:()=>0,cancelAnimationFrame(){}};
  const nativeEvents=[],batches=[],writes=[],pending=[];let host,frame=0,batch=null;
  const callbacks=Object.fromEntries(['onTeamGoal','onPositionsReset','onCollisionDiscVsDisc']
    .map(kind=>[kind,()=>nativeEvents.push({kind,frame})]));
  host=API.Room.sandbox(callbacks,options);const client=API.Room.sandbox({},options);
  for(const r of [host,client])r.setSimulationSpeed(0);
  let original,sourcePositions,sourceIds;
  const utils={...API.Utils,parseStadium(text){const s=API.Utils.parseStadium(text);original=[...s.discs];
    sourceIds=getBarIds(s);sourcePositions=sourceIds.map(id=>({...s.discs[id].pos}));return s;}};
  const load=name=>{
    const stadium=(name==='main'?loaders.loadMatchStadium:loaders.loadLittleMatchStadium)(utils);
    // Apply this fixture's explicit flag/park after the production loader defaults.
    // This is stadium initialization, never a live physics-state mutation.
    sourceIds.forEach((id,i)=>Object.assign(stadium.discs[id].pos,sourcePositions[i]));
    return configureChargeBarStadium(stadium,config.chargeBar);
  };
  host.setCurrentStadium(load(map),0);
  const indicesPreserved=original.every((d,i)=>d===host.state.stadium.discs[i]);
  for(const id of [7,8]){host.playerJoin(id,'Test '+id,'tr',null,'local','test-'+id);host.setPlayerTeam(id,id===7?1:2,0);}
  host.startGame(0);client.useSnapshot(host.takeSnapshot());
  const sample=(r,ms=0)=>{const state=ms?r.extrapolate(ms):r.state;
    const discs=getBarIds(r.state.stadium).map(id=>copyDisc(state.gameState?.physicsState.discs[id]));return {frame,ms,discs,...geometry(discs)};};
  const room={get stadium(){return host.state.stadium;},get gameState(){return host.gameState;},
    // Explicit physical-step clock: sandbox.runSteps does not increment API currentFrameNo.
    get currentFrameNo(){return frame;},get players(){return host.state.players;},
    getBall:()=>host.gameState?.physicsState.discs[0],getDisc:id=>host.gameState?.physicsState.discs[id],
    getPlayer:id=>host.state.getPlayer(id),getPlayerDisc:id=>host.state.getPlayer(id)?.disc,
    setDiscProperties(id,properties){host.setDiscProperties(id,0,properties,0);
      const event={id,properties:{...properties},label:batch?.label,frame,samples:EXTRAPOLATIONS.map(ms=>sample(host,ms))};
      writes.push(event);batch?.events.push(event);
      if(split)pending.push(event);else client.setDiscProperties(id,0,properties,0);
    }};
  const bar=createChargeBarSystem({getRoom:()=>room,config:config.chargeBar,runAfterGameTick:scheduler,debug});
  const curve=createBallCurveSystem({getRoom:()=>room,config,runAfterGameTick:scheduler});
  const both=fn=>{for(const r of [host,client])fn(r);};
  const settle=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
  const f={host,client,room,bar,curve,config,writes,batches,nativeEvents,indicesPreserved,sample,settle,
    get barIds(){return getBarIds(room.stadium);},
    get frame(){return frame;},
    player(id,props){both(r=>r.setDiscProperties(id,1,props,0));},
    ball(props){both(r=>r.setDiscProperties(0,0,props,0));},
    async step(n=1){for(let i=0;i<n;i++){frame++;both(r=>r.runSteps(1));await settle();}},
    async operation(label,fn){batch={label,events:[],clientSamples:[]};batches.push(batch);fn();await settle();
      const queued=pending.splice(0);
      for(let i=0;i<queued.length;i++){
        // Deliberately injected split, NOT a real transport/render capture.
        if(i===queued.length-1 && i>0)client.runSteps(1);
        const e=queued[i];client.setDiscProperties(e.id,0,e.properties,0);
        for(const ms of EXTRAPOLATIONS)batch.clientSamples.push(sample(client,ms));
      }
      batch.final=sample(host);batch=null;
    },
    async contactWarmup(id,ticks=29,label='open'){
      const players=[7,8].map(id=>({id,disc:copyDisc(room.getPlayer(id)?.disc)})).filter(p=>p.disc);
      const ball=copyDisc(room.getBall());
      for(let i=0;i<ticks;i++){
        await f.step();
        // Hold the same prescribed scenario inputs in BOTH flag variants.
        for(const p of players)f.player(p.id,p.disc);f.ball(ball);
        await f.operation('prepare_'+label+'_'+i,()=>bar.prepare?.(id,ticks-i));
      }
    },
    async open(id,progress,label='open'){await f.contactWarmup(id,29,label);await f.operation(label,()=>bar.update(id,progress));},
    changeMap(name){both(r=>{r.stopGame(0);r.setCurrentStadium(load(name),0);r.startGame(0);});
      // The production room resets the bar on stadium/game lifecycle callbacks.
      bar.hide({immediate:true});curve.resetAll();},
    close(){host.destroy();client.destroy();},
  };
  return f;
}

const scenarios={
  async first_open(f){f.player(7,{x:500,y:250,xspeed:1.2,yspeed:-.7});await f.open(7,.5,'first_open');},
  async reopen_after_hide(f){f.player(7,{x:-500,y:-150});await f.open(7,1);
    await f.operation('hide',()=>f.bar.hide());f.player(7,{x:700,y:350});await f.open(7,0,'reopen');},
  async owner_near(f){f.player(7,{x:100,y:100});f.player(8,{x:135,y:100});await f.open(7,.5);
    await f.operation('owner_near',()=>f.bar.update(8,.75));},
  async owner_far(f){f.player(7,{x:-800,y:-400});f.player(8,{x:800,y:400});await f.open(7,.5);
    await f.operation('owner_far',()=>f.bar.update(8,1));},
  async abrupt_turn(f){f.player(7,{x:100,y:100,xspeed:3,yspeed:0});await f.open(7,.5);await f.step();
    f.player(7,{xspeed:-3,yspeed:.2});await f.operation('abrupt_turn',()=>f.bar.update(7,.7));},
  async diagonal_fast(f){f.player(7,{x:0,y:0,xspeed:3.8,yspeed:3.2});await f.contactWarmup(7,29,'diagonal_0');
    for(let i=0;i<8;i++){f.player(7,{x:i*3.8,y:i*3.2,xspeed:3.8,yspeed:3.2});
      await f.operation('diagonal_'+i,()=>f.bar.update(7,.3+i/15));await f.step();}},
  async player_collision(f){f.player(7,{x:-16,y:0,xspeed:2,yspeed:0});f.player(8,{x:16,y:0,xspeed:-2,yspeed:0});
    await f.open(7,.5);await f.step(3);await f.operation('collision',()=>f.bar.update(7,.7));},
  async goal_position_reset(f){f.player(7,{x:450,y:250});await f.open(7,1);
    const x=f.host.state.stadium.goals[0].p0.x;f.ball({x:x-5,y:0,xspeed:10,yspeed:0});
    for(let i=0;i<600&&!f.nativeEvents.some(e=>e.kind==='onPositionsReset');i++)await f.step();
    const resetDiscs=f.barIds.map(id=>copyDisc(f.room.getDisc(id)));f.resetDiscs=resetDiscs;
    await f.operation('lifecycle_reset',()=>f.bar.hide({immediate:true}));
    f.player(7,{x:-300,y:0});await f.open(7,.5,'after_reset_open');},
  async pause_unpause(f){f.player(7,{x:140,y:80,xspeed:2,yspeed:1});await f.open(7,.5);
    for(const r of [f.host,f.client])r.setGamePaused(true,0);await f.step(3);
    await f.operation('pause_hide',()=>f.bar.hide({immediate:true}));
    for(const r of [f.host,f.client])r.setGamePaused(false,0);await f.open(7,.8,'unpause_open');},
  async player_leave(f){f.player(7,{x:300,y:0});await f.open(7,.5);for(const r of [f.host,f.client])r.playerLeave(7);
    await f.operation('leave',()=>f.bar.update(7,.8));},
  async team_change(f){f.player(7,{x:300,y:0});await f.open(7,.5);for(const r of [f.host,f.client])r.setPlayerTeam(7,0,0);
    await f.operation('team',()=>f.bar.update(7,.8));},
  async map_change(f){f.player(7,{x:300,y:0});await f.open(7,.5);
    await f.operation('queued_old_map',()=>{f.bar.update(7,1);f.changeMap('little');});
    await f.open(8,.5,'new_map');},
};
function summarize(f,name){
  const measure=values=>Math.max(0,...values.map(s=>Math.max(s.track??0,s.fill??0)));
  const host=f.writes.flatMap(e=>e.samples),client=f.batches.flatMap(b=>b.clientSamples);
  const target=f.batches.filter(b=>b.label!=='open'&&b.label!=='diagonal_0'
    && !b.label.startsWith('prepare_open_') && !b.label.startsWith('prepare_diagonal_0_'));
  return {name,hostMaximum:measure(host),splitMaximum:measure(client),
    targetHostMaximum:measure(target.flatMap(b=>b.events.flatMap(e=>e.samples))),
    targetSplitMaximum:measure(target.flatMap(b=>b.clientSamples)),
    finite:[...host,...client].every(s=>s.finite),completedInvalid:f.batches.filter(b=>!b.final.valid).length,
    prepareEvents:f.writes.filter(e=>e.label?.startsWith('prepare_')).length,
    normalEvents:f.writes.filter(e=>!e.label?.startsWith('prepare_')).length,
    resetDiscs:f.resetDiscs,nativeEvents:f.nativeEvents,
    extrapolations:EXTRAPOLATIONS.map(ms=>({ms,host:measure(host.filter(s=>s.ms===ms)),client:measure(client.filter(s=>s.ms===ms))}))};
}
async function measureScenarios(){const rows=[];
  for(const map of ['main','little'])for(const enabled of [false,true])for(const [name,run] of Object.entries(scenarios)){
    const f=createFixture(map,{enabled,split:true});try{await run(f);rows.push({map,enabled,...summarize(f,name)});}finally{f.close();}
  }return rows;
}
module.exports={configuration,createFixture,scenarios,summarize,measureScenarios};
