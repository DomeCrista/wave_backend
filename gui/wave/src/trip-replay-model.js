(function(root){
  'use strict';
  class Player{
    constructor(duration=0){this.duration=duration;this.position=0;this.rate=1;this.playing=false;this.selected=null;}
    seek(ms){if(!Number.isFinite(ms))throw Error('Invalid replay time');this.position=Math.max(0,Math.min(this.duration,ms));return this.position;}
    speed(rate){if(![.5,1,2,4].includes(rate))throw Error('Invalid playback speed');this.rate=rate;}
    tick(elapsed){if(this.playing&&Number.isFinite(elapsed)&&elapsed>=0){this.seek(this.position+elapsed*this.rate);if(this.position>=this.duration)this.playing=false;}return this.position;}
    select(event){this.playing=false;this.selected=event.id;this.seek(event.timeline.peak_ms??event.timeline.start_ms);}
  }
  function nearest(samples,ms,maxAge=2000){
    let low=0,high=samples.length;
    while(low<high){const mid=(low+high)>>1;if(samples[mid].t_ms<=ms)low=mid+1;else high=mid;}
    const p=samples[low-1];return p&&ms-p.t_ms<=maxAge?p:null;
  }
  // Smooth replay. The samples are about a second apart: between two of them a continuous value moves in a straight line from one to the next, while
  // discrete ones (doors, lights, belts, line type) change at the sample. Never across a gap, a segment change, or more than 2 s.
  const SMOOTH_MAX_GAP_MS=2000;
  const lerp=(a,b,f)=>a+(b-a)*f;
  const SMOOTH_SIGNALS=new Set(['773:ANGLE','909:ACCEL_LONGI_ROUES','781:P263_VehV_VPsvValWhlFrtL','1067:DISTANCE_TO_LEFT_LINE','1099:DISTANCE_TO_RIGHT_LINE','1035:SECONDARY_LEFT_LINE_DISTANCE','1035:SECONDARY_RIGHT_LINE_DISTANCE',
    '1067:LEFT_LINE_ESTIMATED_CURVATURE','1067:LEFT_LINE_CURVATURE_DERIVATIVE','1067:LEFT_LINE_HEADING_ANGLE','1099:RIGHT_LINE_ESTIMATED_CURVATURE','1099:RIGHT_LINE_CURVATURE_DERIVATIVE','1099:RIGHT_LINE_HEADING_ANGLE',
    // pressione del freno (GUI-081): scorre fra due campioni come lo sterzo, non scatta
    '973:BRAKE_PRESSURE']);
  const firstAfter=(samples,low)=>{const prev=samples[low-1],next=samples[low];return prev&&next&&next.t_ms-prev.t_ms<=SMOOTH_MAX_GAP_MS&&next.t_ms>prev.t_ms&&!next.gap_before&&next.boot_id===prev.boot_id&&next.segment_key===prev.segment_key?next:null;};
  // The sample at the cursor with its numbers and its GPS position interpolated towards the next one (readout, marker on the map).
  function smoothPoint(samples,ms,maxAge=2000){
    let low=0,high=samples.length;
    while(low<high){const mid=(low+high)>>1;if(samples[mid].t_ms<=ms)low=mid+1;else high=mid;}
    const prev=samples[low-1];if(!prev||ms-prev.t_ms>maxAge)return null;
    const next=firstAfter(samples,low);if(!next)return prev;
    const f=(ms-prev.t_ms)/(next.t_ms-prev.t_ms),later=new Map((next.signals||[]).map(v=>[v.signal,v]));
    const signals=(prev.signals||[]).map(v=>{const n=later.get(v.signal);return n&&Number.isFinite(v.value)&&Number.isFinite(n.value)?{...v,value:lerp(v.value,n.value,f)}:v;});
    const gps=prev.gps&&next.gps&&Number.isFinite(next.gps.latitude)&&Number.isFinite(next.gps.longitude)?{...prev.gps,latitude:lerp(prev.gps.latitude,next.gps.latitude,f),longitude:lerp(prev.gps.longitude,next.gps.longitude,f)}:prev.gps;
    return {...prev,signals,gps};
  }
  // GPS fixes of a trip, one per fix instant (a sample repeats the last fix until the next one arrives, so interpolating between samples makes the position
  // stop and jump about once a second). Position at ms: straight line between the two fixes around it, never across a gap or a segment change.
  const GPS_MAX_GAP_MS=3000;
  function gpsFixes(rows){
    const out=[];let last=-Infinity;
    for(const r of rows||[]){const g=r.gps;if(g&&Number.isFinite(g.latitude)&&Number.isFinite(g.longitude)&&Number.isFinite(g.t_ms)&&g.t_ms>last){out.push({t_ms:g.t_ms,latitude:g.latitude,longitude:g.longitude,segment_key:r.segment_key,boot_id:r.boot_id});last=g.t_ms;}}
    return out;
  }
  function gpsAt(fixes,ms){
    let low=0,high=fixes.length;
    while(low<high){const mid=(low+high)>>1;if(fixes[mid].t_ms<=ms)low=mid+1;else high=mid;}
    const prev=fixes[low-1],next=fixes[low];if(!prev||ms-prev.t_ms>GPS_MAX_GAP_MS)return null;
    if(!next||next.t_ms-prev.t_ms>GPS_MAX_GAP_MS||next.segment_key!==prev.segment_key||next.boot_id!==prev.boot_id)return {latitude:prev.latitude,longitude:prev.longitude};
    const f=(ms-prev.t_ms)/(next.t_ms-prev.t_ms);return {latitude:lerp(prev.latitude,next.latitude,f),longitude:lerp(prev.longitude,next.longitude,f)};
  }
  // Direction of travel at ms in degrees from north (0..360), from the positions 1.5 s before and after; null when the car has not moved 6 m or a fix is missing.
  // GPS gives no course in the replay, so it comes from the track itself.
  const HEADING_HALF_WINDOW_MS=1500,HEADING_MIN_M=6;
  function headingFromFixes(fixes,ms){
    const a=gpsAt(fixes,Math.max(0,ms-HEADING_HALF_WINDOW_MS)),b=gpsAt(fixes,ms+HEADING_HALF_WINDOW_MS);
    if(!a||!b)return null;
    const rad=Math.PI/180,dLat=(b.latitude-a.latitude)*111320,dLon=(b.longitude-a.longitude)*111320*Math.cos((a.latitude+b.latitude)/2*rad);
    if(!Number.isFinite(dLat)||!Number.isFinite(dLon)||Math.hypot(dLat,dLon)<HEADING_MIN_M)return null;
    return (Math.atan2(dLon,dLat)/rad+360)%360;
  }
  const headingAt=(samples,ms)=>headingFromFixes(gpsFixes(samples),ms);
  // Vehicle state at the cursor: for each signal the newest value recorded up to then, with the age it had at that moment.
  // Same shape and rule as a Live record (LiveModel.quality); nothing is interpolated or read from after the cursor.
  function vehicleRecord(samples,ms){
    let low=0,high=samples.length;
    while(low<high){const mid=(low+high)>>1;if(samples[mid].t_ms<=ms)low=mid+1;else high=mid;}
    const latest=new Map();let speed=null,gps=null;
    // The first value after the cursor of each continuous signal, within the same stretch of data: what the held value moves towards.
    const ahead=new Map();let aheadSpeed=null;
    for(let i=low;i<samples.length&&samples[i].t_ms<=ms+SMOOTH_MAX_GAP_MS;i++){
      if(samples[i].gap_before||(samples[low-1]&&(samples[i].boot_id!==samples[low-1].boot_id||samples[i].segment_key!==samples[low-1].segment_key)))break;
      for(const v of samples[i].vehicle||[]){const key=`${v.can_id}:${v.signal_name}`;if(v.t_ms>ms&&SMOOTH_SIGNALS.has(key)&&!ahead.has(key))ahead.set(key,v);}
      for(const v of samples[i].signals||[])if(v.signal===1&&v.t_ms>ms&&!aheadSpeed)aheadSpeed=v;
    }
    for(let i=low-1;i>=0;i--){
      const s=samples[i];
      for(const v of s.vehicle||[]){
        if(v.t_ms>ms)continue;
        const key=`${v.can_id}:${v.signal_name}`,held=latest.get(key);
        if(!held||v.t_ms>held.t_ms)latest.set(key,v);
      }
      for(const v of s.signals||[])if(v.signal===1&&v.t_ms<=ms&&(!speed||v.t_ms>speed.t_ms))speed=v;
      if(!gps&&s.gps&&ms-s.gps.t_ms<=3000)gps={fix_valid:true,latitude:s.gps.latitude,longitude:s.gps.longitude};
    }
    const age=v=>Math.max(0,ms-v.t_ms);
    const good=v=>v&&[1,2].includes(v.quality)&&Number.isFinite(v.value);
    const towards=(held,next)=>good(held)&&good(next)&&next.t_ms>held.t_ms&&next.t_ms-held.t_ms<=SMOOTH_MAX_GAP_MS?lerp(held.value,next.value,Math.min(1,(ms-held.t_ms)/(next.t_ms-held.t_ms))):held.value;
    const speedValue=speed&&Number.isFinite(speed.value)&&aheadSpeed&&Number.isFinite(aheadSpeed.value)&&aheadSpeed.t_ms>speed.t_ms&&aheadSpeed.t_ms-speed.t_ms<=SMOOTH_MAX_GAP_MS?lerp(speed.value,aheadSpeed.value,Math.min(1,(ms-speed.t_ms)/(aheadSpeed.t_ms-speed.t_ms))):speed?.value;
    return {dbc_measurements:[...latest.values()].map(v=>({can_id:v.can_id,signal_name:v.signal_name,value:ahead.has(`${v.can_id}:${v.signal_name}`)?towards(v,ahead.get(`${v.can_id}:${v.signal_name}`)):v.value,quality:v.quality,age_ms:age(v)})),
      measurements:speed?[{signal_id:2,value:speedValue,quality:speed.value===null?0:1,age_ms:age(speed)}]:[],gps};
  }
  // Longitudinal acceleration and its rate of change at ms, for the attitude of the 3D body: the car's own value (ABS, 0x38D) when it is there, else the
  // slope of the speed. read(record) -> {speedKmh, accel (m/s2) | null}. Both are taken 0.4 s before and after, so a sample every second still gives a number.
  const DYNAMICS_HALF_WINDOW_MS=400;
  const dynamics=(samples,ms,read)=>{
    const at=t=>read(vehicleRecord(samples,t)),before=at(ms-DYNAMICS_HALF_WINDOW_MS),after=at(ms+DYNAMICS_HALF_WINDOW_MS),now=at(ms),span=2*DYNAMICS_HALF_WINDOW_MS/1000;
    const accelOf=(p,q)=>Number.isFinite(p.accel)?p.accel:Number.isFinite(p.speedKmh)&&Number.isFinite(q?.speedKmh)?(q.speedKmh-p.speedKmh)/3.6/span:null;
    const a=Number.isFinite(now.accel)?now.accel:accelOf(before,after),ab=Number.isFinite(before.accel)?before.accel:accelOf(before,now),aa=Number.isFinite(after.accel)?after.accel:null;
    const jerk=Number.isFinite(ab)&&Number.isFinite(aa)?(aa-ab)/span:null;
    return {accel:a===null?null:Math.round(a*100)/100,jerk:jerk===null?null:Math.round(jerk*100)/100};
  };
  // The next seconds of the trip as a track for the path ahead: steering and speed at each sample after ms, the first entry being the state at ms.
  // Values that are missing or not valid hold the last good one for up to 2 s; beyond that the track ends there.
  function futureTrack(samples,ms,horizonMs=15000){
    let low=0,high=samples.length;
    while(low<high){const mid=(low+high)>>1;if(samples[mid].t_ms<=ms)low=mid+1;else high=mid;}
    const out=[];let steering=null,speed=null,steeringAt=-Infinity,speedAt=-Infinity;
    const read=s=>{
      for(const v of s.vehicle||[])if(v.can_id===773&&v.signal_name==='ANGLE'&&[1,2].includes(v.quality)&&Number.isFinite(v.value)&&(v.t_ms<=ms+horizonMs)){steering=v.value;steeringAt=v.t_ms;}
      for(const v of s.signals||[])if(v.signal===1&&Number.isFinite(v.value)&&v.t_ms<=ms+horizonMs){speed=v.value;speedAt=v.t_ms;}
    };
    for(let i=Math.max(0,low-3);i<low;i++)read(samples[i]);
    const point=t=>steering!==null&&speed!==null&&t-steeringAt<=2000&&t-speedAt<=2000?{t_ms:t,steering,speedKmh:speed}:null;
    const first=point(ms);if(!first)return out;out.push(first);
    for(let i=low;i<samples.length&&samples[i].t_ms<=ms+horizonMs;i++){read(samples[i]);const p=point(samples[i].t_ms);if(!p)break;out.push(p);}
    return out;
  }
  function trackSegments(samples){
    const lines=[];let part=[],previous=null;
    const flush=()=>{if(part.length)lines.push(part);part=[];};
    for(const s of samples){
      if(!s.gps){flush();previous=null;continue;}
      const gpsTime=s.gps.t_ms??s.t_ms,previousTime=previous?.gps?.t_ms??previous?.t_ms;
      if(previous&&(s.segment_key!==previous.segment_key||s.t_ms-previous.t_ms>3000||gpsTime<previousTime||gpsTime-previousTime>3000||s.boot_id!==previous.boot_id))flush();
      part.push([s.gps.longitude,s.gps.latitude]);previous=s;
    }
    flush();return lines;
  }
  function series(samples,evidence,signal,sourceFilter=null){
    const points=[],seen=new Set();
    for(const sample of samples)for(const v of sample.signals||[])if(v.signal===signal)points.push({...v,boot_id:sample.boot_id,segment_key:sample.segment_key});
    for(const v of evidence)if(v.signal===signal)points.push({...v,value:v.valid_for_plot?v.value:null,segment_key:v.segment_key||`evidence:${v.boot_id}`});
    const sourceKey=v=>`${v.source}:${v.source_can_id??'unknown'}`;
    points.sort((a,b)=>a.t_ms-b.t_ms||String(a.source).localeCompare(String(b.source)));
    const values=[];let previous=null;
    for(const v of points){
      if(sourceFilter!==null&&sourceKey(v)!==sourceFilter)continue;
      const key=`${v.boot_id}:${v.acquired_us}:${v.signal}:${v.value}:${v.source}`;if(seen.has(key))continue;seen.add(key);
      const maxGap=v.source==='driving_context_or_peak'?250:2000;
      if(previous&&(v.boot_id!==previous.boot_id||v.segment_key!==previous.segment_key||v.t_ms-previous.t_ms>maxGap))values.push({x:v.t_ms/1000,y:null});
      values.push({x:v.t_ms/1000,y:v.value,meta:v});previous=v;
    }
    return values;
  }
  function routeLayout(paths,width=640,height=280,view=null){
    let anchor=null;
    const projected=paths.map(path=>{
      let previous=anchor;
      return path.filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85.05112878).map(([lon,lat])=>{
        let x=(lon+180)/360;if(previous!==null)x+=Math.round(previous-x);previous=x;if(anchor===null)anchor=x;
        const y=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2;return [x,y];
      });
    }).filter(path=>path.length);
    const points=projected.flat();if(!points.length)return null;
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const [x,y] of points){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    const fitZoom=minX===maxX&&minY===maxY?15:Math.max(0,Math.min(17,Math.floor(Math.log2(Math.min((width-64)/(256*Math.max(1e-12,maxX-minX)),(height-64)/(256*Math.max(1e-12,maxY-minY)))))));
    const zoom=view?.zoom??fitZoom,center=view?.center||[(minX+maxX)/2,(minY+maxY)/2];
    const count=2**zoom,scale=256*count,left=center[0]*scale-width/2,top=center[1]*scale-height/2;
    const lines=projected.map(path=>path.map(([x,y])=>[+(x*scale-left).toFixed(2),+(y*scale-top).toFixed(2)]));
    const tiles=[];
    for(let x=Math.floor(left/256);x<=Math.floor((left+width)/256);x++)for(let y=Math.floor(top/256);y<=Math.floor((top+height)/256);y++){
      if(y<0||y>=count)continue;
      tiles.push({url:`/map/tiles/${zoom}/${(x%count+count)%count}/${y}.png`,left:x*256-left,top:y*256-top});
    }
    return {width,height,zoom,center,lines,tiles,start:lines[0][0],end:lines.at(-1).at(-1)};
  }
  class RouteViewport{
    constructor(paths){this.paths=paths;this.reset();}
    reset(){const fit=routeLayout(this.paths);this.zoom=fit?.zoom??0;this.center=fit?.center||[.5,.5];}
    layout(){return routeLayout(this.paths,640,280,this);}
    pan(dx,dy){if(!Number.isFinite(dx)||!Number.isFinite(dy))return;const scale=256*2**this.zoom;this.center=[Math.max(-1e6,Math.min(1e6,this.center[0]-dx/scale)),Math.max(0,Math.min(1,this.center[1]-dy/scale))];}
    zoomBy(delta,point=[320,140]){
      if(!Number.isFinite(delta)||!point.every(Number.isFinite))return;
      const zoom=Math.max(0,Math.min(19,Math.round(this.zoom+delta)));if(zoom===this.zoom)return;
      const old=256*2**this.zoom,next=256*2**zoom;
      this.center=[Math.max(-1e6,Math.min(1e6,this.center[0]+(point[0]-320)*(1/old-1/next))),Math.max(0,Math.min(1,this.center[1]+(point[1]-140)*(1/old-1/next)))];this.zoom=zoom;
    }
  }
  root.WaveTripReplayModel={Player,nearest,smoothPoint,vehicleRecord,futureTrack,dynamics,headingAt,gpsFixes,gpsAt,headingFromFixes,trackSegments,series,routeLayout,RouteViewport};
  if(typeof module==='object')module.exports=root.WaveTripReplayModel;
})(globalThis);
