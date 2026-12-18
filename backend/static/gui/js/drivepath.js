/* The path really driven on a trip replay (GUI-055), computed once from the whole recorded track: the car's place and heading as a pure function
   of the replay time, so the 3D car never slides back, jumps or hesitates between two GPS fixes.
   How: the distance driven is the wheel speed integrated over time (the GPS one where the wheel speed is missing), and the position is a robust,
   locally weighted fit of the fixes against that distance. Standing still the distance does not grow, so the car does not move and the fixes
   taken there average out; a fix far off the others counts less, then not at all. Stretches are cut where the track has a gap. Pure, no DOM. */
(function(root){
  'use strict';
  const EARTH_RADIUS_M=6378137,DEG=Math.PI/180;
  // GAP_MS: fixes farther apart start a new stretch (shorter holes in the track, frequent while driving, are bridged); so does a jump no car
  // makes (JUMP_MS m/s + JUMP_M). SPEED_GAP_MS: wheel speeds farther apart are not joined. SIGMA_M..SIGMA_MAX_M: width of the fit along the road,
  // SIGMA_GAP times the spacing of the fixes; a point of the curve with no fix within SUPPORT times that width is bridged (Hermite) between the
  // fitted points around it. OUTLIER_M: residual beyond which a fix stops counting. STEP_M: spacing of the curve.
  const GAP_MS=30000,JUMP_MS=70,JUMP_M=50,SPEED_GAP_MS=2500,SIGMA_M=8,SIGMA_MAX_M=20,SIGMA_GAP=1.6,SUPPORT=1.5,POST_SIGMA_M=6,ARC_SIGMA_M=40,OUTLIER_M=18,STEP_M=1,HEADING_SPAN_M=8,CLOCK_MS=100,GPS_STILL_MS=1.2;
  const lerp=(a,b,f)=>a+(b-a)*f;
  const projector=o=>{const kx=DEG*EARTH_RADIUS_M*Math.cos(o.lat*DEG),ky=DEG*EARTH_RADIUS_M;return {to:(lon,lat)=>[(lon-o.lon)*kx,(lat-o.lat)*ky],from:(e,n)=>[o.lon+e/kx,o.lat+n/ky]};};
  // Index of the last element whose key is <= x (-1 if none).
  const floorIndex=(arr,x,key=v=>v)=>{let lo=0,hi=arr.length;while(lo<hi){const mid=(lo+hi)>>1;if(key(arr[mid])<=x)lo=mid+1;else hi=mid;}return lo-1;};

  // From the replay rows (the trip's /replay items): one fix per fix instant, the wheel speed (signal 1, km/h) once per instant.
  function fromRows(rows) {
    const fixes=[],speeds=[];let lastFix=-Infinity;const seen=new Set();
    for(const r of rows||[]) {
      const g=r?.gps;
      if(g&&Number.isFinite(g.latitude)&&Number.isFinite(g.longitude)&&Number.isFinite(g.t_ms)&&g.t_ms>lastFix){fixes.push({t_ms:g.t_ms,lat:g.latitude,lon:g.longitude,key:`${r.boot_id}|${r.segment_key}`});lastFix=g.t_ms;}
      for(const v of r?.signals||[])if(v.signal===1&&Number.isFinite(v.value)&&Number.isFinite(v.t_ms)&&!seen.has(v.t_ms)){seen.add(v.t_ms);speeds.push({t_ms:v.t_ms,kmh:v.value});}
    }
    speeds.sort((a,b)=>a.t_ms-b.t_ms);
    return {fixes,speeds};
  }

  // Distance driven at every CLOCK_MS from t0 to t1: wheel speed between two samples close enough, else the speed between the fixes around
  // (below GPS_STILL_MS m/s taken as standing: GPS noise alone must not move a parked car).
  function odometer(t0,t1,speeds,fixes,pts) {
    const n=Math.max(2,Math.ceil((t1-t0)/CLOCK_MS)+1),d=new Float64Array(n);
    const wheel=t=>{const i=floorIndex(speeds,t,v=>v.t_ms),a=speeds[i],b=speeds[i+1];
      if(a&&b&&b.t_ms-a.t_ms<=SPEED_GAP_MS)return Math.max(0,lerp(a.kmh,b.kmh,(t-a.t_ms)/(b.t_ms-a.t_ms)))/3.6;
      if(a&&t-a.t_ms<=SPEED_GAP_MS/2)return Math.max(0,a.kmh)/3.6;if(b&&b.t_ms-t<=SPEED_GAP_MS/2)return Math.max(0,b.kmh)/3.6;return null;};
    const gps=t=>{const i=Math.max(0,Math.min(fixes.length-2,floorIndex(fixes,t,f=>f.t_ms))),dt=(fixes[i+1].t_ms-fixes[i].t_ms)/1000;
      const v=dt>0?Math.hypot(pts[i+1][0]-pts[i][0],pts[i+1][1]-pts[i][1])/dt:0;return v<GPS_STILL_MS?0:v;};
    let prev=null;
    for(let k=0;k<n;k++){const t=t0+k*CLOCK_MS,v=wheel(t)??gps(t);d[k]=k?d[k-1]+(prev+v)/2*CLOCK_MS/1000:0;prev=v;}
    return d;
  }
  const odoAt=(st,t)=>{const x=(t-st.t0)/CLOCK_MS;if(x<=0)return st.odo[0];const i=Math.floor(x);if(i>=st.odo.length-1)return st.odo[st.odo.length-1];return lerp(st.odo[i],st.odo[i+1],x-i);};

  // Locally weighted quadratic fit of the fixes (s_j, p_j) at distance s, Gaussian of width sigma, times the robustness weight of each fix: a
  // quadratic follows a bend (a roundabout) without cutting it, so the fit can be wide enough to average the GPS noise on a straight.
  // Too few distinct distances for a quadratic: linear; all at the same distance (a stop): their mean.
  function fitAt(s,sigma,S,P,W,lo,hi) {
    const m=[0,0,0,0,0],x=[0,0,0],y=[0,0,0];
    for(let j=lo;j<=hi;j++){const d=(S[j]-s)/sigma,w=Math.exp(-.5*d*d)*W[j];if(w<1e-9)continue;
      let p=w;for(let k=0;k<5;k++){m[k]+=p;if(k<3){x[k]+=p*P[j][0];y[k]+=p*P[j][1];}p*=d;}}
    if(m[0]<1e-9)return null;
    const det3=(a)=>a[0]*(a[4]*a[8]-a[5]*a[7])-a[1]*(a[3]*a[8]-a[5]*a[6])+a[2]*(a[3]*a[7]-a[4]*a[6]);
    const M=[m[0],m[1],m[2],m[1],m[2],m[3],m[2],m[3],m[4]],dM=det3(M);
    if(Math.abs(dM)>1e-6*m[0]**3){const solve=b=>det3([b[0],m[1],m[2],b[1],m[2],m[3],b[2],m[3],m[4]])/dM;return [solve(x),solve(y)];}
    const det=m[0]*m[2]-m[1]*m[1];
    if(det>1e-6*m[0]*m[0])return [(m[2]*x[0]-m[1]*x[1])/det,(m[2]*y[0]-m[1]*y[1])/det];
    return [x[0]/m[0],y[0]/m[0]];
  }
  // Points of the curve far from every fix (a hole in the track): a cubic Hermite between the fitted points on either side, along their direction.
  function bridge(xs,ys,supported,count) {
    const dirAt=(k,back)=>{const o=Math.max(0,Math.min(count-1,k+(back?-6:6))),dx=back?xs[k]-xs[o]:xs[o]-xs[k],dy=back?ys[k]-ys[o]:ys[o]-ys[k],l=Math.hypot(dx,dy);return l>1e-6?[dx/l,dy/l]:null;};
    for(let k=1;k<count;k++){
      if(supported[k])continue;
      const a=k-1;let b=k;while(b<count-1&&!supported[b])b++;
      const L=Math.hypot(xs[b]-xs[a],ys[b]-ys[a]),c=[(xs[b]-xs[a])/(L||1),(ys[b]-ys[a])/(L||1)],ta=dirAt(a,true)||c,tb=dirAt(b,false)||c;
      for(let i=a+1;i<b;i++){const t=(i-a)/(b-a),t2=t*t,t3=t2*t,h00=2*t3-3*t2+1,h10=t3-2*t2+t,h01=-2*t3+3*t2,h11=t3-t2;
        xs[i]=h00*xs[a]+h10*L*ta[0]+h01*xs[b]+h11*L*tb[0];ys[i]=h00*ys[a]+h10*L*ta[1]+h01*ys[b]+h11*L*tb[1];}
      k=b;
    }
  }
  function fitStretch(fixes,speeds,proj) {
    const pts=fixes.map(f=>proj.to(f.lon,f.lat)),t0=fixes[0].t_ms,t1=fixes[fixes.length-1].t_ms;
    const odo=odometer(t0,t1,speeds,fixes,pts),st={t0,t1,odo};
    const S=fixes.map(f=>odoAt(st,f.t_ms)),W=new Float64Array(S.length).fill(1);
    const sMin=S[0],sMax=S[S.length-1],count=Math.max(2,Math.floor((sMax-sMin)/STEP_M)+1);
    const xs=new Float64Array(count),ys=new Float64Array(count);
    // Width of the fit: wider where the fixes are sparse along the road (fast driving), never narrower than SIGMA_M.
    const sigmaAt=s=>{const i=Math.max(0,Math.min(S.length-2,floorIndex(S,s)));let gap=0;for(let j=Math.max(0,i-1);j<=Math.min(S.length-2,i+1);j++)gap=Math.max(gap,S[j+1]-S[j]);return Math.min(SIGMA_MAX_M,Math.max(SIGMA_M,SIGMA_GAP*gap));};
    const supported=new Uint8Array(count);
    const curveAt=s=>{const x=(s-sMin)/STEP_M;if(x<=0)return [xs[0],ys[0]];const i=Math.floor(x);if(i>=count-1)return [xs[count-1],ys[count-1]];const f=x-i;return [lerp(xs[i],xs[i+1],f),lerp(ys[i],ys[i+1],f)];};
    for(let pass=0;pass<3;pass++){
      for(let k=0;k<count;k++){
        const s=sMin+k*STEP_M,sg=sigmaAt(s),r=3*sg,lo=Math.max(0,floorIndex(S,s-r)),hi=Math.max(lo,floorIndex(S,s+r));
        const j=Math.max(0,floorIndex(S,s)),gapTo=Math.min(Math.abs(s-S[j]),j+1<S.length?Math.abs(S[j+1]-s):Infinity);
        supported[k]=k===0||k===count-1||gapTo<=SUPPORT*sg?1:0;
        const p=fitAt(s,sg,S,pts,W,lo,Math.min(S.length-1,hi+1))||(k?[xs[k-1],ys[k-1]]:pts[0]);xs[k]=p[0];ys[k]=p[1];
      }
      bridge(xs,ys,supported,count);
      if(pass===2)break;
      // Robustness: bisquare on the distance of each fix from the curve.
      for(let j=0;j<S.length;j++){const c=curveAt(S[j]),r=Math.hypot(pts[j][0]-c[0],pts[j][1]-c[1])/OUTLIER_M;W[j]=r<1?(1-r*r)**2:0;}
      if(!W.some(w=>w>0))W.fill(1);
    }
    // A light Gaussian pass over the curve (POST_SIGMA_M): the quadratic fit lets some GPS noise through as a slow weave; on a 25 m roundabout
    // the pass pulls the curve in by about POST_SIGMA_M²/2R = 0.7 m.
    {const w=[],r=Math.ceil(3*POST_SIGMA_M/STEP_M);for(let i=-r;i<=r;i++)w.push(Math.exp(-.5*(i*STEP_M/POST_SIGMA_M)**2));
      const sx=Float64Array.from(xs),sy=Float64Array.from(ys);
      for(let k=0;k<count;k++){let a=0,x=0,y=0;for(let i=-r;i<=r;i++){const j=k+i;if(j<0||j>=count)continue;a+=w[i+r];x+=w[i+r]*sx[j];y+=w[i+r]*sy[j];}xs[k]=x/a;ys[k]=y/a;}}
    // How far along the curve the car is at each metre driven: the GPS noise along the road would make the car surge and slow down by up to
    // ~10%; the wheels say how far it went. The arc length of the curve is kept on average (it is the GPS distance) but its local wobble
    // against the odometer is smoothed over ARC_SIGMA_M, and the curve is sampled again at those arc lengths.
    {const arc=new Float64Array(count);for(let k=1;k<count;k++)arc[k]=arc[k-1]+Math.hypot(xs[k]-xs[k-1],ys[k]-ys[k-1]);
      const c=count>1?arc[count-1]/((count-1)*STEP_M):1,res=Float64Array.from(arc,(a,k)=>a-c*k*STEP_M),lam=new Float64Array(count);
      const r=Math.ceil(3*ARC_SIGMA_M/STEP_M),w=Array.from({length:2*r+1},(_,i)=>Math.exp(-.5*((i-r)*STEP_M/ARC_SIGMA_M)**2));
      for(let k=0;k<count;k++){let a=0,x=0;for(let i=-r;i<=r;i++){const j=k+i;if(j<0||j>=count)continue;a+=w[i+r];x+=w[i+r]*res[j];}lam[k]=Math.max(k?lam[k-1]:0,Math.min(arc[count-1],c*k*STEP_M+x/a));}
      const sx=Float64Array.from(xs),sy=Float64Array.from(ys);let j=0;
      for(let k=0;k<count;k++){while(j<count-2&&arc[j+1]<lam[k])j++;const seg=arc[j+1]-arc[j],f=seg>1e-9?Math.max(0,Math.min(1,(lam[k]-arc[j])/seg)):0;xs[k]=lerp(sx[j],sx[j+1],f);ys[k]=lerp(sy[j],sy[j+1],f);}}
    // Direction along the curve (unit vectors), from the points HEADING_SPAN_M before and after.
    const hx=new Float64Array(count),hy=new Float64Array(count),h=Math.max(1,Math.round(HEADING_SPAN_M/STEP_M));
    // Where the curve does not move (it cannot tell a direction) the nearest known direction is kept.
    hx.fill(NaN);
    for(let k=0;k<count;k++){const a=Math.max(0,k-h),b=Math.min(count-1,k+h),dx=xs[b]-xs[a],dy=ys[b]-ys[a],l=Math.hypot(dx,dy);if(l>1e-3){hx[k]=dx/l;hy[k]=dy/l;}}
    for(let k=1;k<count;k++)if(Number.isNaN(hx[k])&&!Number.isNaN(hx[k-1])){hx[k]=hx[k-1];hy[k]=hy[k-1];}
    for(let k=count-2;k>=0;k--)if(Number.isNaN(hx[k])&&!Number.isNaN(hx[k+1])){hx[k]=hx[k+1];hy[k]=hy[k+1];}
    for(let k=0;k<count;k++)if(Number.isNaN(hx[k])){hx[k]=0;hy[k]=1;}
    return {...st,key:fixes[0].key,sMin,sMax,count,xs,ys,hx,hy,fixes:fixes.length,residual:S.reduce((m,s,j)=>{const c=curveAt(s);return Math.max(m,W[j]>0?Math.hypot(pts[j][0]-c[0],pts[j][1]-c[1]):0);},0)};
  }

  // The path of a trip. rows: the replay rows, or {fixes:[{t_ms,lat,lon,key}], speeds:[{t_ms,kmh}]}. null without two fixes.
  function build(input) {
    const {fixes,speeds}=Array.isArray(input)?fromRows(input):input||{};
    if(!fixes||fixes.length<2)return null;
    const proj=projector({lon:fixes[0].lon,lat:fixes[0].lat}),stretches=[];
    let part=[fixes[0]];
    const flush=()=>{if(part.length>=2)stretches.push(fitStretch(part,speeds||[],proj));part=[];};
    for(let i=1;i<fixes.length;i++){
      const a=fixes[i-1],b=fixes[i],dt=b.t_ms-a.t_ms,[x0,y0]=proj.to(a.lon,a.lat),[x1,y1]=proj.to(b.lon,b.lat);
      if(dt>GAP_MS||b.key!==a.key||Math.hypot(x1-x0,y1-y0)>JUMP_MS*dt/1000+JUMP_M)flush();
      part.push(b);
    }
    flush();
    if(!stretches.length)return null;
    // Pose at replay time ms: {lon, lat, heading (deg from north, direction of travel), speed (m/s), s (metres driven in the stretch), stretch}, or
    // null outside every stretch (a gap in the track: the scene goes back to what it does without a path).
    function at(ms) {
      if(!Number.isFinite(ms))return null;
      const i=floorIndex(stretches,ms,st=>st.t0),st=stretches[i];
      if(!st||ms>st.t1)return null;
      const s=odoAt(st,ms),t=(ms-st.t0)/CLOCK_MS,j=Math.max(0,Math.min(st.odo.length-2,Math.floor(t))),speed=Math.max(0,(st.odo[j+1]-st.odo[j])/(CLOCK_MS/1000));
      return {...along(i,s),speed,s,stretch:i};
    }
    // Place and heading at s metres driven in stretch i (clamped to the stretch): {lon, lat, heading}.
    function along(i,s) {
      const st=stretches[i],x=Math.max(0,Math.min(st.count-1,(Math.max(st.sMin,Math.min(st.sMax,s))-st.sMin)/STEP_M)),k=Math.max(0,Math.min(st.count-2,Math.floor(x))),f=st.count>1?x-k:0;
      const e=lerp(st.xs[k],st.xs[k+1]??st.xs[k],f),n=lerp(st.ys[k],st.ys[k+1]??st.ys[k],f);
      const dx=lerp(st.hx[k],st.hx[k+1]??st.hx[k],f),dy=lerp(st.hy[k],st.hy[k+1]??st.hy[k],f);
      const [lon,lat]=proj.from(e,n);
      return {lon,lat,heading:(Math.atan2(dx,dy)/DEG+360)%360};
    }
    return {at,along,stretches:stretches.map(({t0,t1,sMin,sMax,fixes:count,residual})=>({t0,t1,sMin,sMax,length:sMax-sMin,fixes:count,residual})),origin:{lon:fixes[0].lon,lat:fixes[0].lat}};
  }
  // The replay time at every frame of the scene. The replay cursor ({ms, playing, rate, at = when it was read, same clock as `now`}) comes about
  // ten times a second; between two the clock runs by itself and is nudged towards the cursor over ~1.5 s, so the car moves at every frame
  // without steps (an error of one frame changes the speed shown by ~1%). Paused, the cursor itself; a seek (or any difference beyond JUMP_CLOCK_MS) is followed at once and reported as a jump.
  // EXTRAPOLATE_MS: beyond it without a new cursor (a throttled page, a stalled replay) the car waits instead of running ahead of the replay.
  const JUMP_CLOCK_MS=400,EXTRAPOLATE_MS=300;
  function clock() {
    let c=null;
    return {step(r,now,dt){
      const want=r.playing?r.ms+Math.min(EXTRAPOLATE_MS,Math.max(0,now-r.at))*r.rate:r.ms;
      if(c===null||!r.playing||Math.abs(want-c)>JUMP_CLOCK_MS){const jump=c===null||Math.abs(want-c)>JUMP_CLOCK_MS;c=want;return {ms:c,jump};}
      c+=dt*1000*r.rate;c+=(want-c)*Math.min(1,dt/1.5);
      return {ms:c,jump:false};
    }};
  }
  const api={build,fromRows,clock,GAP_MS,SIGMA_M,OUTLIER_M,STEP_M};
  root.WaveDrivePath=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
