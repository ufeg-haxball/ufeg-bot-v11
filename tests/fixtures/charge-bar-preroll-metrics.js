const {createFixture}=require('./charge-bar-preroll');

async function measureContact(enabled,mode='normal') {
  const f=createFixture(mode==='worst'||mode==='grace_worst'?'main':'little',{enabled});
  let extraEvents=0,firstVisibleTick=null,allCompletedValid=true;
  const contacts=[],ticks=mode==='dribble'?312:mode==='worst'?30:mode==='grace_worst'?203:360;
  try {
    for(let tick=0;tick<ticks;tick++){
      let id=7,x=-250,y=150,touching=true;
      if(mode==='normal'){id=tick<180?7:8;x=tick<180?-250:250;}
      if(mode==='dribble'){x=30+tick*.08;y=0;touching=tick%52<45;}
      if(mode==='worst'){x=1300;y=700;}
      if(mode==='grace_worst'){x=tick%2?1000:-1000;y=200;touching=tick%7===0;}
      const place=()=>{f.player(id,{x,y,xspeed:mode==='normal'?1.1:0,yspeed:mode==='normal'?.2:0});
        f.player(id===7?8:7,{x:-x,y:-350,xspeed:0,yspeed:0});
        f.ball({x:x+(touching?20:100),y,xspeed:mode==='normal'?1.1:0,yspeed:mode==='normal'?.2:0});};
      place();await f.step();place();
      const before=f.sample(f.host),start=f.writes.length;
      await f.operation('contact_tick_'+tick,()=>f.curve.handleGameTick());const after=f.sample(f.host);
      const events=f.writes.length-start;
      if(before.hidden&&after.hidden)extraEvents+=events;
      if(!after.hidden&&firstVisibleTick===null)firstVisibleTick=tick+1;
      allCompletedValid&&=after.valid;
      if((mode==='dribble'&&tick%52===0)||(mode==='normal'&&tick%180===0)||tick===0)contacts.push({tick:tick+1});
    }
    const totalEvents=f.writes.length,normalEvents=totalEvents-extraEvents;
    return {enabled,mode,ticks,seconds:ticks/60,contacts:contacts.length,totalEvents,normalEvents,extraEvents,
      extraPerContact:extraEvents/contacts.length,extraToNormalRatio:normalEvents?extraEvents/normalEvents:null,
      firstVisibleTick,allCompletedValid};
  }finally{f.close();}
}

async function measureOwnership(){const rows=[];
  const cases=[{name:'opposite_sides',old:{x:-20,y:0},next:{x:20,y:0},out:{x:-32,y:0}},
    {name:'grace_departure',old:{x:-20,y:0},next:{x:20,y:0},out:{x:-38,y:0}},
    {name:'diagonal',old:{x:-15,y:-15},next:{x:15,y:15},out:{x:-24,y:-24}}];
  for(const map of ['main','little'])for(const c of cases){const pair=[];
    for(const enabled of [false,true]){
      const f=createFixture(map,{enabled});let transfer=null;
      try{
        for(let tick=0;tick<37;tick++){
          const place=()=>{f.player(7,{...(tick<30?c.old:c.out),xspeed:0,yspeed:0});
            f.player(8,{...c.next,xspeed:0,yspeed:0});f.ball({x:0,y:0,xspeed:0,yspeed:0});};
          place();await f.step();place();const before={...f.room.getDisc(f.barIds[0]).pos};
          await f.operation('ownership_'+tick,()=>f.curve.handleGameTick());
          const states=f.curve.getState().players;
          if(tick===36){
            const after={...f.room.getDisc(f.barIds[0]).pos};transfer={transferDistance:Math.hypot(after.x-before.x,after.y-before.y),
              before,after,oldContact:states.get(7).contactTicks,newContact:states.get(8).contactTicks,
              playerSeparation:Math.hypot(c.out.x-c.next.x,c.out.y-c.next.y)};
          }
        }pair.push(transfer);
      }finally{f.close();}
    }rows.push({map,name:c.name,...pair[1],controlTransferDistance:pair[0].transferDistance});
  }return rows;
}
module.exports={measureContact,measureOwnership};
