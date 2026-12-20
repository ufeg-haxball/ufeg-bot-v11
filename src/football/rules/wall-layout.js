const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const dot=(a,b)=>a.x*b.x+a.y*b.y;
const sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y});
const finite=p=>p && Number.isFinite(p.x) && Number.isFinite(p.y);
const active=p=>finite(p) && (p.team===1 || p.team===2);
function sign(team){if(team!==1 && team!==2)throw Error('Takım 1 veya 2 olmalı');return team===1?1:-1}
function wall(c,F,t,players,n,obstacles=[]){

  if(!n)return [];
  const G={x:c.L*sign(t),y:0},len=dist(G,F);
  if(!len)return [];
  const u={x:(G.x-F.x)/len,y:-F.y/len},v={x:-u.y,y:u.x};
  const pool=players.filter(p=>active(p)&&p.team!==t&&!p.keeper&&!p.sliding&&!p.locked&&p.r>0);
  const inside=p=> Math.abs(p.x)+p.r+.5<=c.L && Math.abs(p.y)+p.r+.5<=c.W;
  for(let k=Math.min(n,pool.length);k>0;k--){
    const first=c.R+c.gap;
    const C={x:F.x+first*u.x,y:F.y+first*u.y};
    const group=pool.slice().sort((a,b)=>(a.priority??2)-(b.priority??2)||dist(a,C)-dist(b,C)||a.id-b.id)
      .slice(0,k).sort((a,b)=>dot(a,v)-dot(b,v)||a.id-b.id);
    const r=Math.max(...group.map(p=>p.r)),step=2*r+1;
    const start=Math.max(first,c.R+r+.5),min=c.R+r+.5;
    for(let q=0;q<=Math.ceil(start-min);q++){
      const D=Math.max(min,start-q);
      for(const j of [0,1,-1,2,-2,3,-3,4,-4,5,-5,6,-6]){
        const pts=group.map((p,i)=>{
          const offset=(i-(k-1)/2+j/2)*step;
          return {id:p.id,r:p.r,x:F.x+D*u.x+offset*v.x,y:F.y+D*u.y+offset*v.y};
        });
        if(pts.every(p=>inside(p)&&dist(p,F)+1e-8>=c.R+p.r+.5 &&
          obstacles.every(o=>clear(p,o))))return pts;
      }
    }
  }
  return [];
}
function segment(p,a,b){
  const v=sub(b,a),h=dot(v,v),k=h?clamp(dot(sub(p,a),v)/h,0,1):0;
  return dist(p,{x:a.x+k*v.x,y:a.y+k*v.y});
}
function keeper(c,F,t,w,r,inset=25,obstacles=[]){
  const s=sign(t),x=s*(c.L-Math.max(inset,r+.5)),bound=c.H-r-.5;
  if(bound<0||s*(x-F.x)<=0)return null;
  const samples=[-.8,-.4,0,.4,.8].map(k=>({x:s*c.L,y:k*c.H}));
  const visible=samples.filter(z=>w.every(a=>segment(a,F,z)>a.r));
  const target=visible.length?visible.reduce((sum,z)=>sum+z.y,0)/visible.length:0;
  const y0=clamp(F.y+(target-F.y)*(x-F.x)/(s*c.L-F.x),-bound,bound);
  for(let i=0;i<=Math.ceil(2*bound);i++)for(const d of i?[i,-i]:[0]){
    const p={x,y:clamp(y0+d,-bound,bound),r};
    if(dist(p,F)>=c.R+r+.5 && [...w,...obstacles].every(o=>clear(p,o)))return p;
  }
  return null;
}

function clear(p,o) {
  return o.a ? segment(p,o.a,o.b) >= p.r+.5 : dist(p,o) >= p.r+o.r+.5;
}

function relocate(c,F,p,occupied) {
  const min = c.R+p.r+.5;
  const angle = Math.atan2(p.y-F.y,p.x-F.x);
  for (let ring=0; ring<8; ring++) {
    const radius = min+ring*(2*p.r+1);
    for (let j=0; j<72; j++) {
      const a = angle + (j%2 ? 1 : -1)*Math.ceil(j/2)*Math.PI/36;
      const q = {x:F.x+radius*Math.cos(a),y:F.y+radius*Math.sin(a),r:p.r};
      if (Math.abs(q.x)+p.r+.5<=c.L && Math.abs(q.y)+p.r+.5<=c.W &&
        occupied.every(o=>clear(q,o))) return q;
    }
  }
  return null;
}
module.exports = {wall,keeper,relocate,clear};
