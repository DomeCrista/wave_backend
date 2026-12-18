/* The real road ahead of the car, read from the map's vector tiles (OpenMapTiles `transportation`, `building`, `landuse`) for the 3D scene's
   surroundings (GUI-053): which road the car is on, where side roads join it (left, right or both), whether a roundabout comes, and what kind of
   place each stretch crosses. Distances are metres along the road from the car (negative = behind), which city.js turns into the scene's own
   road coordinate. Pure functions, no DOM: the tiles give no roundabout attribute, so a roundabout is found by its shape (a closed one-way ring,
   nearly circular, driven anticlockwise). Lines come cut at tile borders and overlapping in the tile buffer: everything works on segments near a
   point, never on shared end points. */
(function(root){
  'use strict';
  const ROAD=new Set(['motorway','trunk','primary','secondary','tertiary','minor','service']);
  const SKIP_SERVICE=new Set(['parking_aisle','driveway','drive-through','emergency_access']);
  const RANK=Object.freeze({motorway:6,trunk:5,primary:4,secondary:3,tertiary:2,minor:1,service:0});
  const CELL_M=20,REACH_M=420,BACK_M=120,SNAP_M=3,MATCH_M=22,STEP_M=50,ZONE_RADIUS_M=100;
  const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]],len=v=>Math.hypot(v[0],v[1]),unit=v=>{const l=len(v)||1;return [v[0]/l,v[1]/l];};
  const cross=(a,b)=>a[0]*b[1]-a[1]*b[0],dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
  // Signed angle from a to b, radians: + = to the left (anticlockwise, east -> north).
  const turn=(a,b)=>Math.atan2(cross(a,b),dot(a,b));
  const DEG=Math.PI/180;

  // Road lines in metres around `origin` {lon,lat} (east, north), with a grid of their segments.
  // `center` (metres, default the origin): lines with no point within `radius` of it are left out.
  function network(features,origin,radius=REACH_M+BACK_M+150,center=[0,0]) {
    const P=root.WaveBuildings.project,lines=[];
    for(const f of features||[]) {
      const p=f?.properties||{},cls=p.class,g=f?.geometry;
      if(!ROAD.has(cls)||!g||(cls==='service'&&SKIP_SERVICE.has(p.service)))continue;
      const parts=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];
      for(const part of parts) {
        const pts=(part||[]).filter(c=>Array.isArray(c)&&Number.isFinite(c[0])&&Number.isFinite(c[1])).map(c=>P(c[0],c[1],origin));
        if(pts.length<2||pts.every(q=>len(sub(q,center))>radius))continue;
        lines.push({id:lines.length,pts,cls,oneway:p.oneway===1?1:p.oneway===-1?-1:0,layer:Number(p.layer)||0});
      }
    }
    return fromLines(lines);
  }
  // A network of lines already in metres ({pts, cls, oneway, layer, ...}; their own fields are kept), with the grid of their segments.
  function fromLines(lines) {
    const segs=[],grid=new Map();
    for(const line of lines) {
      const pts=line.pts;
      for(let i=0;i+1<pts.length;i++) {
        const a=pts[i],b=pts[i+1];if(len(sub(b,a))<.01)continue;
        const s={line,i,a,b,id:segs.length};segs.push(s);
        const x0=Math.floor(Math.min(a[0],b[0])/CELL_M),x1=Math.floor(Math.max(a[0],b[0])/CELL_M),y0=Math.floor(Math.min(a[1],b[1])/CELL_M),y1=Math.floor(Math.max(a[1],b[1])/CELL_M);
        if((x1-x0+1)*(y1-y0+1)>400)continue; // absurdly long segment: not a street
        for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){const k=x+','+y;(grid.get(k)||grid.set(k,[]).get(k)).push(s);}
      }
    }
    return {lines,segs,grid,rings:new Map()};
  }
  // Segments passing within r metres of p, with the nearest point on each.
  function near(net,p,r) {
    const out=[],seen=new Set();
    for(let x=Math.floor((p[0]-r)/CELL_M);x<=Math.floor((p[0]+r)/CELL_M);x++)for(let y=Math.floor((p[1]-r)/CELL_M);y<=Math.floor((p[1]+r)/CELL_M);y++)
      for(const s of net.grid.get(x+','+y)||[]) {
        if(seen.has(s.id))continue;seen.add(s.id);
        const d=sub(s.b,s.a),l2=dot(d,d),t=Math.max(0,Math.min(1,dot(sub(p,s.a),d)/l2)),q=[s.a[0]+d[0]*t,s.a[1]+d[1]*t],dist=len(sub(p,q));
        if(dist<=r)out.push({s,t,q,dist});
      }
    return out;
  }
  // Ways one may drive along a segment: towards b unless one-way against, towards a unless one-way.
  const ways=(s,ignoreOneway)=>{const d=unit(sub(s.b,s.a)),out=[];if(ignoreOneway||s.line.oneway!==-1)out.push({dir:d,forward:true});if(ignoreOneway||s.line.oneway!==1)out.push({dir:[-d[0],-d[1]],forward:false});return out;};

  // Where the car is: the road segment nearest to the position whose driving direction agrees with the heading (degrees clockwise from north).
  function match(net,headingDeg,{ignoreOneway=false}={}) {
    const h=headingDeg*DEG,f=[Math.sin(h),Math.cos(h)];let best=null;
    for(const c of near(net,[0,0],MATCH_M))for(const w of ways(c.s,ignoreOneway)) {
      const a=Math.abs(turn(f,w.dir));if(a>45*DEG)continue;
      const score=c.dist+a/DEG*.25-RANK[c.s.line.cls]*.4;
      if(!best||score<best.score)best={score,s:c.s,q:c.q,forward:w.forward,cls:c.s.line.cls};
    }
    return best;
  }
  // Drives along the network from a matched point: to the end of each segment, then onto the continuation turning least (same class preferred),
  // never more than 65 deg (beyond that the way on is a choice the map cannot know). Returns points with distance and class.
  function walk(net,start,reach,{ignoreOneway=false,rings=true}={}) {
    let s=start.s,forward=start.forward,p=start.q,dist=0;const pts=[{p,d:0,cls:s.line.cls,layer:s.line.layer}];
    // Starting on a roundabout, the ring is the road itself: it is not reported (centre too close to the start).
    for(let guard=0;guard<400&&dist<reach;guard++) {
      const end=forward?s.b:s.a,dir=unit(sub(end,p));
      dist+=len(sub(end,p));p=end;pts.push({p,d:dist,cls:s.line.cls,layer:s.line.layer});
      const cand=[];
      for(const c of near(net,p,SNAP_M)) {
        if(c.s===s)continue;
        for(const w of ways(c.s,ignoreOneway)) {
          const target=w.forward?c.s.b:c.s.a;if(len(sub(target,c.q))<.3)continue;
          const a=turn(dir,w.dir),sameLine=c.s.line===s.line&&c.s.i===s.i+(forward?1:-1);
          cand.push({c,w,a,score:Math.abs(a)/DEG+(sameLine?-50:0)+(c.s.line.cls===s.line.cls?0:12)+c.dist*2});
        }
      }
      // Entering a one-way ring (a roundabout is entered turning right, often more than the walk allows): stop at its edge.
      if(rings) {
        for(const x of cand.filter(x=>x.c.s.line.oneway&&x.c.s.line!==s.line&&x.a<20*DEG)) {
          // Each one-way segment is tried once per plan: in a town of one-way streets the walk meets the same ones again and again.
          const key=x.c.s.id+(x.w.forward?'+':'-');if(!net.rings.has(key))net.rings.set(key,ringAt(net,x.c.s,x.w.forward,x.c.q));const ring=net.rings.get(key);
          if(ring&&!(len(sub(start.q,ring.centre))<ring.radius+6)){pts.ring=ring;pts.ringAt=dist;return pts;}
        }
      }
      const ok=cand.filter(x=>Math.abs(x.a)<=65*DEG).sort((x,y)=>x.score-y.score);
      if(!ok.length)break;
      const next=ok[0];s=next.c.s;forward=next.w.forward;
      if(len(sub(next.c.q,p))>.01){dist+=len(sub(next.c.q,p));p=next.c.q;}
    }
    return pts;
  }
  // A roundabout through this one-way segment: follow the leftmost way at every node; a closed loop of 30-450 m, nearly round (radius 5-60 m,
  // spread within half of it), turning a full circle anticlockwise without any corner over 50 deg, is a roundabout. Its centre, mean radius and the roads leaving it (attachment points) are returned.
  function ringAt(net,s0,forward0,p0) {
    let s=s0,forward=forward0,p=p0,total=0,length=0,sharpest=0;const pts=[p0];
    for(let guard=0;guard<120;guard++) {
      const end=forward?s.b:s.a,dir=unit(sub(end,p));length+=len(sub(end,p));p=end;pts.push(p);
      if(length>450)return null;
      let best=null;
      for(const c of near(net,p,SNAP_M)) {
        if(c.s===s||!c.s.line.oneway)continue;
        for(const w of ways(c.s,false)) {
          const target=w.forward?c.s.b:c.s.a;if(len(sub(target,c.q))<.3)continue;
          const a=turn(dir,w.dir);if(a<-25*DEG||a>110*DEG)continue;
          if(!best||a>best.a)best={c,w,a};
        }
      }
      if(!best)return null;
      total+=best.a;sharpest=Math.max(sharpest,Math.abs(best.a));s=best.c.s;forward=best.w.forward;
      if(length>25&&pts.length>4&&(s===s0||len(sub(p,p0))<4))break;
      if(guard===119)return null;
    }
    // A block of one-way streets also closes anticlockwise, but with square corners: a roundabout bends a little at every node.
    if(length<30||total<250*DEG||total>460*DEG||sharpest>50*DEG)return null;
    const c=[0,0];for(const q of pts){c[0]+=q[0]/pts.length;c[1]+=q[1]/pts.length;}
    const r=pts.map(q=>len(sub(q,c))),mean=r.reduce((a,b)=>a+b,0)/r.length;
    if(mean<5||mean>60||(Math.max(...r)-Math.min(...r))/mean>.5)return null;
    // Roads leaving the ring: segments touching it whose direction points away from the centre.
    const exits=[];
    for(const q of pts)for(const n of near(net,q,SNAP_M)) {
      if(Math.abs(len(sub(n.s.a,c))-mean)<mean*.35+2&&Math.abs(len(sub(n.s.b,c))-mean)<mean*.35+2)continue; // the ring itself
      const far=len(sub(n.s.a,c))>len(sub(n.s.b,c))?n.s.a:n.s.b;if(len(sub(far,c))<mean+4)continue;
      const at=Math.atan2(n.q[1]-c[1],n.q[0]-c[0]);
      if(!exits.some(e=>Math.abs(Math.atan2(Math.sin(e-at),Math.cos(e-at)))<25*DEG))exits.push(at);
    }
    return {centre:c,radius:mean,exits};
  }
  // Side roads along a path: other segments touching it (looked for every 3 m, a junction is not always a vertex of the tiles' simplified lines)
  // whose direction leaves it by more than 25 deg, on the same level (a bridge is not a junction). Merged within 15 m.
  function junctions(net,path) {
    const found=[];
    for(let i=1;i<path.length;i++) {
      const a=path[i-1],{layer}=path[i],span=path[i].d-a.d,f=unit(sub(path[i].p,a.p));if(span<.01)continue;
      for(let k=1,n=Math.max(1,Math.ceil(span/3));k<=n;k++){
      const t=k/n,p=[a.p[0]+(path[i].p[0]-a.p[0])*t,a.p[1]+(path[i].p[1]-a.p[1])*t],d=a.d+span*t;
      for(const c of near(net,p,SNAP_M)) {
        if(c.s.line.layer!==layer)continue;
        for(const end of [c.s.a,c.s.b]) {
          const b=sub(end,c.q);if(len(b)<4)continue;
          const a=turn(f,unit(b));if(Math.abs(a)<25*DEG||Math.abs(a)>155*DEG)continue;
          found.push({d:d+dot(sub(c.q,p),f),side:a>0?'left':'right',cls:c.s.line.cls});
        }
      }}
    }
    const out=[];
    for(const j of found.sort((x,y)=>x.d-y.d)) {
      const last=out[out.length-1];
      if(last&&j.d-last.d<15){last[j.side]=true;if(RANK[j.cls]>RANK[last.cls])last.cls=j.cls;continue;}
      out.push({d:j.d,left:j.side==='left',right:j.side==='right',cls:j.cls});
    }
    return out.map(j=>({...j,d:Math.round(j.d*10)/10}));
  }
  // A point and the direction of travel at a distance along a path.
  function along(path,d) {
    for(let i=1;i<path.length;i++)if(path[i].d>=d||i===path.length-1){const a=path[i-1],b=path[i],t=b.d>a.d?Math.max(0,Math.min(1,(d-a.d)/(b.d-a.d))):0;
      return {p:[a.p[0]+(b.p[0]-a.p[0])*t,a.p[1]+(b.p[1]-a.p[1])*t],dir:unit(sub(b.p,a.p)),cls:b.cls};}
    return null;
  }
  // Kind of place every STEP_M metres along the path (buildings within ZONE_RADIUS_M, landuse there), with the class of the road at that point.
  function zonesAlong(path,{buildings=[],landuse=[]},origin,classify) {
    const WB=root.WaveBuildings,end=path[path.length-1]?.d??0,start=path[0]?.d??0;
    const prints=WB.collect(buildings,origin,{radius:REACH_M+ZONE_RADIUS_M+50,max:6000}).map(b=>{
      let cx=0,cy=0,a=0;for(let i=0;i<b.outer.length;i++){const [x1,y1]=b.outer[i],[x2,y2]=b.outer[(i+1)%b.outer.length];a+=x1*y2-x2*y1;cx+=x1;cy+=y1;}
      return {c:[cx/b.outer.length,cy/b.outer.length],area:Math.abs(a/2)};});
    // Landuse polygons can be large and repeated in every tile: only those whose box (in degrees) meets the path's box are projected.
    const m=WB.metersPerDegree(origin.lat),xs=path.map(q=>q.p[0]),ys=path.map(q=>q.p[1]);
    const box=[origin.lon+Math.min(...xs)/m.east,origin.lon+Math.max(...xs)/m.east,origin.lat+Math.min(...ys)/m.north,origin.lat+Math.max(...ys)/m.north];
    const polys=[];
    for(const f of landuse){const cls=f?.properties?.class,g=f?.geometry;if(!cls||!g)continue;
      for(const poly of g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[]){
        const ring=poly[0]||[];let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
        for(const q of ring){if(q[0]<x0)x0=q[0];if(q[0]>x1)x1=q[0];if(q[1]<y0)y0=q[1];if(q[1]>y1)y1=q[1];}
        if(x1<box[0]||x0>box[1]||y1<box[2]||y0>box[3])continue;
        polys.push({cls,ring:ring.map(q=>WB.project(q[0],q[1],origin))});
      }}
    const inside=(x,y,ring)=>{let c=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c;}return c;};
    const out=[];
    for(let d=Math.ceil(start/STEP_M)*STEP_M;d<=end;d+=STEP_M) {
      const at=along(path,d);if(!at)continue;
      let n=0,area=0;for(const b of prints)if(len(sub(b.c,at.p))<ZONE_RADIUS_M){n++;area+=b.area;}
      const land=[...new Set(polys.filter(q=>q.ring.length>2&&inside(at.p[0],at.p[1],q.ring)).map(q=>q.cls))];
      // classifyZone's thresholds are for 150 m: the count scales with the area.
      out.push({d,zone:classify({buildings:n*2.25,coverage:area/(Math.PI*ZONE_RADIUS_M*ZONE_RADIUS_M),landuse:land,road:at.cls})});
    }
    // A single sample different from both neighbours is noise.
    for(let i=1;i+1<out.length;i++)if(out[i-1].zone===out[i+1].zone&&out[i].zone!==out[i-1].zone)out[i].zone=out[i-1].zone;
    const spans=[];
    for(const z of out){const last=spans[spans.length-1];if(last&&last.zone===z.zone)last.d1=z.d+STEP_M/2;else spans.push({d0:z.d-STEP_M/2,d1:z.d+STEP_M/2,zone:z.zone});}
    return spans;
  }
  // Everything the scene needs, from the map's features around the car (`geo` {lon,lat,heading}). Null without a road under the car.
  function plan({roads=[],buildings=[],landuse=[]},geo,classify) {
    if(!root.WaveBuildings||!geo||!Number.isFinite(geo.lon)||!Number.isFinite(geo.lat)||!Number.isFinite(geo.heading))return null;
    const origin={lon:geo.lon,lat:geo.lat},net=network(roads,origin);
    const start=match(net,geo.heading)||match(net,geo.heading,{ignoreOneway:true});if(!start)return null;
    const ahead=walk(net,start,REACH_M);
    // Behind: the same road driven the other way, so what the car has just passed is there too (one-way rules do not apply backwards).
    const back=walk(net,{...start,forward:!start.forward},BACK_M,{ignoreOneway:true,rings:false});
    const path=[...back.slice(1).reverse().map(q=>({...q,d:-q.d})),...ahead];
    const ring=ahead.ring?roundabout(ahead.ring,ahead.ringAt,path):null;
    // The plan reaches past a roundabout by its diameter: what lies beyond depends on the exit taken, which the map cannot tell.
    const reach=ring?ring.d+ring.radius*2+10:ahead[ahead.length-1].d;
    const js=junctions(net,path).filter(j=>j.d>-BACK_M&&j.d<reach&&(!ring||j.d<ring.d-ring.radius-6));
    return {roadClass:start.cls,reach:Math.round(reach),back:-Math.round(back[back.length-1].d),junctions:js,roundabout:ring,
      zones:classify?zonesAlong(path,{buildings,landuse},origin,classify):[],length:path.length};
  }
  // The ring seen from the car arriving at it: centre and exits in the frame of the direction of arrival (x = left, z = ahead), exits as angles there.
  function roundabout(ring,d,path) {
    const at=along(path,d);if(!at)return null;
    const f=at.dir,l=[-f[1],f[0]],local=v=>[dot(v,l),dot(v,f)],c=local(sub(ring.centre,at.p));
    const exits=ring.exits.map(a=>{const v=local([Math.cos(a),Math.sin(a)]);return Math.round(Math.atan2(v[1],v[0])*1000)/1000;})
      // The road the car arrives on is not an exit.
      .filter(a=>Math.abs(Math.atan2(Math.sin(a+Math.PI/2),Math.cos(a+Math.PI/2)))>35*DEG);
    return {d:Math.round(d*10)/10,radius:Math.round(ring.radius*10)/10,centre:{x:Math.round(c[0]*10)/10,z:Math.round(c[1]*10)/10},exits};
  }
  const api={network,fromLines,near,match,walk,ringAt,junctions,zonesAlong,plan,along,RANK,REACH_M,BACK_M};
  root.WaveRoadPlan=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
