const test=require('node:test');
const assert=require('node:assert/strict');
const {createReplaySlideRoom}=require('../fixtures/replay-slide-room');
const config=require('../../config/rules/slide.config');
const {launchVelocity}=require('../../src/football/players/replay-slide-motion');
const hold=Math.round(config.holdSeconds*60);

async function start(f,velocity={x:2.2,y:0},input=24){
  await f.ready();f.input(input);await f.steps(hold-1);
  assert.equal(f.slide.isPlayerLocked(7),false);
  f.room.setPlayerDiscProperties(7,{x:0,y:0,xspeed:velocity.x,yspeed:velocity.y});
  f.writes.length=0;await f.steps(1);
  assert.equal(f.state().phase,'sliding');
}

for(const map of ['match','little_match'])test(`${map}: replay slide commits one bounded launch after the configured hold, then native coasting`,async t=>{
  const f=createReplaySlideRoom({map});t.after(()=>f.close());
  await start(f);
  assert.equal(f.writes.length,1);
  const expected=launchVelocity({x:2.2,y:0},config,24);
  assert.ok(Math.abs(f.player().disc.speed.x-expected.xspeed)<1e-6);
  assert.equal(f.player().input,24,'directions and kick remain available during coasting');
  const count=f.writes.length,pre=f.player().disc.speed.x;
  await f.steps(1);
  assert.ok(Math.abs(f.player().disc.speed.x-.96*(pre+.09))<1e-6);
  assert.equal(f.writes.length,count,'coasting adds no repeated launch or player physics writes');
  f.input(17);await f.steps(8);
  assert.ok(f.player().disc.speed.x>0&&f.player().disc.speed.y<0,'native steering retains forward momentum');
  assert.equal(f.writes.length,count);
});

test('slow diagonal launch adds the measured two units on each requested axis',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());
  await start(f,{x:.5872108617241594,y:-.6933980031103679},26);
  assert.ok(Math.abs(f.player().disc.speed.x-2.5872108936309814)<1e-6);
  assert.ok(Math.abs(f.player().disc.speed.y-1.3066020011901855)<1e-6);
});

test('replay recovery keeps kick, filters native directions and finishes after the configured recovery',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());await start(f);
  await f.steps(Math.round(config.slideSeconds*60)+1);
  assert.equal(f.state().phase,'recovering');
  assert.equal(f.input(18),16);
  const count=f.writes.length;await f.steps(1);
  assert.equal(f.writes.length,count+1,'one controlled velocity update per recovery tick');
  await f.steps(160);
  assert.equal(f.slide.isPlayerLocked(7),false);
  assert.equal(f.player().input,18,'held kick and direction return on standing up');
  assert.ok(f.writes.every(w=>!('x'in w)&&!('y'in w)&&!('damping'in w)&&!('xgravity'in w)&&!('ygravity'in w)));
  assert.deepEqual({...f.player().disc.gravity},{x:0,y:0});
});

test('releasing all directions starts the replay recovery early without ending on kick release alone',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());await start(f);
  f.input(8);await f.steps(5);assert.equal(f.state().phase,'sliding');
  f.input(0);await f.steps(4);assert.equal(f.state().phase,'recovering');
});

test('pause freezes replay coasting/recovery and stop clears the lock',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());await start(f);
  f.native.setGamePaused(true,0);const remaining=f.state().remainingTicks,count=f.writes.length;
  await f.steps(200);assert.equal(f.state().remainingTicks,remaining);assert.equal(f.writes.length,count);
  f.native.setGamePaused(false,0);
  // Native resume has its own 120-frame countdown before active ticks resume.
  await f.steps(120+180+Math.round(config.slideSeconds*60));
  assert.equal(f.slide.isPlayerLocked(7),false);
  f.native.stopGame(0);assert.equal(f.slide.getState().players.size,0);
});

test('a native ball kick on the threshold consumes the hold without launching',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());await f.ready();
  f.input(24);await f.steps(hold-1);
  const p=f.player().disc.pos;
  f.room.setDiscProperties(0,{x:p.x+22,y:p.y,xspeed:0,yspeed:0});
  f.writes.length=0;await f.steps(1);
  assert.equal(f.slide.isPlayerLocked(7),false);assert.equal(f.writes.length,0);
});

test('pending replay launch cannot affect a departed player ID reused before its callback',async t=>{
  const f=createReplaySlideRoom();t.after(()=>f.close());await f.ready();
  f.input(24);await f.steps(hold-1);f.writes.length=0;
  const pending=f.steps(1);f.native.playerLeave(7);
  f.native.playerJoin(7,'Replacement','tr',null,'other','other');f.native.setPlayerTeam(7,1,0);
  await pending;assert.equal(f.slide.isPlayerLocked(7),false);assert.equal(f.writes.length,0);
});

test('a slide-start callback replacing its player cannot launch the replacement',async t=>{
  const f=createReplaySlideRoom({onSlideStart(){
    f.native.playerLeave(7);f.native.playerJoin(7,'Replacement','tr',null,'new','new');
    f.native.setPlayerTeam(7,1,0);
  }});t.after(()=>f.close());await f.ready();
  f.input(24);await f.steps(hold-1);f.writes.length=0;await f.steps(1);
  assert.equal(f.writes.length,0);assert.equal(f.slide.isPlayerLocked(7),false);
});

test('native replay profile follows all fifteen clean recorded entry/input scenarios',async t=>{
  const {cases}=require('../fixtures/replay-slide-cases.json');
  const results=[];
  for(const c of cases){
    const f=createReplaySlideRoom();
    try{
      await start(f,c.sourceVelocity,c.input);
      const inputs=new Map(c.inputs);let input=c.input,previous={...f.player().disc.pos},distance=0,stop=null;
      let peak=Math.hypot(f.player().disc.speed.x,f.player().disc.speed.y);
      for(let tick=0;tick<=c.duration;tick++){
        const disc=f.player().disc,speed=Math.hypot(disc.speed.x,disc.speed.y);peak=Math.max(peak,speed);
        if(tick)distance+=Math.hypot(disc.pos.x-previous.x,disc.pos.y-previous.y);
        previous={...disc.pos};
        if(stop==null&&tick>=c.brakeDelay&&speed<=.65)stop=distance;
        if(tick===c.duration)break;
        if(inputs.has(tick))input=inputs.get(tick);
        f.input(input);await f.steps(1);
      }
      assert.notEqual(stop,null,`${c.key}: must slow down`);
      assert.ok(peak<=config.launchSpeed+1e-6,`${c.key}: bounded peak`);
      results.push({key:c.key,error:Math.abs(stop-c.distance)});
    }finally{f.close();}
  }
  const mean=results.reduce((s,r)=>s+r.error,0)/results.length;
  assert.equal(results.length,15);assert.ok(mean<4,`mean distance error ${mean}`);
  assert.ok(Math.max(...results.map(r=>r.error))<11,JSON.stringify(results));
});
