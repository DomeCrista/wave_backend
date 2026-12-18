/* The 3D scene's world built from the map (GUI-054): roads with their real shape and width, markings, pavements, roundabout islands, green and
   land use, buildings (the map's own footprints, the LowPoly_City_01 kit in the free lots along the roads, or both), in metres around an origin
   (x = east, z = -north, y up). The car moves through it: its position is the GPS fix snapped onto the road it drives (WaveRoadPlan network),
   in the lane the camera sees, and carried along the road with the wheel speed between fixes. Nothing stands on a road: buildings of the map
   touching one are left out, the kit's lots are only put where a raster of the roads (and pavements) is free.
   Pure functions plus the three.js layer (createLayer) and the feeder that reads the visible map's tiles. */
(function(root){
  'use strict';
  const RP=()=>root.WaveRoadPlan,WB=()=>root.WaveBuildings;
  // The world is a dome of RADIUS_M around the car, drawn again every REBUILD_M (same origin: what was already there does not move) and fading
  // into the haze at its edge; the roads for snapping the car reach NET_RADIUS_M. The origin of the metres changes only past ORIGIN_RESET_M.
  const RADIUS_M=170,NET_RADIUS_M=320,REBUILD_M=50,ORIGIN_RESET_M=2000,CELL_M=2,SNAP_M=28,ZOOM=15;
  const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]],len=v=>Math.hypot(v[0],v[1]),unit=v=>{const l=len(v)||1;return [v[0]/l,v[1]/l];};
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1],cross=(a,b)=>a[0]*b[1]-a[1]*b[0],DEG=Math.PI/180;
  const hash=(...n)=>{let h=2166136261>>>0;for(const v of n){h^=(v|0)+0x9e3779b9+(h<<6)+(h>>>2);h=Math.imul(h^(h>>>15),2246822507)>>>0;}return h>>>0;};
  const rng=seed=>{let a=seed>>>0;return ()=>{a=(a+0x6d2b79f5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};};
  const pick=(r,list)=>list[Math.floor(r()*list.length)%list.length];
  const weighted=(r,table)=>{const sum=table.reduce((a,[,w])=>a+w,0);let x=r()*sum;for(const [k,w] of table){if((x-=w)<0)return k;}return table[table.length-1][0];};

  // Lanes per direction of travel ([one-way, two-way]), lane width and shoulder by class [D]: OpenMapTiles has no lane count.
  const SPEC=Object.freeze({
    motorway:{lanes:[2,4],lane:3.6,shoulder:1.8,edge:true,centre:false},trunk:{lanes:[2,2],lane:3.5,shoulder:.9,edge:true,centre:true},
    primary:{lanes:[2,2],lane:3.4,shoulder:.4,edge:true,centre:true},secondary:{lanes:[2,2],lane:3.2,shoulder:.3,edge:true,centre:true},
    tertiary:{lanes:[1,2],lane:3.1,shoulder:.2,edge:false,centre:true},minor:{lanes:[1,2],lane:2.9,shoulder:.1,edge:false,centre:false},
    service:{lanes:[1,1],lane:3,shoulder:0,edge:false,centre:false}});
  const PAVEMENT_M=2,PAVED=new Set(['primary','secondary','tertiary','minor']),RING_HALF_M=3.6,DASH=[4.5,12];
  function spec(line) {
    const s=SPEC[line.cls]||SPEC.minor,lanes=line.ring?2:line.oneway?s.lanes[0]:s.lanes[1],carriage=lanes*s.lane;
    return {lanes,lane:s.lane,half:line.ring?RING_HALF_M:carriage/2+s.shoulder,carriage,edge:s.edge&&!line.ring,centre:!line.oneway&&s.centre&&lanes>=2,separators:!!line.oneway&&lanes>1&&!line.ring};
  }
  // A stable key per road (its first point in degrees): the same road gets the same random choices whatever the origin of the build.
  const keyOf=f=>{const g=f?.geometry,c=g?.type==='LineString'?g.coordinates[0]:g?.type==='MultiLineString'?g.coordinates[0]?.[0]:null;return c?`${f.properties?.class}:${c[0].toFixed(5)},${c[1].toFixed(5)}`:'';};
  const keyHash=k=>{let h=7;for(let i=0;i<k.length;i++)h=Math.imul(h^k.charCodeAt(i),16777619)>>>0;return h;};

  // Roads of the map in metres, tunnels left out (they run under what is drawn), with their width and markings.
  function roadNetwork(features,origin,radius=NET_RADIUS_M,center=[0,0]) {
    const kept=(features||[]).filter(f=>{const p=f?.properties||{};return p.brunnel!=='tunnel'&&!(Number(p.layer)<0);})
      .map(f=>({f,k:keyOf(f)})).sort((a,b)=>a.k<b.k?-1:a.k>b.k?1:0);
    const net=RP().network(kept.map(x=>x.f),origin,radius,center);
    // network() keeps the order of the features it is given, one line per part: carry the keys over.
    let i=0;for(const line of net.lines){while(i<kept.length&&!sameStart(kept[i].f,line,origin))i++;line.key=kept[i]?.k??`#${line.id}`;}
    net.maxHalf=0;
    for(const line of net.lines){Object.assign(line,spec(line));line.pavement=0;line.cum=[0];for(let k=1;k<line.pts.length;k++)line.cum.push(line.cum[k-1]+len(sub(line.pts[k],line.pts[k-1])));line.length=line.cum[line.cum.length-1];net.maxHalf=Math.max(net.maxHalf,line.half);}
    return net;
  }
  const sameStart=(f,line,origin)=>{const g=f.geometry,parts=g.type==='LineString'?[g.coordinates]:g.coordinates;return parts.some(p=>{const q=WB().project(p[0][0],p[0][1],origin);return Math.abs(q[0]-line.pts[0][0])<.01&&Math.abs(q[1]-line.pts[0][1])<.01;});};
  // Is p on the carriageway of a road other than `self`? A piece of the same road from another tile (parallel and within 1.2 m) does not count.
  function onOtherRoad(net,p,self,dir,margin) {
    for(const c of RP().near(net,p,net.maxHalf+margin+.01)) {
      if(c.s.line===self||c.s.line.layer!==(self?.layer??0))continue;
      if(dir&&c.dist<1.2&&Math.abs(cross(unit(sub(c.s.b,c.s.a)),dir))<.34)continue;
      if(c.dist<c.s.line.half+margin)return true;
    }
    return false;
  }
  const onAnyRoad=(net,p,margin)=>RP().near(net,p,net.maxHalf+margin+.01).some(c=>c.s.line.layer===0&&c.dist<c.s.line.half+margin);
  // Roundabouts of the network (WaveRoadPlan.ringAt), each once, and their ring lines marked.
  function roundabouts(net) {
    const rings=[],first=new Map();for(const s of net.segs)if(!first.has(s.line))first.set(s.line,s);
    for(const line of net.lines){
      if(!line.oneway||line.cls==='service'||line.cls==='motorway')continue;
      const s=first.get(line);if(!s)continue;
      const r=RP().ringAt(net,s,line.oneway===1,s.a);
      if(r&&!rings.some(x=>len(sub(x.centre,r.centre))<8))rings.push(r);
    }
    for(const line of net.lines)for(const r of rings)if(line.oneway&&line.pts.every(p=>Math.abs(len(sub(p,r.centre))-r.radius)<r.radius*.35+2))line.ring=true;
    for(const line of net.lines)if(line.ring){Object.assign(line,spec(line));net.maxHalf=Math.max(net.maxHalf,line.half);}
    return rings.map(r=>({centre:r.centre,radius:r.radius,island:Math.max(1.5,r.radius-RING_HALF_M-.3),exits:r.exits}));
  }

  // Geometry lists: flat triangles in metres (east, y, north), turned into three.js buffers by the layer.
  const mesh=()=>({pos:[],col:[],nor:[]});
  const P3=(p,y)=>[p[0],y,-p[1]];
  // One triangle in three.js coordinates, wound so that it faces along N (front face from the side the normal points to).
  function tri3(pos,nor,col,A,B,C,N,color) {
    const u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]],v=[C[0]-A[0],C[1]-A[1],C[2]-A[2]],g=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
    for(const p of g[0]*N[0]+g[1]*N[1]+g[2]*N[2]<0?[A,C,B]:[A,B,C]){pos.push(...p);nor.push(...N);if(color)col.push(...color);}
  }
  const UP=[0,1,0];
  function flat(m,a,b,c,d,y,color) {tri3(m.pos,m.nor,m.col,P3(a,y),P3(b,y),P3(c,y),UP,color);tri3(m.pos,m.nor,m.col,P3(a,y),P3(c,y),P3(d,y),UP,color);}
  function wall(m,a,b,y0,y1,color) {const n=unit([b[1]-a[1],-(b[0]-a[0])]),N=[n[0],0,-n[1]];tri3(m.pos,m.nor,m.col,P3(a,y0),P3(b,y0),P3(b,y1),N,color);tri3(m.pos,m.nor,m.col,P3(a,y0),P3(b,y1),P3(a,y1),N,color);}
  function disc(m,c,r,y,color,n=12) {for(let i=0;i<n;i++){const t0=i/n*Math.PI*2,t1=(i+1)/n*Math.PI*2;tri3(m.pos,m.nor,m.col,P3(c,y),P3([c[0]+Math.cos(t1)*r,c[1]+Math.sin(t1)*r],y),P3([c[0]+Math.cos(t0)*r,c[1]+Math.sin(t0)*r],y),UP,color);}}
  // A strip along a segment between two lateral offsets (+ = left of a->b).
  const strip=(a,b,o0,o1)=>{const f=unit(sub(b,a)),l=[-f[1],f[0]],at=(p,o)=>[p[0]+l[0]*o,p[1]+l[1]*o];return [at(a,o0),at(b,o0),at(b,o1),at(a,o1)];};
  const COLORS={pavement:[.66,.67,.69],kerb:[.78,.79,.8],grass:[.36,.55,.24]};
  const LAND={grass:[.44,.62,.3],park:[.42,.62,.3],wood:[.3,.48,.22],forest:[.3,.48,.22],farmland:[.66,.68,.42],wetland:[.42,.55,.42],sand:[.82,.76,.58],
    residential:[.6,.6,.57],commercial:[.62,.6,.58],retail:[.62,.6,.58],industrial:[.58,.56,.52],cemetery:[.45,.58,.36],pitch:[.4,.62,.32],playground:[.6,.55,.42],school:[.62,.6,.55]};
  const GREEN=new Set(['grass','park','wood','forest','cemetery','pitch','wetland']);
  const WATER=[.25,.47,.66],WATERWAY_M=Object.freeze({river:12,canal:7,stream:3,drain:1.6,ditch:1.2});

  // Distance from p to the segment a-b.
  const segDist=(p,a,b)=>{const d=sub(b,a),l2=dot(d,d)||1,t=Math.max(0,Math.min(1,dot(sub(p,a),d)/l2));return len(sub(p,[a[0]+d[0]*t,a[1]+d[1]*t]));};
  // A generator (the build is cut in slices, see buildSliced): yields after each road.
  function* surfaces(net,rings,urbanAt,center=[0,0],radius=Infinity) {
    const asphalt=mesh(),marks=mesh(),walk=mesh(),islands=mesh(),inDome=(a,b)=>segDist(center,a,b)<=radius+15;
    for(const line of net.lines) {
      const y=line.layer>0?.002:0;
      for(let k=0;k+1<line.pts.length;k++){const a=line.pts[k],b=line.pts[k+1];if(len(sub(b,a))<.01||!inDome(a,b))continue;flat(asphalt,...strip(a,b,-line.half,line.half),y);}
      for(const p of line.pts)if(len(sub(p,center))<=radius+15)disc(asphalt,p,line.half,y,null,10);
      // Markings, cut in 1.5 m pieces: dashes by distance along the road, none where another road's carriageway is (junction mouths).
      const lines=[];
      if(line.centre)lines.push({o:0,w:.12,dash:true});
      if(line.edge)for(const s of [-1,1])lines.push({o:s*(line.carriage/2-.12),w:.15,dash:false});
      if(line.separators)for(let k=1;k<line.lanes;k++)lines.push({o:-line.carriage/2+k*line.lane,w:.12,dash:true});
      // Pavements where the road runs through built-up land (judged per 1.5 m piece: a long road can leave the town).
      const pavedClass=PAVED.has(line.cls)&&!line.ring&&line.layer===0;
      for(let k=0;k+1<line.pts.length;k++){
        const a=line.pts[k],b=line.pts[k+1],L=len(sub(b,a));if(L<.01||!inDome(a,b))continue;const f=unit(sub(b,a)),l=[-f[1],f[0]];
        for(let s=0;s<L;s+=1.5){
          const e=Math.min(L,s+1.5),pa=[a[0]+f[0]*s,a[1]+f[1]*s],pb=[a[0]+f[0]*e,a[1]+f[1]*e],mid=[(pa[0]+pb[0])/2,(pa[1]+pb[1])/2],along=line.cum[k]+(s+e)/2;
          for(const m of lines){
            if(m.dash&&along%DASH[1]>=DASH[0])continue;
            const q=[mid[0]+l[0]*m.o,mid[1]+l[1]*m.o];if(onOtherRoad(net,q,line,f,.6))continue;
            flat(marks,...strip(pa,pb,m.o-m.w/2,m.o+m.w/2),y+.02);
          }
          if(pavedClass&&urbanAt(mid))for(const side of [1,-1]){
            line.pavement=PAVEMENT_M;
            const o0=side*(line.half+.02),o1=side*(line.half+PAVEMENT_M),q=[mid[0]+l[0]*side*(line.half+PAVEMENT_M/2),mid[1]+l[1]*side*(line.half+PAVEMENT_M/2)];
            if(onOtherRoad(net,q,line,f,.3)||rings.some(r=>len(sub(q,r.centre))<r.island+.5))continue;
            // Top of the pavement and its kerb along the road (materials are double-sided: winding does not matter).
            const [p0,p1,p2,p3]=strip(pa,pb,o0,o1);flat(walk,p0,p1,p2,p3,.12,COLORS.pavement);wall(walk,p0,p1,0,.12,COLORS.kerb);
          }
        }
      }
      yield;
    }
    for(const r of rings.filter(r=>len(sub(r.centre,center))<radius+r.radius)){disc(islands,r.centre,r.island,.15,COLORS.grass,40);for(let i=0;i<40;i++){const t0=i/40*Math.PI*2,t1=(i+1)/40*Math.PI*2,at=t=>[r.centre[0]+Math.cos(t)*r.island,r.centre[1]+Math.sin(t)*r.island];wall(islands,at(t0),at(t1),0,.15,COLORS.kerb);}}
    return {asphalt,marks,walk,islands};
  }

  // The roads of a road graph (WaveRoadGraph, GUI-055): carriageways along the smoothed centre lines, junctions as shapes of their own with
  // rounded corners, roundabouts as a ring around an island with its kerb, markings on the smooth lines (centre, edges, lanes, the ring's
  // edges, give way at the entries, zebra crossings where the map has one), pavements with kerbs in built-up land, also round the corners.
  // Shapes that need triangulating (junctions, rings, islands) come as `polys`, done by the layer. A generator, like surfaces().
  const ZEBRA={bar:.5,gap:.6,length:3},GIVE_WAY=[.5,.5];
  function* graphSurfaces(graph,net,urbanAt,center=[0,0],radius=Infinity) {
    const RG=root.WaveRoadGraph,asphalt=mesh(),marks=mesh(),walk=mesh(),islands=mesh(),polys=[];
    const near=p=>len(sub(p,center))<=radius+30,yOf=layer=>layer>0?.002*layer:0,lineOf=new Map(net.lines.map(l=>[l.edgeId,l]));
    // A quad strip along a slice of centre line between lateral offsets o0..o1, from s=a to s=b (metres along the edge).
    const band=(m,sl,o0,o1,y,from=-Infinity,to=Infinity,color=null)=>{
      for(let i=0;i+1<sl.p.length;i++){
        const s0=sl.s[i],s1=sl.s[i+1],a=Math.max(s0,from),b=Math.min(s1,to);if(b-a<.01)continue;
        if(!near(sl.p[i])&&!near(sl.p[i+1]))continue;
        const f0=(a-s0)/((s1-s0)||1),f1=(b-s0)/((s1-s0)||1),P=f=>[sl.p[i][0]+(sl.p[i+1][0]-sl.p[i][0])*f,sl.p[i][1]+(sl.p[i+1][1]-sl.p[i][1])*f],
          N=f=>[sl.l[i][0]+(sl.l[i+1][0]-sl.l[i][0])*f,sl.l[i][1]+(sl.l[i+1][1]-sl.l[i][1])*f],pa=P(f0),pb=P(f1),na=N(f0),nb=N(f1),at=(p,n,o)=>[p[0]+n[0]*o,p[1]+n[1]*o];
        flat(m,at(pa,na,o0),at(pb,nb,o0),at(pb,nb,o1),at(pa,na,o1),y,color);
      }
    };
    // A line of markings along a slice: solid, or dashed by distance along the edge ([on, period]).
    const marking=(sl,o,w,y,dash=null)=>{
      if(!dash){band(marks,sl,o-w/2,o+w/2,y);return;}
      const s0=sl.s[0],s1=sl.s[sl.s.length-1];for(let k=Math.floor(s0/dash[1]);k*dash[1]<s1;k++)band(marks,sl,o-w/2,o+w/2,y,k*dash[1],k*dash[1]+dash[0]);
    };
    // A polyline with its normals (mean of the segments around each point), turned to the side away from `away`.
    const sideOf=(pts,away)=>pts.map((p,i)=>{const a=pts[Math.max(0,i-1)],b=pts[Math.min(pts.length-1,i+1)],d=unit(sub(b,a)),n=[-d[1],d[0]];return dot(n,sub(p,away))<0?[-n[0],-n[1]]:n;});
    // Pavement and kerb outside a kerb line (corners of junctions, dead ends).
    const kerbAlong=(pts,away,y)=>{
      const n=sideOf(pts,away);
      for(let i=0;i+1<pts.length;i++){
        const a=pts[i],b=pts[i+1];if(len(sub(b,a))<.01||(!near(a)&&!near(b)))continue;
        const a1=[a[0]+n[i][0]*PAVEMENT_M,a[1]+n[i][1]*PAVEMENT_M],b1=[b[0]+n[i+1][0]*PAVEMENT_M,b[1]+n[i+1][1]*PAVEMENT_M],mid=[(a1[0]+b1[0]+a[0]+b[0])/4,(a1[1]+b1[1]+a[1]+b[1])/4];
        if(onAnyRoad(net,mid,.2))continue;
        flat(walk,a,b,b1,a1,y+.12,COLORS.pavement);wall(walk,a,b,y,y+.12,COLORS.kerb);
      }
    };
    const paved=e=>PAVED.has(e.cls)&&!e.ramp&&!e.ring?.loop&&e.layer===0;
    let n=0;
    for(const e of graph.edges){
      if(e.ring?.loop||!e.pts.some(near))continue;
      const sl=RG.slice(e,e.trim[0],e.length-e.trim[1]);if(sl.p.length<2)continue;
      const y=yOf(e.layer),line=lineOf.get(e.id);
      band(asphalt,sl,-e.half,e.half,y);
      // Markings stop a little before the junction (where its own shape begins).
      if(e.centre)marking(sl,0,.12,y+.02,DASH);
      if(e.edge)for(const s of [-1,1])marking(sl,s*(e.carriage/2-.12),.15,y+.02);
      if(e.separators)for(let k=1;k<e.lanes;k++)marking(sl,-e.carriage/2+k*e.lane,.12,y+.02,DASH);
      // Pavements where the road runs through built-up land, judged every 6 m (a long road can leave the town).
      if(paved(e)&&line)for(let s=sl.s[0];s<sl.s[sl.s.length-1];s+=6){
        const m=RG.at(e,0,s+3);if(!near(m.p)||!urbanAt(m.p))continue;line.pavement=PAVEMENT_M;
        for(const side of [1,-1]){
          const q=[m.p[0]-m.d[1]*side*(e.half+PAVEMENT_M/2),m.p[1]+m.d[0]*side*(e.half+PAVEMENT_M/2)];if(onOtherRoad(net,q,line,m.d,.3))continue;
          const [o0,o1]=side>0?[e.half,e.half+PAVEMENT_M]:[-e.half-PAVEMENT_M,-e.half];band(walk,sl,o0,o1,y+.12,s,s+6,COLORS.pavement);
          // The kerb: a wall along the edge of the carriageway.
          const k0=RG.at(e,0,Math.max(sl.s[0],s)),k1=RG.at(e,0,Math.min(sl.s[sl.s.length-1],s+6)),off=(p,d)=>[p[0]-d[1]*side*e.half,p[1]+d[0]*side*e.half];wall(walk,off(k0.p,k0.d),off(k1.p,k1.d),y,y+.12,COLORS.kerb);
        }
      }
      if(++n%25===0)yield;
    }
    for(const j of graph.junctions){
      if(!near(j.p))continue;
      const y=Math.max(...j.arms.map(a=>yOf(a.edge.layer)));
      polys.push({outer:j.outline,holes:[],y,kind:'asphalt'});
      if(j.ring||!j.arms.some(a=>paved(a.edge))||!urbanAt(j.p))continue;
      for(const c of j.corners)if(!c.open&&c.pts.length>1)kerbAlong(c.pts,j.p,y);
    }
    yield;
    for(const r of graph.rings){
      if(!r.loop||len(sub(r.centre,center))>radius+r.radius+30)continue;
      const lp=r.loop,N=Math.max(24,Math.ceil(lp.L/1.2)),at=(s,o)=>lp.off(s,o),ring=(o)=>Array.from({length:N},(_,i)=>at(lp.L*i/N,o));
      polys.push({outer:ring(r.half),holes:[ring(-r.half).reverse()],y:0,kind:'asphalt'});
      polys.push({outer:r.island,holes:[],y:.15,kind:'island',color:COLORS.grass});
      for(let i=0;i<r.island.length;i++)wall(islands,r.island[i],r.island[(i+1)%r.island.length],0,.15,COLORS.kerb);
      // Edge lines: the inner one whole, the outer one broken where the roads come in; give way across each entry.
      const arcLine=(o,w,from,to,dash=null)=>{const span=lp.wrap(to-from)||lp.L;for(let s=0;s<span;s+=dash?dash[1]:1){const a=from+s,b=from+Math.min(span,s+(dash?dash[0]:1));flat(marks,at(a,o-w/2),at(b,o-w/2),at(b,o+w/2),at(a,o+w/2),.02);}};
      arcLine(-(r.half-.25),.15,0,lp.L);
      const gaps=[...(r.gaps||[])].sort((a,b)=>a[0]-b[0]);
      if(!gaps.length)arcLine(r.half-.25,.15,0,lp.L);
      else for(let i=0;i<gaps.length;i++){const from=gaps[i][1],to=gaps[(i+1)%gaps.length][0];if(lp.wrap(to-from)<lp.L*.98)arcLine(r.half-.25,.15,from,to);}
      for(const [a,b] of r.entries||[])arcLine(r.half-.3,.3,a,b,GIVE_WAY);
      if((r.edges[0]?.lanes||1)>1)arcLine(0,.12,0,lp.L,DASH);
      yield;
    }
    // Zebra crossings at the map's crossing nodes: bars along the road, across its carriageway.
    for(const f of graph.features||[]){
      if(f.kind!=='crossing'||!near(f.p))continue;
      const c=RP().near(net,f.p,3).filter(x=>!x.s.line.ring).sort((a,b)=>a.dist-b.dist)[0];if(!c)continue;
      const line=c.s.line,d=unit(sub(c.s.b,c.s.a)),l=[-d[1],d[0]],y=yOf(line.layer)+.021,h=ZEBRA.length/2;
      for(let o=-line.carriage/2+ZEBRA.bar;o<=line.carriage/2-ZEBRA.bar/2;o+=ZEBRA.bar+ZEBRA.gap){
        const p=[c.q[0]+l[0]*o,c.q[1]+l[1]*o],w=ZEBRA.bar/2;
        flat(marks,[p[0]-d[0]*h-l[0]*w,p[1]-d[1]*h-l[1]*w],[p[0]+d[0]*h-l[0]*w,p[1]+d[1]*h-l[1]*w],[p[0]+d[0]*h+l[0]*w,p[1]+d[1]*h+l[1]*w],[p[0]-d[0]*h+l[0]*w,p[1]-d[1]*h+l[1]*w],y);
      }
    }
    return {asphalt,marks,walk,islands,polys};
  }
  // Roundabouts of a road graph in the shape the rest of the build uses (kit lots kept off them, trees on the islands).
  const graphRings=graph=>graph.rings.filter(r=>r.loop).map(r=>({centre:r.centre,radius:r.radius,island:r.islandR,half:r.half,outline:r.island,exits:[]}));

  // Occupancy raster (CELL_M): roads with their pavements and a margin, kept buildings, islands. Lots and trees go only on free cells.
  function raster() {
    const cells=new Set(),key=(x,y)=>`${Math.floor(x/CELL_M)},${Math.floor(y/CELL_M)}`;
    return {cells,mark:(x,y)=>cells.add(key(x,y)),has:(x,y)=>cells.has(key(x,y)),
      // Cells of a rectangle centred on c, `along` its x axis direction, w along it, d across, plus a margin.
      rect(c,along,w,d,margin,fn){const l=[-along[1],along[0]];for(let u=-w/2-margin;u<=w/2+margin+1e-6;u+=CELL_M/2)for(let v=-d/2-margin;v<=d/2+margin+1e-6;v+=CELL_M/2)if(fn(c[0]+along[0]*u+l[0]*v,c[1]+along[1]*u+l[1]*v)===false)return false;return true;}};
  }
  function rasterRoads(occ,net,extra) {
    for(const s of net.segs){
      if(s.line.layer!==0)continue;
      const r=s.line.half+s.line.pavement+extra,x0=Math.min(s.a[0],s.b[0])-r,x1=Math.max(s.a[0],s.b[0])+r,y0=Math.min(s.a[1],s.b[1])-r,y1=Math.max(s.a[1],s.b[1])+r;
      const d=sub(s.b,s.a),l2=dot(d,d)||1;
      for(let x=Math.floor(x0/CELL_M)*CELL_M;x<=x1;x+=CELL_M)for(let y=Math.floor(y0/CELL_M)*CELL_M;y<=y1;y+=CELL_M){
        const c=[x+CELL_M/2,y+CELL_M/2],t=Math.max(0,Math.min(1,dot(sub(c,s.a),d)/l2));
        if(len(sub(c,[s.a[0]+d[0]*t,s.a[1]+d[1]*t]))<r+CELL_M*.71)occ.mark(c[0],c[1]);
      }
    }
  }
  const insidePoly=(x,y,ring)=>{let c=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c;}return c;};
  function rasterPoly(occ,ring,grow=0) {
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;for(const [x,y] of ring){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
    for(let x=Math.floor((x0-grow)/CELL_M)*CELL_M;x<=x1+grow;x+=CELL_M)for(let y=Math.floor((y0-grow)/CELL_M)*CELL_M;y<=y1+grow;y+=CELL_M){
      const c=[x+CELL_M/2,y+CELL_M/2];
      if(insidePoly(c[0],c[1],ring)||(grow>0&&ring.some((p,i)=>{const q=ring[(i+1)%ring.length],d=sub(q,p),l2=dot(d,d)||1,t=Math.max(0,Math.min(1,dot(sub(c,p),d)/l2));return len(sub(c,[p[0]+d[0]*t,p[1]+d[1]*t]))<grow;})))occ.mark(c[0],c[1]);
    }
  }
  // A point and direction at distance s along a line.
  function along(line,s) {
    s=Math.max(0,Math.min(line.length,s));let k=1;while(k<line.cum.length-1&&line.cum[k]<s)k++;
    const a=line.pts[k-1],b=line.pts[k],t=(s-line.cum[k-1])/((line.cum[k]-line.cum[k-1])||1);return {p:[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t],dir:unit(sub(b,a))};
  }

  // The whole world around `origin` {lon,lat}. features: {roads, buildings, landuse, landcover}. options: buildings 'misto' | 'osm' | 'kit',
  // lib (WaveCity.catalog of city.bin) for the kit, classify (WaveCity.classifyZone), profiles (WaveCity.PROFILES).
  // `center` (metres from the origin): the middle of the dome, where the car is. A generator yielding between pieces of work: build() runs it
  // at once, buildSliced() a few milliseconds per frame, so the scene never stops while a new dome is made.
  function* buildSteps(features,origin,{buildings:mode='misto',lib=null,classify=null,profiles=null,radius=RADIUS_M,center=[0,0]}={}) {
    // Roads: the road graph when there is one (features.graph, WaveRoadGraph.build in this origin), else the map's tiles as in GUI-054.
    const graph=features.graph||null,near2=p=>len(sub(p,center));
    const net=graph?root.WaveRoadGraph.toNetwork(graph,e=>e.pts.some(p=>near2(p)<NET_RADIUS_M)):roadNetwork(features.roads,origin,NET_RADIUS_M,center);yield;
    const rings=graph?graphRings(graph):roundabouts(net);yield;
    // Map buildings: inside the dome, none touching a carriageway (data errors, passages under buildings) or a roundabout island.
    const all=WB().collect(features.buildings||[],origin,{radius:near2([0,0])+radius+60,max:50000}).filter(b=>b.outer.some(p=>near2(p)<radius+10));yield;
    const grid=new Map(),gkey=(x,y)=>`${Math.floor(x/100)},${Math.floor(y/100)}`;
    const keep=b=>{
      for(let i=0;i<b.outer.length;i++){const p=b.outer[i],q=b.outer[(i+1)%b.outer.length],L=len(sub(q,p));
        for(let s=0;s<=L;s+=3){const t=L?s/L:0,x=[p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t];if(RP().near(net,x,net.maxHalf).some(c=>c.s.line.layer===0&&c.dist<c.s.line.half-.3))return false;}}
      return !rings.some(r=>insidePoly(r.centre[0],r.centre[1],b.outer));
    };
    const footprints=[];for(let i=0;i<all.length;i++){if(keep(all[i]))footprints.push(all[i]);if(i%40===39)yield;}
    for(const b of footprints){let cx=0,cy=0,a=0;for(let i=0;i<b.outer.length;i++){const [x1,y1]=b.outer[i],[x2,y2]=b.outer[(i+1)%b.outer.length];a+=x1*y2-x2*y1;cx+=x1;cy+=y1;}
      b.centre=[cx/b.outer.length,cy/b.outer.length];b.area=Math.abs(a/2);const k=gkey(...b.centre),g=grid.get(k)||{n:0,area:0};g.n++;g.area+=b.area;grid.set(k,g);}
    // How built-up a place is: map buildings in the 3 x 3 cells of 100 m around it (about the 150 m circle classifyZone was made for).
    const statsAt=p=>{let n=0,area=0;const cx=Math.floor(p[0]/100),cy=Math.floor(p[1]/100);for(let x=cx-1;x<=cx+1;x++)for(let y=cy-1;y<=cy+1;y++){const g=grid.get(`${x},${y}`);if(g){n+=g.n;area+=g.area;}}return {buildings:n*.785,coverage:area/90000};};
    const urbanMemo=new Map(),urbanAt=p=>{const k=gkey(...p);if(!urbanMemo.has(k)){const s=statsAt(p);urbanMemo.set(k,s.coverage>=.03||s.buildings>=10);}return urbanMemo.get(k);};
    const surf=graph?yield* graphSurfaces(graph,net,urbanAt,center,radius):yield* surfaces(net,rings,urbanAt,center,radius);
    // Land use and land cover, drawn flat under everything.
    const land=[];
    for(const f of [...(features.landcover||[]),...(features.landuse||[])]){
      const cls=f?.properties?.class,subclass=f?.properties?.subclass,color=LAND[cls]||LAND[subclass],g=f?.geometry;if(!color||!g)continue;
      for(const poly of g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[]){
        const rings2=poly.map(r=>r.map(q=>WB().project(q[0],q[1],origin)));if(!rings2[0]||rings2[0].length<3)continue;
        let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;for(const [x,y] of rings2[0]){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
        if(x1<center[0]-radius||x0>center[0]+radius||y1<center[1]-radius||y0>center[1]+radius)continue;
        land.push({cls:GREEN.has(cls)||GREEN.has(subclass)?'green':'use',color,outer:rings2[0],holes:rings2.slice(1)});
      }
    }
    // Water (GUI-055): sea, lakes and wide rivers as the map's shapes, streams and canals as ribbons along their smoothed lines (width by
    // kind [D]: the tiles carry none), under the roads; covered stretches left out. Nothing is built or planted on it.
    const water=[],streams=mesh(),inBox=r=>{let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;for(const [x,y] of r){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}return !(x1<center[0]-radius||x0>center[0]+radius||y1<center[1]-radius||y0>center[1]+radius);};
    for(const f of features.water||[]){
      const g=f?.geometry;if(!g||f.properties?.brunnel==='tunnel')continue;
      for(const poly of g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[]){
        const r2=poly.map(r=>r.map(q=>WB().project(q[0],q[1],origin)));if(!r2[0]||r2[0].length<3||!inBox(r2[0]))continue;
        water.push({outer:r2[0],holes:r2.slice(1),y:-.02,color:WATER});
      }
    }
    const streamLines=[];
    for(const f of features.waterway||[]){
      const g=f?.geometry,w=WATERWAY_M[f?.properties?.class];if(!g||!w||f.properties?.brunnel==='tunnel')continue;
      for(const part of g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[]){
        let pts=part.map(q=>WB().project(q[0],q[1],origin));if(pts.length<2||!inBox(pts))continue;
        if(root.WaveRoadGraph)pts=root.WaveRoadGraph.smooth(pts,{cut:2,minRadius:w});
        streamLines.push({pts,half:w/2});
        for(let k=0;k+1<pts.length;k++){const a=pts[k],b=pts[k+1];if(len(sub(b,a))<.01||segDist(center,a,b)>radius+15)continue;flat(streams,...strip(a,b,-w/2,w/2),-.018,WATER);if(k)disc(streams,a,w/2,-.018,WATER,8);}
      }
    }
    yield;
    const shown=mode==='kit'?[]:footprints;
    const kit=[],trees=[];
    if(lib&&(mode==='kit'||mode==='misto')) {
      const occ=raster();rasterRoads(occ,net,.8);
      for(const r of rings)rasterPoly(occ,Array.from({length:24},(_,i)=>[r.centre[0]+Math.cos(i/24*Math.PI*2)*(r.radius+(r.half??RING_HALF_M)+1),r.centre[1]+Math.sin(i/24*Math.PI*2)*(r.radius+(r.half??RING_HALF_M)+1)]));
      // Mixed: the kit only where the map has no building nearby (not in a house's front garden): map buildings grown by 6 m.
      for(const b of shown)rasterPoly(occ,b.outer,mode==='misto'?6:.5);
      for(const w of water)rasterPoly(occ,w.outer,1);
      for(const s of streamLines)for(let k=0;k+1<s.pts.length;k++){const a=s.pts[k],b=s.pts[k+1],L=len(sub(b,a));for(let d=0;d<=L;d+=CELL_M/2){const p=[a[0]+(b[0]-a[0])*d/(L||1),a[1]+(b[1]-a[1])*d/(L||1)];for(let ox=-s.half-1;ox<=s.half+1;ox+=CELL_M/2)for(let oy=-s.half-1;oy<=s.half+1;oy+=CELL_M/2)occ.mark(p[0]+ox,p[1]+oy);}}
      const tiles=new Set(['road','parking']);
      for(const line of net.lines) {
        if(line.cls==='service'||line.ring||line.layer!==0||line.length<20)continue;
        for(const side of [1,-1]) {
          const r=rng(hash(keyHash(line.key),side+2));
          for(let s=3+r()*6,guard=0;s<line.length-3&&guard<200&&kit.length<900;guard++) {
            const here=along(line,s).p,zone=(classify&&classify({...statsAt(here),road:line.cls}))||'periferia',profile=profiles?.[zone];
            if(!profile){s+=10;continue;}
            let kind=weighted(r,profile.front);if(kind==='field'){s+=15+r()*25;continue;}
            if(kind==='industry')kind=r()<.65?'factory':'tank';
            const list=(lib.byKind[kind]||[]).filter(a=>!tiles.has(a.kind));if(!list.length){s+=6;continue;}
            const a=pick(r,list),set=profile.setback[0]+r()*(profile.setback[1]-profile.setback[0]);
            const at=along(line,s+a.w/2),l=[-at.dir[1],at.dir[0]],off=line.half+line.pavement+set+.6+a.d/2;
            const c=[at.p[0]+l[0]*side*off,at.p[1]+l[1]*side*off];
            if(near2(c)>radius){s+=a.w;continue;}
            if(occ.rect(c,at.dir,a.w,a.d,.6,(x,y)=>!occ.has(x,y))){
              occ.rect(c,at.dir,a.w,a.d,.6,(x,y)=>{occ.mark(x,y);});
              // The street side (+z of the asset) faces the road: towards -l on the left side, +l on the right.
              const face=[-l[0]*side,-l[1]*side];
              (kind==='tree'?trees:kit).push({id:a.id,x:c[0],y:c[1],yaw:Math.atan2(face[0],-face[1])});
              s+=a.w+profile.gap[0]+r()*(profile.gap[1]-profile.gap[0]);
            }else s+=2.5;
          }
          yield;
        }
      }
      // Trees in parks, woods and green areas, on free cells only.
      const treeList=lib.byKind.tree||[];
      for(const g of land)if(g.cls==='green'&&treeList.length&&trees.length<600){
        const r=rng(keyHash(`${g.outer[0][0].toFixed(0)},${g.outer[0][1].toFixed(0)}`));let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;for(const [x,y] of g.outer){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
        const step=g.color===LAND.wood?6:10;
        for(let x=Math.max(x0,center[0]-radius);x<Math.min(x1,center[0]+radius)&&trees.length<600;x+=step)for(let y=Math.max(y0,center[1]-radius);y<Math.min(y1,center[1]+radius)&&trees.length<600;y+=step){
          const p=[x+r()*step*.8,y+r()*step*.8];if(near2(p)>radius||!insidePoly(p[0],p[1],g.outer)||g.holes.some(h=>insidePoly(p[0],p[1],h))||occ.has(p[0],p[1]))continue;
          const t=pick(r,treeList);if(!occ.rect(p,[1,0],t.w*.6,t.d*.6,0,(a,b)=>!occ.has(a,b)))continue;occ.rect(p,[1,0],t.w*.6,t.d*.6,0,(a,b)=>{occ.mark(a,b);});trees.push({id:t.id,x:p[0],y:p[1],yaw:r()*Math.PI*2});
        }
        yield;
      }
      for(const g of rings)if(treeList.length&&g.island>4&&near2(g.centre)<radius){const r=rng(hash(Math.round(g.centre[0]),Math.round(g.centre[1])));for(let n=Math.min(4,Math.floor(g.island/3));n>0;n--){const a=r()*Math.PI*2,d=r()*(g.island-3);trees.push({id:pick(r,treeList).id,x:g.centre[0]+Math.cos(a)*d,y:g.centre[1]+Math.sin(a)*d,yaw:r()*6.28,y0:.15});}}
    }
    return {origin,center,radius,net,rings,surfaces:surf,land,water,streams,buildings:shown,kit,trees,mode,statsAt,source:graph?'graph':'tiles',
      counts:{roads:net.lines.length,junctions:graph?graph.junctions.length:0,rings:rings.length,buildings:shown.length,dropped:all.length-footprints.length,kit:kit.length,trees:trees.length,water:water.length+streamLines.length}};
  }

  function build(...args){const g=buildSteps(...args);let r;while(!(r=g.next()).done);return r.value;}
  // The same build, `budget` ms of work per frame.
  async function buildSliced(features,origin,options,budget=5) {
    const g=buildSteps(features,origin,options);
    for(;;){const t=performance.now();let r;do{r=g.next();}while(!r.done&&performance.now()-t<budget);if(r.done)return r.value;
      await new Promise(res=>(root.requestAnimationFrame||setTimeout)(()=>setTimeout(res,0)));}
  }

  // --- The car on the map's roads ---
  // The road segment the car is on: nearest to p whose way of travel agrees with the heading (one-way respected), or null (off the roads).
  function locate(world,p,headingDeg) {
    if(!world||!Number.isFinite(headingDeg))return null;
    const f=[Math.sin(headingDeg*DEG),Math.cos(headingDeg*DEG)];let best=null;
    for(const c of RP().near(world.net,p,SNAP_M)){
      if(c.s.line.layer!==0&&c.dist>c.s.line.half)continue;
      for(const forward of [true,false]){
        if(c.s.line.oneway===1&&!forward||c.s.line.oneway===-1&&forward)continue;
        const d=unit(forward?sub(c.s.b,c.s.a):sub(c.s.a,c.s.b)),a=Math.abs(Math.atan2(cross(f,d),dot(f,d)));if(a>55*DEG)continue;
        const score=Math.max(0,c.dist-c.s.line.half)*2+c.dist*.3+a/DEG*.3;
        if(!best||score<best.score)best={score,s:c.s,q:c.q,forward};
      }
    }
    return best&&{s:best.s,q:best.q,forward:best.forward};
  }
  // Carries a position along the roads by `dist` metres (negative = backwards), at each node onto the way on turning least (<= 75 deg, 110 onto
  // a roundabout's ring).
  // `prefer(dir, turn)`, optional: a score added to the turn (radians) of each way on, lower wins (the GPS course picks the branch at a junction).
  function advance(world,st,dist,prefer=null) {
    if(!st||!dist)return st;
    let {s,q,forward}=st,left=Math.abs(dist),back=dist<0;
    for(let guard=0;guard<50&&left>1e-6;guard++){
      const fw=forward!==back,end=fw?s.b:s.a,step=len(sub(end,q));
      if(step>=left){const d=unit(sub(end,q));q=[q[0]+d[0]*left,q[1]+d[1]*left];left=0;break;}
      left-=step;q=end;const dir=unit(fw?sub(s.b,s.a):sub(s.a,s.b));let best=null;
      for(const c of RP().near(world.net,q,1.5)){if(c.s===s)continue;for(const f2 of [true,false]){
        if(!back&&(c.s.line.oneway===1&&!f2||c.s.line.oneway===-1&&f2))continue;
        const t=f2?c.s.b:c.s.a;if(len(sub(t,c.q))<.2)continue;const d=unit(sub(t,c.q)),a=Math.abs(Math.atan2(cross(dir,d),dot(dir,d)));
        // Entering a roundabout may take a sharper turn onto its ring.
        if(!(a<=75*DEG||c.s.line.ring&&a<=110*DEG))continue;
        const score=prefer&&!back?prefer(d,a)+.3*a:a;if(!best||score<best.score)best={score,s:c.s,q:c.q,f2};}}
      if(!best)break;
      s=best.s;q=best.q;forward=back?!best.f2:best.f2;
    }
    return {s,q,forward};
  }
  // Where the car is drawn: the snapped point moved across the road into the lane the camera says. lanes: {left, right} = lateral distance of
  // the camera's left and right lines (metres, + = left). Two-way road: the centre line is the left line; one-way: the right edge is the right line.
  // `off` (metres, + = left of the centre line), when given, is used as it is: the scene eases it, so a change of road does not jerk the car across.
  // `dirDeg`, when given: the direction across which the offset is taken (the road's smoothed heading), so a sharp vertex does not swing the car.
  function pose(st,lanes={},off=null,dirDeg=null) {
    if(!st)return null;
    const line=st.s.line,d=Number.isFinite(dirDeg)?[Math.sin(dirDeg*DEG),Math.cos(dirDeg*DEG)]:unit(st.forward?sub(st.s.b,st.s.a):sub(st.s.a,st.s.b)),l=[-d[1],d[0]];
    const leftLine=Number.isFinite(lanes.left)?lanes.left:null,rightLine=Number.isFinite(lanes.right)?lanes.right:null;
    // Road centre line is at the middle of the line in the map; offset measured from it, + = left of the way of travel.
    // The car's lane is the one next to the centre line (two-way) or the rightmost (one-way): its left boundary goes on the camera's left line,
    // else its right boundary on the right line, else the car is in the middle of that lane.
    const leftEdge=line.oneway?-line.carriage/2+line.lane:0,rightEdge=leftEdge-line.lane;
    if(off!==null){return {e:st.q[0]+l[0]*off,n:st.q[1]+l[1]*off,heading:(Math.atan2(d[0],d[1])/DEG+360)%360,line,off};}
    if(leftLine!==null&&leftLine>.3&&leftLine<line.lane+1)off=leftEdge-leftLine;
    else if(rightLine!==null&&rightLine<-.3&&-rightLine<line.lane+1)off=rightEdge-rightLine;
    else off=leftEdge-line.lane/2;
    off=Math.max(-line.half+.9,Math.min(line.half-.9,off));
    return {e:st.q[0]+l[0]*off,n:st.q[1]+l[1]*off,heading:(Math.atan2(d[0],d[1])/DEG+360)%360,line,off};
  }
  // Direction of the road at st, smoothed over 5 m before and after it (no jolt at the vertices of the map's polyline), degrees from north.
  function heading(world,st,span=5) {
    const a=advance(world,st,-span),b=advance(world,st,span),d=sub(b.q,a.q);
    if(len(d)<1){const v=st.forward?sub(st.s.b,st.s.a):sub(st.s.a,st.s.b);return (Math.atan2(v[0],v[1])/DEG+360)%360;}
    return (Math.atan2(d[0],d[1])/DEG+360)%360;
  }
  // The same place on another build of the world (same origin): the segment through the point with the same direction, else null.
  function relocate(world,st) {
    if(!world||!st)return null;
    const d=unit(st.forward?sub(st.s.b,st.s.a):sub(st.s.a,st.s.b));let best=null;
    // The same road (same key) first, then the nearest.
    for(const c of RP().near(world.net,st.q,2.5)){const e=unit(sub(c.s.b,c.s.a)),k=dot(d,e);if(Math.abs(k)<.95)continue;const score=c.dist+(c.s.line.key===st.s.line.key?0:3);if(!best||score<best.score)best={score,s:c.s,q:c.q,forward:k>0};}
    return best&&{s:best.s,q:best.q,forward:best.forward};
  }
  // What comes next on the road (for the dynamic camera): metres to the next side road and to a roundabout, from the walk of WaveRoadPlan.
  function ahead(world,st,reach=60) {
    if(!st)return {junction:null,ring:null};
    const path=RP().walk(world.net,{s:st.s,q:st.q,forward:st.forward},reach),js=RP().junctions(world.net,path).filter(j=>j.d>2);
    return {junction:js[0]?.d??null,ring:path.ring?path.ringAt:null,onRing:!!st.s.line.ring};
  }

  // Replay (GUI-055): the car on the trip's path. step(world, T, opts) with T = {p:[e,n] metres, heading (deg, direction of travel), s (metres
  // driven), stretch} from WaveDrivePath: on the road it is on (direction of travel, one-way respected) in the lane the camera says (`lanes`,
  // as in pose; the lane eases over 0.6 s), else on the path itself. A change of road, of build of the world, or between on and off the road is
  // blended over ~10 m driven (and 1.2 s), never jumped; `jump` (a seek) places the car at once.
  // Returns {e, n, h (deg, direction of travel), snapped, info (ahead), event (what changed, for the diagnosis) | null}.
  const wrap180=a=>((a%360)+540)%360-180;
  // The road the car is on according to the match of the whole trip (T.match = [{key, forward}], the roads of the samples around it): the
  // nearest point of the nearest of those roads, or null.
  function onMatched(world,T) {
    const m=T.match;if(!m?.length||!world?.net)return null;let best=null;
    for(const c of RP().near(world.net,T.p,40)){const w=m.find(x=>x.key===c.s.line.key);if(w&&(!best||c.dist<best.c.dist))best={c,w};}
    return best&&{s:best.c.s,q:best.c.q,forward:best.w.forward};
  }
  function follower() {
    const s={off:null,rs:null,key:undefined,data:null,stretch:null,shown:null,blend:null,info:{junction:null,ring:null,onRing:false},infoAt:-Infinity};
    function step(world,T,{dt=0,lanes={},jump=false,now=0}={}) {
      const st=T.fixed?null:world&&(onMatched(world,T)||(T.match===undefined?locate(world,T.p,T.heading):null));let raw,key,event=null;
      if(T.fixed){raw={e:T.fixed.p[0],n:T.fixed.p[1],h:T.fixed.h};key=T.fixed.key;
        if(world?.net&&(jump||now-s.infoAt>500)){const at=locate(world,T.fixed.p,T.fixed.h);s.info=at?ahead(world,at):{junction:null,ring:null,onRing:false};s.infoAt=now;}}
      else if(st){
        const hr=heading(world,st),want=pose(st,lanes,null,hr).off;
        s.off=jump||!Number.isFinite(s.off)?want:s.off+(want-s.off)*(1-Math.exp(-dt/.6));
        const q=pose(st,{},s.off,hr);raw={e:q.e,n:q.n,h:hr};key=st.s.line.key;
        if(jump||now-s.infoAt>500){s.info=ahead(world,st);s.infoAt=now;}
      }else{raw={e:T.p[0],n:T.p[1],h:T.heading};key=null;s.info={junction:null,ring:null,onRing:false};}
      const ds=Math.abs(T.s-(s.rs??T.s));s.rs=T.s;
      if(jump||!s.shown||T.stretch!==s.stretch)s.blend=null;
      else if(key!==s.key||world!==s.data){const b=s.shown;if(!s.blend)event=key?`road ${key}`:'path';s.blend={e:b.e-raw.e,n:b.n-raw.n,h:wrap180(b.h-raw.h)};}
      s.key=key;s.data=world;s.stretch=T.stretch;
      if(s.blend){const k=Math.exp(-(ds/10+dt/1.2)),b=s.blend;b.e*=k;b.n*=k;b.h*=k;if(Math.hypot(b.e,b.n)<.02&&Math.abs(b.h)<.1)s.blend=null;}
      const b=s.blend||{e:0,n:0,h:0};
      s.shown={e:raw.e+b.e,n:raw.n+b.n,h:(raw.h+b.h+360)%360};
      return {...s.shown,snapped:!!st||!!T.fixed,routed:!!T.fixed,info:s.info,event,blending:!!s.blend};
    }
    return {step,reset(){s.shown=null;s.blend=null;s.off=null;s.rs=null;s.key=undefined;}};
  }

  // Map matching of the whole trip (GUI-055) on a road graph: every MATCH_STEP_M metres of the path (WaveDrivePath) the road the car was on,
  // by Viterbi over the roads near the path. A road scores by how far the path is from it and how well their directions agree (one-way
  // respected); going from one road to the next scores by how much the distance along the roads differs from the distance driven, so the
  // match follows roads that really connect (no jumping onto a parallel road, round the ring of a roundabout, not across its island).
  // net: WaveRoadGraph.toNetwork(graph) of the whole graph; project(lon, lat) -> metres in the graph's origin.
  // Returns {at(stretch, s) -> {key, forward} | null (no road near: the car stays on its path)}.
  const MATCH_STEP_M=5,MATCH_RADIUS_M=30,MATCH_SIGMA_M=7,MATCH_BETA_M=6,MATCH_ANGLE=40*DEG,AGAINST_SCORE=.6,AGAINST_M=40;
  function matchPath(net,graph,path,project) {
    const out=new Map();
    for(const line of net.lines){const e=graph.edges[line.edgeId];if(!e)continue;line.na=e.a;line.nb=e.b;
      (out.get(e.a)||out.set(e.a,[]).get(e.a)).push({line,forward:true,cost:line.length});(out.get(e.b)||out.set(e.b,[]).get(e.b)).push({line,forward:false,cost:line.oneway?line.length*3+AGAINST_M:line.length});}
    // Distances from a node along the roads (one-way respected), up to `max` metres.
    const reach=(start,max)=>{
      const dist=new Map([[start,0]]),open=[[0,start]];
      while(open.length){
        let bi=0;for(let i=1;i<open.length;i++)if(open[i][0]<open[bi][0])bi=i;
        const [d,nd]=open.splice(bi,1)[0];if(d>dist.get(nd))continue;
        for(const {line,forward,cost} of out.get(nd)||[]){const to=forward?line.nb:line.na,dd=d+cost;if(dd<=max&&dd<(dist.get(to)??Infinity)){dist.set(to,dd);open.push([dd,to]);}}
      }
      return dist;
    };
    const stretches=path.stretches.map((st,i)=>{
      const S=[];for(let s=st.sMin;s<st.sMax;s+=MATCH_STEP_M)S.push(s);S.push(st.sMax);
      // Candidates: per sample, the best place on each road (and way along it) near the path.
      const C=S.map(s=>{
        const q=path.along(i,s),p=project(q.lon,q.lat),h=q.heading*DEG,f=[Math.sin(h),Math.cos(h)],best=new Map();
        for(const c of RP().near(net,p,MATCH_RADIUS_M))for(const forward of [true,false]){
          // Against a one-way road: possible (a map error, a carriageway missing from the map) but costly.
          const line=c.s.line,against=!!line.oneway&&!forward;
          const d=unit(forward?sub(c.s.b,c.s.a):sub(c.s.a,c.s.b)),ang=Math.abs(Math.atan2(cross(f,d),dot(f,d)));if(ang>100*DEG)continue;
          const along=line.cum[c.s.i]+len(sub(c.q,c.s.a)),score=-.5*(c.dist/MATCH_SIGMA_M)**2-.5*(ang/MATCH_ANGLE)**2-(against?AGAINST_SCORE:0),k=line.id*2+(forward?1:0);
          if(!best.has(k)||best.get(k).score<score)best.set(k,{line,forward,along,score});
        }
        return [...best.values()].sort((a,b)=>b.score-a.score).slice(0,8);
      });
      // Viterbi.
      const V=C.map(c=>c.map(()=>-Infinity)),B=C.map(c=>c.map(()=>-1));
      C[0].forEach((c,j)=>V[0][j]=c.score);
      for(let t=1;t<S.length;t++){
        const step=S[t]-S[t-1],max=step*3+60;
        C[t-1].forEach((a,i)=>{
          if(V[t-1][i]===-Infinity)return;
          const left=a.forward?a.line.length-a.along:a.along,exit=a.forward?a.line.nb:a.line.na,dist=reach(exit,Math.max(0,max-left));
          C[t].forEach((b,j)=>{
            let route=null;
            if(b.line===a.line&&b.forward===a.forward){const d=a.forward?b.along-a.along:a.along-b.along;if(d>=-3)route=Math.max(0,d);}
            if(route===null){const entry=b.forward?b.line.na:b.line.nb,dd=dist.get(entry);if(dd!==undefined)route=left+dd+(b.forward?b.along:b.line.length-b.along);}
            if(route===null||route>max)return;
            const v=V[t-1][i]-Math.abs(route-step)/MATCH_BETA_M+b.score;if(v>V[t][j]){V[t][j]=v;B[t][j]=i;}
          });
        });
        // Nothing connects (a road missing from the map, a long hole): start again from here.
        if(V[t].every(v=>v===-Infinity))C[t].forEach((c,j)=>V[t][j]=c.score);
      }
      const pick=new Array(S.length).fill(null);
      let j=V[S.length-1].reduce((bi,v,k,arr)=>v>arr[bi]?k:bi,0);
      for(let t=S.length-1;t>=0;t--){
        const c=C[t][j];pick[t]=c&&V[t][j]>-Infinity?{key:c.line.key,forward:c.forward}:null;
        const prev=B[t][j];
        if(t>0)j=prev>=0?prev:V[t-1].reduce((bi,v,k,arr)=>v>arr[bi]?k:bi,0);
      }
      return {s0:st.sMin,picks:pick};
    });
    // The roads of the two samples around s (the car is on one of them: the nearer one is taken).
    return {stretches,at(i,s){const m=stretches[i];if(!m)return null;const x=(s-m.s0)/MATCH_STEP_M,k=Math.max(0,Math.min(m.picks.length-1,Math.floor(x))),a=m.picks[k],b=m.picks[Math.min(m.picks.length-1,k+1)];
      const list=[a,b].filter(Boolean);return list.length?list.filter((v,n)=>list.findIndex(w=>w.key===v.key&&w.forward===v.forward)===n):null;}};
  }

  // The route driven, from the match (GUI-055): per stretch of the path, the matched roads one after the other (with any short road between
  // two samples filled in by the shortest way), their centre lines joined, the corners of the junctions rounded (WaveRoadGraph.smooth,
  // ROUTE_CUT_M), moved into the right-hand lane (the rightmost lane of a one-way road, the right one of a two-way road) eased over ROUTE_LANE_M.
  // The car goes along it by the distance driven: the distance along the route at each sample is where the path is nearest to it, kept
  // increasing and smoothed over ROUTE_ALONG_M, so the car never stops at a corner and then jumps (as projecting each point would make it).
  // Returns {at(stretch, s) -> {p:[e,n], h (deg), key} | null (no road matched there)}.
  const ROUTE_SMOOTH_M=6,ROUTE_LANE_M=12,ROUTE_ALONG_M=25;
  // The route's corners rounded the way a car drives them: points every metre, a Gaussian mean over ROUTE_SMOOTH_M (a right angle becomes a
  // curve of about 9 m radius; a ring of 20 m comes in by 0.9 m); the ends stay.
  function roundRoute(pts) {
    const c=[0];for(let k=1;k<pts.length;k++)c.push(c[k-1]+len(sub(pts[k],pts[k-1])));
    const L=c[c.length-1],n=Math.max(2,Math.round(L)+1),eq=[];let k=1;
    for(let i=0;i<n;i++){const u=L*i/(n-1);while(k<c.length-1&&c[k]<u)k++;const f=(u-c[k-1])/((c[k]-c[k-1])||1);eq.push([pts[k-1][0]+(pts[k][0]-pts[k-1][0])*f,pts[k-1][1]+(pts[k][1]-pts[k-1][1])*f]);}
    const r=Math.ceil(3*ROUTE_SMOOTH_M),w=Array.from({length:2*r+1},(_,i)=>Math.exp(-.5*((i-r)/ROUTE_SMOOTH_M)**2));
    return eq.map((p,i)=>{const h=Math.min(r,i,n-1-i);let a=0,x=0,y=0;for(let j=-h;j<=h;j++){const g=w[j+r];a+=g;x+=g*eq[i+j][0];y+=g*eq[i+j][1];}return [x/a,y/a];});
  }
  function replayRoute(net,graph,path,project,match) {
    const RG=root.WaveRoadGraph,byKey=new Map(net.lines.map(l=>[l.key,l]));
    const out=new Map();for(const line of net.lines){const e=graph.edges[line.edgeId];if(!e)continue;line.na=e.a;line.nb=e.b;(out.get(line.na)||out.set(line.na,[]).get(line.na)).push({line,forward:true,cost:line.length});(out.get(line.nb)||out.set(line.nb,[]).get(line.nb)).push({line,forward:false,cost:line.oneway?line.length*3+AGAINST_M:line.length});}
    // Shortest way from node a to node b (lines in order), or null beyond 200 m.
    const way=(a,b)=>{if(a===b)return [];const dist=new Map([[a,0]]),prev=new Map(),open=[[0,a]];
      while(open.length){let bi=0;for(let i=1;i<open.length;i++)if(open[i][0]<open[bi][0])bi=i;const [d,nd]=open.splice(bi,1)[0];if(nd===b)break;if(d>dist.get(nd))continue;
        for(const x of out.get(nd)||[]){const to=x.forward?x.line.nb:x.line.na,dd=d+x.cost;if(dd<=400&&dd<(dist.get(to)??Infinity)){dist.set(to,dd);prev.set(to,{x,from:nd});open.push([dd,to]);}}}
      if(!prev.has(b))return null;const list=[];for(let n=b;n!==a;){const p=prev.get(n);list.unshift(p.x);n=p.from;}return list;};
    // Points of a line from `from` to `to` metres along it (either way round).
    const piece=(line,from,to)=>{const pts=[],dir=to>=from?1:-1,L=line.length,f=Math.max(0,Math.min(L,from)),t=Math.max(0,Math.min(L,to));
      const pt=s=>{let k=1;while(k<line.cum.length-1&&line.cum[k]<s)k++;const a=line.pts[k-1],b=line.pts[k],u=(s-line.cum[k-1])/((line.cum[k]-line.cum[k-1])||1);return [a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u];};
      pts.push(pt(f));for(let k=dir>0?0:line.cum.length-1;k>=0&&k<line.cum.length;k+=dir){const c=line.cum[k];if((c-f)*dir>.01&&(t-c)*dir>.01)pts.push(line.pts[k]);}pts.push(pt(t));return pts;};
    const laneOff=line=>line.ring||line.oneway?-line.carriage/2+line.lane/2:-line.lane/2;
    const alongOf=(line,p)=>{let best=null;for(let k=0;k+1<line.pts.length;k++){const a=line.pts[k],b=line.pts[k+1],d=sub(b,a),l2=dot(d,d)||1,u=Math.max(0,Math.min(1,dot(sub(p,a),d)/l2)),q=[a[0]+d[0]*u,a[1]+d[1]*u],dist=len(sub(p,q));if(!best||dist<best.dist)best={dist,s:line.cum[k]+u*Math.sqrt(l2)};}return best.s;};
    const stretches=path.stretches.map((st,i)=>{
      const m=match.stretches[i],S=m.picks.map((_,k)=>Math.min(st.sMax,m.s0+k*MATCH_STEP_M)),P=S.map(s=>{const q=path.along(i,s);return project(q.lon,q.lat);});
      // Runs of samples on the same road, cut where nothing was matched.
      const parts=[];let cur=null;
      m.picks.forEach((pk,k)=>{
        if(!pk||!byKey.has(pk.key)){cur=null;return;}
        if(!cur){cur={runs:[]};parts.push(cur);}
        const last=cur.runs[cur.runs.length-1];
        if(last&&last.key===pk.key&&last.forward===pk.forward)last.k1=k;else cur.runs.push({key:pk.key,forward:pk.forward,line:byKey.get(pk.key),k0:k,k1:k});
      });
      // Two runs that no road joins (a road missing from the map): the route is cut there.
      const joined=[];
      for(const part of parts){let cur2={runs:[part.runs[0]]};joined.push(cur2);
        for(let n=1;n<part.runs.length;n++){const a=part.runs[n-1],b=part.runs[n],same=a.key===b.key,exit=a.forward?a.line.nb:a.line.na,entry=b.forward?b.line.na:b.line.nb;
          if(same||way(exit,entry))cur2.runs.push(b);else{cur2={runs:[b]};joined.push(cur2);}}}
      return joined.map(part=>{
        // The route's points with the lane offset each has, and the keys along it.
        const pts=[],offs=[],keys=[];
        const push=(list,off,key)=>{for(const p of list){if(pts.length&&len(sub(p,pts[pts.length-1]))<.05)continue;pts.push(p);offs.push(off);keys.push(key);}};
        part.runs.forEach((r,n)=>{
          const L=r.line.length,a0=n===0?alongOf(r.line,P[r.k0]):r.forward?0:L;let a1=n===part.runs.length-1?alongOf(r.line,P[r.k1]):r.forward?L:0;
          // Never backwards along a road (the end of a trip parked, a road met at its far end).
          if(r.forward?a1<a0:a1>a0)a1=a0;
          push(piece(r.line,a0,a1),laneOff(r.line),r.key);
          const next=part.runs[n+1];if(!next)return;
          const exit=r.forward?r.line.nb:r.line.na,entry=next.forward?next.line.na:next.line.nb,fill=way(exit,entry)||[];
          for(const x of fill)push(x.forward?x.line.pts:[...x.line.pts].reverse(),laneOff(x.line),x.line.key);
        });
        if(pts.length<2)return null;
        // Corners rounded; the lane offset and the key carried over by the share of the length.
        const raw=pts,rc=[0];for(let k=1;k<raw.length;k++)rc.push(rc[k-1]+len(sub(raw[k],raw[k-1])));
        const sm=roundRoute(raw),scum=[0];for(let k=1;k<sm.length;k++)scum.push(scum[k-1]+len(sub(sm[k],sm[k-1])));
        const ratio=rc[rc.length-1]/(scum[scum.length-1]||1),rawAt=u=>{let k=1;while(k<rc.length-1&&rc[k]<u)k++;return k-1;};
        const offRaw=sm.map((_,k)=>offs[rawAt(scum[k]*ratio)]),keyAt=sm.map((_,k)=>keys[rawAt(scum[k]*ratio)]);
        const w=Math.ceil(2*ROUTE_LANE_M),off=sm.map((_,k)=>{let a=0,x=0;for(let j=k;j>=0&&scum[k]-scum[j]<w;j--){const g=Math.exp(-.5*((scum[k]-scum[j])/(ROUTE_LANE_M/2))**2);a+=g;x+=g*offRaw[j];}for(let j=k+1;j<sm.length&&scum[j]-scum[k]<w;j++){const g=Math.exp(-.5*((scum[j]-scum[k])/(ROUTE_LANE_M/2))**2);a+=g;x+=g*offRaw[j];}return x/a;});
        // The lane line: the rounded centre line moved sideways (+ = left of the way of travel).
        const lane=sm.map((p,k)=>{const a=sm[Math.max(0,k-1)],b=sm[Math.min(sm.length-1,k+1)],d=unit(sub(b,a));return [p[0]-d[1]*off[k],p[1]+d[0]*off[k]];});
        const lc=[0];for(let k=1;k<lane.length;k++)lc.push(lc[k-1]+len(sub(lane[k],lane[k-1])));
        // Distance along the lane line at each sample: the nearest point, searched forward from the last one, never going back.
        const ks=[],us=[];let from=0;
        const nearest=(p,j0,uMax)=>{let best=null;for(let j=j0;j+1<lane.length&&lc[j]<=uMax;j++){const a=lane[j],b=lane[j+1],d=sub(b,a),l2=dot(d,d)||1,u=Math.max(0,Math.min(1,dot(sub(p,a),d)/l2)),q=[a[0]+d[0]*u,a[1]+d[1]*u],dist=len(sub(p,q));
          if(!best||dist<best.dist-1e-6)best={dist,u:lc[j]+u*Math.sqrt(l2),j};}return best;};
        for(let k=part.runs[0].k0;k<=part.runs[part.runs.length-1].k1;k++){
          const last=us.length?us[us.length-1]:0;
          // Near where the car was (a road can pass by the same place twice), the whole rest of the route when that is not close.
          let best=nearest(P[k],from,last+(us.length?3*MATCH_STEP_M+60:Infinity));
          if(!best||best.dist>MATCH_RADIUS_M)best=nearest(P[k],from,Infinity)||best;
          const u=Math.max(last,best?best.u:last);ks.push(S[k]);us.push(u);if(best)from=Math.max(0,best.j-2);
        }
        // Smoothed against the distance driven (the wobble of the GPS along the road), still increasing.
        const c=ks.length>1&&ks[ks.length-1]>ks[0]?(us[us.length-1]-us[0])/(ks[ks.length-1]-ks[0]):1,res=us.map((u,k)=>u-us[0]-c*(ks[k]-ks[0])),U=[];
        for(let k=0;k<ks.length;k++){let a=0,x=0;for(let j=0;j<ks.length;j++){const d=ks[j]-ks[k];if(Math.abs(d)>3*ROUTE_ALONG_M)continue;const g=Math.exp(-.5*(d/ROUTE_ALONG_M)**2);a+=g;x+=g*res[j];}
          U.push(Math.max(k?U[k-1]:0,Math.min(lc[lc.length-1],us[0]+c*(ks[k]-ks[0])+x/a)));}
        return {s0:ks[0],s1:ks[ks.length-1],ks,U,lane,lc,keyAt};
      }).filter(Boolean);
    });
    const pointAt=(r,u)=>{const lc=r.lc;u=Math.max(0,Math.min(lc[lc.length-1],u));let lo=0,hi=lc.length-1;while(lo<hi-1){const mid=(lo+hi)>>1;if(lc[mid]<=u)lo=mid;else hi=mid;}
      const a=r.lane[lo],b=r.lane[hi],f=(u-lc[lo])/((lc[hi]-lc[lo])||1),p=[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
      // Direction from 3 m before to 3 m after: no jolt at the points of the line.
      const d=sub(pointRaw(r,u+3),pointRaw(r,u-3));
      return {p,h:(Math.atan2(d[0],d[1])/DEG+360)%360,key:r.keyAt[Math.min(r.keyAt.length-1,lo)]};};
    const pointRaw=(r,u)=>{const lc=r.lc;u=Math.max(0,Math.min(lc[lc.length-1],u));let lo=0,hi=lc.length-1;while(lo<hi-1){const mid=(lo+hi)>>1;if(lc[mid]<=u)lo=mid;else hi=mid;}const a=r.lane[lo],b=r.lane[hi],f=(u-lc[lo])/((lc[hi]-lc[lo])||1);return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];};
    return {stretches,at(i,s){
      for(const r of stretches[i]||[]){if(s<r.s0-1e-6||s>r.s1+1e-6)continue;
        let lo=0,hi=r.ks.length-1;while(lo<hi-1){const mid=(lo+hi)>>1;if(r.ks[mid]<=s)lo=mid;else hi=mid;}
        const f=hi>lo?(s-r.ks[lo])/((r.ks[hi]-r.ks[lo])||1):0;return pointAt(r,r.U[lo]+(r.U[hi]-r.U[lo])*Math.max(0,Math.min(1,f)));}
      return null;}};
  }

  // --- three.js ---
  const FOG_GLSL='{float ex=abs(vBW.x)/uFog.x,ez=abs(vBW.z)/uFog.y;float fm=uFog.z<.5?length(vec2(ex,ez)):uFog.z<1.5?length(vBW.xz)/min(uFog.x,uFog.y):max(ex,ez);float ft=clamp((fm-.5)/.5,0.,1.);ft=ft*ft*(3.-2.*ft);float rt=smoothstep(.72,1.,length(vBW.xz)/uRad);gl_FragColor.rgb=mix(gl_FragColor.rgb,uFogC,max(ft,rt));}';
  function fogged(material,U,extra) {
    material.onBeforeCompile=sh=>{
      Object.assign(sh.uniforms,U);
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vBW;'+(extra?.vertexHead||''))
        .replace('#include <project_vertex>','#include <project_vertex>\n#ifdef USE_INSTANCING\nvBW=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;\n#else\nvBW=(modelMatrix*vec4(transformed,1.)).xyz;\n#endif\n'+(extra?.vertexBody||''));
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nuniform vec3 uFog;uniform vec3 uFogC;uniform float uRad;uniform float uNight;varying vec3 vBW;'+(extra?.fragmentHead||''))
        .replace('#include <dithering_fragment>','#include <dithering_fragment>\n'+FOG_GLSL);
      if(extra?.fragment)for(const [a,b] of extra.fragment)sh.fragmentShader=sh.fragmentShader.replace(a,b);
    };
    // Same onBeforeCompile source for every variant: without its own key three.js would reuse another variant's program.
    material.customProgramCacheKey=()=>'wave-world'+(extra?':buildings':'');
    return material;
  }
  // Map buildings: extruded footprints, a tone each from the kit's pastels, dark roofs; windows drawn in the shader on the walls, some lit at night.
  const TONES=[[.89,.84,.75],[.85,.76,.64],[.78,.7,.6],[.9,.88,.84],[.72,.64,.55],[.8,.78,.74],[.86,.72,.62],[.76,.8,.82]];
  function buildingsGeometry(THREE,list) {
    const pos=[],nor=[],col=[],fac=[];
    for(const b of list){
      const tone=TONES[hash(Math.round(b.centre[0]*10),Math.round(b.centre[1]*10))%TONES.length],roof=[tone[0]*.55,tone[1]*.55,tone[2]*.58],y0=b.base||0,y1=y0+b.height;
      for(const ring of [b.outer,...(b.holes||[])]){let u=0;
        for(let i=0;i<ring.length;i++){const a=ring[i],c=ring[(i+1)%ring.length],L=len(sub(c,a)),n=unit([c[1]-a[1],-(c[0]-a[0])]);
          // Outward normal of an anticlockwise outer ring (holes are clockwise: theirs points into the courtyard, outward too).
          const N=[n[0],0,-n[1]],V=(p,y)=>[p[0],y,-p[1]];
          for(const [A,B,C,fa] of [[V(a,y0),V(c,y0),V(c,y1),[[u,0],[u+L,0],[u+L,y1-y0]]],[V(a,y0),V(c,y1),V(a,y1),[[u,0],[u+L,y1-y0],[u,y1-y0]]]]){
            const before=pos.length;tri3(pos,nor,col,A,B,C,N,tone);const swapped=pos[before+3]!==B[0]||pos[before+4]!==B[1]||pos[before+5]!==B[2];
            for(const f of swapped?[fa[0],fa[2],fa[1]]:fa)fac.push(f[0],f[1],1);
          }
          u+=L;}}
      const shape=b.outer.map(([x,y])=>new THREE.Vector2(x,y)),holes=(b.holes||[]).map(h=>h.map(([x,y])=>new THREE.Vector2(x,y)));
      const pts=[...shape,...holes.flat()];
      for(const t of THREE.ShapeUtils.triangulateShape(shape,holes)){tri3(pos,nor,col,...t.map(i=>[pts[i].x,y1,-pts[i].y]),UP,roof);fac.push(0,0,0,0,0,0,0,0,0);}
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(nor,3));g.setAttribute('color',new THREE.Float32BufferAttribute(linear(col),3));g.setAttribute('aFac',new THREE.Float32BufferAttribute(fac,3));
    return g;
  }
  // Colours here are written as sRGB, like the materials' hex colours; vertex colours are taken as linear by three.js.
  const linear=col=>col.map(c=>Math.pow(c,2.2));
  function meshGeometry(THREE,m) {
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(m.pos,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(m.nor,3));
    if(m.col.length)g.setAttribute('color',new THREE.Float32BufferAttribute(linear(m.col),3));return g;
  }
  // Flat shapes (junctions, rings, islands) triangulated, at their own height; one that does not triangulate is left out.
  function polyGeometry(THREE,list) {
    const pos=[],nor=[],col=[];
    for(const g of list){
      const shape=g.outer.map(([x,y])=>new THREE.Vector2(x,y)),holes=(g.holes||[]).map(h=>h.map(([x,y])=>new THREE.Vector2(x,y))),pts=[...shape,...holes.flat()];
      let tris;try{tris=THREE.ShapeUtils.triangulateShape(shape,holes);}catch{continue;}
      for(const t of tris)tri3(pos,nor,col,...t.map(i=>[pts[i].x,g.y,-pts[i].y]),UP,g.color||null);
    }
    return meshGeometry(THREE,{pos,nor,col});
  }
  function landGeometry(THREE,land) {
    const pos=[],nor=[],col=[];
    // Built-up uses first, green above them, each a little higher: no fighting where they overlap.
    for(const g of [...land].sort((a,b)=>(a.cls==='green')-(b.cls==='green'))){
      const y=g.cls==='green'?-.03:-.04,shape=g.outer.map(([x,y2])=>new THREE.Vector2(x,y2)),holes=g.holes.map(h=>h.map(([x,y2])=>new THREE.Vector2(x,y2))),pts=[...shape,...holes.flat()];
      let tris;try{tris=THREE.ShapeUtils.triangulateShape(shape,holes);}catch{continue;}
      for(const t of tris)tri3(pos,nor,col,...t.map(i=>[pts[i].x,y,-pts[i].y]),UP,g.color);
    }
    return meshGeometry(THREE,{pos,nor,col});
  }
  function assetGeometry(THREE,a) {
    const g=new THREE.BufferGeometry(),s=a.size.map(v=>v||1),n=a.vertices,pos=new Float32Array(n*3),nor=new Float32Array(n*3);
    for(let i=0;i<n;i++)for(let c=0;c<3;c++){pos[i*3+c]=a.min[c]+a.position[i*3+c]/65535*s[c];nor[i*3+c]=a.normal[i*4+c]/127;}
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));g.setAttribute('normal',new THREE.BufferAttribute(nor,3));g.setAttribute('uv',new THREE.BufferAttribute(a.uv,2,true));g.setIndex(new THREE.BufferAttribute(a.index,1));
    return g;
  }
  // Materials, uniforms and the kit's geometries are made once per scene (keyed by its fog uniform) and shared by every build of the dome:
  // a rebuild only uploads new geometry, no new shader program, no new copy of the kit.
  const SHARED=new WeakMap();
  function shared(THREE,fog,fogColor) {
    let S=SHARED.get(fog);if(S)return S;
    const U={uFog:fog,uFogC:fogColor,uRad:{value:300},uNight:{value:0}};
    const std=p=>fogged(new THREE.MeshStandardMaterial({roughness:.95,metalness:0,envMapIntensity:.5,side:THREE.DoubleSide,...p}),U);
    S={U,assets:new Map(),kit:null,mats:{ground:std({color:0x7d8862}),water:std({vertexColors:true,roughness:.18,metalness:.05,envMapIntensity:1.1}),land:std({vertexColors:true}),asphalt:std({color:0x3e4146,roughness:.9}),marks:std({color:0xe8ebee,roughness:.7}),
      walk:std({vertexColors:true}),islands:std({vertexColors:true}),
      buildings:fogged(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9,metalness:0,envMapIntensity:.5,side:THREE.DoubleSide}),U,{
        vertexHead:'attribute vec3 aFac;varying vec3 vFac;',vertexBody:'vFac=aFac;',fragmentHead:'varying vec3 vFac;float winAt(){if(vFac.z<.5||vFac.y<.6)return 0.;float f=fract(vFac.y/3.1),c=fract(vFac.x/2.7);return step(.32,f)*step(f,.8)*step(.24,c)*step(c,.76);}',
        fragment:[['#include <color_fragment>','#include <color_fragment>\nfloat win=winAt();diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.2,.26),win*.85);'],
          ['#include <emissivemap_fragment>','#include <emissivemap_fragment>\n{vec2 cell=floor(vec2(vFac.x/2.7,vFac.y/3.1));float lit=step(.62,fract(sin(dot(cell,vec2(12.9898,78.233)))*43758.5453));totalEmissiveRadiance+=vec3(1.,.78,.45)*win*lit*uNight*.9;}']]})}};
    SHARED.set(fog,S);return S;
  }
  // The world as three.js meshes in one group, in the world frame (x = east, z = -north); the scene places the group with the car's pose.
  function createLayer(THREE,world,kitData,{fog,fogColor}) {
    const S=shared(THREE,fog,fogColor),M=S.mats,group=new THREE.Group(),disposables=[];
    const add=(geometry,material,order=0)=>{const m=new THREE.Mesh(geometry,material);m.frustumCulled=false;m.renderOrder=order;group.add(m);disposables.push(geometry);return m;};
    const ground=new THREE.PlaneGeometry(1600,1600);ground.rotateX(-Math.PI/2);ground.translate(world.center[0],-.06,-world.center[1]);
    add(ground,M.ground,-8);
    add(landGeometry(THREE,world.land),M.land,-7);
    if(world.water?.length)add(polyGeometry(THREE,world.water),M.water,-6.6);
    if(world.streams?.pos.length)add(meshGeometry(THREE,world.streams),M.water,-6.5);
    add(meshGeometry(THREE,world.surfaces.asphalt),M.asphalt,-6);
    if(world.surfaces.polys?.length){add(polyGeometry(THREE,world.surfaces.polys.filter(p=>p.kind==='asphalt')),M.asphalt,-6);add(polyGeometry(THREE,world.surfaces.polys.filter(p=>p.kind!=='asphalt')),M.islands,-4);}
    add(meshGeometry(THREE,world.surfaces.marks),M.marks,-5);
    add(meshGeometry(THREE,world.surfaces.walk),M.walk,-4);
    add(meshGeometry(THREE,world.surfaces.islands),M.islands,-4);
    if(world.buildings.length)add(buildingsGeometry(THREE,world.buildings),M.buildings,0);
    // The kit: one instanced mesh per asset used, on geometry decoded once.
    if(kitData){
      if(!S.kit||S.kit.palette!==kitData.palette)S.kit={palette:kitData.palette,material:fogged(new THREE.MeshStandardMaterial({map:kitData.palette,roughness:.92,metalness:0,envMapIntensity:.6}),S.U),byId:new Map(kitData.data.assets.map(a=>[a.id,a]))};
      const groups=new Map();for(const p of [...world.kit,...world.trees])(groups.get(p.id)||groups.set(p.id,[]).get(p.id)).push(p);
      const m4=new THREE.Matrix4(),q=new THREE.Quaternion(),up=new THREE.Vector3(0,1,0),one=new THREE.Vector3(1,1,1),v=new THREE.Vector3();
      for(const [id,list] of groups){
        const a=S.kit.byId.get(id);if(!a)continue;
        let g=S.assets.get(id);if(!g){g=assetGeometry(THREE,a);S.assets.set(id,g);}
        const inst=new THREE.InstancedMesh(g,S.kit.material,list.length);
        list.forEach((p,i)=>{q.setFromAxisAngle(up,p.yaw);inst.setMatrixAt(i,m4.compose(v.set(p.x,p.y0||0,-p.y),q,one));});
        inst.frustumCulled=false;group.add(inst);disposables.push(inst);
      }
    }
    return {group,world,setReach(m){S.U.uRad.value=Math.max(60,Math.min(world.radius-10,m));},setNight(v){S.U.uNight.value=v;},dispose(){for(const d of disposables)d.dispose();}};
  }

  // Feeds the scene with the map's tiles around the car, read by a map of its own that is never shown (fixed zoom: always the most detailed tiles,
  // whatever the visible map shows or how far it is zoomed out; one cheap layer drawn, which keeps the vector source loading). Read again every
  // REBUILD_M, every 2 s while no road came, never two reads at once. `makeMap` (tests): async factory of a map-like object.
  function createFeeder({now=()=>performance.now(),makeMap=null}={}) {
    let starting=null,busy=false,at=-Infinity,last=null;
    const ensure=()=>starting??=(async()=>{
      if(makeMap)return makeMap();
      const lib=await root.loadWaveMapLibrary(),host=document.createElement('div');
      host.setAttribute('aria-hidden','true');host.style.cssText='position:fixed;left:-800px;top:0;width:320px;height:320px;pointer-events:none;visibility:hidden';
      document.body.append(host);
      const map=new lib.Map({container:host,style:root.waveMapStyle(),center:[0,0],zoom:ZOOM,interactive:false,attributionControl:false,fadeDuration:0,pixelRatio:1});
      await new Promise((res,rej)=>{map.once('load',res);map.once('error',e=>rej(e.error||e));});
      const layers=map.getStyle().layers,keep=layers.find(l=>l.source==='openmaptiles'&&l.type==='fill')?.id;
      for(const l of layers)if(l.id!==keep&&l.type!=='background')map.setLayoutProperty(l.id,'visibility','none');
      return map;
    })().catch(e=>{starting=null;throw e;});
    async function read(car,geo) {
      const m=await ensure();
      m.jumpTo({center:[geo.lon,geo.lat],zoom:ZOOM});
      await new Promise(res=>{const t=setTimeout(res,5000);m.once('idle',()=>{clearTimeout(t);res();});m.triggerRepaint?.();});
      const q=layer=>m.querySourceFeatures('openmaptiles',{sourceLayer:layer});
      car.setWorldFeatures({roads:q('transportation'),buildings:q('building'),landuse:q('landuse'),landcover:q('landcover'),water:q('water'),waterway:q('waterway')},{lon:geo.lon,lat:geo.lat});
    }
    return function feed(car,_visibleMap,geo) {
      const st=car?.worldState?.();
      if(!st?.wanted||!geo||!Number.isFinite(geo.lon)||!Number.isFinite(geo.lat)||busy)return false;
      if(!makeMap&&!root.loadWaveMapLibrary)return false;
      const t=now();if(t-at<2000)return false;
      const moved=last?Math.hypot(...WB().project(geo.lon,geo.lat,last)):Infinity;
      if(last&&st.roads>0&&moved<REBUILD_M)return false;
      at=t;last={lon:geo.lon,lat:geo.lat};busy=true;
      read(car,geo).catch(()=>{last=null;}).finally(()=>{busy=false;});
      return true;
    };
  }
  const api={SPEC,RADIUS_M,NET_RADIUS_M,REBUILD_M,ORIGIN_RESET_M,PAVEMENT_M,spec,roadNetwork,roundabouts,graphSurfaces,build,buildSliced,locate,advance,heading,relocate,pose,ahead,follower,matchPath,replayRoute,along,createLayer,createFeeder,onAnyRoad};
  root.WaveWorld=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
