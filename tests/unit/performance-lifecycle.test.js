const test=require('node:test'),assert=require('node:assert/strict');
const {createPendingCareerResults}=require('../../src/room/players/pending-career-results');
const {writeVisualDisc}=require('../../src/football/ball/visual-disc-write');
const {PlayerSessionStore}=require('../../src/room/players/player-session.store');

test('offline/settled career results never form a growing UID cache',()=>{
  const session={uid:'connected',login:true,pending:false,autoLoginPending:false};
  const c=createPendingCareerResults(()=>[session]);
  for(let i=0;i<10000;i++)c.remember({uid:'uid-'+i,statsRevision:i});
  assert.equal(c.size(),0);
});
test('a committed result still corrects a profile read that was already in flight',()=>{
  const session={pending:true,uid:null},sessions=[session];const c=createPendingCareerResults(()=>sessions);
  c.remember({uid:'u',statsRevision:10,xp:500});c.remember({uid:'u',statsRevision:9,xp:400});
  session.uid='u';session.pending=false;session.login=true;
  assert.equal(c.get(session).xp,500);assert.equal(c.get({uid:'u'}),null);
  c.prune();assert.equal(c.size(),0);
});
test('career corrections are released after failed logins, departures and finalization',()=>{
  const s={autoLoginPending:true};let sessions=[s];const c=createPendingCareerResults(()=>sessions);
  c.remember({uid:'u',statsRevision:1});assert.equal(c.size(),1);
  sessions=[];c.prune();assert.equal(c.size(),0);
  sessions=[s];c.remember({uid:'v',statsRevision:2});s.autoLoginPending=false;c.prune();assert.equal(c.size(),0);
  c.clear();assert.equal(c.size(),0);
});
test('only identical decorative writes are skipped; native motion/reset invalidates the comparison',()=>{
  let writes=0;const disc={radius:0,invMass:0,cMask:0,cGroup:0,damping:1,
    pos:{x:10,y:20},speed:{x:0,y:0},gravity:{x:0,y:0}};
  const room={getDisc:()=>disc,setDiscProperties(){writes++;}};
  assert.equal(writeVisualDisc(room,5,{x:10,y:20,xspeed:0,damping:1}),false);assert.equal(writes,0);
  disc.pos.x=11;assert.equal(writeVisualDisc(room,5,{x:10}),true);
  disc.pos.x=10;disc.speed.x=1;assert.equal(writeVisualDisc(room,5,{xspeed:0}),true);
  disc.radius=7.8;assert.equal(writeVisualDisc(room,0,{x:10}),true);
  assert.equal(writes,3);
});

test('decorative tolerance respects transport precision and exact cleanup can opt out',()=>{
  const API=require('node-haxball')();
  const sandbox=API.Room.sandbox({}, {requestAnimationFrame:()=>0,cancelAnimationFrame(){}});
  sandbox.setSimulationSpeed(0);sandbox.startGame(0);
  try {
    sandbox.setDiscProperties(0,0,{radius:0,invMass:0,cMask:0,cGroup:0,x:12.3456789123,damping:.96},0);
    let writes=0;const room={getDisc:()=>sandbox.gameState.physicsState.discs[0],
      setDiscProperties(id,props){writes++;sandbox.setDiscProperties(id,0,props,0);}};
    assert.equal(writeVisualDisc(room,0,{x:12.3456789123,damping:.96}),false);
    assert.equal(writeVisualDisc(room,0,{x:12.34569,damping:.96}),false);
    assert.equal(writeVisualDisc(room,0,{x:12.34569,damping:.96}),false);
    assert.equal(writeVisualDisc(room,0,{x:12.34569,damping:.96},{exact:true}),true);
    room.setDiscProperties(0,{yspeed:0});
    assert.equal(writeVisualDisc(room,0,{yspeed:-0},{exact:true}),true,'exact cleanup preserves native signed zero');
    assert.ok(Object.is(room.getDisc(0).speed.y,-0));
    assert.equal(writeVisualDisc(room,0,{yspeed:-0}),false);
    assert.equal(writes,3);
  } finally {sandbox.destroy();}
});

test('visual tolerances compare live state and never suppress physical or exact cleanup updates',()=>{
  const disc={radius:0,invMass:0,cMask:0,cGroup:0,damping:1,
    pos:{x:100,y:20},speed:{x:1,y:2},gravity:{x:0,y:0}};
  const writes=[];
  const room={getDisc:()=>disc,setDiscProperties(id,properties){writes.push({id,properties});}};
  assert.equal(writeVisualDisc(room,5,{x:100.04,y:19.96,xspeed:1.004,yspeed:1.996}),false);
  assert.equal(writeVisualDisc(room,5,{x:100.06}),true);
  assert.equal(writeVisualDisc(room,5,{xspeed:1.006}),true);
  assert.equal(writeVisualDisc(room,5,{damping:0.99999}),true);
  assert.equal(writeVisualDisc(room,5,{xgravity:0.00001}),true);
  assert.equal(writeVisualDisc(room,5,{x:100.001},{exact:true}),true);
  disc.pos.x=101;
  assert.equal(writeVisualDisc(room,5,{x:100.04}),true,'live native movement must invalidate any prior skip');
  for(const field of ['radius','invMass','cMask','cGroup']){
    const previous=disc[field]; disc[field]=1;
    assert.equal(writeVisualDisc(room,0,{x:101.001}),true,`physical ${field} is never approximated`);
    disc[field]=previous;
  }
  assert.equal(writes.length,10);
});

test('departing sessions and store finalization cancel the join-ready timeout',()=>{
  const sessions=new PlayerSessionStore();
  for(let id=1;id<=100;id++){
    const s=sessions.create({id},{displayName:'Test',nameKey:'test'},30000);
    s.joinReadyTimer=setTimeout(()=>assert.fail('a departed session timer ran'),60000);
    const handle=s.joinReadyTimer;
    if(id%2===0)sessions.delete(id);else sessions.clear();
    assert.equal(handle._destroyed,true);
  }
  assert.equal(sessions.sessions.size,0);
});

test('career correction survives admission awaits after the auto-login UI flag clears',async()=>{
  const {createPlayerAccessSystem}=require('../../src/room/players/player-access.system');
  const sessions=new PlayerSessionStore(),cache=createPendingCareerResults(()=>sessions.sessions.values());
  const player={id:1,name:'Visitor',auth:'test-auth',conn:'test-conn',team:0};
  const room={players:[player],getPlayer:id=>id===1?player:null,sendAnnouncement(){}};
  let release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const access=createPlayerAccessSystem({getRoom:()=>room,OperationType:{SendChat:2},sessions,
    accountRepository:{tryAutoLogin:async()=>({status:'authenticated',account:{uid:'u',displayName:'Visitor',xp:0,statsRevision:0}})},
    beforeAuthenticate:async()=>{entered();await gate;return true;},
    onAuthenticated(_p,s){const result=cache.get(s);if(result){s.xp=result.xp;s.statsRevision=result.statsRevision;}}});
  try {
    access.handlePlayerJoin(player);await waiting;
    const s=sessions.get(1);assert.equal(s.autoLoginPending,false);assert.equal(s.pending,false);
    cache.remember({uid:'u',xp:999,statsRevision:2});cache.prune();
    assert.equal(cache.size(),1);
    release();for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r));
    assert.equal(s.xp,999);assert.equal(s.statsRevision,2);assert.equal(s.accountReadDepth,0);
    cache.prune();assert.equal(cache.size(),0);
  } finally {release();access.finalize();}
});
