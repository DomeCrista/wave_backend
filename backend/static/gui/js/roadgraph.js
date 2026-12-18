/* The road network of the 3D world as a graph (GUI-055): OpenStreetMap ways (WaveOsmRoads) cut where roads really meet, so that every road
   has a smooth centre line, every junction a shape of its own with rounded corners, and every roundabout is a true circle.
   - Edges: a stretch of road between two junctions (or ends), with its class, lanes and width from the tags, and a centre line smoothed by
     arcs inscribed in the drawn polyline (never farther from a drawn vertex than the class allows).
   - Rings: the edges of a roundabout; when its nodes lie on a circle they are moved onto the fitted circle and the edges become arcs of it.
   - Junctions: where edges meet. Each arm is cut back until the edges of neighbouring arms no longer cross (plus room for the corner), and
     the corners between neighbouring arms are curves; a dead end gets a round cap.
   Metres around `origin` (east, north), pure functions, no DOM. Data (c) OpenStreetMap contributors, ODbL. */
(function(root){
  'use strict';
  const WB=()=>root.WaveBuildings;
  const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]],add=(a,b)=>[a[0]+b[0],a[1]+b[1]],mul=(a,k)=>[a[0]*k,a[1]*k],len=v=>Math.hypot(v[0],v[1]);
  const unit=v=>{const l=len(v)||1;return [v[0]/l,v[1]/l];},dot=(a,b)=>a[0]*b[0]+a[1]*b[1],cross=(a,b)=>a[0]*b[1]-a[1]*b[0],left=d=>[-d[1],d[0]],DEG=Math.PI/180;
  const SKIP_SERVICE=new Set(['parking_aisle','driveway','drive-through','emergency_access']);
  const CLASS=Object.freeze({motorway:'motorway',trunk:'trunk',primary:'primary',secondary:'secondary',tertiary:'tertiary',unclassified:'minor',residential:'minor',living_street:'minor',road:'minor',service:'service'});
  // Per class: lane width, lanes when the tags do not say ([one-way, two-way]), shoulder, edge and centre lines, and `cut`: how far the
  // smoothed centre line may pass from a drawn vertex of the way (a bend drawn with one vertex is rounded, not moved).
  const SPEC=Object.freeze({
    motorway:{lane:3.75,lanes:[2,4],shoulder:1.5,edge:true,centre:false,cut:6},trunk:{lane:3.5,lanes:[2,2],shoulder:.9,edge:true,centre:true,cut:4},
    primary:{lane:3.4,lanes:[2,2],shoulder:.4,edge:true,centre:true,cut:2.5},secondary:{lane:3.2,lanes:[2,2],shoulder:.3,edge:true,centre:true,cut:2},
    tertiary:{lane:3.1,lanes:[1,2],shoulder:.2,edge:false,centre:true,cut:1.5},minor:{lane:2.9,lanes:[1,2],shoulder:.1,edge:false,centre:false,cut:1.2},
    service:{lane:3,lanes:[1,1],shoulder:0,edge:false,centre:false,cut:1}});
  // A single lane is drawn wider than a lane among others (ramps, one-way streets, the carriageway of a small roundabout).
  const SINGLE_LANE_M=3.8,RAMP_LANE_M=4.2,RING_LANE_M=6.2,RING_MULTI_LANE_M=3.7;
  const ARC_STEP=4*DEG,MIN_TRIM_M=1.5,CORNER_M=3,MAX_TRIM_M=40;

  // What a way is, from its tags; null for what is not drawn (areas, driveways and private service roads, tunnels and anything below ground).
  function attrs(tags) {
    const hw=tags?.highway||'',ramp=hw.endsWith('_link'),cls=CLASS[ramp?hw.slice(0,-5):hw];
    if(!cls||tags.area==='yes')return null;
    if(cls==='service'&&(SKIP_SERVICE.has(tags.service)||tags.access==='private'||tags.access==='no'))return null;
    const bridge=!!tags.bridge&&tags.bridge!=='no',rawLayer=Number(tags.layer)||0;
    if((tags.tunnel&&tags.tunnel!=='no'&&tags.tunnel!=='building_passage')||(rawLayer<0&&!bridge))return null;
    const ring=tags.junction==='roundabout'||tags.junction==='circular',ow=tags.oneway;
    const reverse=!ring&&(ow==='-1'||ow==='reverse'),oneway=ring||reverse||ow==='yes'||ow==='1'||ow==='true'||(hw==='motorway'&&ow!=='no');
    const s=SPEC[cls],tagged=parseInt(tags.lanes,10),known=tagged>=1&&tagged<=8;
    const lanes=known?tagged:ring||ramp?1:oneway?s.lanes[0]:s.lanes[1];
    let lane=lanes===1?(ring?RING_LANE_M:ramp?RAMP_LANE_M:Math.max(SINGLE_LANE_M,s.lane)):ring?RING_MULTI_LANE_M:s.lane;
    const width=parseFloat(tags.width);if(width>=2.5&&width<=40)lane=Math.max(2.4,width/lanes);
    const carriage=lanes*lane,shoulder=ring?.3:s.shoulder;
    return {cls,highway:hw,ramp,ring,oneway:oneway?1:0,reverse,lanes,lane,carriage,half:carriage/2+shoulder,layer:bridge?Math.max(1,rawLayer):Math.max(0,rawLayer),
      edge:s.edge&&!ring,centre:!oneway&&lanes>=2&&(s.centre||known),separators:!!oneway&&lanes>1,cut:s.cut,name:tags.name||tags.ref||''};
  }
  // Ways with the same look may be joined into one edge.
  const lookOf=a=>`${a.cls}|${a.ramp}|${a.ring}|${a.oneway}|${a.lanes}|${a.lane.toFixed(2)}|${a.layer}`;

  // Centre line through a polyline: every vertex is replaced by an arc tangent to the two segments meeting there. The arc takes at most half
  // of each segment (the whole of the first and last one: the ends do not move), and no more than what keeps it within `cut` metres of the
  // vertex, unless a larger arc is needed for a radius of `minRadius` (so the inner edge of the road does not fold).
  function smooth(pts,{cut=1.2,minRadius=5}={}) {
    const p=[];for(const q of pts)if(!p.length||len(sub(q,p[p.length-1]))>.05)p.push(q);
    if(p.length<3)return p;
    const out=[p[0]],n=p.length;
    for(let i=1;i<n-1;i++){
      const a=p[i-1],v=p[i],b=p[i+1],L0=len(sub(v,a)),L1=len(sub(b,v)),d0=unit(sub(v,a)),d1=unit(sub(b,v)),th=Math.atan2(cross(d0,d1),dot(d0,d1)),ab=Math.abs(th);
      if(ab<.4*DEG)continue;
      if(ab>170*DEG){out.push(v);continue;}
      const T=Math.min(L0*(i===1?1:.5),L1*(i===n-2?1:.5),Math.max(cut/Math.tan(ab/4),minRadius*Math.tan(ab/2)));
      if(T<.05){out.push(v);continue;}
      const r=T/Math.tan(ab/2),sg=Math.sign(th),start=sub(v,mul(d0,T)),c=add(start,mul(left(d0),sg*r)),steps=Math.max(1,Math.min(Math.ceil(ab/ARC_STEP),Math.ceil(r*ab/.4)));
      const rel=sub(start,c);
      for(let k=0;k<=steps;k++){const t=th*k/steps,cs=Math.cos(t),sn=Math.sin(t),q=[c[0]+rel[0]*cs-rel[1]*sn,c[1]+rel[0]*sn+rel[1]*cs];if(len(sub(q,out[out.length-1]))>.02)out.push(q);}
    }
    if(len(sub(p[n-1],out[out.length-1]))>.02)out.push(p[n-1]);else out[out.length-1]=p[n-1];
    return out;
  }
  // Circle through points, least squares (Kasa): {centre, radius, dev: farthest point from the circle} or null.
  function fitCircle(pts) {
    const n=pts.length;if(n<3)return null;
    let mx=0,my=0;for(const p of pts){mx+=p[0];my+=p[1];}mx/=n;my/=n;
    let suu=0,suv=0,svv=0,suuu=0,svvv=0,suvv=0,svuu=0;
    for(const p of pts){const u=p[0]-mx,v=p[1]-my;suu+=u*u;suv+=u*v;svv+=v*v;suuu+=u*u*u;svvv+=v*v*v;suvv+=u*v*v;svuu+=v*u*u;}
    const det=suu*svv-suv*suv;if(Math.abs(det)<1e-9)return null;
    const bu=(suuu+suvv)/2,bv=(svvv+svuu)/2,uc=(bu*svv-bv*suv)/det,vc=(bv*suu-bu*suv)/det,radius=Math.sqrt(uc*uc+vc*vc+(suu+svv)/n),centre=[mx+uc,my+vc];
    let dev=0;for(const p of pts)dev=Math.max(dev,Math.abs(len(sub(p,centre))-radius));
    return {centre,radius,dev};
  }
  const measure=e=>{e.cum=[0];for(let k=1;k<e.pts.length;k++)e.cum.push(e.cum[k-1]+len(sub(e.pts[k],e.pts[k-1])));e.length=e.cum[e.cum.length-1];};
  // Point and direction on an edge at `s` metres from one of its ends (end 0 = its start); the direction points away from that end.
  function at(edge,end,s) {
    const x=Math.max(0,Math.min(edge.length,end?edge.length-s:s)),c=edge.cum;let lo=1,hi=c.length-1;
    while(lo<hi){const mid=(lo+hi)>>1;if(c[mid]<x)lo=mid+1;else hi=mid;}
    const a=edge.pts[lo-1],b=edge.pts[lo],f=(x-c[lo-1])/((c[lo]-c[lo-1])||1),d=unit(sub(b,a));
    return {p:[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f],d:end?[-d[0],-d[1]]:d,k:lo-1};
  }
  // The centre line of an edge between s0 and s1 metres from its start: points, the left normal at each (mean of the two segments meeting
  // there, so offset lines stay parallel through a bend) and the distance of each from the start. Empty when s1 <= s0.
  function slice(edge,s0=0,s1=edge.length) {
    const out={p:[],l:[],s:[]};if(!(s1-s0>.01))return out;
    const A=at(edge,0,s0),B=at(edge,0,s1);
    out.p.push(A.p);out.s.push(s0);
    for(let k=A.k+1;k<=B.k;k++)if(edge.cum[k]>s0+.01&&edge.cum[k]<s1-.01){out.p.push(edge.pts[k]);out.s.push(edge.cum[k]);}
    out.p.push(B.p);out.s.push(s1);
    const n=out.p.length;
    for(let i=0;i<n;i++){
      const d0=i?unit(sub(out.p[i],out.p[i-1])):A.d,d1=i<n-1?unit(sub(out.p[i+1],out.p[i])):B.d,m=unit(add(d0,d1)),c=Math.max(.5,dot(m,d1));
      // Mitre: the offset point lies on both offset segments.
      out.l.push(mul(left(m),1/c));
    }
    return out;
  }
  // Where two lines meet: a + u*da = b + v*db, or null when (nearly) parallel.
  const meet=(a,da,b,db)=>{const den=cross(da,db);if(Math.abs(den)<.05)return null;const r=sub(b,a);return {u:cross(r,db)/den,v:cross(r,da)/den};};
  const bezier=(a,c,b,n)=>Array.from({length:n+1},(_,k)=>{const t=k/n,u=1-t;return [u*u*a[0]+2*u*t*c[0]+t*t*b[0],u*u*a[1]+2*u*t*c[1]+t*t*b[1]];});

  // The shape of a junction: its arms (anticlockwise) cut back, the corner curves between neighbours, the outline.
  function junction(node) {
    const arms=node.ends.map(({edge,end})=>{
      const L=edge.length,other=end?edge.a:edge.b,d=unit(sub(at(edge,end,Math.min(5,L*.5)).p,node.p));
      return {edge,end,d,angle:Math.atan2(d[1],d[0]),h:edge.half,need:MIN_TRIM_M,limit:Math.min(MAX_TRIM_M,L*(other.ends.length>1||other===node?.45:.8))};
    }).sort((a,b)=>a.angle-b.angle);
    const n=arms.length;
    if(n===1){
      const a=arms[0],m=at(a.edge,a.end,0),l=left(m.d),cap=Array.from({length:9},(_,k)=>{const t=Math.PI*k/8,cs=Math.cos(t),sn=Math.sin(t);return [m.p[0]+(l[0]*cs-l[1]*sn)*a.h,m.p[1]+(l[0]*sn+l[1]*cs)*a.h];});
      Object.assign(a,{trim:0,p:m.p,tau:m.d,L:cap[0],R:cap[8]});a.edge.trim[a.end]=0;
      return {id:node.id,p:node.p,arms,corners:[{from:0,to:0,pts:cap}],outline:cap,deadEnd:true};
    }
    // Neighbouring arms: where the left edge of one crosses the right edge of the next (anticlockwise), both are cut back to beyond it.
    const cross2=[];
    for(let i=0;i<n;i++){
      const a=arms[i],b=arms[(i+1)%n],den=cross(a.d,b.d);cross2.push(null);
      if(den<=.087)continue;
      const r=mul(add(mul(left(b.d),b.h),mul(left(a.d),a.h)),-1),t=cross(r,b.d)/den,s=cross(r,a.d)/den;
      cross2[i]={t,s};
      if(t>0)a.need=Math.max(a.need,t+CORNER_M);if(s>0)b.need=Math.max(b.need,s+CORNER_M);
    }
    for(const a of arms){
      a.trim=Math.min(a.limit,a.need);const m=at(a.edge,a.end,a.trim),l=left(m.d);
      a.p=m.p;a.tau=m.d;a.L=add(m.p,mul(l,a.h));a.R=sub(m.p,mul(l,a.h));a.edge.trim[a.end]=a.trim;
    }
    const corners=[],outline=[];
    for(let i=0;i<n;i++){
      const a=arms[i],b=arms[(i+1)%n],x=cross2[i];
      // An arm too short to be cut back beyond the crossing: the two roads still overlap at its mouth, there is no kerb between them.
      const open=!!x&&(a.trim<x.t-.01||b.trim<x.s-.01);
      corners.push({from:i,to:(i+1)%n,pts:open?[a.L,b.R]:fillet(a.L,mul(a.tau,-1),b.R,mul(b.tau,-1),Math.max(a.trim,b.trim)+3*Math.max(a.h,b.h)),open});
      outline.push(a.R,...corners[i].pts.slice(0,-1));
    }
    return {id:node.id,p:node.p,arms,corners,outline,deadEnd:false};
  }
  // A corner from a (leaving along da) to b (arriving against db): a curve tangent to both lines when they meet ahead of both within `reach`.
  function fillet(a,da,b,db,reach) {
    const x=meet(a,da,b,db);if(!x||x.u<.05||x.v<.05||x.u>reach||x.v>reach)return [a,b];
    return bezier(a,add(a,mul(da,x.u)),b,Math.max(3,Math.min(12,Math.ceil(Math.acos(Math.max(-1,Math.min(1,-dot(da,db))))/(10*DEG))+2)));
  }
  // A closed curve (anticlockwise, not repeating its first point): the centre line of a roundabout. at(s): point and anticlockwise direction
  // at arc length s (any s, wrapped); project(q): nearest point {s, out: signed distance, + outside}; off(s, o): the point o metres outside.
  function loop(pts) {
    const p=pts,n=p.length,cum=[0];for(let i=1;i<n;i++)cum.push(cum[i-1]+len(sub(p[i],p[i-1])));
    const L=cum[n-1]+len(sub(p[0],p[n-1])),wrap=s=>((s%L)+L)%L;
    const at=s=>{s=wrap(s);let lo=0,hi=n-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(cum[mid]<=s)lo=mid;else hi=mid-1;}
      const a=p[lo],b=p[(lo+1)%n],seg=(lo+1<n?cum[lo+1]:L)-cum[lo],f=seg>1e-9?(s-cum[lo])/seg:0;return {p:[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f],d:unit(sub(b,a))};};
    const project=q=>{let best=null;for(let i=0;i<n;i++){const a=p[i],b=p[(i+1)%n],d=sub(b,a),l2=dot(d,d)||1,u=Math.max(0,Math.min(1,dot(sub(q,a),d)/l2)),x=[a[0]+d[0]*u,a[1]+d[1]*u],dist=len(sub(q,x));
      if(!best||dist<best.dist){const dn=unit(d),out=[dn[1],-dn[0]];best={dist,s:wrap(cum[i]+u*Math.sqrt(l2)),out:dot(sub(q,x),out)>=0?dist:-dist};}}return best;};
    const off=(s,o)=>{const m=at(s);return [m.p[0]+m.d[1]*o,m.p[1]-m.d[0]*o];};
    return {pts:p,L,wrap,at,project,off};
  }
  const signedArea=p=>{let a=0;for(let i=0;i<p.length;i++){const q=p[i],r=p[(i+1)%p.length];a+=q[0]*r[1]-r[0]*q[1];}return a/2;};
  // Corner-cutting of a closed polygon (Chaikin), then points every `step` metres.
  function smoothClosed(p,iterations=3,step=1) {
    let q=p;for(let k=0;k<iterations;k++){const r=[];for(let i=0;i<q.length;i++){const a=q[i],b=q[(i+1)%q.length];r.push([.75*a[0]+.25*b[0],.75*a[1]+.25*b[1]],[.25*a[0]+.75*b[0],.25*a[1]+.75*b[1]]);}q=r;}
    const lp=loop(q),n=Math.max(12,Math.round(lp.L/step));return Array.from({length:n},(_,i)=>lp.at(lp.L*i/n).p);
  }
  // Roads joining a roundabout: the ring is drawn whole, each road runs into it through a throat whose sides curve onto the ring's outer
  // edge. Returns the throats as junctions; ring.gaps = the stretches of the outer edge they open, ring.entries = where traffic waits to
  // enter (both [from, to] arc lengths on ring.loop, anticlockwise).
  function throats(ring) {
    const lp=ring.loop,Ho=ring.half,norm=s=>lp.wrap(s),list=[];
    for(const nd of ring.nodes)for(const {edge,end} of nd.ends){
      if(edge.ring===ring)continue;
      const other=end?edge.a:edge.b,limit=Math.min(MAX_TRIM_M,edge.length*(other.ends.length>1?.45:.8));
      // Where each side of the road leaves the ring's carriageway.
      const leave=side=>{for(let s=0;;s+=.4){const m=at(edge,end,Math.min(s,limit)),q=add(m.p,mul(left(m.d),side*edge.half)),pr=lp.project(q);if(pr.out>=Ho||s>=limit)return {s:Math.min(s,limit),u:pr.s};}};
      const l=leave(1),r=leave(-1);
      list.push({edge,end,limit,l,r,mid:norm(r.u+norm(l.u-r.u)/2)});
    }
    list.sort((a,b)=>a.mid-b.mid);
    ring.gaps=[];ring.entries=[];
    return list.map((t,i)=>{
      const next=list[(i+1)%list.length],prev=list[(i-1+list.length)%list.length];
      // Room on the ring's edge up to the neighbouring roads: each corner takes at most 45% of it.
      const room=(from,to)=>{const g=norm(to-from);return list.length>1&&g>lp.L*.75?0:g;};
      const fl=Math.min(CORNER_M,.45*(list.length>1?room(t.l.u,next.r.u):lp.L/2)),fr=Math.min(CORNER_M,.45*(list.length>1?room(prev.l.u,t.r.u):lp.L/2));
      const trim=Math.min(t.limit,Math.max(t.l.s,t.r.s)+CORNER_M),m=at(t.edge,t.end,trim),lf=left(m.d),h=t.edge.half,L=add(m.p,mul(lf,h)),R=sub(m.p,mul(lf,h));
      const uL=t.l.u+fl,uR=t.r.u-fr,CL=lp.off(uL,Ho),CR=lp.off(uR,Ho),reach=trim+3*h+CORNER_M;
      const leftSide=fillet(L,mul(m.d,-1),CL,mul(lp.at(uL).d,-1),reach),rightSide=fillet(CR,lp.at(uR).d,R,mul(m.d,-1),reach);
      // The inner side of the throat lies on the ring's carriageway (same height, same colour).
      const span=norm(uL-uR),steps=Math.max(2,Math.ceil(span/1.5)),inner=Array.from({length:steps+1},(_,k)=>lp.off(uL-span*k/steps,Ho-.6));
      t.edge.trim[t.end]=trim;ring.gaps.push([norm(uR),norm(uL)]);
      const into=t.edge.oneway?t.end===1:true,out=t.edge.oneway?t.end===0:true,midU=norm(t.r.u+norm(t.l.u-t.r.u)/2);
      if(into)ring.entries.push(out?[midU,norm(t.l.u)]:[norm(t.r.u),norm(t.l.u)]);
      return {id:`${ring.id}:${t.edge.key}:${t.end}`,p:lp.off(midU,Ho-.6),ring,arms:[{edge:t.edge,end:t.end,h,trim,p:m.p,tau:m.d,L,R}],
        corners:[{from:0,to:0,pts:leftSide},{from:0,to:0,pts:rightSide}],outline:[R,...leftSide,...inner,...rightSide.slice(0,-1)],deadEnd:false};
    });
  }

  // The graph of the ways around `origin` {lon,lat}. data: {ways:[{id,nodes,pts:[lon,lat,...],tags}], nodes:[{id,lon,lat,kind}]}.
  function build(data,origin) {
    const P=(lon,lat)=>WB().project(lon,lat,origin),ways=[],use=new Map();
    for(const w of data?.ways||[]){
      const a=attrs(w.tags);if(!a||!Array.isArray(w.nodes)||w.nodes.length<2)continue;
      let ids=[],pts=[];for(let i=0;i<w.nodes.length;i++){if(i&&w.nodes[i]===w.nodes[i-1])continue;ids.push(w.nodes[i]);pts.push(P(w.pts[2*i],w.pts[2*i+1]));}
      if(ids.length<2)continue;if(a.reverse){ids.reverse();pts.reverse();}
      ways.push({id:w.id,ids,pts,a});
      ids.forEach((id,i)=>use.set(id,(use.get(id)||0)+(i===0||i===ids.length-1?2:1)));
    }
    // Edges: each way cut at the nodes it shares with another way (or with itself), and at its ends.
    const nodes=new Map(),edges=new Set(),nodeOf=(id,p)=>nodes.get(id)||nodes.set(id,{id,p:[p[0],p[1]],ends:[]}).get(id);
    for(const w of ways){
      let start=0;
      for(let i=1;i<w.ids.length;i++){
        if(use.get(w.ids[i])<2&&i<w.ids.length-1)continue;
        const e={key:`${w.id}:${w.ids[start]}`,a:nodeOf(w.ids[start],w.pts[start]),b:nodeOf(w.ids[i],w.pts[i]),mid:w.pts.slice(start+1,i),look:lookOf(w.a),at:w.a};
        e.a.ends.push({edge:e,end:0});e.b.ends.push({edge:e,end:1});edges.add(e);start=i;
      }
    }
    // A node where just two edges of the same look meet is not a junction: they become one edge (one-way edges only head to tail).
    const flip=e=>{[e.a,e.b]=[e.b,e.a];e.mid.reverse();for(const nd of new Set([e.a,e.b]))for(const x of nd.ends)if(x.edge===e)x.end=1-x.end;};
    for(const nd of [...nodes.values()]){
      if(nd.ends.length!==2)continue;
      let [x,y]=nd.ends;if(x.edge===y.edge||x.edge.look!==y.edge.look)continue;
      if(x.end===y.end){if(x.edge.at.oneway)continue;flip(x.end===0?x.edge:y.edge);}
      if(x.end===0)[x,y]=[y,x];
      const e=x.edge,f=y.edge;e.mid=[...e.mid,nd.p,...f.mid];e.b=f.b;
      for(const z of f.b.ends)if(z.edge===f&&z.end===1){z.edge=e;break;}
      edges.delete(f);nodes.delete(nd.id);
    }
    // Roundabouts: ring edges that touch, taken together.
    const rings=[],seen=new Set();
    for(const first of edges){
      if(!first.at.ring||seen.has(first))continue;
      const group=[],stack=[first];seen.add(first);
      while(stack.length){const e=stack.pop();group.push(e);for(const nd of [e.a,e.b])for(const x of nd.ends)if(x.edge.at.ring&&!seen.has(x.edge)){seen.add(x.edge);stack.push(x.edge);}}
      const ringNodes=[...new Set(group.flatMap(e=>[e.a,e.b]))],half=Math.max(...group.map(e=>e.at.half));
      const ring={id:rings.length,edges:group,nodes:ringNodes,loop:null,circular:false,centre:null,radius:0,half,ccw:true};rings.push(ring);
      for(const e of group)e.ring=ring;
      // A ring closed in one cycle, head to tail through every edge, becomes a loop: the fitted circle when its points lie on one, else the
      // drawn shape with its corners cut. Its nodes are moved onto the loop and its edges become stretches of it.
      const next=new Map();let ok=ringNodes.every(nd=>nd.ends.filter(x=>x.edge.ring===ring).length===2);
      for(const e of group){if(next.has(e.a))ok=false;next.set(e.a,e);}
      const cycle=[];if(ok){let e=group[0];do{cycle.push(e);e=next.get(e.b);}while(e&&e!==group[0]&&cycle.length<=group.length);ok=e===group[0]&&cycle.length===group.length;}
      const seq=ok?cycle.flatMap(e=>[e.a.p,...e.mid]):[...ringNodes.map(nd=>nd.p),...group.flatMap(e=>e.mid)];
      let cx=0,cy=0;for(const p of seq){cx+=p[0];cy+=p[1];}ring.centre=[cx/seq.length,cy/seq.length];ring.radius=seq.reduce((m,p)=>m+len(sub(p,ring.centre)),0)/seq.length;
      if(!ok||seq.length<3)continue;
      const travelCcw=signedArea(seq)>0,fit=fitCircle(seq);
      let shape;
      if(fit&&fit.radius>=3&&fit.radius<=150&&fit.dev<=Math.max(.9,fit.radius*.12)){
        ring.circular=true;ring.centre=fit.centre;ring.radius=fit.radius;
        const n=Math.max(24,Math.ceil(2*Math.PI*fit.radius));shape=Array.from({length:n},(_,i)=>[fit.centre[0]+Math.cos(2*Math.PI*i/n)*fit.radius,fit.centre[1]+Math.sin(2*Math.PI*i/n)*fit.radius]);
      }else{shape=smoothClosed(travelCcw?seq:[...seq].reverse());if(signedArea(shape)<0)shape.reverse();}
      const lp=loop(shape);
      let inR=Infinity;for(const p of shape)inR=Math.min(inR,len(sub(p,ring.centre)));
      Object.assign(ring,{loop:lp,ccw:travelCcw,half:Math.min(half,Math.max(2.2,inR*.62))});
      const where=new Map(ringNodes.map(nd=>[nd,lp.project(nd.p).s]));
      for(const nd of ringNodes)nd.p=lp.at(where.get(nd)).p;
      for(const e of group){
        const sa=where.get(e.a),sb=where.get(e.b);let sweep=travelCcw?lp.wrap(sb-sa):lp.wrap(sa-sb);if(sweep<1e-6)sweep=lp.L;
        const steps=Math.max(1,Math.ceil(sweep/1.5));e.mid=[];for(let k=1;k<steps;k++)e.mid.push(lp.at(sa+(travelCcw?1:-1)*sweep*k/steps).p);
        e.arc=true;
      }
      // The island: the loop pulled in by the half width of the ring and a kerb.
      ring.island=shape.map((_,i)=>lp.off(lp.L*i/shape.length,-(ring.half+.25)));
      ring.islandR=Math.max(1,inR-ring.half-.25);
    }
    // Centre lines.
    const list=[];
    for(const e of edges){
      const a=e.at,full=[e.a.p,...e.mid,e.b.p],half=e.ring?.loop?e.ring.half:a.half;
      Object.assign(e,{id:list.length,cls:a.cls,highway:a.highway,ramp:a.ramp,oneway:a.oneway,layer:a.layer,lanes:a.lanes,lane:a.lane,carriage:Math.min(a.carriage,2*half),half,
        edge:a.edge,centre:a.centre,separators:a.separators,name:a.name,isRing:a.ring,trim:[0,0],pts:e.arc?full:smooth(full,{cut:a.cut,minRadius:half*1.3+1})});
      delete e.mid;delete e.look;delete e.at;delete e.arc;
      measure(e);
      if(e.length<.05){for(const nd of new Set([e.a,e.b]))nd.ends=nd.ends.filter(x=>x.edge!==e);continue;}
      list.push(e);
    }
    list.forEach((e,i)=>e.id=i);const kept=new Set(list);
    for(const r of rings)r.edges=r.edges.filter(e=>kept.has(e));
    const junctions=[],onRing=new Set(rings.filter(r=>r.loop).flatMap(r=>r.nodes));
    for(const nd of nodes.values())if(nd.ends.length&&!onRing.has(nd))junctions.push(junction(nd));
    for(const r of rings)if(r.loop&&r.edges.length)junctions.push(...throats(r));
    const features=(data?.nodes||[]).map(f=>({id:f.id,kind:f.kind,p:P(f.lon,f.lat)}));
    return {origin:{lon:origin.lon,lat:origin.lat},edges:list,nodes,junctions,rings:rings.filter(r=>r.edges.length),features};
  }
  // The graph as the network the scene snaps the car onto (WaveRoadPlan.fromLines: locate, advance, heading of WaveWorld): one line per edge,
  // its centre line drawn through the junctions, with the fields of WaveWorld.spec. `keep(edge)`, optional: which edges.
  function toNetwork(graph,keep=null) {
    const lines=[];let maxHalf=0;
    for(const e of graph.edges){
      if(keep&&!keep(e))continue;
      const line={id:lines.length,edgeId:e.id,key:e.key,pts:e.pts,cum:e.cum,length:e.length,cls:e.cls,oneway:e.oneway,layer:e.layer,lanes:e.lanes,lane:e.lane,
        carriage:e.carriage,half:e.half,edge:e.edge,centre:e.centre,separators:e.separators,ring:!!e.ring?.loop,pavement:0};
      lines.push(line);maxHalf=Math.max(maxHalf,line.half);
    }
    const net=root.WaveRoadPlan.fromLines(lines);net.maxHalf=maxHalf;return net;
  }
  const api={SPEC,CLASS,attrs,smooth,fitCircle,loop,smoothClosed,at,slice,junction,build,toNetwork};
  root.WaveRoadGraph=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
