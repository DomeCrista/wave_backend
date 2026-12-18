/* Surroundings of the 3D car scene (GUI-052, GUI-053): a town, outskirts, extra-urban or main road drawn with the LowPoly_City_01 kit (city.bin).
   Everything is laid out along the road the scene draws (distance along it, distance from its edge), so no building can ever stand on the carriageway,
   and bends with the same curve as the asphalt. The real map gives the kind of place (classifyZone) and, through roadplan.js, the structure of the road
   ahead: side roads where they really join, roundabouts, where a town starts. Without the map the structure is invented.
   Pure layout and classification functions (testable in Node) plus the three.js layer (createLayer), which car208.js creates and steps. */
(function(root){
  'use strict';
  const MAGIC=0x59544943,CELL_M=12,BLOCK_CELLS=8,BLOCK_M=CELL_M*BLOCK_CELLS;
  // road_a pieces (city.bin): centre line at x = 0, edge lines at +-3.82 m, pavement edge at 6 m. The scene aligns the centre line to the camera's left line
  // and the edge line to its right line: the piece is stretched across by (left - right) / 3.82, within these limits.
  const TILE_LANE_M=3.82,TILE_HALF_M=6,LANE_SCALE=[.75,1.3],NOMINAL_LANES={left:1.75,right:-1.75};
  // What is laid out around the car: from BEHIND_M behind to AHEAD_M ahead, in whole blocks. Past AHEAD_M*0.75 things fade into the haze.
  const AHEAD_M=260,BEHIND_M=100;
  const ZONES=Object.freeze(['citta','periferia','strada','statale']);
  const ZONE_LABEL=Object.freeze({citta:'Città',periferia:'Periferia',strada:'Strada extraurbana',statale:'Statale'});
  // Ground under everything, per zone: paving in town, grass outside.
  const GROUND=Object.freeze({citta:0x6d7176,periferia:0x5d7a43,strada:0x6c7f45,statale:0x71844a});

  // Deterministic randomness: the same block of the same zone is always the same, also when driving back.
  const hash=(...n)=>{let h=2166136261>>>0;for(const v of n){h^=(v|0)+0x9e3779b9+(h<<6)+(h>>>2);h=Math.imul(h^(h>>>15),2246822507)>>>0;}return h>>>0;};
  const rng=seed=>{let a=seed>>>0;return ()=>{a=(a+0x6d2b79f5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};};
  const pick=(r,list)=>list[Math.floor(r()*list.length)%list.length];
  const weighted=(r,table)=>{const sum=table.reduce((a,[,w])=>a+w,0);let x=r()*sum;for(const [k,w] of table){if((x-=w)<0)return k;}return table[table.length-1][0];};

  // Each zone: what stands along the road (frontage, by kind and weight), how far from the pavement edge, the gaps between lots,
  // whether the road is the kit's own (with pavements) and whether a block starts with a crossroad, and what stands in a second row.
  const PROFILES=Object.freeze({
    citta:{tiles:true,crossing:1,setback:[0,.5],gap:[0,1.2],
      front:[['shop',46],['tower',18],['civic',6],['kiosk',9],['park',8],['parking',4],['tree',9]],
      back:{chance:.85,kinds:[['tower',75],['shop',25]],at:[40,62]}},
    periferia:{tiles:true,crossing:.5,setback:[1,3],gap:[1.5,7],
      front:[['house',58],['civic',6],['park',5],['parking',4],['gas',3],['tower',6],['tree',18]],
      back:{chance:.4,kinds:[['tower',35],['tree',65]],at:[46,66]}},
    // Extra-urban road: few houses or blocks, many industrial plots, fields and rows of trees in between.
    strada:{tiles:false,crossing:0,setback:[7,16],gap:[6,30],
      front:[['industry',46],['tree',22],['farm',8],['house',6],['tower',4],['gas',5],['field',9]],
      back:{chance:.55,kinds:[['tank',40],['factory',30],['tree',30]],at:[58,95]}},
    // Main road out of town (statale, superstrada, autostrada): far from the road, fields, distribution sheds, retail parks, fuel stations.
    statale:{tiles:false,crossing:0,setback:[14,30],gap:[12,45],
      front:[['industry',24],['field',26],['tree',22],['gas',9],['retail',9],['farm',5]],
      back:{chance:.35,kinds:[['factory',40],['tank',25],['tree',35]],at:[75,115]}},
  });

  // The kit as the layout sees it: per kind, the assets with their footprint (width along the road, depth away from it).
  function catalog(assets) {
    const byKind={},byId={};
    for(const a of assets||[]){const item={id:a.id,kind:a.kind,w:a.size[0],d:a.size[2],h:a.size[1]};byId[a.id]=item;(byKind[a.kind]??=[]).push(item);}
    // Retail parks along main roads: the supermarkets among the public buildings.
    byKind.retail=(byKind.civic||[]).filter(a=>/^supermarket/.test(a.id));
    return {byKind,byId};
  }
  // One placement. side 0: on the road, x across it in road-piece metres (stretched with the lanes); side +1 left / -1 right: x = metres from the pavement edge
  // to the centre of the object. u = metres along the road (absolute), yaw about y; sx/sz stretch the piece (road pieces only).
  const put=(out,id,side,x,u,yaw=0,sx=1,sz=1)=>out.push({id,side,x,u,yaw,sx,sz});
  // Rigid placement around a pivot (a roundabout): the pivot is `x` metres left of the centre line at `u`; the object sits at (ox, oz) from it
  // (x left, z ahead) and moves with it as one piece, so a ring stays round in a bend.
  const putRigid=(out,id,x,u,ox,oz,yaw=0,extra={})=>out.push({id,side:0,x,u,yaw,sx:1,sz:1,rigid:[ox,oz],...extra});
  // Facing the road: the street side of every asset is +z, which turns to -x on the left side and to +x on the right.
  const facing=side=>side>0?-Math.PI/2:Math.PI/2;

  // An industrial plot: fence along the road, one or two sheds, tanks, a lorry, pallets. Returns the frontage it used.
  function industry(out,lib,r,side,start,end,setback) {
    const sheds=lib.byKind.factory||[],tanks=lib.byKind.tank||[],props=lib.byKind.prop||[],fence=lib.byId.fence_g001;
    const width=Math.min(end-start,38+r()*36);if(width<30||!sheds.length)return 0;
    const yaw=facing(side),back=setback+4;
    let used=0;
    for(let n=0;n<2&&used<width-20;n++){
      const shed=pick(r,sheds);if(used+shed.w>width)break;
      put(out,shed.id,side,back+shed.d/2+r()*4,start+used+shed.w/2,yaw);used+=shed.w+2+r()*4;
    }
    for(let n=0;n<2&&used<width-6&&tanks.length;n++){
      const tank=pick(r,tanks);if(used+tank.w>width)break;
      put(out,tank.id,side,back+3+tank.d/2+r()*6,start+used+tank.w/2,yaw+(r()<.5?0:Math.PI));used+=tank.w+2;
    }
    // Yard in front of the sheds: a lorry parked along the road and a few pallets, inside the fence.
    const lorry=lib.byId.truck;
    if(lorry&&r()<.6)put(out,lorry.id,side,setback+2,start+6+r()*(width-12),r()<.5?0:Math.PI);
    for(let n=Math.floor(r()*4);n>0&&props.length;n--){const p=pick(r,props);put(out,p.id,side,setback+1.5+r()*1.5,start+2+r()*(width-4),r()*Math.PI*2);}
    if(fence)for(let u=start+fence.w/2;u<start+width-fence.w/2;u+=fence.w)put(out,fence.id,side,setback,u,yaw);
    return width;
  }
  function trees(out,lib,r,side,start,length,setback) {
    const list=lib.byKind.tree||[];if(!list.length)return;
    const step=6+r()*6;
    // Turned at random: the crown's widest side must still stay off the pavement.
    for(let u=start+step/2;u<start+length;u+=step*(.8+r()*.4)){const t=pick(r,list);put(out,t.id,side,setback+.3+r()*3+Math.hypot(t.w,t.d)/2,u,r()*Math.PI*2);}
  }
  // Fills one side of a stretch: lots one after the other along the road.
  function frontage(out,lib,r,profile,side,start,end) {
    let u=start+r()*profile.gap[1];
    const setback=()=>profile.setback[0]+r()*(profile.setback[1]-profile.setback[0]);
    for(let guard=0;u<end-4&&guard<60;guard++){
      const kind=weighted(r,profile.front),room=end-u;
      if(kind==='industry'){const w=industry(out,lib,r,side,u,end,setback());u+=w?w+profile.gap[0]+r()*(profile.gap[1]-profile.gap[0]):10;continue;}
      if(kind==='field'){u+=15+r()*25;continue;}
      if(kind==='tree'){const len=Math.min(room,8+r()*22);trees(out,lib,r,side,u,len,setback());u+=len+profile.gap[0];continue;}
      const fits=(lib.byKind[kind]||[]).filter(a=>a.w<=room);
      // Nothing of that kind fits the space left: a tree or a stall closes the gap.
      if(!fits.length){const small=(lib.byKind[profile.tiles&&profile.setback[1]<1?'kiosk':'tree']||[]).filter(a=>a.w<=room);if(!small.length)break;const s=pick(r,small);put(out,s.id,side,setback()+s.d/2,u+s.w/2,facing(side));u+=s.w+profile.gap[0];continue;}
      const a=pick(r,fits);
      put(out,a.id,side,setback()+a.d/2,u+a.w/2,facing(side));
      u+=a.w+profile.gap[0]+r()*(profile.gap[1]-profile.gap[0]);
    }
  }
  // Parts of [start, end) not covered by any of the intervals.
  function freeSpans(start,end,taken) {
    const out=[];let u=start;
    for(const [a,b] of [...taken].sort((x,y)=>x[0]-y[0])){if(b<=u||a>=end)continue;if(a>u)out.push([u,a]);u=Math.max(u,b);}
    if(u<end)out.push([u,end]);
    return out.filter(([a,b])=>b-a>.5);
  }
  // The structure of the road around one block: side roads ({u, left, right}) and roundabouts. From the map when its plan reaches the block
  // (`ctx`, absolute metres), otherwise invented: a crossroad at the start of the block, as often as the zone says.
  function structure(index,profile,r,ctx) {
    const start=index*BLOCK_M,end=start+BLOCK_M;
    if(ctx&&ctx.to>start&&ctx.from<end)return {mapped:true,junctions:ctx.junctions||[],rings:ctx.rings||[]};
    return {mapped:false,junctions:r()<profile.crossing?[{u:start+CELL_M/2,left:true,right:true}]:[],rings:[]};
  }
  const JUNCTION_HALF_M=7,RING_LANE_M=4.5;
  // Where a roundabout goes. Its centre is `L` metres left of the road (the radius of the ring: driving round it, the scene's road bends with
  // curvature 1/L and the centre of that bend is the centre of the island), `u` along the road where the map puts it.
  const ringPlace=g=>{const L=Math.max(g.radius,RING_LANE_M+3),outer=g.radius+RING_LANE_M;
    return {L,u:g.u+(Number.isFinite(g.centre?.z)?g.centre.z:g.radius),outer,inner:Math.max(2.5,g.radius-RING_LANE_M)};};
  // Everything of one block (BLOCK_M metres of road starting at index * BLOCK_M) in one zone. `ctx`: the map's plan in absolute metres along the road
  // ({from, to, junctions:[{u,left,right}], rings:[{u, radius, centre:{x,z}, exits}]}), or nothing.
  function generateBlock(index,zone,seed,lib,ctx=null) {
    const profile=PROFILES[zone]||PROFILES.periferia,r=rng(hash(seed,index,ZONES.indexOf(zone)+1)),out=[],start=index*BLOCK_M,end=start+BLOCK_M;
    const plain=lib.byId.road_a_02,zebra=lib.byId.road_a_03,cross=lib.byId.road_a_13,tee=lib.byId.road_a_04;
    const {junctions,rings}=structure(index,profile,r,ctx);
    // Space taken on each side (+1 left, -1 right) by side streets and roundabouts, also of the neighbouring blocks.
    const taken={1:[],'-1':[]},pieces=[];
    for(const j of junctions){
      if(j.left)taken[1].push([j.u-JUNCTION_HALF_M,j.u+JUNCTION_HALF_M]);
      if(j.right)taken[-1].push([j.u-JUNCTION_HALF_M,j.u+JUNCTION_HALF_M]);
      const piece=j.left&&j.right?cross:tee||cross;if(piece)pieces.push({j,piece,a:j.u-piece.d/2,b:j.u+piece.d/2});
    }
    for(const g of rings){const p=ringPlace(g);for(const s of [1,-1])taken[s].push([p.u-p.outer-6,p.u+p.outer+6]);}
    if(plain) {
      // The kit's road where the zone has it: junction pieces where the side roads are (the T opens to the left; turned for the right),
      // plain pieces stretched over the rest, a zebra crossing next to a junction now and then.
      if(profile.tiles) {
        for(const {j,piece} of pieces)if(j.u>=start&&j.u<end)put(out,piece.id,0,0,j.u,piece===tee&&!j.left?Math.PI:0);
        for(const [a,b] of freeSpans(start,end,pieces.map(x=>[x.a,x.b]))) {
          const n=Math.max(1,Math.round((b-a)/CELL_M)),len=(b-a)/n;
          for(let k=0;k<n;k++){
            const u=a+len*(k+.5),next=pieces.some(x=>Math.abs(x.a-(u+len/2))<.6||Math.abs(x.b-(u-len/2))<.6);
            const piece=next&&zebra&&r()<.5?zebra:plain;put(out,piece.id,0,0,u,0,1,len/piece.d);
          }
        }
      }
      // Side streets: road pieces across the main road, out to the haze.
      for(const j of junctions)if(j.u>=start&&j.u<end)for(const side of [1,-1])if(side>0?j.left:j.right)
        for(let k=0;k<4;k++)put(out,plain.id,side,plain.d/2+k*plain.d,j.u,Math.PI/2);
    }
    // Roundabouts: ring and island (built by the layer) and trees on the island, rigid around the centre.
    for(const g of rings)if(g.u>=start&&g.u<end){
      const p=ringPlace(g);putRigid(out,'@ring',p.L,p.u,0,0,0,{ring:{inner:p.inner,outer:p.outer,exits:g.exits||[]}});
      const list=lib.byKind.tree||[];
      if(list.length&&p.inner>5)for(let n=Math.min(4,Math.floor(p.inner/3));n>0;n--){
        const t=pick(r,list),a=r()*Math.PI*2,d=r()*Math.max(0,p.inner-Math.hypot(t.w,t.d)/2-1);
        putRigid(out,t.id,p.L,p.u,Math.cos(a)*d,Math.sin(a)*d,r()*Math.PI*2);
      }
    }
    for(const side of [1,-1]) {
      for(const [a,b] of freeSpans(start,end,taken[side])) {
        frontage(out,lib,r,profile,side,a,b);
        // Second row, behind the lots facing the road: taller blocks in town, tanks and sheds outside. Same spans, so never on a side street.
        for(let u=a+4;u<b-8;u+=14+r()*16){
          if(r()>profile.back.chance)continue;
          const list=(lib.byKind[weighted(r,profile.back.kinds)]||[]).filter(x=>x.w<=b-u);if(!list.length)continue;
          const x=pick(r,list);put(out,x.id,side,profile.back.at[0]+r()*(profile.back.at[1]-profile.back.at[0])+x.d/2,u+x.w/2,facing(side));u+=x.w;
        }
      }
    }
    return out;
  }
  // Blocks needed around an odometer reading (metres along the road).
  const blocksAround=odometer=>{const a=Math.floor((odometer-BEHIND_M)/BLOCK_M),b=Math.floor((odometer+AHEAD_M)/BLOCK_M),out=[];for(let i=a;i<=b;i++)out.push(i);return out;};
  // Road pieces follow the camera's lines: centre line on the left line, edge line on the right one; without lines, a nominal 3.5 m lane.
  function laneFit(left,right) {
    const l=Number.isFinite(left)?left:NOMINAL_LANES.left,r=Number.isFinite(right)?right:NOMINAL_LANES.right;
    const scale=Math.min(LANE_SCALE[1],Math.max(LANE_SCALE[0],(l-r)/TILE_LANE_M));
    return {offset:l,scale,half:TILE_HALF_M*scale};
  }
  // Half the length an object takes along the road once turned by `yaw` (road pieces excluded: they are cut finely enough to bend).
  const alongHalf=(a,yaw)=>Math.abs(Math.sin(yaw))*a.w/2+Math.abs(Math.cos(yaw))*a.d/2;
  // Scene position of a point of the road frame: `lateral` metres from the centre line (+ = left), `ahead` metres along it, on the asphalt's own curve
  // (car208.js road shader: a circle of radius 1/curvature centred on +x for a left bend, the parabola x = curvature * z^2 / 2 when nearly straight).
  function bend(lateral,ahead,curvature) {
    if(Math.abs(curvature)<5e-4)return {x:lateral+.5*curvature*ahead*ahead,z:ahead,yaw:curvature*ahead};
    const R=1/curvature,sg=Math.sign(R),ar=Math.abs(R),rr=ar-lateral*sg,th=ahead/ar;
    return {x:R-sg*rr*Math.cos(th),z:rr*Math.sin(th),yaw:sg*th};
  }

  // Which kind of place: from what the map holds around the car. `stats`: buildings (count of footprints within 150 m), coverage (their share of the area),
  // landuse (classes the car stands in or next to), road (class of the nearest road). Thresholds chosen on the look of Italian towns [D].
  // Out of town a motorway, trunk or primary road (statale, superstrada) is a main road; a motorway is one everywhere.
  const MAIN_ROADS=new Set(['motorway','trunk','primary']);
  function classifyZone(stats) {
    if(!stats)return null;
    const n=stats.buildings||0,c=stats.coverage||0,land=new Set(stats.landuse||[]),road=stats.road||null;
    if(road==='motorway')return 'statale';
    if(c>=.1||n>=45)return 'citta';
    const zone=land.has('industrial')&&c<.06?'strada':c>=.03||n>=10||land.has('residential')||land.has('suburb')||land.has('neighbourhood')?'periferia':'strada';
    return zone==='strada'&&MAIN_ROADS.has(road)?'statale':zone;
  }
  const area=ring=>{let a=0;for(let i=0;i<ring.length;i++){const [x1,y1]=ring[i],[x2,y2]=ring[(i+1)%ring.length];a+=x1*y2-x2*y1;}return Math.abs(a/2);};
  const inside=(x,y,ring)=>{let c=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c;}return c;};
  const segDist=(a,b)=>{const dx=b[0]-a[0],dy=b[1]-a[1],l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,-(a[0]*dx+a[1]*dy)/l)):0;return Math.hypot(a[0]+t*dx,a[1]+t*dy);};
  const STATS_RADIUS_M=150;
  // The figures classifyZone needs, from the map's vector tiles (OpenMapTiles layers building, landuse, transportation) around `origin` {lon,lat}.
  function zoneStats({buildings=[],landuse=[],roads=[]},origin) {
    const WB=root.WaveBuildings;if(!WB||!origin)return null;
    const near=WB.collect(buildings,origin,{radius:STATS_RADIUS_M,max:2000});
    const covered=near.reduce((s,b)=>s+area(b.outer),0)/(Math.PI*STATS_RADIUS_M*STATS_RADIUS_M);
    const classes=new Set();
    for(const f of landuse){
      const cls=f?.properties?.class,g=f?.geometry;if(!cls||!g)continue;
      const polys=g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[];
      for(const poly of polys){const ring=(poly[0]||[]).map(p=>WB.project(p[0],p[1],origin));if(ring.length>2&&(inside(0,0,ring)||ring.some(p=>Math.hypot(p[0],p[1])<60)))classes.add(cls);}
    }
    let road=null,best=40;
    for(const f of roads){
      const cls=f?.properties?.class,g=f?.geometry;if(!cls||!g)continue;
      const lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];
      for(const line of lines){const pts=line.map(p=>WB.project(p[0],p[1],origin));for(let i=0;i+1<pts.length;i++){const d=segDist(pts[i],pts[i+1]);if(d<best){best=d;road=cls;}}}
    }
    return {buildings:near.length,coverage:Math.round(covered*1000)/1000,landuse:[...classes].sort(),road};
  }
  // Feeds the scene (`car`, the WaveCar208 control) from a MapLibre `map` that already holds the tiles around the car, one feeder per page.
  // Every 3 s while the car moves (15 m), at least every 20 s: the road ahead (WaveRoadPlan.plan: side roads, roundabouts, kind of place along it;
  // needs the direction of travel) and, in «Automatico», the zone where the car is. A zone is taken when two looks in a row agree (the first one
  // at once). The map must be zoomed in enough to hold buildings and minor roads, or it says nothing. A jump of more than 300 m (a seek in the replay)
  // rebuilds the surroundings at once.
  function createFeeder(now=()=>performance.now()) {
    let at=-Infinity,last=null,pending=null,origin=null;
    return function feed(car,map,geo) {
      const st=car?.cityState?.();
      if(!st||st.mode==='off'||!geo||!Number.isFinite(geo.lon)||!Number.isFinite(geo.lat))return false;
      const t=now();if(t-at<3000)return false;
      const moved=origin?Math.hypot(...root.WaveBuildings.project(geo.lon,geo.lat,origin)):Infinity;
      if(origin&&moved<15&&t-at<20000)return false;
      if(!map?.getSource?.('openmaptiles')||!(map.getZoom?.()>=13.5))return false;
      at=t;
      const jump=moved>300&&moved!==Infinity,first=origin===null;origin={lon:geo.lon,lat:geo.lat};
      let stats,plan=null;try{
        const q=layer=>map.querySourceFeatures('openmaptiles',{sourceLayer:layer});
        const features={buildings:q('building'),landuse:q('landuse'),roads:q('transportation')};
        plan=root.WaveRoadPlan&&Number.isFinite(geo.heading)?root.WaveRoadPlan.plan(features,geo,classifyZone):null;
        // The figures around the car only when the plan does not already say where the car is (they cost as much again).
        stats=plan?.zones?.some(z=>z.d0<=0&&z.d1>0)?null:zoneStats(features,origin);
      }catch(_){return false;}
      if(plan||jump)car.setCityPlan?.(plan,{reset:jump});
      if(st.mode!=='auto'&&st.mode!=='mappa')return !!plan;
      // Where the car is: the plan's stretch under it, else the figures around it.
      const here=plan?.zones?.find(z=>z.d0<=0&&z.d1>0)?.zone,zone=here||classifyZone(stats);if(!zone)return !!plan;
      if(first||jump||zone===pending||zone===last){const changed=zone!==last||first||jump;last=zone;pending=null;if(changed)car.setCityZone(zone,{reset:first||jump,stats});return true;}
      pending=zone;return !!plan;
    };
  }

  function parse(buffer) {
    const head=new DataView(buffer);
    if(head.getUint32(0,true)!==MAGIC)throw Error('Ambiente 3D non valido');
    const size=head.getUint32(4,true),info=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,size))),base=8+size+((4-(8+size)%4)%4);
    return {...info,assets:info.assets.map(a=>({...a,
      position:new Uint16Array(buffer,base+a.position,a.vertices*3),normal:new Int8Array(buffer,base+a.normal,a.vertices*4),uv:new Uint16Array(buffer,base+a.uv,a.vertices*2),
      index:a.wide?new Uint32Array(buffer,base+a.index,a.indices):new Uint16Array(buffer,base+a.index,a.indices)}))};
  }

  // The map's plan (WaveRoadPlan.plan: metres from the car) in absolute metres along the scene's road, given the odometer when it was read.
  function absolutePlan(plan,odometer) {
    if(!plan)return null;
    const at=d=>odometer+d;
    return {from:at(plan.back??-BEHIND_M),to:at(plan.reach??0),
      junctions:(plan.junctions||[]).map(j=>({u:at(j.d),left:!!j.left,right:!!j.right,cls:j.cls})),
      rings:plan.roundabout?[{u:at(plan.roundabout.d),radius:plan.roundabout.radius,centre:plan.roundabout.centre,exits:plan.roundabout.exits||[]}]:[],
      zones:(plan.zones||[]).map(z=>({u0:at(z.d0),u1:at(z.d1),zone:z.zone}))};
  }
  const zoneOfPlan=(ctx,u)=>ctx?.zones?.find(z=>z.u0<=u&&u<z.u1)?.zone||null;

  // Ring and island of a roundabout, in the frame of its centre (x left, z ahead, y up), with vertex colours: island raised behind a kerb, the
  // carriageway round it with its edge lines, and the roads leaving it (angles in the same frame) for 28 m.
  function ringGeometry(THREE,{inner,outer,exits}) {
    const pos=[],col=[],nor=[],N=56,C={grass:[.33,.52,.22],kerb:[.72,.73,.75],asphalt:[.24,.25,.27],line:[.92,.93,.94]};
    const tri=(a,b,c,color,n=[0,1,0])=>{pos.push(...a,...b,...c);for(let k=0;k<3;k++){col.push(...C[color]);nor.push(...n);}};
    const quad=(a,b,c,d,color,n)=>{tri(a,b,c,color,n);tri(a,c,d,color,n);};
    const P=(r,t,y)=>[Math.cos(t)*r,y,Math.sin(t)*r];
    const band=(r0,r1,y,color)=>{for(let i=0;i<N;i++){const t0=i/N*Math.PI*2,t1=(i+1)/N*Math.PI*2;quad(P(r0,t0,y),P(r1,t0,y),P(r1,t1,y),P(r0,t1,y),color);}};
    for(let i=0;i<N;i++){const t0=i/N*Math.PI*2,t1=(i+1)/N*Math.PI*2,n=[Math.cos((t0+t1)/2),0,Math.sin((t0+t1)/2)];
      tri([0,.15,0],P(inner,t0,.15),P(inner,t1,.15),'grass');quad(P(inner,t0,0),P(inner,t1,0),P(inner,t1,.15),P(inner,t0,.15),'kerb',n);}
    band(inner,outer,-.004,'asphalt');band(inner+.2,inner+.35,.006,'line');band(outer-.35,outer-.2,.006,'line');
    for(const a of exits||[]){
      const f=[Math.cos(a),Math.sin(a)],l=[-f[1],f[0]],w=4,r0=outer-1,r1=outer+28;
      const at=(r,s)=>[f[0]*r+l[0]*s,-.004,f[1]*r+l[1]*s];
      quad(at(r0,-w),at(r1,-w),at(r1,w),at(r0,w),'asphalt');
    }
    const g=new THREE.InstancedBufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(nor,3));g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
    return g;
  }

  // The three.js side. One instanced mesh per asset; every vertex is placed on the road's curve in the vertex shader (same mapping as `bend`), so the whole
  // town bends with the asphalt and the CPU only rewrites the instances when a block enters or leaves. Rigid objects (a roundabout and what stands on it)
  // move as one piece with their pivot. Same fog as the scene, plus a haze before the end.
  function createLayer(THREE,data,palette,{fog,fogColor}) {
    const group=new THREE.Group(),lib=catalog(data.assets);
    const U={uOdo:{value:0},uCurv:{value:0},uOff:{value:NOMINAL_LANES.left},uScale:{value:1},uHalf:{value:TILE_HALF_M},uFog:fog,uFogC:fogColor,uRad:{value:AHEAD_M}};
    const FOG_GLSL='{float ex=abs(vBW.x)/uFog.x,ez=abs(vBW.z)/uFog.y;float fm=uFog.z<.5?length(vec2(ex,ez)):uFog.z<1.5?length(vBW.xz)/min(uFog.x,uFog.y):max(ex,ez);float ft=clamp((fm-.5)/.5,0.,1.);ft=ft*ft*(3.-2.*ft);float rt=smoothstep(.72,1.,length(vBW.xz)/uRad);gl_FragColor.rgb=mix(gl_FragColor.rgb,uFogC,max(ft,rt));}';
    const shaded=material=>{material.onBeforeCompile=sh=>{
      Object.assign(sh.uniforms,U);
      sh.vertexShader=sh.vertexShader.replace('#include <common>',`#include <common>
        attribute vec4 iA;attribute vec3 iB;attribute vec3 iC;uniform float uOdo;uniform float uCurv;uniform float uOff;uniform float uScale;uniform float uHalf;varying vec3 vBW;
        vec3 cityP;float cityYaw;
        void cityMap(vec3 p){
          float c=cos(iA.z),s=sin(iA.z);vec3 q=vec3(p.x*iB.x,p.y,p.z*iB.y);vec3 r=vec3(q.x*c+q.z*s,q.y,-q.x*s+q.z*c);
          if(iC.z>.5){
            // Rigid: only the pivot follows the curve; the object keeps its shape round it. Past the centre of a tight bend the pivot stays on it.
            float lat0=uOff+iA.x,a0=iA.y-uOdo,yb;vec3 c0;
            if(abs(uCurv)<5e-4){c0=vec3(lat0+.5*uCurv*a0*a0,0.,a0);yb=uCurv*a0;}
            else{float R=1./uCurv,sg=sign(R),ar=abs(R),rr=max(0.,ar-lat0*sg),th=a0/ar;c0=vec3(R-sg*rr*cos(th),0.,rr*sin(th));yb=sg*th;if(abs(th)>2.1)c0.y=-1e4;}
            vec3 o=r+vec3(iC.x,0.,iC.y);float cy=cos(yb),sy=sin(yb);
            cityP=c0+vec3(o.x*cy+o.z*sy,o.y,-o.x*sy+o.z*cy);cityYaw=iA.z+yb;return;
          }
          float road=1.-step(.5,abs(iA.w));
          // On the outside of a bend a straight front comes closer to the road in its middle, by the sagitta of its chord: the object steps back by as much.
          float sag=iA.w*uCurv<0.?iB.z*iB.z*abs(uCurv)*.5:0.;
          float lat=uOff+mix(iA.w*(uHalf+iA.x+sag)+r.x,(iA.x+r.x)*uScale,road),ahead=iA.y-uOdo+r.z;
          float centre=uOff+mix(iA.w*(uHalf+iA.x+sag),iA.x*uScale,road),cAhead=iA.y-uOdo;
          if(abs(uCurv)<5e-4){cityP=vec3(lat+.5*uCurv*ahead*ahead,r.y,ahead);cityYaw=iA.z+uCurv*ahead;}
          else{float R=1./uCurv,sg=sign(R),ar=abs(R),rr=ar-lat*sg,th=ahead/ar;cityP=vec3(R-sg*rr*cos(th),r.y,rr*sin(th));cityYaw=iA.z+sg*th;
            // Far round a tight bend the circle closes on itself: what would come back towards the car, or past the centre of the bend, is not drawn.
            if(abs(cAhead/ar)>2.1||ar-centre*sg<2.)cityP=vec3(0.,-1e4,0.);}
        }`)
        .replace('#include <beginnormal_vertex>','cityMap(position);vec3 objectNormal=vec3(normal);{float c=cos(cityYaw),s=sin(cityYaw);objectNormal=vec3(objectNormal.x*c+objectNormal.z*s,objectNormal.y,-objectNormal.x*s+objectNormal.z*c);}')
        .replace('#include <begin_vertex>','vec3 transformed=cityP;vBW=(modelMatrix*vec4(transformed,1.)).xyz;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nuniform vec3 uFog;uniform vec3 uFogC;uniform float uRad;varying vec3 vBW;')
        .replace('#include <dithering_fragment>','#include <dithering_fragment>\n'+FOG_GLSL);
    };return material;};
    const material=shaded(new THREE.MeshStandardMaterial({map:palette,roughness:.92,metalness:0,envMapIntensity:.6}));
    const ringMaterial=shaded(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.95,metalness:0,envMapIntensity:.5,side:THREE.DoubleSide}));
    const instances=(g,capacity)=>{g.setAttribute('iA',new THREE.InstancedBufferAttribute(new Float32Array(capacity*4),4));g.setAttribute('iB',new THREE.InstancedBufferAttribute(new Float32Array(capacity*3),3));g.setAttribute('iC',new THREE.InstancedBufferAttribute(new Float32Array(capacity*3),3));};
    const meshes=new Map();
    for(const a of data.assets){
      const g=new THREE.InstancedBufferGeometry(),s=a.size.map(v=>v||1),n=a.vertices,pos=new Float32Array(n*3),nor=new Float32Array(n*3);
      for(let i=0;i<n;i++)for(let c=0;c<3;c++){pos[i*3+c]=a.min[c]+a.position[i*3+c]/65535*s[c];nor[i*3+c]=a.normal[i*4+c]/127;}
      g.setAttribute('position',new THREE.BufferAttribute(pos,3));g.setAttribute('normal',new THREE.BufferAttribute(nor,3));
      g.setAttribute('uv',new THREE.BufferAttribute(a.uv,2,true));g.setIndex(new THREE.BufferAttribute(a.index,1));g.instanceCount=0;
      const mesh=new THREE.Mesh(g,material);mesh.frustumCulled=false;mesh.visible=false;mesh.renderOrder=a.kind==='road'?-5:0;group.add(mesh);
      meshes.set(a.id,{mesh,geometry:g,capacity:0,kind:a.kind});
    }
    const rings=new Map();
    // Ground: one plane under everything, the colour of the zone; it does not bend (it has no pattern) and sits just under the road pieces.
    const groundMat=new THREE.MeshStandardMaterial({color:GROUND.periferia,roughness:1,metalness:0});
    groundMat.onBeforeCompile=sh=>{Object.assign(sh.uniforms,U);
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vBW;').replace('#include <begin_vertex>','#include <begin_vertex>\nvBW=(modelMatrix*vec4(transformed,1.)).xyz;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nuniform vec3 uFog;uniform vec3 uFogC;uniform float uRad;varying vec3 vBW;').replace('#include <dithering_fragment>','#include <dithering_fragment>\n'+FOG_GLSL);};
    const groundPlane=new THREE.Mesh(new THREE.PlaneGeometry(AHEAD_M*2.4,AHEAD_M*2.4),groundMat);groundPlane.rotation.x=-Math.PI/2;groundPlane.position.y=-.02;groundPlane.renderOrder=-6;groundPlane.frustumCulled=false;group.add(groundPlane);
    const groundTarget=new THREE.Color(GROUND.periferia);
    const blocks=new Map();let seed=(Math.random()*2**31)>>>0,zone=null,base=0,shown='',tiles=false,roads=true,ctx=null,autoZones=false;
    // The zone of a block: from the map's plan along the road in «Automatico», else the zone of the car.
    const zoneOf=i=>(autoZones&&zoneOfPlan(ctx,i*BLOCK_M+BLOCK_M/2))||zone;
    const rebuild=odometer=>{
      const wanted=blocksAround(odometer),key=`${zone}:${wanted[0]}:${wanted[wanted.length-1]}`;
      if(key===shown)return false;shown=key;
      for(const i of wanted)if(!blocks.has(i))blocks.set(i,generateBlock(i,zoneOf(i),seed,lib,ctx));
      for(const i of [...blocks.keys()])if(!wanted.includes(i))blocks.delete(i);
      base=Math.floor(odometer);
      const per=new Map();
      for(const i of wanted)for(const p of blocks.get(i))(per.get(p.id)||per.set(p.id,[]).get(p.id)).push(p);
      const fill=(g,list,kind)=>{
        const A=g.attributes.iA,B=g.attributes.iB,C=g.attributes.iC;
        list.forEach((p,k)=>{A.array.set([p.x,p.u-base,p.yaw,p.side],k*4);B.array.set([p.sx,p.sz,p.side&&kind!=='road'?alongHalf(lib.byId[p.id],p.yaw):0],k*3);C.array.set(p.rigid?[p.rigid[0],p.rigid[1],1]:[0,0,0],k*3);});
        A.needsUpdate=B.needsUpdate=C.needsUpdate=true;
      };
      tiles=false;
      for(const [id,m] of meshes){
        const list=per.get(id)||[];
        if(list.length>m.capacity){m.capacity=Math.max(8,list.length*2);instances(m.geometry,m.capacity);}
        if(list.length){fill(m.geometry,list,m.kind);if(m.kind==='road')tiles=true;}
        m.geometry.instanceCount=list.length;m.mesh.visible=list.length>0&&(m.kind!=='road'||roads);
      }
      // Roundabouts: one mesh each, kept while their block is laid out.
      const keep=new Set();
      for(const p of per.get('@ring')||[]){
        const key=`${p.u.toFixed(1)}:${p.x.toFixed(1)}:${p.ring.inner.toFixed(1)}:${p.ring.exits.join(',')}`;keep.add(key);
        let m=rings.get(key);
        if(!m){const g=ringGeometry(THREE,p.ring);instances(g,1);g.instanceCount=1;m=new THREE.Mesh(g,ringMaterial);m.frustumCulled=false;m.renderOrder=-5.5;group.add(m);rings.set(key,m);}
        fill(m.geometry,[p],'ring');
      }
      for(const [key,m] of rings)if(!keep.has(key)){group.remove(m);m.geometry.dispose();rings.delete(key);}
      return true;
    };
    return {
      group,lib,
      // A new zone applies to the blocks still to come (they appear at the horizon); reset = everything again, at once (a choice in the menu, a seek).
      setZone(next,{reset=false}={}){
        if(!ZONES.includes(next))return;
        if(next===zone&&!reset)return;
        zone=next;groundTarget.setHex(GROUND[next]);shown='';
        if(reset){blocks.clear();groundMat.color.copy(groundTarget);}
      },
      // The road ahead from the map (WaveRoadPlan.plan), read when the odometer said `odometer`. Blocks still far ahead (in the haze) are laid out
      // again with it; nearer ones keep what is already shown. The first plan, a seek (reset) or a change of `auto` redo everything. null = no plan.
      setPlan(plan,odometer,{reset=false,auto=false}={}){
        const first=!ctx&&!!plan;ctx=absolutePlan(plan,odometer);
        if(reset||first||auto!==autoZones){autoZones=auto;blocks.clear();}
        else for(const i of [...blocks.keys()])if(i*BLOCK_M>odometer+140)blocks.delete(i);
        shown='';
      },
      reseed(value){seed=value>>>0;blocks.clear();shown='';},
      // Where the haze is complete: the end of what is laid out, or less when the camera sees less far.
      setReach(metres){U.uRad.value=Math.max(60,Math.min(AHEAD_M,metres));},
      // Per frame: odometer (metres along the road), the asphalt's curvature, the camera's left and right lines. Returns true while something still eases.
      step(odometer,curvature,left,right,dt){
        if(!zone)return false;
        rebuild(odometer);
        const fit=laneFit(left,right);
        U.uOdo.value=odometer-base;U.uCurv.value=curvature;U.uOff.value=fit.offset;U.uScale.value=fit.scale;U.uHalf.value=fit.half;
        const before=groundMat.color.getHex();groundMat.color.lerp(groundTarget,Math.min(1,dt*1.5));
        return groundMat.color.getHex()!==before;
      },
      state:()=>({zone,blocks:[...blocks.keys()],tiles,instances:[...meshes.values()].reduce((s,m)=>s+m.geometry.instanceCount,0),roundabouts:rings.size,
        plan:ctx?{from:Math.round(ctx.from),to:Math.round(ctx.to),junctions:ctx.junctions.map(j=>({u:Math.round(j.u),left:j.left,right:j.right})),rings:ctx.rings.map(g=>({u:Math.round(g.u),radius:g.radius})),zones:ctx.zones.map(z=>z.zone)}:null}),
      get tiles(){return tiles&&roads;},
      // The kit's road pieces can step aside (the ground map is shown instead): buildings stay.
      roadPieces(on){if(on===roads)return;roads=on;for(const m of meshes.values())if(m.kind==='road')m.mesh.visible=on&&m.geometry.instanceCount>0;},
      dispose(){for(const m of meshes.values())m.geometry.dispose();for(const m of rings.values())m.geometry.dispose();material.dispose();ringMaterial.dispose();groundMat.dispose();groundPlane.geometry.dispose();palette.dispose?.();},
    };
  }
  // Loads city.bin and its palette once per page.
  let loading=null;
  function load(THREE,url='/gui/models/city.bin') {
    return loading??=Promise.all([fetch(url).then(r=>{if(!r.ok)throw Error('Ambiente 3D non disponibile');return r.arrayBuffer();}),
      new THREE.TextureLoader().loadAsync(url.replace(/[^/]+$/,'city-palette.jpg'))]).then(([buffer,palette])=>{
        palette.colorSpace=THREE.SRGBColorSpace;palette.magFilter=THREE.NearestFilter;palette.generateMipmaps=false;palette.minFilter=THREE.LinearFilter;
        return {data:parse(buffer),palette};
      }).catch(e=>{loading=null;throw e;});
  }
  const api={absolutePlan,ringGeometry,alongHalf,ZONES,ZONE_LABEL,PROFILES,CELL_M,BLOCK_M,AHEAD_M,BEHIND_M,TILE_LANE_M,TILE_HALF_M,catalog,generateBlock,blocksAround,laneFit,bend,classifyZone,zoneStats,createFeeder,parse,createLayer,load,hash,rng};
  root.WaveCity=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
