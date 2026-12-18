/* Peugeot 208 rendered from the user's 3D model, converted by gui/wave/build-car-model.mjs (ADR-0095).
   Model axes: +z front, +x driver side (left-hand drive), y up, metres.
   parseModel is pure and runs in Node; the scene needs three.js and is loaded lazily. */
(function (root) {
  'use strict';
  const THREE_URL='/gui/vendor/three/three.module.min.js',MODEL_URL='/gui/models/car208.bin',MODELS_URL='/gui/models/models.json',DEFAULT_MODEL=Object.freeze({id:'car208',label:'Peugeot 208 GT',file:'car208.bin'}),MAGIC=0x38303243;
  const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
  // Hinges on the door leading edges and on the roof; sign opens each panel outwards.
  const HINGE={driver:{at:[.81,.6,.80],sign:-1},rearLeft:{at:[.82,.6,-.27],sign:-1},passenger:{at:[-.81,.6,.80],sign:1},rearRight:{at:[-.82,.6,-.27],sign:1}};
  const TRUNK_HINGE=[0,1.375,-1.29],DOOR_ANGLE=1.05,TRUNK_ANGLE=1.15;

  // Sun position (NOAA low-precision formulas). Azimuth from north, clockwise; hourAngle negative before solar noon.
  function solarPosition(ms,lat,lon) {
    const rad=Math.PI/180,n=ms/86400000+2440587.5-2451545,L=280.46+.9856474*n,g=(357.528+.9856003*n)*rad,lam=(L+1.915*Math.sin(g)+.02*Math.sin(2*g))*rad,eps=(23.439-4e-7*n)*rad;
    const ra=Math.atan2(Math.cos(eps)*Math.sin(lam),Math.cos(lam)),dec=Math.asin(Math.sin(eps)*Math.sin(lam)),gmst=(18.697374558+24.06570982441908*n)*15*rad;
    let ha=gmst+lon*rad-ra;ha=Math.atan2(Math.sin(ha),Math.cos(ha));
    const phi=lat*rad,el=Math.asin(Math.sin(phi)*Math.sin(dec)+Math.cos(phi)*Math.cos(dec)*Math.cos(ha));
    const az=Math.atan2(Math.sin(ha),Math.cos(ha)*Math.sin(phi)-Math.tan(dec)*Math.cos(phi))+Math.PI;
    return {elevation:el/rad,azimuth:az/rad,hourAngle:ha/rad};
  }
  function dayPhase(elevation,hourAngle) {
    if(elevation<-6)return 'Notte';
    if(elevation<5)return hourAngle<0?'Alba':'Sera';
    return Math.abs(hourAngle)<25?'Giorno':hourAngle<0?'Mattina':'Pomeriggio';
  }
  // Fixed scenes offered by the menu: elevation, azimuth, afternoon warmth.
  const SKY_PRESETS={mattina:{elevation:20,azimuth:115,pm:0,name:'Mattina'},giorno:{elevation:62,azimuth:180,pm:.4,name:'Giorno'},pomeriggio:{elevation:26,azimuth:245,pm:1,name:'Pomeriggio'},sera:{elevation:2,azimuth:285,pm:1,name:'Sera'},notte:{elevation:-25,azimuth:0,pm:.5,name:'Notte'}};
  // Light of the scene against the sun's elevation; between two rows every value is interpolated, so nothing ever jumps.
  const SKY_KEYS=[
    {e:-20,sunI:.25,sun:[.55,.66,.95],top:[.012,.018,.04],hor:[.04,.055,.1],gnd:[.02,.022,.028],env:.8,soft:.14,road:.42,line:.62,exposure:1.08,beam:1.25,cast:.22,contact:.55,stars:1},
    {e:-6,sunI:.3,sun:[.7,.62,.85],top:[.05,.08,.2],hor:[.6,.38,.36],gnd:[.05,.05,.06],env:.72,soft:.35,road:.62,line:.74,exposure:1.04,beam:1,cast:.2,contact:.6,stars:.25},
    {e:2,sunI:.85,sun:[1,.56,.32],top:[.17,.27,.5],hor:[1,.62,.42],gnd:[.14,.11,.1],env:.85,soft:.65,road:.95,line:.86,exposure:1,beam:.7,cast:.3,contact:.62,stars:0},
    {e:12,sunI:1.25,sun:[1,.8,.6],top:[.24,.41,.72],hor:[.95,.82,.72],gnd:[.2,.19,.18],env:.92,soft:.85,road:1.25,line:.95,exposure:1,beam:.42,cast:.46,contact:.62,stars:0},
    {e:35,sunI:1.5,sun:[1,.95,.87],top:[.23,.45,.82],hor:[.78,.86,.95],gnd:[.26,.26,.26],env:.95,soft:.95,road:1.55,line:1,exposure:.96,beam:.3,cast:.55,contact:.6,stars:0},
    {e:65,sunI:1.65,sun:[1,.99,.96],top:[.21,.45,.86],hor:[.8,.88,.97],gnd:[.3,.3,.3],env:.96,soft:.95,road:1.75,line:1,exposure:.92,beam:.25,cast:.6,contact:.58,stars:0},
  ];
  function skyAt(elevation,pm=.5) {
    const K=SKY_KEYS,e=clamp(elevation,K[0].e,K[K.length-1].e);let i=0;while(i<K.length-2&&e>K[i+1].e)i++;
    const a=K[i],b=K[i+1],t=(e-a.e)/(b.e-a.e),s=t*t*(3-2*t),out={};
    for(const key of Object.keys(a)){if(key==='e')continue;out[key]=Array.isArray(a[key])?a[key].map((v,c)=>v+(b[key][c]-v)*s):a[key]+(b[key]-a[key])*s;}
    // Same height, different light: warmer after noon, cooler in the morning, fading out when the sun is high.
    const low=1-clamp((e-18)/42,0,1),warm=[1+.03*low*(1-pm)*-1,1-.05*low*pm,1-.14*low*pm+.03*low*(1-pm)];
    out.sun=out.sun.map((v,c)=>v*warm[c]);out.hor=out.hor.map((v,c)=>v*warm[c]);
    return out;
  }
  // Cinematic mode. az: 0 ahead of the car, PI/2 driver side, PI behind. sway/orbit in radians (per second for orbit).
  const SHOTS={
    parked:[{az:.8,el:.2,zoom:1.12,orbit:.05},{az:2.4,el:.34,zoom:1.05,orbit:.06},{az:4,el:.13,zoom:1.18,orbit:.04},{az:5.4,el:.72,zoom:1,orbit:.05}],
    cruising:[{az:Math.PI,el:.34,zoom:1,sway:.28},{az:1.75,el:.15,zoom:1.15,sway:.2},{az:.55,el:.24,zoom:1.1,sway:.16},{az:3.75,el:.2,zoom:1.15,sway:.18}],
    accelerating:[{az:Math.PI,el:.1,zoom:1.3,lookZ:-.5,sway:.12},{az:2.35,el:.08,zoom:1.6,lookZ:-.9,sway:.08},{az:3.95,el:.09,zoom:1.45,lookZ:-.6,sway:.08}],
    braking:[{az:Math.PI,el:.16,zoom:1.75,lookZ:-1.3,sway:.06},{az:3.65,el:.18,zoom:1.6,lookZ:-1.1,sway:.06}],
    turning:[{az:Math.PI-.75,el:.2,zoom:1.35,lookZ:-.4,sway:.08,mirror:true},{az:.7,el:.16,zoom:1.35,lookZ:.5,sway:.06,mirror:true}],
    door:[{az:.95,el:.42,zoom:1,sway:.1,mirror:true},{az:2.25,el:.3,zoom:1.05,sway:.1,mirror:true}],
    trunk:[{az:Math.PI+.45,el:.3,zoom:1.15,lookZ:-.8,sway:.12}],
  };
  const MOOD_LABEL={parked:'Fermo',cruising:'In marcia',accelerating:'In accelerazione',braking:'In frenata',turning:'In svolta',door:'Portiera aperta',trunk:'Bagagliaio aperto'};
  const MOOD_PRIORITY={cruising:0,parked:0,accelerating:1,turning:2,braking:3,door:4,trunk:4};
  const MOOD_MIN_HOLD=3.5,SHOT_SECONDS=11;
  // What the car is doing, most important first. Thresholds in km/h and m/s^2.
  function driveMood({speedKmh,accel=0,stop=false,left=false,right=false,doors={}}) {
    if(doors.trunk==='open')return {mood:'trunk',side:null};
    const leftOpen=doors.driver==='open'||doors.rearLeft==='open',rightOpen=doors.passenger==='open'||doors.rearRight==='open';
    if(leftOpen||rightOpen)return {mood:'door',side:leftOpen?'left':'right'};
    const speed=Number.isFinite(speedKmh)?speedKmh:0;
    if(speed<2)return {mood:'parked',side:null};
    if(stop||accel<-1.5)return {mood:'braking',side:null};
    if(left!==right)return {mood:'turning',side:left?'left':'right'};
    if(accel>.9)return {mood:'accelerating',side:null};
    return {mood:'cruising',side:null};
  }
  // Picks the shot: holds a situation long enough to read, unless something more important happens.
  function createDirector() {
    let key=null,mood=null,side=null,moodAt=0,shotAt=0;const next={};
    const pick=name=>{const list=SHOTS[name],i=next[name]||0;next[name]=(i+1)%list.length;return list[i];};
    let shot=null;
    return {step(input,t){
      const want=driveMood(input),wantKey=`${want.mood}:${want.side}`;
      if(key===null||(wantKey!==key&&(t-moodAt>=MOOD_MIN_HOLD||MOOD_PRIORITY[want.mood]>MOOD_PRIORITY[mood]))){
        key=wantKey;mood=want.mood;side=want.side;moodAt=t;shotAt=t;shot=pick(mood);
      }else if(t-shotAt>=SHOT_SECONDS){shotAt=t;shot=pick(mood);}
      return {mood,side,shot,age:t-shotAt};
    }};
  }
  function shotPose(shot,age=0,side=null) {
    let az=shot.az;
    if(shot.mirror&&side==='right')az=2*Math.PI-az;
    if(shot.orbit)az+=shot.orbit*age;
    if(shot.sway)az+=shot.sway*Math.sin(age*.28);
    return {az,el:shot.el+.018*Math.sin(age*.19),zoom:shot.zoom,lookZ:shot.lookZ||0};
  }
  const QUALITY={render:{bassa:1,media:1.5,alta:2,ultra:2.5},lights:{bassa:64,media:128,alta:256},shadows:{off:0,media:1024,alta:2048},textures:{bassa:0,media:1,alta:2,cemento:3,sterrato:4,mappa:1},reflections:{off:0,bassa:1,media:2,alta:3},wheelSpin:{reale:0,limitata:1,ridotta:2},fogShape:{ellittica:0,circolare:1,rettangolare:2},scenery:{off:0,mappa:1,auto:2,citta:3,periferia:4,strada:5,statale:6},edifici:{misto:0,osm:1,kit:2}};
  const DEFAULT_QUALITY=Object.freeze({render:'alta',lights:'alta',shadows:'media',textures:'media',reflections:'alta',wheelSpin:'reale',fogShape:'ellittica',scenery:'mappa',edifici:'misto'});
  // Everything the card's configuration can change, as stored in this browser. Colours by line family and by whether LKA confirms the line.
  const LINE_COLORS=Object.freeze({lineLkaSolid:'#22c55e',lineLkaDashed:'#22c55e',lineLkaWall:'#22c55e',lineNoLkaSolid:'#f4f6f8',lineNoLkaDashed:'#f4f6f8',lineNoLkaWall:'#f4f6f8'});
  const ROAD_RANGE_M=Object.freeze([40,300]),FOG_RANGE_M=Object.freeze([20,400]);
  const SCENE_DEFAULTS=Object.freeze({time:'auto',model:'car208',...DEFAULT_QUALITY,...LINE_COLORS,roadDistance:'120',fogDistance:String(FOG_RANGE_M[1]),fogSide:String(FOG_RANGE_M[1])});
  // A saved value is never trusted: anything unknown or out of range falls back to the default, so an old or edited entry cannot break the scene.
  const normalizeSettings=raw=>{
    const out={...SCENE_DEFAULTS},within=(v,[lo,hi])=>Number.isFinite(Number(v))&&v!==''&&v!==null?String(Math.round(Math.min(hi,Math.max(lo,Number(v))))):null;
    for(const key of Object.keys(out)){
      const v=raw?.[key];
      if(QUALITY[key]){if(typeof v==='string'&&Object.hasOwn(QUALITY[key],v))out[key]=v;}
      else if(key in LINE_COLORS){if(typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v))out[key]=v.toLowerCase();}
      else if(key==='roadDistance')out[key]=within(v,ROAD_RANGE_M)??out[key];
      else if(key==='fogDistance'||key==='fogSide')out[key]=within(v,FOG_RANGE_M)??out[key];
      else if(key==='model'){if(typeof v==='string'&&/^[\w-]+$/.test(v))out[key]=v;}
      else if(key==='time'){if(v==='auto'||(typeof v==='string'&&Object.hasOwn(SKY_PRESETS,v)))out[key]=v;}
    }
    return out;
  };
  // Which configured colour a line takes. Double and road edge count as continuous; the barrier is the wall.
  const lineColorKey=(type,lka)=>`line${lka?'Lka':'NoLka'}${type===2?'Dashed':type===6?'Wall':'Solid'}`;
  // Where asphalt and lines dissolve for a road distance D (metres ahead): the same proportions as the default of 120 m.
  const roadParams=distance=>({length:2*distance,fade:[distance/2,distance],lineFade:[distance*7/12,distance*11/12],far:Math.max(2*distance,120)+60});
  // Fog: it starts at half of its distance and is complete at the distance. Two distances, ahead/behind and to the sides, and a shape for how they combine:
  // ellipse (the two are the semi-axes), circle (one radius, the smaller of the two), rectangle (a box). The top of the range means no fog on that side.
  // Measured from the car: it hides the road, never the car, and does not change with the zoom.
  const NO_FOG_M=1e5,ROAD_SIDE_M=12;
  const fogAxes=(forward,side)=>({forward:forward>=FOG_RANGE_M[1]?NO_FOG_M:forward,side:side>=FOG_RANGE_M[1]?NO_FOG_M:side});
  const fogMetric=(x,z,axes,shape)=>{
    const ex=Math.abs(x)/axes.side,ez=Math.abs(z)/axes.forward;
    return shape==='circolare'?Math.hypot(x,z)/Math.min(axes.side,axes.forward):shape==='rettangolare'?Math.max(ex,ez):Math.hypot(ex,ez);
  };
  const fogAmount=metric=>{const t=Math.min(1,Math.max(0,(metric-.5)/.5));return t*t*(3-2*t);};
  // How far the asphalt extends to the sides: where the fog to the sides ends, or the usual strip when there is none.
  const roadSide=side=>side>=FOG_RANGE_M[1]?ROAD_SIDE_M:side;
  // Standard Italian plate, 520x110 mm. Holders measured on the model: height, distance from the centre, curvature.
  const PLATE_SIZE=[.52,.11],PLATE_MOUNTS=[{y:.5415,z:2.026,bend:.256,facing:1},{y:.455,z:-2.02,bend:.04,facing:-1}];
  const plateLabel=code=>`${code.slice(0,2)} ${code.slice(2,5)} ${code.slice(5)}`;
  // Wheels. The asset keeps the rims inside the body part: they are split by side when the scene is built, so the file
  // (and the plate in it) stays as it is. Centres measured on the rims of car208.bin; axes as in build-car-model.mjs.
  // Line types the scene can draw (index into the shader's pattern weights). Any other type, 0 included, is not drawn:
  // a marking the camera could not classify must not be shown as a solid one.
  const LANE_KINDS={1:0,2:1,3:2,5:3,6:4};
  const laneIsTyped=lane=>LANE_KINDS[lane?.type]!==undefined;
  // Shape of a line ahead of the car: lateral offset (m, +x = driver side) at s metres ahead = slope*s + curvature*s^2/2 + rate*s^3/6.
  // Camera conventions: curvature and its derivative positive = to the left (checked on the GPS path of boot 10818081212844440399: same size,
  // opposite sign, because the GPS counts right as positive); heading positive = car pointing left of the line, so the line drifts right: slope = -tan(heading).
  // The heading sign comes from a weak correlation (about -0.15 with the drift of the distance): treat it as inferred.
  // The polynomial is followed up to here; beyond it the line goes on along its tangent. It used to stop at 60 m and freeze the lateral offset, so in a bend
  // (up to 24 deg of direction change at that point on boot 10818081212844440399) the far part of the line restarted straight: a visible break near the horizon.
  const LANE_REACH_M=120;
  // The asphalt runs far ahead and dissolves into the horizon colour instead of ending a few metres from the car.
  // One vertex every half metre: with one every 2 m a tight bend showed as straight stretches with corners (about 100 px each next to the car).
  const LINE_VERTICES_PER_M=2;
  const ROAD_LENGTH_M=240,ROAD_FADE_M=[60,120];
  // Real lines fade far away; the simulated ones (no camera line) only show the nearest stretch of the projected path.
  const REAL_FADE_M=[ROAD_FADE_M[0]+10,ROAD_FADE_M[1]-10],SIMULATED_FADE_M=[10,34],SIMULATED_ALPHA=.55;
  // Lines reflected on the car: each pixel follows its reflected ray down to the road and evaluates the lines there, dashes and movement included,
  // blurred by the roughness of the surface and by the distance. Computed while drawing: no extra pass, so it moves as smoothly as the lines.
  const LANE_REFLECTION_GAIN=3;
  const laneShape=lane=>{
    const num=(v,lo,hi)=>Number.isFinite(v)?Math.min(hi,Math.max(lo,v)):0;
    return {slope:-Math.tan(num(lane?.heading,-30,30)*Math.PI/180),curvature:num(lane?.curvature,-.05,.05),rate:num(lane?.curvatureRate,-.00012,.00012)};
  };
  const laneOffset=(shape,ahead)=>{
    const s=Math.min(LANE_REACH_M,Math.max(-LANE_REACH_M,ahead));
    return shape.slope*s+shape.curvature*s*s/2+shape.rate*s*s*s/6+(shape.slope+shape.curvature*s+shape.rate*s*s/2)*(ahead-s);
  };
  // Body attitude from what the car measures. Braking dives the nose, accelerating squats it; a bend leans the body outward (lateral acceleration = v^2 * curvature,
  // + = left); the camera trails the car's heading, so in a bend the car looks turned into it (yaw lag = yaw rate * 0.4 s). Jerk adds a short kick to the pitch. The wheels do not tilt with the body (wheelRig follows only the heading): they stay on the asphalt, the body moves over them, and the limits keep the tyres inside the wheel arches.
  // Radians: pitch + = nose down, roll + = leaning right (left side up), yaw + = nose to the left.
  const BODY_PITCH_PER_MS2=.024,BODY_PITCH_PER_JERK=.006,BODY_ROLL_PER_MS2=.011,BODY_YAW_LAG_S=.4,BODY_MAX=[.08,.07,.3];
  const bodyMotion=(accel,jerk,speedMs,curvature)=>{
    const lim=(v,m)=>Math.max(-m,Math.min(m,v)),a=Number.isFinite(accel)?accel:0,j=Number.isFinite(jerk)?jerk:0,v=Number.isFinite(speedMs)?Math.max(0,speedMs):0,k=Number.isFinite(curvature)?curvature:0;
    return {pitch:lim(-(BODY_PITCH_PER_MS2*a+BODY_PITCH_PER_JERK*j),BODY_MAX[0])+0,roll:lim(BODY_ROLL_PER_MS2*v*v*k,BODY_MAX[1])+0,yaw:lim(BODY_YAW_LAG_S*v*k,BODY_MAX[2])+0};
  };
  // Steering. Full lock of the steering wheel (508 deg on this 208) is about 35 deg at the road wheels, a ratio of 14.5 kept linear.
  // Positive = left, like the camera's curvature.
  const STEER_LOCK_DEG=508,WHEEL_LOCK_DEG=35,WHEELBASE_M=2.538,TRACK_M=1.5;
  const wheelAngleFor=steeringDeg=>Number.isFinite(steeringDeg)?Math.max(-WHEEL_LOCK_DEG,Math.min(WHEEL_LOCK_DEG,steeringDeg*WHEEL_LOCK_DEG/STEER_LOCK_DEG))*Math.PI/180:0;
  // Ackermann: in a bend the wheel on the inside turns more than the one on the outside. Radians, + left.
  const ackermann=centre=>{
    const d=Math.abs(centre);if(d<1e-4)return {left:centre,right:centre};
    const radius=WHEELBASE_M/Math.tan(d),inner=Math.atan(WHEELBASE_M/(radius-TRACK_M/2)),outer=Math.atan(WHEELBASE_M/(radius+TRACK_M/2));
    return centre>0?{left:inner,right:outer}:{left:-outer,right:-inner};
  };
  // The path the car follows for a steering angle: bicycle model plus an understeer term, so the same angle bends the path less at speed
  // (on boot 10818081212844440399 at cruising speed the road needs about 2.6 times the steering the plain geometry says). Saturated at 1/25 m:
  // a full lock is a tight but drawable bend, not a circle of 3.6 m.
  const UNDERSTEER_S2_PER_M=.0053,PATH_CURVATURE_CAP=.04;
  const pathCurvature=(steeringDeg,speedKmh)=>{
    const delta=wheelAngleFor(steeringDeg);if(!delta)return 0;
    const v=Math.max(0,Number.isFinite(speedKmh)?speedKmh:0)/3.6;
    return PATH_CURVATURE_CAP*Math.tanh(Math.tan(delta)/(WHEELBASE_M+UNDERSTEER_S2_PER_M*v*v)/PATH_CURVATURE_CAP);
  };
  // Garage floor (Next «Auto» card): the car drives on it for real. Same bicycle model without the cap, so a full lock at walking pace turns on about 3.6 m
  // (the 208 turns in 10.4 m kerb to kerb). delta = road-wheel angle shown (rad, + left), speed in m/s; 1/m, + left.
  const floorCurvature=(delta,speedMs)=>Number.isFinite(delta)&&delta?Math.tan(delta)/(WHEELBASE_M+UNDERSTEER_S2_PER_M*Math.max(0,speedMs||0)**2):0;
  // Pose on the floor: x left, z forward, h heading (rad, + left). ds = signed distance (negative in reverse: with left lock the nose swings right).
  // An exact arc per step. x and z wrap every FLOOR_PERIOD_M, a period of the slabs (12 m) and of the puddles, snow and ripples of car-atmos.js.
  const FLOOR_PERIOD_M=420,FLOOR_SLAB_M=12;
  const floorStep=(pose,ds,curvature)=>{
    let {x,z,h}=pose;const k=Number.isFinite(curvature)?curvature:0,d=Number.isFinite(ds)?ds:0;
    if(Math.abs(k*d)<1e-7){x+=Math.sin(h)*d;z+=Math.cos(h)*d;}
    else{const h2=h+k*d;x+=(Math.cos(h)-Math.cos(h2))/k;z+=(Math.sin(h2)-Math.sin(h))/k;h=h2;}
    const wrap=v=>((v%FLOOR_PERIOD_M)+FLOOR_PERIOD_M)%FLOOR_PERIOD_M;
    return {x:wrap(x),z:wrap(z),h:Math.atan2(Math.sin(h),Math.cos(h))};
  };
  // The path the car is going to drive, from what the replay already knows: steering and speed of the next seconds, integrated with the same
  // model as pathCurvature. The result is the lateral offset of that path at z metres ahead, x(z) = curvature*z^2/2 + rate*z^3/6 (+x = left), fitted
  // by least squares: the lines then use the same polynomial as the camera's. Null when it says nothing (standing still, no data ahead).
  // track: [{t_ms, steering (deg, + = left), speedKmh}] in time order, the first entry being the moment shown.
  const PLAN_REACH_M=34,PLAN_STEP_S=.1,PLAN_MAX_GAP_S=3,PLAN_MAX_HEADING=1,PLAN_MIN_LENGTH_M=5,PLAN_RATE_LIMIT=2e-3;
  const planPath=track=>{
    if(!Array.isArray(track)||track.length<2)return null;
    let heading=0,x=0,z=0;const points=[];
    for(let i=0;i+1<track.length&&z<PLAN_REACH_M;i++){
      const a=track[i],b=track[i+1],span=(b.t_ms-a.t_ms)/1000;
      if(!(span>0)||span>PLAN_MAX_GAP_S)break;             // a hole in the data ends the plan: nothing is invented across it
      const steps=Math.max(1,Math.ceil(span/PLAN_STEP_S)),h=span/steps;
      for(let k=0;k<steps;k++){
        const f=(k+.5)/steps,steering=a.steering+(b.steering-a.steering)*f,speed=a.speedKmh+(b.speedKmh-a.speedKmh)*f;
        const ds=Math.max(0,speed)/3.6*h;if(!(ds>0))continue;
        heading+=pathCurvature(steering,speed)*ds;x+=Math.sin(heading)*ds;z+=Math.cos(heading)*ds;points.push([z,x]);
        if(Math.abs(heading)>PLAN_MAX_HEADING||z>=PLAN_REACH_M)break;
      }
      if(Math.abs(heading)>PLAN_MAX_HEADING)break;
    }
    if(z<PLAN_MIN_LENGTH_M||points.length<3)return null;
    let uu=0,uw=0,ww=0,ux=0,wx=0;
    for(const [pz,px] of points){const u=pz*pz/2,w=pz*pz*pz/6;uu+=u*u;uw+=u*w;ww+=w*w;ux+=u*px;wx+=w*px;}
    const det=uu*ww-uw*uw;if(!(Math.abs(det)>1e-12))return null;
    const clamp=(v,limit)=>Math.max(-limit,Math.min(limit,v));
    let rate=(wx*uu-ux*uw)/det,curvature=(ux*ww-wx*uw)/det;
    // A limit on one of the two is applied to the data, not after the fit: the other is solved again with the first one fixed.
    if(Math.abs(rate)>PLAN_RATE_LIMIT){rate=clamp(rate,PLAN_RATE_LIMIT);curvature=(ux-rate*uw)/uu;}
    if(Math.abs(curvature)>PATH_CURVATURE_CAP){curvature=clamp(curvature,PATH_CURVATURE_CAP);rate=clamp((wx-curvature*uw)/ww,PLAN_RATE_LIMIT);}
    return {curvature,rate,length:Math.min(z,PLAN_REACH_M)};
  };
  // The wheel's centre plane: half the front track of the 208 (1.51 m). The rims of the model are centred here (0.758); the tyres and the steering axis must be too,
  // or a turned wheel shows the rim sticking out of the tyre.
  const WHEEL_X=.755;
  // The tyre sits where it always did (0.70 m, flush with the rim face); moving it to the rim's centre pushed it out of the arch.
  const TYRE_X=.70;
  const WHEEL_Y=.316,WHEEL_Z={F:1.2,B:-1.35},WHEEL_RADIUS=.32;
  // Triangles of a rim part for each wheel: key = L/R (+x is the driver side) and F/B (+z is the front).
  function wheelTriangles(part,model) {
    const lists=new Map(),at=(v,axis)=>model.min[axis]+part.position[v*3+axis]/65535*model.scale[axis];
    for(let t=0;t<part.index.length;t+=3){
      const v=part.index[t],key=(at(v,0)>0?'L':'R')+(at(v,2)>0?'F':'B');
      if(!lists.has(key))lists.set(key,[]);
      lists.get(key).push(part.index[t],part.index[t+1],part.index[t+2]);
    }
    return new Map([...lists].map(([key,list])=>[key,new Uint32Array(list)]));
  }
  // Brake disc, hub, nuts: parts of the body model that belong to the wheel (black and chrome inside the tyre, wheel side of the track). They steer and roll with it,
  // the rest (arch liner, suspension further out of the axis) stays. Returns {wheels: Map key -> triangles, rest: triangles}.
  const HARDWARE_RADIUS_M=.29,HARDWARE_X_M=[.58,.9];
  function wheelHardware(part,model) {
    const at=(v,axis)=>model.min[axis]+part.position[v*3+axis]/65535*model.scale[axis],lists=new Map(),rest=[];
    for(let t=0;t<part.index.length;t+=3){
      let owned=true,zs=0;
      for(let k=0;k<3&&owned;k++){const v=part.index[t+k],x=Math.abs(at(v,0)),z=at(v,2),axisZ=z>0?WHEEL_Z.F:WHEEL_Z.B;zs+=z;
        owned=x>=HARDWARE_X_M[0]&&x<=HARDWARE_X_M[1]&&Math.hypot(at(v,1)-WHEEL_Y,z-axisZ)<=HARDWARE_RADIUS_M;}
      if(!owned){rest.push(part.index[t],part.index[t+1],part.index[t+2]);continue;}
      const key=(at(part.index[t],0)>0?'L':'R')+(zs>0?'F':'B');
      if(!lists.has(key))lists.set(key,[]);lists.get(key).push(part.index[t],part.index[t+1],part.index[t+2]);
    }
    return {wheels:new Map([...lists].map(([k,l])=>[k,new Uint32Array(l)])),rest:new Uint32Array(rest)};
  }
  // Radians per second shown on screen. 'reale': the wheel rolls exactly as fast as the road runs under it (v / radius), so the car never seems to slide.
  // At speed the drawn frames are too far apart for five spokes (past about 40 km/h the eye sees them slow down or run backwards, like a wheel on film):
  // 'limitata' stops at half a spoke per frame, which is steady but slower than the road above about 18 km/h.
  // 'ridotta': 60% of the true rate. The wheel is exact in 'reale' (measured: 3.125 rad per metre of asphalt), but next to a distant, foreshortened road it can look too fast.
  const WHEEL_MAX_RATE=16,WHEEL_REDUCED_FACTOR=.6;
  const wheelRate=(speedMs,limited=false)=>{
    const rate=Math.max(0,speedMs)/WHEEL_RADIUS;
    return limited?WHEEL_MAX_RATE*(1-Math.exp(-rate/WHEEL_MAX_RATE)):rate;
  };
  // Four wheel speeds (0x30D, km/h). In a bend the inner wheels run slower: the expected speed of a wheel is the vehicle speed times (1 -/+ half track * curvature),
  // + curvature = left, driver side (L) on the inside. The reference is the median of the four corrected speeds, so one slipping or locked wheel does not drag it.
  // The 10% flag and the 5 km/h floor are [D], not validated on the car.
  const WHEEL_KEYS=['LF','RF','LB','RB'],WHEEL_SLIP_FLAG=.1,WHEEL_SLIP_MIN_KMH=5,WHEEL_SLIP_FULL=.35;
  const wheelDeviations=(wheels,curvature=0)=>{
    if(!wheels)return null;
    const k=Number.isFinite(curvature)?curvature:0,norm={},list=[];
    for(const key of WHEEL_KEYS){
      const v=wheels[key];if(!Number.isFinite(v)||v<0)return null;
      norm[key]=v/Math.max(.3,1-(key[0]==='L'?1:-1)*TRACK_M/2*k);list.push(norm[key]);
    }
    list.sort((a,b)=>a-b);const ref=(list[1]+list[2])/2,dev={};
    for(const key of WHEEL_KEYS)dev[key]=ref<WHEEL_SLIP_MIN_KMH?0:norm[key]/ref-1;
    return {ref,dev};
  };
  // How fast each wheel turns relative to the common rate: its own speed over the mean of the four (1 when unknown or when the car is almost still).
  const wheelSpinRatios=wheels=>{
    const out={LF:1,RF:1,LB:1,RB:1};if(!wheels)return out;
    const v=WHEEL_KEYS.map(key=>wheels[key]);if(!v.every(Number.isFinite))return out;
    const mean=v.reduce((a,b)=>a+b,0)/4;if(mean<WHEEL_SLIP_MIN_KMH)return out;
    WHEEL_KEYS.forEach((key,i)=>{out[key]=Math.max(0,Math.min(2.5,v[i]/mean));});return out;
  };
  // Halo around each tyre. A flag from the ECU applies to the whole car (no wheel is named): ABS/ESP light all four, traction control the driven (front) ones.
  // A wheel whose own speed leaves the others (more than 10%) gets a red ring that grows with the difference. Priority per wheel: ABS > ESP > TCS > slip.
  const HALO_COLORS={abs:0x4cc9ff,esp:0xffb020,tcs:0xff7a1a,slip:0xff2d4a};
  const haloState=(assist,deviations)=>{
    const out={};
    for(const key of WHEEL_KEYS){
      const d=deviations?.dev?.[key]??0,slip=Math.abs(d)>WHEEL_SLIP_FLAG?Math.min(1,.3+.7*(Math.abs(d)-WHEEL_SLIP_FLAG)/(WHEEL_SLIP_FULL-WHEEL_SLIP_FLAG)):0;
      out[key]=assist?.abs===true?{kind:'abs',level:1}:assist?.esp===true?{kind:'esp',level:1}:assist?.tcs===true&&key[1]==='F'?{kind:'tcs',level:1}:slip?{kind:'slip',level:slip}:{kind:null,level:0};
    }
    return out;
  };
  function parseModel(buffer) {
    const head=new DataView(buffer);
    if(head.getUint32(0,true)!==MAGIC)throw Error('Modello 208 non valido');
    const size=head.getUint32(4,true),info=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,size)));
    const base=8+size+((4-(8+size)%4)%4);
    return {...info,parts:info.parts.map(p=>({part:p.part,material:p.material,
      position:new Uint16Array(buffer,base+p.position,p.vertices*3),normal:new Int16Array(buffer,base+p.normal,p.vertices*3),index:new Uint32Array(buffer,base+p.index,p.indices)}))};
  }
  async function mount(host,options={}) {
    const [THREE,response]=await Promise.all([import(options.threeUrl||THREE_URL),fetch(options.modelUrl||MODEL_URL)]);
    if(!response.ok)throw Error('Modello 208 non disponibile');
    return createScene(THREE,host,parseModel(await response.arrayBuffer()),options);
  }

  // Card del modello: impostazioni, viste, zoom, cinematica e schermo intero, uguali su ogni pagina che la mostra.
  function control(host) {
    let instance=null,last='',state=null,track=null,roads=null;
    // Scelte salvate solo in questo browser; senza storage valgono quelle predefinite.
    const KEY='wave.car3d.settings';let saved={};
    try{saved=JSON.parse(localStorage.getItem(KEY))||{};}catch{}
    const fields=[...host.querySelectorAll('[data-car-setting]')];
    const label=f=>{
      const out=host.querySelector(`[data-car-value="${f.dataset.carSetting}"]`);
      if(out)out.textContent=(f.dataset.carSetting==='fogDistance'||f.dataset.carSetting==='fogSide')&&Number(f.value)>=FOG_RANGE_M[1]?'Nessuna':`${f.value} m`;
    };
    const fill=settings=>fields.forEach(f=>{const value=settings[f.dataset.carSetting];if(value!==undefined&&(f.tagName!=='SELECT'||[...f.options].some(o=>o.value===value)))f.value=value;label(f);});
    const stored=normalizeSettings(saved);fill(stored);
    const readQuality=()=>Object.fromEntries(fields.filter(f=>f.dataset.carSetting!=='time').map(f=>[f.dataset.carSetting,f.value]));
    const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(Object.fromEntries(fields.map(x=>[x.dataset.carSetting,x.value]))));}catch{}};
    // The models on offer come from a list built with the site; without it, the one the scene was made for.
    const modelsReady=fetch(MODELS_URL).then(r=>r.ok?r.json():null).catch(()=>null).then(list=>Array.isArray(list?.models)&&list.models.length?list.models:[DEFAULT_MODEL]);
    const phase=host.querySelector('[data-car-phase]');
    let phaseName='',moodName='';
    const showPhase=()=>{if(phase)phase.textContent=moodName?`${phaseName} · ${moodName}`:phaseName;};
    const cinemaButton=host.querySelector('[data-car-cinematic]');
    const onCinematic=({on,mood})=>{moodName=on?(mood||''):'';showPhase();
      cinemaButton?.setAttribute('aria-pressed',String(on));
      if(on)host.querySelectorAll('[data-car-view]').forEach(b=>b.setAttribute('aria-pressed','false'));
      try{localStorage.setItem(KEY+'.cinematic',on?'1':'0');}catch{}
    };
    modelsReady.then(models=>{
      const select=fields.find(f=>f.dataset.carSetting==='model');
      if(select){select.replaceChildren(...models.map(m=>new Option(m.label,m.id)));select.disabled=models.length<2;}
      const chosen=models.find(m=>m.id===stored.model)||models[0];
      if(select)select.value=chosen.id;
      return mount(host,{quality:readQuality(),modelUrl:`/gui/models/${chosen.file}`,onCinematic,onPhase:({name})=>{phaseName=name;showPhase();}});
    }).then(ready=>{
      instance=ready;
      // Niente movimento automatico per chi ha chiesto di ridurlo.
      if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches&&cinemaButton){cinemaButton.disabled=true;cinemaButton.title='Non disponibile con «riduci movimento» attivo';}
      cinemaButton?.addEventListener('click',()=>instance.cinematic(cinemaButton.getAttribute('aria-pressed')!=='true'));
      try{if(localStorage.getItem(KEY+'.cinematic')==='1')instance.cinematic(true);}catch{}
      const timeField=fields.find(f=>f.dataset.carSetting==='time');
      // A slider applies while it moves; the model is loaded with the page, so changing it reloads.
      fields.forEach(f=>f.addEventListener(f.type==='range'?'input':'change',()=>{
        label(f);save();
        if(f===timeField)instance.setTime(f.value);
        else if(f.dataset.carSetting==='model')location.reload();
        else instance.configure(readQuality());
      }));
      const menu=host.querySelector('[data-car-menu]'),gear=host.querySelector('[data-car-settings]');
      const closeMenu=()=>{if(menu)menu.hidden=true;gear?.setAttribute('aria-expanded','false');};
      gear?.addEventListener('click',()=>{const open=menu.hidden;menu.hidden=!open;gear.setAttribute('aria-expanded',String(open));});
      host.addEventListener('keydown',e=>{if(e.key==='Escape'&&!menu.hidden){closeMenu();gear.focus();}});
      host.querySelector('canvas')?.addEventListener('pointerdown',closeMenu);
      const dialog=host.querySelector('[data-car-config]');
      host.querySelector('[data-car-config-open]')?.addEventListener('click',()=>{closeMenu();dialog.showModal();});
      dialog?.querySelectorAll('[data-car-config-close]').forEach(b=>b.addEventListener('click',()=>dialog.close()));
      dialog?.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
      dialog?.querySelector('[data-car-config-reset]')?.addEventListener('click',()=>{
        const model=fields.find(f=>f.dataset.carSetting==='model')?.value;
        fields.filter(f=>dialog.contains(f)&&f.dataset.carSetting!=='model').forEach(f=>{f.value=SCENE_DEFAULTS[f.dataset.carSetting];label(f);});
        save();instance.configure(readQuality());
        if(model!==SCENE_DEFAULTS.model&&fields.find(f=>f.dataset.carSetting==='model')?.querySelector?.(`option[value="${SCENE_DEFAULTS.model}"]`)){fields.find(f=>f.dataset.carSetting==='model').value=SCENE_DEFAULTS.model;save();location.reload();}
      });
      const zoomButtons=[...host.querySelectorAll('[data-car-zoom]')];
      zoomButtons.forEach(button=>button.addEventListener('click',()=>{
        const can=instance.zoom(Number(button.dataset.carZoom));
        zoomButtons.forEach(b=>{b.disabled=Number(b.dataset.carZoom)>0?!can.canIn:!can.canOut;});
      }));
      host.querySelectorAll('[data-car-view]').forEach(button=>button.addEventListener('click',()=>{
        instance.view(button.dataset.carView);
        host.querySelectorAll('[data-car-view]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
      }));
      // Way the camera follows the car in the map's world: kept in this browser.
      const camButtons=[...host.querySelectorAll('[data-car-camera]')],showCam=mode=>camButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.carCamera===mode)));
      let camMode='segui';try{camMode=localStorage.getItem(KEY+'.camera')||'segui';}catch{}
      showCam(instance.cameraMode(camMode));
      camButtons.forEach(b=>b.addEventListener('click',()=>{const mode=instance.cameraMode(b.dataset.carCamera);showCam(mode);try{localStorage.setItem(KEY+'.camera',mode);}catch{}}));
      host.querySelector('[data-car-fullscreen]')?.addEventListener('click',()=>{
        if(document.fullscreenElement)document.exitFullscreen();else host.requestFullscreen?.().catch(()=>{});
      });
      if(track)instance.setTrack(track);if(roads)instance.setRoads(roads);
      if(state){last=JSON.stringify(state);instance.update(state);}
      instance.setTime(timeField?.value||'auto',true);
    }).catch(()=>{host.dataset.state='unavailable';});
    return {rolling:()=>instance?.rolling(),attitude:()=>instance?.attitude(),wheelAngle:()=>instance?.wheelAngle()??null,lanes:()=>instance?.lanes()??[],envRefreshes:()=>instance?.envRefreshes()??0,steering:()=>instance?.steering(),plan:()=>instance?.plan(),wheelTyre:()=>instance?.wheelTyre(),setLineReflections:on=>instance?.setLineReflections(on),settings:()=>instance?.settings(),wheelsState:()=>instance?.wheelsState(),cityState:()=>instance?.cityState(),groundMapState:()=>instance?.groundMapState(),setGroundMap:(...a)=>instance?.setGroundMap(...a),setCityZone:(...a)=>instance?.setCityZone(...a),setCityPlan:(...a)=>instance?.setCityPlan(...a),setWorldFeatures:(...a)=>instance?.setWorldFeatures(...a),setTrack:t=>{track=t||null;instance?.setTrack(track);},setRoads:r=>{roads=r||null;instance?.setRoads(roads);},worldState:()=>instance?.worldState(),cameraMode:m=>instance?.cameraMode(m),reflectionSignal:scroll=>instance?.reflectionSignal(scroll),pose:(...a)=>instance?.pose(...a),garage:(...a)=>instance?.garage(...a),update(next){state=next;host.classList.toggle('is-stale',!!next.stale);const key=JSON.stringify(next);if(instance&&key!==last){last=key;instance.update(next);}}};
  }
  function createScene(THREE,host,model,options) {
    const canvas=document.createElement('canvas');
    canvas.className='car-3d__canvas';canvas.tabIndex=0;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','Peugeot 208 GT grigio metallizzato');
    const renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'low-power',preserveDrawingBuffer:!!options.preserve});
    renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1;
    host.prepend(canvas);
    const scene=new THREE.Scene(),car=new THREE.Group(),ground=new THREE.Group(),wheelRig=new THREE.Group();scene.add(car,wheelRig,ground);
    const sun=new THREE.DirectionalLight(0xffffff,.5);sun.position.set(-3,7,-4);scene.add(sun,sun.target);
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=options.softShadow?THREE.VSMShadowMap:THREE.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
    if(options.softShadow){sun.shadow.radius=14;sun.shadow.blurSamples=25;}
    sun.shadow.bias=-.0004;sun.shadow.normalBias=.025;
    Object.assign(sun.shadow.camera,{left:-7,right:7,top:7,bottom:-7,near:1,far:34});
    const carMeshes=[];

    const roadScroll={value:0};
    const physical=p=>new THREE.MeshPhysicalMaterial(p),double=THREE.DoubleSide;
    const MAT={
      paint:physical({color:0x8d9297,metalness:.75,roughness:.32,clearcoat:1,clearcoatRoughness:.04,envMapIntensity:1.05,side:double}),
      glass:physical({color:0x06090c,roughness:.3,metalness:0,transparent:true,opacity:.86,envMapIntensity:.4,side:double}),
      lens:physical({color:0x15171a,roughness:.05,metalness:.2,transparent:true,opacity:.55,envMapIntensity:1,side:double}),
      black:physical({color:0x0b0c0d,roughness:.42,metalness:0,clearcoat:.4,clearcoatRoughness:.2,envMapIntensity:.7,side:double}),
      chrome:physical({color:0xd5d8da,roughness:.16,metalness:1,side:double}),
      red:physical({color:0x7a0c11,roughness:.3,side:double}),
      tailBar:physical({color:0x5a0a0d,emissive:0xff1a1a,emissiveIntensity:.12,roughness:.8,envMapIntensity:.25,side:double}),
      stopHigh:physical({color:0x3a080a,emissive:0xff1a1a,emissiveIntensity:0,roughness:.3,side:double}),
      turnL:physical({color:0x6b4a12,emissive:0xff9a1a,emissiveIntensity:0,roughness:.8,envMapIntensity:.25,side:double}),
      turnR:physical({color:0x6b4a12,emissive:0xff9a1a,emissiveIntensity:0,roughness:.8,envMapIntensity:.25,side:double}),
      lowBeam:physical({color:0xd5d8da,emissive:0xe3eeff,emissiveIntensity:0,roughness:.16,metalness:1,side:double}),
      highBeam:physical({color:0xd5d8da,emissive:0xeaf2ff,emissiveIntensity:0,roughness:.16,metalness:1,side:double}),
      interior:physical({color:0x17181a,roughness:.85,side:double}),
      tyre:physical({color:0xffffff,roughness:.88,side:double}),
      rim:physical({color:0xc8ccd0,roughness:.24,metalness:1,side:double}),
      rimDark:physical({color:0x141517,roughness:.34,metalness:.6,side:double}),
    };
    const lnU={uLnQ:{value:3},uLnScroll:roadScroll,uLnX:{value:[0,0,0,0]},uLnBar:{value:[0,0,0,0]},
      uLnShape:{value:[0,1,2,3].map(()=>new THREE.Vector3())},uLnKinds:{value:[0,1,2,3].map(()=>new THREE.Vector4())},uLnColor:{value:[0,1,2,3].map(()=>new THREE.Vector4())},uLnFade:{value:[0,1,2,3].map(()=>new THREE.Vector2(1e5,2e5))}};
    for(const name of ['paint','black','chrome','glass'])MAT[name].onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,lnU);
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>\nuniform float uLnQ;uniform float uLnScroll;uniform float uLnX[4];uniform vec3 uLnShape[4];uniform vec4 uLnKinds[4];uniform float uLnBar[4];uniform vec4 uLnColor[4];uniform vec2 uLnFade[4];
float lnBand(float d,float w,float b){return (1.-smoothstep(w-b,w+b,abs(d)))*min(1.,w/(w*.5+b));}
vec3 lnReflect(vec2 hit,float blur){
  vec3 sum=vec3(0.);int n=uLnQ>2.5?4:2;
  for(int i=0;i<n;i++){
    vec4 col=uLnColor[i];if(col.a<.01)continue;
    float s=clamp(hit.y,-${LANE_REACH_M}.,${LANE_REACH_M}.);vec3 sh=uLnShape[i];
    float d=hit.x-(uLnX[i]+sh.x*s+.5*sh.y*s*s+sh.z*s*s*s/6.);
    float solid=lnBand(d,.075,blur);
    float dz=abs(fract((hit.y+uLnScroll-1.5)/7.5+.5)-.5)*7.5;
    float dash=uLnQ>1.5?(1.-smoothstep(1.5-blur,1.5+blur,dz))*min(1.,3./(3.+2.*blur)):.4;
    vec4 k=uLnKinds[i];
    float a=k.x*solid+k.y*solid*dash+k.z*(lnBand(d-.13,.055,blur)+lnBand(d+.13,.055,blur))+k.w*lnBand(d,.17,blur)+uLnBar[i]*lnBand(d,.22,blur)*.5;
    sum+=col.rgb*col.a*a*(1.-smoothstep(uLnFade[i].x,uLnFade[i].y,abs(hit.y)));
  }
  return sum;
}`).replace('#include <lights_fragment_maps>',`#include <lights_fragment_maps>
#if defined(RE_IndirectSpecular)
if(uLnQ>.5){
  mat3 lnW=transpose(mat3(viewMatrix));
  vec3 lnP=cameraPosition+lnW*geometryPosition,lnR=lnW*reflect(-geometryViewDir,geometryNormal);
  if(lnR.y<-.015&&lnP.y>0.){
    float lnT=lnP.y/-lnR.y;
    if(lnT<60.){
      vec2 lnHit=lnP.xz+lnR.xz*lnT;
      radiance+=lnReflect(lnHit,.02+lnT*(.015+material.roughness*material.roughness))*${LANE_REFLECTION_GAIN}.;
      #ifdef USE_CLEARCOAT
      clearcoatRadiance+=lnReflect(lnHit,.02+lnT*(.015+material.clearcoatRoughness*material.clearcoatRoughness))*${LANE_REFLECTION_GAIN}.;
      #endif
    }
  }
}
#endif`);
    };
    const pivots={};
    const groupFor=name=>{
      if(name==='body')return car;
      if(pivots[name])return pivots[name].inner;
      const pivot=new THREE.Group(),inner=new THREE.Group(),h=name==='trunk'?{at:TRUNK_HINGE,sign:0}:HINGE[name];
      pivot.position.set(...h.at);inner.position.set(-h.at[0],-h.at[1],-h.at[2]);pivot.add(inner);car.add(pivot);
      pivots[name]={pivot,inner,sign:h.sign,open:0,target:0};
      return inner;
    };
    const matrix=new THREE.Matrix4().makeScale(...model.scale.map(s=>s/65535)).setPosition(...model.min);
    const wheels=new Map();
    const wheelFor=key=>{
      if(!wheels.has(key)){
        // steer (vertical axis through the wheel) > spin (the wheel turning) > inner (the model's own coordinates).
        const steer=new THREE.Group(),spin=new THREE.Group(),inner=new THREE.Group(),z=WHEEL_Z[key[1]],x=key[0]==='L'?WHEEL_X:-WHEEL_X;
        steer.position.set(x,0,z);spin.position.set(0,WHEEL_Y,0);inner.position.set(-x,-WHEEL_Y,-z);spin.add(inner);steer.add(spin);wheelRig.add(steer);
        wheels.set(key,{steer,spin,inner,x});
      }
      return wheels.get(key).inner;
    };
    for(const part of model.parts) {
      const position=new THREE.BufferAttribute(part.position,3),normal=new THREE.BufferAttribute(part.normal,3,true);
      const add=(index,group)=>{
        const g=new THREE.BufferGeometry();
        g.setAttribute('position',position);g.setAttribute('normal',normal);
        g.setIndex(new THREE.BufferAttribute(index,1));
        const mesh=new THREE.Mesh(g,MAT[part.material]);mesh.applyMatrix4(matrix);
        if(part.material==='glass'||part.material==='lens')mesh.renderOrder=2;
        else{mesh.castShadow=true;carMeshes.push(mesh);}
        group.add(mesh);
      };
      if(part.part==='body'&&(part.material==='rim'||part.material==='rimDark'))for(const [key,index] of wheelTriangles(part,model))add(index,wheelFor(key));
      else if(part.part==='body'&&(part.material==='black'||part.material==='chrome')){
        const {wheels:owned,rest}=wheelHardware(part,model);
        for(const [key,index] of owned)add(index,wheelFor(key));
        add(rest,groupFor(part.part));
      }
      else add(part.index,groupFor(part.part));
    }
    // Plain 205/45 R17 tyres around the model's rims.
    const tyre=new THREE.LatheGeometry([[.222,-.1],[.298,-.11],[.315,-.085],[.32,-.04],[.32,.04],[.315,.085],[.298,.11],[.222,.1]].map(([r,o])=>new THREE.Vector2(r,o)),64);
    tyre.rotateZ(Math.PI/2);tyre.computeVertexNormals();
    // The tyre is part of the wheel: it steers and it rolls with the rim. Smooth rubber shows no rotation, so it carries a tread and the usual lettering.
    const [treadColor,treadBump]=tyreTextures(THREE);
    MAT.tyre.map=treadColor;MAT.tyre.bumpMap=treadBump;MAT.tyre.bumpScale=1.4;MAT.tyre.needsUpdate=true;
    const haloGeometry=new THREE.TorusGeometry(.345,.022,8,72);haloGeometry.rotateY(Math.PI/2);
    for(const x of [WHEEL_X,-WHEEL_X])for(const z of [1.20,-1.35]){
      const key=(x>0?'L':'R')+(z>0?'F':'B');wheelFor(key);const wheel=wheels.get(key);
      const m=new THREE.Mesh(tyre,MAT.tyre);m.position.set(Math.sign(x)*TYRE_X-wheel.x,0,0);m.castShadow=true;wheel.spin.add(m);
      // Intervention halo: a ring just outside the tread, in the wheel's plane. It steers with the wheel but does not roll.
      const ring=new THREE.Mesh(haloGeometry,new THREE.MeshBasicMaterial({color:HALO_COLORS.slip,transparent:true,opacity:0,depthWrite:false,toneMapped:false,blending:THREE.AdditiveBlending}));
      ring.position.set(Math.sign(x)*TYRE_X-wheel.x,WHEEL_Y,0);ring.visible=false;ring.renderOrder=3;wheel.steer.add(ring);wheel.halo=ring;
    }
    const steer={value:0,target:0,applied:null};
    // Plates on the model's holders, bent like the bumpers. No number in the asset: no plate.
    if(model.plate) {
      const texture=plateTexture(THREE,model.plate);texture.anisotropy=renderer.capabilities.getMaxAnisotropy();
      const material=new THREE.MeshPhysicalMaterial({map:texture,roughness:.42,metalness:0,clearcoat:.3,clearcoatRoughness:.3});
      for(const {y,z,bend,facing} of PLATE_MOUNTS) {
        const g=new THREE.PlaneGeometry(PLATE_SIZE[0],PLATE_SIZE[1],24,1),p=g.attributes.position;
        for(let i=0;i<p.count;i++)p.setZ(i,-bend*p.getX(i)**2);
        g.computeVertexNormals();
        const m=new THREE.Mesh(g,material);m.position.set(0,y,z);if(facing<0)m.rotation.y=Math.PI;car.add(m);
      }
    }
    const shadow=new THREE.Mesh(new THREE.PlaneGeometry(3.1,5.4),new THREE.MeshBasicMaterial({map:shadowTexture(THREE),transparent:true,depthWrite:false,toneMapped:false}));
    shadow.rotation.x=-Math.PI/2;shadow.position.y=.003;ground.add(shadow);

    // The map under the car (setGroundMap, «Asfalto: Mappa»): it stands still in the world and moves past the car with its own position and heading, inside `ground`
    // so it follows the body's yaw like the road. The same fog as the asphalt, plus a haze over the last quarter of its radius.
    const makeLayer=()=>{const L={group:new THREE.Group(),mesh:null,origin:null,fix:null,pose:null,geo:null,radius:{value:1},count:0};L.group.visible=false;ground.add(L.group);return L;};
    const gmap=makeLayer(),layers=[gmap];
    const fogged=(material,layer)=>{material.onBeforeCompile=sh=>{
      sh.uniforms.uFog=fogU;sh.uniforms.uFogC=fogColor;sh.uniforms.uRad=layer.radius;
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vBW;').replace('#include <begin_vertex>','#include <begin_vertex>\nvBW=(modelMatrix*vec4(position,1.)).xyz;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nuniform vec3 uFog;uniform vec3 uFogC;uniform float uRad;varying vec3 vBW;')
        .replace('#include <dithering_fragment>','#include <dithering_fragment>\n{float ex=abs(vBW.x)/uFog.x,ez=abs(vBW.z)/uFog.y;float fm=uFog.z<.5?length(vec2(ex,ez)):uFog.z<1.5?length(vBW.xz)/min(uFog.x,uFog.y):max(ex,ez);float ft=clamp((fm-.5)/.5,0.,1.);ft=ft*ft*(3.-2.*ft);float rt=smoothstep(.75,1.,length(vBW.xz)/uRad);gl_FragColor.rgb=mix(gl_FragColor.rgb,uFogC,max(ft,rt));}');
    }};
    const placeFix=L=>{
      const g=L.geo,WB=root.WaveBuildings;
      if(!g||!L.origin||!WB||!Number.isFinite(g.lon)||!Number.isFinite(g.lat)){L.fix=null;return;}
      const [e,n]=WB.project(g.lon,g.lat,L.origin),moving=g.trusted||(g.speedKmh??0)>=3,face=Number.isFinite(g.heading)?(g.heading+(g.reverse?180:0))%360:null,h=face!==null&&moving?face:(L.fix?.h??(face!==null?face:0));
      L.fix={e,n,h,at:performance.now()};if(!L.pose)L.pose={e,n,h};
    };
    // Surroundings (WaveCity, «Ambiente»): a town, outskirts or extra-urban road laid out along the road the scene draws, never on it. Loaded the first time
    // the setting is not «Spento»; in «Automatico» the zone comes from the map (setCityZone), until then the outskirts. odometer = metres driven along the road.
    const city={layer:null,loading:false,failed:false,odometer:0,zone:null,auto:'periferia',stats:null,plan:null};
    // «Dalla mappa» falls back on the generated surroundings («Automatico») wherever the map's world is not there yet.
    const autoZone=()=>quality.scenery==='auto'||quality.scenery==='mappa';
    const cityZone=()=>autoZone()?city.auto:quality.scenery;
    const applyCity=(reset=false)=>{
      const on=quality.scenery!=='off'&&!!root.WaveCity;
      if(on&&!city.layer&&!city.loading&&!city.failed){
        city.loading=true;
        root.WaveCity.load(THREE,options.cityUrl).then(({data,palette})=>{
          city.layer=root.WaveCity.createLayer(THREE,data,palette,{fog:fogU,fogColor});ground.add(city.layer.group);
          city.layer.setReach(camera.far-20);city.loading=false;applyCity(true);
        }).catch(()=>{city.loading=false;city.failed=true;});
      }
      if(!city.layer)return;
      city.layer.group.visible=on;
      if(on){const zone=cityZone();if(zone!==city.zone||reset){city.zone=zone;city.layer.setZone(zone,{reset});}
        city.layer.setPlan(city.plan,city.planOdometer??city.odometer,{reset,auto:autoZone()});}
      invalidate();
    };
    // World from the map (WaveWorld, «Ambiente: Dalla mappa», GUI-054): roads, roundabouts, green and buildings with their real shape; the car is
    // snapped onto the road it drives and moves through the world, which stays still. Camera: 'segui' trails the car's heading, 'rigida' stays
    // behind it, 'nord' keeps north up, 'dinamica' picks lag, height and distance from what the car is doing.
    const world={layer:null,data:null,origin:null,geo:null,fix:null,seenFix:null,track:null,replay:null,rclock:null,cur:null,raw:null,disp:null,hCam:null,blend:null,pendingBlend:null,info:{junction:null,ring:null,onRing:false},carYaw:0,camera:'segui',hold:0,yawRate:0,sunH:null,seq:0,lastAt:0};
    const worldWanted=()=>quality.scenery==='mappa'&&!!root.WaveWorld&&!!root.WaveRoadPlan;
    // Without roads in the map around the car (open country, tiles not loaded yet) the generated surroundings stay.
    const worldReady=()=>worldWanted()&&!!world.layer&&world.data?.counts.roads>0&&!!world.fix;
    const worldOn=()=>worldReady()&&!!world.disp;
    const worldProject=(lon,lat)=>root.WaveBuildings.project(lon,lat,world.origin);
    // A GPS fix in the world's metres, snapped onto the road it is on (direction of travel, one-way respected), or null off the roads.
    const placeWorldFix=()=>{
      const g=world.geo,W=root.WaveWorld;
      if(!g||!world.data||!Number.isFinite(g.lon)||!Number.isFinite(g.lat)){world.fix=null;return;}
      const p=worldProject(g.lon,g.lat),h=Number.isFinite(g.heading)?g.heading:(world.disp?(world.disp.h+(motion.dir<0?180:0))%360:null);
      world.fix={p,h,st:h===null?null:W.locate(world.data,p,h),at:performance.now(),moving:(g.speedKmh??0)>=3};
    };
    // Tiles around `center` {lon,lat} from WaveWorld.createFeeder. The origin of the metres stays put (so nothing already drawn moves); only far
    // from it (ORIGIN_RESET_M) it is moved, and then the car is snapped again from the next fix.
    const setWorldFeatures=(features,center)=>{
      const W=root.WaveWorld;if(!W)return;
      // Replay: one origin for the whole trip (the path's), so the world never shifts under the car; live, it moves when the car is far from it.
      const anchor=world.track?.origin||null,next=anchor?(world.origin&&world.origin.lon===anchor.lon&&world.origin.lat===anchor.lat?null:anchor)
        :!world.origin||Math.hypot(...root.WaveBuildings.project(center.lon,center.lat,world.origin))>W.ORIGIN_RESET_M?center:null;
      if(next){
        if(world.origin&&world.disp){const o=root.WaveBuildings.project(world.origin.lon,world.origin.lat,next);world.disp.e+=o[0];world.disp.n+=o[1];}
        world.origin={lon:next.lon,lat:next.lat};world.cur=null;world.raw=null;world.follow?.reset();
      }
      world.features=features;world.center=worldProject(center.lon,center.lat);buildWorld();
    };
    // The road graph of the trip in the world's metres (made again only when the origin moves), and the route of the car on it.
    // OpenStreetMap's credit on the card while its roads are drawn.
    const creditEl=host.querySelector?.('[data-car-credit]'),credit=on=>{if(creditEl&&creditEl.hidden===on)creditEl.hidden=!on;};
    const roadGraph=()=>{
      if(!world.osm||!world.origin||!root.WaveRoadGraph)return null;
      if(!world.graph||world.graphOrigin!==world.origin){world.graph=root.WaveRoadGraph.build(world.osm,world.origin);world.graphOrigin=world.origin;world.match=null;world.route=null;}
      return world.graph;
    };
    const prepareRoute=()=>{
      const g=roadGraph(),W=root.WaveWorld;if(!g||!world.track||world.route||!W?.matchPath)return;
      try{const net=root.WaveRoadGraph.toNetwork(g);world.match=W.matchPath(net,g,world.track,worldProject);world.route=W.replayRoute(net,g,world.track,worldProject,world.match);note('route');}
      catch(e){world.match=null;world.route=null;note('route-failed');}
    };
    const buildWorld=()=>{
      if(!world.features||!worldWanted())return;
      const graph=roadGraph();prepareRoute();
      const seq=++world.seq,kitWanted=quality.edifici!=='osm'&&!!root.WaveCity;
      // Built a few milliseconds per frame (WaveWorld.buildSliced): the car keeps moving smoothly while the next dome is made; the old one stays
      // until the swap, and where the two overlap they are the same.
      const go=async kit=>{
        if(seq!==world.seq)return;
        const W=root.WaveWorld,data=await W.buildSliced(graph?{...world.features,graph}:world.features,world.origin,{center:world.center,buildings:quality.edifici,lib:kit?root.WaveCity.catalog(kit.data.assets):null,classify:root.WaveCity?.classifyZone,profiles:root.WaveCity?.PROFILES});
        if(seq!==world.seq)return;
        const layer=W.createLayer(THREE,data,kit,{fog:fogU,fogColor});layer.setReach(camera.far-20);layer.group.visible=false;layer.setNight(clamp((2-sky.elevation)/8,0,1));
        if(world.layer){layer.group.position.copy(world.layer.group.position);layer.group.rotation.copy(world.layer.group.rotation);layer.group.visible=world.layer.group.visible;scene.remove(world.layer.group);world.layer.dispose();}
        scene.add(layer.group);world.layer=layer;world.data=data;credit(data.source==='graph');
        // The car keeps its place: the same point of the same road in the new build of the network.
        // Whatever small difference the new build makes is blended, never jumped.
        if(world.cur){const st=W.relocate(data,world.cur.st);note(st?'rebuild':'rebuild-lost');if(st)world.cur.st=st;else world.cur=null;if(world.disp)world.pendingBlend={...world.disp};}
        placeWorldFix();invalidate();
      };
      if(kitWanted)root.WaveCity.load(THREE,options.cityUrl).then(go,()=>go(null));else go(null);
    };
    const wrapDeg=a=>((a%360)+540)%360-180;
    // Last things that moved the car other than driving (diagnosis, worldState().events).
    const note=what=>{(world.events??=[]).push(`${(performance.now()/1000).toFixed(2)} ${what}`);if(world.events.length>12)world.events.shift();};
    const dirOf=st=>{const a=st.forward?st.s.a:st.s.b,b=st.forward?st.s.b:st.s.a,l=Math.hypot(b[0]-a[0],b[1]-a[1])||1;return [(b[0]-a[0])/l,(b[1]-a[1])/l];};
    // At a junction the way on is the one that agrees with the GPS course (while moving), else the straightest.
    const preferCourse=()=>{const f=world.fix;if(!f?.moving||!Number.isFinite(f.h))return null;const c=[Math.sin(f.h*Math.PI/180),Math.cos(f.h*Math.PI/180)];
      return d=>Math.acos(Math.max(-1,Math.min(1,d[0]*c[0]+d[1]*c[1])));};
    // What a new fix says. The car follows the road by itself (wheel speed); the GPS is a few metres off and is not followed: a fix on the same
    // road only sets how far ahead or behind the car should be (corrected slowly, beyond 2.5 m); a fix on another road is believed after two in a
    // row (or at once when far: a seek) and the car is moved there with a blend; the car leaves the roads only when the GPS has been clearly off
    // them three times.
    const judgeFix=f=>{
      const W=root.WaveWorld,cur=world.cur;
      if(!f.st){
        if(!cur){world.raw={p:f.p,h:f.h??0,at:f.at};return;}
        cur.offroad=(cur.offroad||0)+1;
        const pos=W.pose(cur.st,{});if(cur.offroad>=3&&Math.hypot(f.p[0]-pos.e,f.p[1]-pos.n)>15){note('offroad');world.pendingBlend=world.disp&&{...world.disp};world.cur=null;world.raw={p:f.p,h:f.h??0,at:f.at};}
        return;
      }
      world.info=W.ahead(world.data,f.st);
      if(!cur){note('snap');world.pendingBlend=world.disp&&{...world.disp};world.cur={st:f.st,err:0,miss:0};world.raw=null;return;}
      cur.offroad=0;
      const d=dirOf(cur.st),along=(f.st.q[0]-cur.st.q[0])*d[0]+(f.st.q[1]-cur.st.q[1])*d[1];
      const probe=W.advance(world.data,cur.st,along,preferCourse()),gap=Math.hypot(probe.q[0]-f.st.q[0],probe.q[1]-f.st.q[1]);
      if(gap<6){cur.err=along;cur.miss=0;return;}
      cur.miss++;
      if(cur.miss>=2||gap>40){note(`resnap ${gap.toFixed(1)}`);world.pendingBlend=world.disp&&gap<60?{...world.disp}:null;world.cur={st:f.st,err:0,miss:0};}
    };
    // Per frame: the car carried along its road, the shown pose (with a blend after a jump), the camera's heading per mode.
    // Replay (GUI-055): the path of the whole trip (WaveDrivePath, setTrack) gives the car's place at the replay time, kept by a clock of the
    // scene between two updates (WaveDrivePath.clock), and WaveWorld.follower puts it on the road; nothing is guessed from the fixes.
    const stepWorld=(real,now)=>{
      if(!worldReady()){if(world.layer)world.layer.group.visible=false;world.carYaw=0;world.disp=null;credit(false);return false;}
      credit(world.data?.source==='graph');
      const W=root.WaveWorld,dtw=Math.min(1,world.lastAt?(now-world.lastAt)/1000:0),reverse=motion.dir<0;world.lastAt=now;
      const rc=world.track&&world.replay?(world.rclock??=root.WaveDrivePath.clock()).step(world.replay,now,dtw):null,P=rc&&world.track.at(rc.ms);
      const T=P&&{...P,p:worldProject(P.lon,P.lat)};
      // On the road graph: the route of the match (or, where nothing was matched, the path itself).
      if(T&&world.route){T.fixed=world.route.at(T.stretch,T.s);T.match=world.match.at(T.stretch,T.s)||null;}
      if(!T&&world.fix!==world.seenFix){world.seenFix=world.fix;judgeFix(world.fix);}
      const lanes=reverse?{}:{left:lines.left.simulated?null:lines.left.x,right:lines.right.simulated?null:lines.right.x};
      let target,busy=false;const v=motion.speed;
      if(T){
        world.cur=null;world.raw=null;world.pendingBlend=null;world.blend=null;
        const r=(world.follow??=W.follower()).step(world.data,T,{dt:dtw,lanes,jump:rc.jump,now});
        if(r.event)note(r.event);world.info=r.info;world.rsnapped=r.snapped;world.rshown=r;
        target={e:r.e,n:r.n,h:(r.h+(reverse?180:0))%360};
        if(rc.jump)world.disp=null;
        busy=T.speed>.05||r.blending;
      }else if(world.cur){
        // Correction of the distance driven: dead band 2.5 m, at most 30% of the speed (+0.4 m/s), never backwards while driving.
        const e=world.cur.err,want=Math.abs(e)>2.5?(e-Math.sign(e)*2.5)*.35:0,corr=Math.max(-(.3*v+.4),Math.min(.3*v+.4,want));
        let step=(v+corr)*dtw;if(v>.3&&step<0)step=0;world.cur.err-=corr*dtw;
        if(Math.abs(step)>1e-5)world.cur.st=W.advance(world.data,world.cur.st,step,preferCourse());
        // The place across the road (lane) eases over about 0.6 s: a road of another width does not move the car sideways at once.
        const want2=W.pose(world.cur.st,lanes).off;world.off=world.off===null||world.off===undefined?want2:world.off+(want2-world.off)*(1-Math.exp(-dtw/.6));
        const h=W.heading(world.data,world.cur.st),p=W.pose(world.cur.st,{},world.off,h);target={e:p.e,n:p.n,h:(h+(reverse?180:0))%360};
      }else if(world.raw){
        const r=world.raw,h=r.h*Math.PI/180,go=v*Math.min(3,(now-r.at)/1000)*(reverse?-1:1);target={e:r.p[0]+Math.sin(h)*go,n:r.p[1]+Math.cos(h)*go,h:r.h};
      }else{world.layer.group.visible=false;world.carYaw=0;return false;}
      if(world.pendingBlend){const b=world.pendingBlend;world.blend={e:b.e-target.e,n:b.n-target.n,h:wrapDeg(b.h-target.h)};world.pendingBlend=null;}
      if(world.blend){const k=Math.exp(-dtw/.8);world.blend.e*=k;world.blend.n*=k;world.blend.h*=k;if(Math.hypot(world.blend.e,world.blend.n)<.02&&Math.abs(world.blend.h)<.1)world.blend=null;else busy=true;}
      const shown={e:target.e+(world.blend?.e||0),n:target.n+(world.blend?.n||0),h:(target.h+(world.blend?.h||0)+360)%360};
      if(!world.disp||reduced()){note('start');world.disp={...shown};world.hCam??=shown.h;}
      else{const kh=1-Math.exp(-dtw/.25),before=world.disp.h;
        world.disp.e=shown.e;world.disp.n=shown.n;world.disp.h=(world.disp.h+wrapDeg(shown.h-world.disp.h)*kh+360)%360;
        world.yawRate=world.yawRate*.9+.1*(dtw>0?wrapDeg(world.disp.h-before)/dtw:0);
        if(Math.abs(wrapDeg(shown.h-world.disp.h))>.05||v>.05)busy=true;}
      // Camera heading.
      let tau=.9;
      if(world.camera==='dinamica'){
        const kmh=v*3.6,near=(world.info.junction!==null&&world.info.junction<45)||(world.info.ring!==null&&world.info.ring<60)||world.info.onRing,turning=Math.abs(world.yawRate)>9;
        let el=.5,zoom=1,az=Math.PI;
        if(reverse){tau=.6;el=.55;az=0;}
        else if(kmh<2){tau=4;el=.95;zoom=.8;}
        else if(near||turning){tau=1.5;el=.78;zoom=.78;}
        else if(kmh>70){tau=.5;el=.32;zoom=1.15;}
        if(!cine.on&&now>world.hold){orbit.targetEl=el;orbit.targetZoom=zoom;orbit.targetAz=orbit.az+wrapAngle(az-orbit.az);}
      }
      const want=world.camera==='nord'?0:world.disp.h;
      if(world.hCam===null||world.camera==='rigida')world.hCam=want;
      else{const d=wrapDeg(want-world.hCam);world.hCam=(world.hCam+d*(reduced()?1:1-Math.exp(-dtw/(world.camera==='nord'?.5:tau)))+360)%360;if(Math.abs(d)>.05)busy=true;}
      world.carYaw=-wrapDeg(world.disp.h-world.hCam)*Math.PI/180;
      const t=root.WaveBuildings.sceneTransform(world.disp.e,world.disp.n,world.hCam);
      world.layer.group.rotation.y=t.yaw;world.layer.group.position.set(t.x,0,t.z);world.layer.group.visible=true;
      // The sun is placed for the real north: re-aimed when the camera's heading has turned by more than 2 deg.
      if(world.sunH===null||Math.abs(wrapDeg(world.hCam-world.sunH))>2){world.sunH=world.hCam;applySky();}
      return busy;
    };
    // The road ahead from the map (WaveRoadPlan.plan, metres from the car): side roads, roundabouts, kind of place along it. Not while reversing:
    // the plan looks along the direction of travel, the scene's road ahead is behind the car.
    const setCityPlan=(plan,{reset=false}={})=>{
      if(motion.dir<0)return;
      city.plan=plan||null;city.planOdometer=city.odometer;
      if(city.layer&&quality.scenery!=='off')city.layer.setPlan(city.plan,city.odometer,{reset,auto:autoZone()});
      invalidate();
    };
    const setCityZone=(zone,{reset=false,stats=null}={})=>{
      if(!root.WaveCity?.ZONES.includes(zone))return;
      city.auto=zone;city.stats=stats;
      if(autoZone())applyCity(reset);
    };
    // The map under the car: a canvas of the map seen from above (north up) covering `size` metres centred on `origin`. While the setting is not «Mappa» (or until the first image
    // arrives) the procedural asphalt stays. Lit by the scene's own lights, so it follows the time of day.
    const setGroundMap=(canvas,origin,size)=>{
      if(gmap.mesh){gmap.group.remove(gmap.mesh);gmap.mesh.geometry.dispose();gmap.mesh.material.map?.dispose();gmap.mesh.material.dispose();gmap.mesh=null;}
      gmap.origin=origin||null;gmap.count=0;gmap.pose=null;gmap.fix=null;
      if(canvas&&origin&&size>0&&quality.textures==='mappa'){
        const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=renderer.capabilities.getMaxAnisotropy();
        const material=new THREE.MeshStandardMaterial({map:texture,roughness:1,metalness:0}),geometry=new THREE.PlaneGeometry(size,size);geometry.rotateX(-Math.PI/2);
        gmap.mesh=new THREE.Mesh(geometry,material);gmap.mesh.position.y=.0004;gmap.mesh.renderOrder=-4;gmap.mesh.frustumCulled=false;fogged(material,gmap);
        gmap.radius.value=size/2;gmap.group.add(gmap.mesh);gmap.count=1;
      }
      road.visible=!gmap.mesh;placeFix(gmap);invalidate();
    };
    // Road: asphalt scrolling with the speed, so the car visibly moves even along solid lines.
    // Light of the headlamps on the ground, computed per pixel from the lamps' position: a low beam with a flat cut-off on the oncoming side (+x) and a kick-up on the
    // kerb side, a narrower high beam without cut-off; both fall off with distance. uHead = (low, high, gain by time of day).
    const headU={value:new THREE.Vector3(0,0,0)};
    const HEAD_GLSL=`uniform vec3 uHead;
      float headLit(vec2 g){float lit=0.;
        for(int s=0;s<2;s++){float side=s==0?1.:-1.;vec3 d=vec3(g.x-side*.6,-.73,g.y-1.85);float horiz=length(d.xz),dist=length(d);float dep=atan(.73,max(horiz,.01)),az=atan(d.x,max(d.z,.01));
          float cut=mix(.0192,.007,smoothstep(.0,-.09,az));
          float low=smoothstep(cut-.004,cut+.004,dep)*exp(-pow(az+.05,2.)/.18)*smoothstep(.0,.07,.5-dep+.07)*pow(1./(1.+dist/6.),1.5);
          float high=smoothstep(.0,.0045,dep)*exp(-az*az/.03)*pow(1./(1.+dist/12.),1.15);
          lit+=uHead.x*low*1.5+uHead.y*(high*1.35+low*.8);}
        return min(lit,1.6)*uHead.z;}`;
    const roadCurve={value:0,target:0},fogColor={value:new THREE.Color()},fogU={value:new THREE.Vector3(NO_FOG_M,NO_FOG_M,0)},fogGround={value:0};
    const road=new THREE.Mesh(new THREE.PlaneGeometry(26,ROAD_LENGTH_M),new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{uHead:headU,uScroll:roadScroll,uCurv:roadCurve,uTint:{value:1},uDetail:{value:1},uRoadFade:{value:new THREE.Vector2(...ROAD_FADE_M)},uSide:{value:new THREE.Vector2(ROAD_SIDE_M*.46,ROAD_SIDE_M)},uFog:fogU,uFogColor:fogColor},
      vertexShader:'varying vec3 vW;void main(){vW=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vW,1.);}',
      fragmentShader:`${HEAD_GLSL}
        uniform float uScroll;uniform float uCurv;uniform float uTint;uniform float uDetail;uniform vec2 uRoadFade;uniform vec2 uSide;uniform vec3 uFog;uniform vec3 uFogColor;varying vec3 vW;
        float fogAmount(vec2 p,vec3 f){vec2 q=abs(p)/f.xy;float m=f.z<.5?length(q):f.z<1.5?length(p)/min(f.x,f.y):max(q.x,q.y);return smoothstep(.5,1.,m);}
        float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
        // The asphalt follows the path: texture coordinates are lateral offset and arc length along the bend (centre on +x for a left bend).
        void main(){vec2 p=vec2(vW.x,vW.z+uScroll);
          if(abs(uCurv)>5e-4){float R=1./uCurv,sg=sign(R),ar=abs(R);p=vec2((ar-length(vec2(vW.x-R,vW.z)))*sg,ar*atan(vW.z,(R-vW.x)*sg)+uScroll);}
          else p.x-=.5*uCurv*vW.z*vW.z;
          float g=uDetail<.5?.3+.4*n(p*.7):.55*n(p*14.)+.3*n(p*3.5)+.15*n(p*.7);vec3 c=mix(vec3(.135,.145,.16),vec3(.235,.245,.265),g);
          if(uDetail>1.5&&uDetail<2.5){c*=.94+.12*n(p*42.);c*=1.-.14*smoothstep(.6,.68,n(p*.21+7.));}
          float seam=smoothstep(.05,.015,abs(fract(p.y/6.)-.5)*6.)*.28;
          // Concrete: lighter slabs with joints both ways. Dirt: warm coarse grain, no joints.
          if(uDetail>2.5&&uDetail<3.5){c=mix(vec3(.30,.30,.285),vec3(.43,.43,.41),.6*n(p*5.)+.4*n(p*.9));seam=max(seam*2.,smoothstep(.05,.015,abs(fract(p.x/3.6)-.5)*3.6)*.5);}
          if(uDetail>3.5){c=mix(vec3(.15,.12,.09),vec3(.37,.31,.24),.6*n(p*30.)+.4*n(p*8.));seam=0.;}
          c*=(1.-seam)*uTint;c+=vec3(.96,.98,1.)*headLit(vW.xz)*(.35+.65*g)*.5;c=mix(c,uFogColor,fogAmount(vW.xz,uFog));
          float a=(1.-smoothstep(uSide.x,uSide.y,abs(vW.x)))*(1.-smoothstep(uRoadFade.x,uRoadFade.y,abs(vW.z)));gl_FragColor=vec4(c,a*.985);}`}));
    road.rotation.x=-Math.PI/2;road.position.y=.001;road.renderOrder=-3;ground.add(road);
    // Lane lines: real metres, flat on the road. Pattern, colour and position all dissolve towards their target.
    const lineLight={value:1},lineColors=Object.fromEntries(Object.entries(LINE_COLORS).map(([key,hex])=>[key,new THREE.Color(hex)]));
    let realFade=[...REAL_FADE_M];
    const lineMaterial=()=>new THREE.ShaderMaterial({transparent:true,depthWrite:false,
      uniforms:{uHead:headU,uScroll:roadScroll,uLight:lineLight,uColor:{value:lineColors.lineNoLkaSolid.clone()},uAlpha:{value:0},uKinds:{value:new THREE.Vector4(1,0,0,0)},uBarrier:{value:0},uShape:{value:new THREE.Vector3()},uFade:{value:new THREE.Vector2(REAL_FADE_M[0],REAL_FADE_M[1])},uFog:fogU},
      vertexShader:`uniform vec3 uShape;varying float vX;varying float vZ;varying vec2 vP;void main(){vX=position.x;vec4 w=modelMatrix*vec4(position,1.);
        float s=clamp(w.z,-${LANE_REACH_M}.,${LANE_REACH_M}.);w.x+=uShape.x*s+.5*uShape.y*s*s+uShape.z*s*s*s/6.+(uShape.x+uShape.y*s+.5*uShape.z*s*s)*(w.z-s);vZ=w.z;vP=w.xz;gl_Position=projectionMatrix*viewMatrix*w;}`,
      fragmentShader:`${HEAD_GLSL}
        uniform float uScroll;uniform float uLight;uniform vec3 uColor;uniform float uAlpha;uniform vec4 uKinds;uniform float uBarrier;uniform vec2 uFade;uniform vec3 uFog;varying float vX;varying float vZ;varying vec2 vP;
        float fogAmount(vec2 p,vec3 f){vec2 q=abs(p)/f.xy;float m=f.z<.5?length(q):f.z<1.5?length(p)/min(f.x,f.y):max(q.x,q.y);return smoothstep(.5,1.,m);}
        float band(float x,float w){float e=fwidth(x)+.004;return 1.-smoothstep(w-e,w+e,abs(x));}
        void main(){float z=vZ+uScroll;float e=fwidth(z)+.01;float t=fract(z/7.5)*7.5;
          float dash=smoothstep(0.,e,t)*(1.-smoothstep(3.-e,3.,t));
          float solid=band(vX,.075),dashed=solid*dash,dbl=max(band(vX-.13,.055),band(vX+.13,.055));
          float edge=band(vX,.17)*(.72+.28*step(.5,fract(z/1.2)));float bar=band(vX,.22)*step(.5,fract(z/1.));
          float a=uKinds.x*solid+uKinds.y*dashed+uKinds.z*dbl+uKinds.w*edge+uBarrier*bar;
          gl_FragColor=vec4(uColor*(uLight+headLit(vP)*1.4),a*uAlpha*(1.-smoothstep(uFade.x,uFade.y,abs(vZ)))*(1.-fogAmount(vP,uFog)));}`});
    const makeLine=(startX,outer)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(1.1,ROAD_LENGTH_M,1,ROAD_LENGTH_M*LINE_VERTICES_PER_M),lineMaterial());m.rotation.x=-Math.PI/2;m.position.set(startX,.004,0);m.renderOrder=-2;ground.add(m);
      return {mesh:m,outer,u:m.material.uniforms,x:startX,targetX:startX,kinds:[1,0,0,0,0],targetKinds:[1,0,0,0,0],alpha:outer?0:.6,targetAlpha:outer?0:.6,color:lineColors.lineNoLkaSolid.clone(),targetColor:lineColors.lineNoLkaSolid,shape:[0,0,0],targetShape:[0,0,0],nominalX:startX,fade:[...REAL_FADE_M],targetFade:[...REAL_FADE_M],simulated:false};};
    const lines={left:makeLine(1.75,false),right:makeLine(-1.75,false),leftOuter:makeLine(5.25,true),rightOuter:makeLine(-5.25,true)};
    const setLanes=(lanes,state)=>{
      // Where the camera gives no line, a white continuous one is drawn at the nominal position and bent like the path the steering describes.
      // In the replay the next seconds are known: the simulated lines follow the path actually driven; live, the steering now.
      const plan=Number.isFinite(state?.pathAhead?.curvature)?state.pathAhead:null;
      const steerBend=plan?plan.curvature:pathCurvature(state?.steering,state?.speedKmh),steerRate=plan?(Number.isFinite(plan.rate)?plan.rate:0):0;
      const simulatedFade=plan?[SIMULATED_FADE_M[0],Math.max(16,Math.min(SIMULATED_FADE_M[1],(Number.isFinite(plan.length)?plan.length:SIMULATED_FADE_M[1])+4))]:[...SIMULATED_FADE_M];
      for(const [name,line] of Object.entries(lines)){
        const lane=lanes?.[name];
        const known=lane?.distance!==null&&lane?.distance!==undefined,valid=!!lane?.valid;
        const typed=laneIsTyped(lane);
        line.simulated=!line.outer&&!(typed&&known);
        if(line.simulated){
          line.targetX=line.nominalX;line.targetKinds=[1,0,0,0,0];line.targetColor=lineColors[lineColorKey(1,false)];line.targetAlpha=worldOn()?0:SIMULATED_ALPHA;
          line.targetShape=[0,steerBend,steerRate];line.targetFade=[...simulatedFade];
          continue;
        }
        line.targetFade=[...realFade];
        // Without a distance the line stays where it was last seen, and the camera's "no data" reads as not valid.
        if(known)line.targetX=lane.distance;
        // Untyped: keep the pattern it had and fade it out.
        if(typed){line.targetKinds=[0,0,0,0,0];line.targetKinds[LANE_KINDS[lane.type]]=1;}
        line.targetColor=lineColors[lineColorKey(typed?lane.type:1,valid)];
        const shape=laneShape(lane);line.targetShape=[shape.slope,shape.curvature,shape.rate];
        line.targetAlpha=!typed?0:line.outer?(valid?.75:known?.3:0):valid?1:known?.8:.5;
      }
      // The asphalt bends with the real lines when the camera sees them, with the steering otherwise.
      const seen=['left','right'].map(n=>lanes?.[n]).filter(l=>laneIsTyped(l)&&l.distance!==null&&l.distance!==undefined&&Number.isFinite(l.curvature)).map(l=>l.curvature);
      roadCurve.target=seen.length?Math.max(-PATH_CURVATURE_CAP,Math.min(PATH_CURVATURE_CAP,seen.reduce((a,b)=>a+b,0)/seen.length)):steerBend;
    };
    const stepLines=(dt,instant)=>{
      const k=instant?1:1-Math.exp(-dt/.36),kx=instant?1:1-Math.exp(-dt/.4);let busy=false;
      for(const [index,line] of Object.values(lines).entries()){
        const dx=line.targetX-line.x,da=line.targetAlpha-line.alpha;
        line.x+=dx*kx;line.alpha+=da*k;line.color.lerp(line.targetColor,k);
        let kindDelta=0;line.kinds=line.kinds.map((v,i)=>{const d=line.targetKinds[i]-v;kindDelta=Math.max(kindDelta,Math.abs(d));return v+d*k;});
        line.shape=line.shape.map((v,i)=>v+(line.targetShape[i]-v)*kx);line.u.uShape.value.set(...line.shape);
        const shapeDelta=Math.abs(line.targetShape[0]-line.shape[0])+Math.abs(line.targetShape[1]-line.shape[1])*50+Math.abs(line.targetShape[2]-line.shape[2])*2e4;
        line.fade=line.fade.map((v,i)=>v+(line.targetFade[i]-v)*kx);line.u.uFade.value.set(...line.fade);
        line.mesh.position.x=line.x;line.u.uAlpha.value=line.alpha;line.u.uColor.value.copy(line.color);
        line.u.uKinds.value.set(line.kinds[0],line.kinds[1],line.kinds[2],line.kinds[3]);line.u.uBarrier.value=line.kinds[4];
        lnU.uLnX.value[index]=line.x;lnU.uLnBar.value[index]=line.kinds[4];lnU.uLnShape.value[index].set(...line.shape);lnU.uLnFade.value[index].set(...line.fade);
        lnU.uLnKinds.value[index].set(line.kinds[0],line.kinds[1],line.kinds[2],line.kinds[3]);
        lnU.uLnColor.value[index].set(line.color.r*lineLight.value,line.color.g*lineLight.value,line.color.b*lineLight.value,line.alpha);
        const colorDelta=Math.abs(line.color.r-line.targetColor.r)+Math.abs(line.color.g-line.targetColor.g)+Math.abs(line.color.b-line.targetColor.b);
        if(Math.abs(dx)>.002||Math.abs(da)>.004||kindDelta>.004||colorDelta>.006||shapeDelta>.0005||Math.abs(line.targetFade[1]-line.fade[1])>.3)busy=true;
      }
      const dk=roadCurve.target-roadCurve.value;roadCurve.value=Math.abs(dk)<1e-6?roadCurve.target:roadCurve.value+dk*kx;if(Math.abs(dk)>2e-4)busy=true;
      return busy;
    };
    // dir: +1 forwards, -1 with reverse gear engaged (the speed from the wheels has no sign): road, wheels, buildings and ground map then run the other way.
    const motion={speed:0,target:0,dir:1};let wheelAngle=0,wheelTotal=0;
    // Per-wheel state: own angle and speed ratio (smoothed) from the four wheel speeds, deviation from the others, and the halo of ESP/TCS/ABS or slip.
    const dyn={angles:{LF:0,RF:0,LB:0,RB:0},ratio:{LF:1,RF:1,LB:1,RB:1},target:{LF:1,RF:1,LB:1,RB:1},assist:null,dev:null,halo:haloState(null,null),wheels:null};
    // Lights: lamp materials, a soft glow around each lamp and the beams' pool on the road, visible from behind.
    const glowTexture=color=>{const [c,x]=canvas2d(128,128),g=x.createRadialGradient(64,64,4,64,64,64);g.addColorStop(0,color);g.addColorStop(.35,color.replace(/[\d.]+\)$/,'.45)'));g.addColorStop(1,color.replace(/[\d.]+\)$/,'0)'));x.fillStyle=g;x.fillRect(0,0,128,128);const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;};
    const glowAt=(texture,scale,x,y,z,parent=car)=>{const s=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthWrite:false,toneMapped:false}));s.position.set(x,y,z);s.scale.setScalar(scale);s.renderOrder=6;s.visible=false;parent.add(s);return s;};
    const redGlow=glowTexture('rgba(255,30,30,.95)'),amberGlow=glowTexture('rgba(255,160,30,.95)'),whiteGlow=glowTexture('rgba(225,238,255,.95)');
    // A lit lamp seen from outside: a tiny white-hot core, a halo and a faint horizontal flare, brighter at night than in the sun.
    const lampTexture=()=>{const [c,x]=canvas2d(256,256),g=x.createRadialGradient(128,128,0,128,128,128);g.addColorStop(0,'rgba(255,255,255,1)');g.addColorStop(.06,'rgba(255,255,255,.95)');g.addColorStop(.16,'rgba(225,238,255,.45)');g.addColorStop(.5,'rgba(190,215,255,.1)');g.addColorStop(1,'rgba(190,215,255,0)');
      x.fillStyle=g;x.fillRect(0,0,256,256);const f=x.createLinearGradient(0,0,256,0);f.addColorStop(0,'rgba(200,225,255,0)');f.addColorStop(.5,'rgba(235,245,255,.5)');f.addColorStop(1,'rgba(200,225,255,0)');x.fillStyle=f;x.fillRect(0,124,256,8);
      const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;};
    const lampGlow=lampTexture(),headGain={value:1};
    const lamp=(scale,x,y,z)=>{const s=glowAt(lampGlow,scale,x,y,z);s.material.opacity=1;lampGlows.push(s);return s;},lampGlows=[];
    const beams={low:[lamp(.34,.54,.72,1.8),lamp(.34,-.54,.72,1.8)],high:[lamp(.46,.67,.75,1.76),lamp(.46,-.67,.75,1.76)]};
    const glows={stop:[glowAt(redGlow,.42,.66,.95,-1.84),glowAt(redGlow,.42,-.66,.95,-1.84),glowAt(redGlow,.24,0,1.3,-1.53,pivots.trunk?.inner||car)],
      left:[glowAt(amberGlow,.36,.68,.895,-1.82),glowAt(amberGlow,.3,.76,.77,1.58),glowAt(amberGlow,.22,.92,1.02,.53)],
      right:[glowAt(amberGlow,.36,-.68,.895,-1.82),glowAt(amberGlow,.3,-.76,.77,1.58),glowAt(amberGlow,.22,-.92,1.02,.53)],
      // Reverse lamps: low in the rear bumper, white.
      reverse:[glowAt(whiteGlow,.36,.58,.62,-2.03),glowAt(whiteGlow,.36,-.58,.62,-2.03)]};
    // LED beams: nested cones whose opacity follows the view angle and fades along the axis, so they read as lit air.
    const beamBoost={value:1};
    const beamMaterial=(radius,length,power,strength)=>new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,
      uniforms:{uBoost:beamBoost,uLength:{value:length},uPower:{value:power},uStrength:{value:strength}},
      vertexShader:'uniform float uLength;varying float vT;varying vec3 vN;varying vec3 vV;varying float vY;void main(){vT=-position.y/uLength;vN=normalize(normalMatrix*normal);vec4 m=modelViewMatrix*vec4(position,1.);vV=normalize(-m.xyz);vY=(modelMatrix*vec4(position,1.)).y;gl_Position=projectionMatrix*m;}',
      fragmentShader:'uniform float uBoost;uniform float uPower;uniform float uStrength;varying float vT;varying vec3 vN;varying vec3 vV;varying float vY;void main(){if(vY<0.)discard;float r=abs(dot(normalize(vN),normalize(vV)));float a=pow(r,uPower)*pow(1.-vT,1.7)*smoothstep(0.,.13,vT)*uStrength*uBoost;gl_FragColor=vec4(.86,.92,1.,a);}'});
    const beamCone=(x,y,z,tilt,length,radius)=>{
      const group=new THREE.Group(),dir=new THREE.Vector3(0,-tilt,1).normalize();
      for(const [r,power,strength] of [[radius,3.2,.07],[radius*.42,2.2,.12]]){
        const g=new THREE.ConeGeometry(r,length,48,1,true);g.translate(0,-length/2,0);
        const m=new THREE.Mesh(g,beamMaterial(r,length,power,strength));m.quaternion.setFromUnitVectors(new THREE.Vector3(0,-1,0),dir);m.renderOrder=8;group.add(m);
      }
      group.position.set(x,y,z);group.visible=false;car.add(group);return group;
    };
    const cones={low:[beamCone(.54,.72,1.86,.075,9,1.5),beamCone(-.54,.72,1.86,.075,9,1.5)],high:[beamCone(.67,.75,1.84,.012,15,1.45),beamCone(-.67,.75,1.84,.012,15,1.45)]};
    const beamPool=(length,alpha,width,dir=1)=>{const [c,x]=canvas2d(256,512),g=x.createLinearGradient(0,512,0,0);g.addColorStop(0,'rgba(214,230,255,0)');g.addColorStop(.14,`rgba(214,230,255,${alpha})`);g.addColorStop(.55,`rgba(214,230,255,${alpha*.5})`);g.addColorStop(1,'rgba(214,230,255,0)');x.filter='blur(14px)';x.fillStyle=g;x.beginPath();x.moveTo(84,520);x.lineTo(172,520);x.lineTo(250,0);x.lineTo(6,0);x.closePath();x.fill();x.filter='none';
      const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;
      const m=new THREE.Mesh(new THREE.PlaneGeometry(width,length),new THREE.MeshBasicMaterial({map:t,transparent:true,depthWrite:false,toneMapped:false}));m.rotation.x=-Math.PI/2;m.rotation.z=dir>0?Math.PI:0;m.position.set(0,.007,dir*(1.95+length/2));m.renderOrder=-1;m.visible=false;ground.add(m);return m;};
    const pools={reverse:beamPool(6,.42,3.4,-1)};
    const lights={low:false,high:false,left:false,right:false,stop:false,reverse:false},slowMotion=()=>root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Frecce: livello continuo dal lampeggio reale (WaveCarAtmos.blinkLevel: 85 al minuto, fronti dei LED), calcolato nel ciclo di disegno.
    const blink={active:false,level:1,start:0};
    const blinkAt=ms=>root.WaveCarAtmos?root.WaveCarAtmos.blinkLevel(ms):ms%680<340?1:0;
    let atmos=null;
    const applyLights=()=>{
      MAT.lowBeam.emissiveIntensity=lights.low?2.6:0;MAT.highBeam.emissiveIntensity=lights.high?3:0;
      headU.value.x=lights.low?1:0;headU.value.y=lights.high?1:0;
      beams.low.forEach(g=>{g.visible=lights.low;});beams.high.forEach(g=>{g.visible=lights.high;});
      cones.low.forEach(c=>{c.visible=lights.low&&!atmos;});cones.high.forEach(c=>{c.visible=lights.high&&!atmos;});
      MAT.tailBar.emissiveIntensity=lights.stop?3.4:lights.low||lights.high?.9:.12;MAT.stopHigh.emissiveIntensity=lights.stop?3.4:0;
      glows.stop.forEach(g=>{g.visible=lights.stop;});
      glows.reverse.forEach(g=>{g.visible=lights.reverse;});pools.reverse.visible=lights.reverse;
      for(const [side,mat] of [['left',MAT.turnL],['right',MAT.turnR]]){const level=lights[side]?blink.level:0;mat.emissiveIntensity=3.2*level;glows[side].forEach(g=>{g.visible=level>.02;g.material.opacity=level;});}
      atmos?.setLights({low:lights.low?1:0,high:lights.high?1:0,stop:lights.stop?1:0,tail:lights.low||lights.high?1:0,reverse:lights.reverse?1:0,left:lights.left?blink.level:0,right:lights.right?blink.level:0});
    };
    // Avanza il lampeggio; true se il livello è cambiato abbastanza da ridisegnare.
    const stepBlink=now=>{
      if(!blink.active)return false;
      const level=blinkAt(now-blink.start);if(Math.abs(level-blink.level)<.02&&!(level===0&&blink.level>0)&&!(level===1&&blink.level<1))return false;
      blink.level=level;applyLights();return true;
    };
    const setLights=next=>{
      Object.assign(lights,{low:next?.low==='on',high:next?.high==='on',left:!!next?.left,right:!!next?.right,stop:next?.stop==='on',reverse:next?.reverse==='on'});
      const want=(lights.left||lights.right)&&!slowMotion();
      if(want&&!blink.active)Object.assign(blink,{active:true,start:performance.now(),level:1});
      if(!want)Object.assign(blink,{active:false,level:1});
      applyLights();
    };
    // Status badges: over the seats for the belts, beside the panel for an open door or tailgate.
    const badges=new Map(),textures={on:badgeTexture(THREE,'#1f9d55','check'),off:badgeTexture(THREE,'#dc2626','warn'),unknown:badgeTexture(THREE,'#6b7280','question'),open:badgeTexture(THREE,'#dc2626','warn')};
    const place=(key,x,y,z)=>{const s=new THREE.Sprite(new THREE.SpriteMaterial({depthTest:false,depthWrite:false,transparent:true,toneMapped:false}));
      s.position.set(x,y,z);s.scale.setScalar(.26);s.renderOrder=20;s.visible=false;car.add(s);badges.set(key,s);};
    place('belt:driver',.33,1.5,-.35);place('belt:passenger',-.33,1.5,-.35);place('belt:rear',0,1.5,-1.12);
    place('door:driver',1.62,1.25,.28);place('door:passenger',-1.62,1.25,.28);
    place('door:rearLeft',1.62,1.25,-.72);place('door:rearRight',-1.62,1.25,-.72);place('door:trunk',0,1.95,-2.35);
    const setBadge=(key,state)=>{const s=badges.get(key),t=textures[state];if(!s)return;s.visible=!!t;if(t){s.material.map=t;s.material.needsUpdate=true;}};

    // Time of day. Everything hangs on the sun: sky, light, real shadow, reflections, asphalt, how much the beams show.
    const skyDome=new THREE.Mesh(new THREE.SphereGeometry(46,32,16),new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,
      uniforms:{uTop:{value:new THREE.Color()},uHor:{value:new THREE.Color()},uGnd:{value:new THREE.Color()},uSun:{value:new THREE.Vector3(0,1,0)},uSunColor:{value:new THREE.Color()},uStars:{value:0},uFogGround:fogGround},
      vertexShader:'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:`uniform vec3 uTop;uniform vec3 uHor;uniform vec3 uGnd;uniform vec3 uSun;uniform vec3 uSunColor;uniform float uStars;uniform float uFogGround;varying vec3 p;
        float h(vec3 q){return fract(sin(dot(q,vec3(12.9,78.2,37.7)))*43758.5);}
        void main(){vec3 d=normalize(p);vec3 c=d.y>0.?mix(uHor,uTop,pow(d.y,.55)):mix(mix(uHor,uGnd,smoothstep(0.,-.12,d.y)),uHor,uFogGround);
          float s=max(dot(d,uSun),0.);c+=uSunColor*(pow(s,420.)*2.+pow(s,14.)*.22);
          if(uStars>.01&&d.y>0.){vec3 g=floor(d*170.);c+=vec3(step(.9972,h(g))*uStars*smoothstep(0.,.25,d.y)*.8);}
          gl_FragColor=vec4(c,1.);}`}));
    skyDome.renderOrder=-10;scene.add(skyDome);
    const castShadow=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.ShadowMaterial({opacity:.6,transparent:true,depthWrite:false}));
    castShadow.rotation.x=-Math.PI/2;castShadow.position.y=.0045;castShadow.receiveShadow=true;castShadow.renderOrder=-1.5;ground.add(castShadow);
    // The reflections come from this small world, re-rendered only when the sun has really moved.
    const envScene=new THREE.Scene();
    const envDome=new THREE.Mesh(new THREE.SphereGeometry(30,32,16),new THREE.ShaderMaterial({side:THREE.BackSide,
      uniforms:{uTop:skyDome.material.uniforms.uTop,uHor:skyDome.material.uniforms.uHor,uGnd:skyDome.material.uniforms.uGnd},
      vertexShader:'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'uniform vec3 uTop;uniform vec3 uHor;uniform vec3 uGnd;varying vec3 p;void main(){vec3 d=normalize(p);gl_FragColor=vec4(d.y>0.?mix(uHor,uTop,pow(d.y,.55)):mix(uHor,uGnd,smoothstep(0.,-.45,d.y)),1.);}'}));
    envScene.add(envDome);
    // Skyline around the car, seen only in its reflections (options.envCity): buildings, trees and street lamps, lit by the time of day.
    let updateEnvCity=null;
    let envSignMesh=null,envCityGroup=null;
    if(options.envCity){
      const win=night=>{const [cv,x]=canvas2d(64,256);x.fillStyle=night?'#0a0d14':'#ffffff';x.fillRect(0,0,64,256);
        for(let r=0;r<16;r++)for(let q=0;q<4;q++){const on=((r*7+q*13)%5)<(night?3:5);x.fillStyle=night?(on?(((r+q)%3)?'#ffd58a':'#fff0c8'):'#12161f'):'#7d8794';x.fillRect(5+q*15,6+r*15,9,9);}
        const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;return t;};
      const dayTex=win(false),nightTex=win(true),bMat=new THREE.MeshBasicMaterial({map:dayTex}),tMat=new THREE.MeshBasicMaterial({color:0x335533}),lMat=new THREE.MeshBasicMaterial({color:0xffd9a0});
      const group=new THREE.Group();envScene.add(group);envCityGroup=group;
      let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
      for(let i=0;i<46;i++){const a=i/46*Math.PI*2+rnd()*.1,r=19+rnd()*8,w=3+rnd()*5,h=4+rnd()*13,d=3+rnd()*4;
        const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),bMat);m.position.set(Math.sin(a)*r,h/2-.4,Math.cos(a)*r);m.rotation.y=a;group.add(m);}
      for(let i=0;i<26;i++){const a=rnd()*Math.PI*2,r=14+rnd()*8,m=new THREE.Mesh(new THREE.SphereGeometry(.8+rnd()*.8,10,8),tMat);m.position.set(Math.sin(a)*r,1.9,Math.cos(a)*r);group.add(m);}
      const lamps=[];for(let i=0;i<10;i++){const a=i/10*Math.PI*2+.3,m=new THREE.Mesh(new THREE.SphereGeometry(.35,8,6),lMat);m.position.set(Math.sin(a)*12,4.6,Math.cos(a)*12);m.visible=false;group.add(m);lamps.push(m);}
      updateEnvCity=(k,elevation)=>{
        const night=elevation<-1,lum=clamp(elevation/30+.5,.18,1);
        if(bMat.userData.night!==night){bMat.userData.night=night;bMat.map=night?nightTex:dayTex;bMat.needsUpdate=true;}
        if(night)bMat.color.setScalar(1);else bMat.color.setRGB(k.hor[0]*.62*lum+.08,k.hor[1]*.62*lum+.08,k.hor[2]*.62*lum+.08);
        tMat.color.setRGB(.05*lum,.12*lum,.06*lum);for(const l of lamps)l.visible=night||elevation<4;
      };
    }
    const softboxes=[];
    const softbox=(w,h,x,y,z,i)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide}));m.position.set(x,y,z);m.lookAt(0,0,0);envScene.add(m);softboxes.push({m,i});};
    softbox(6,26,0,20,0,3.4);softbox(16,5,-12,14,0,2.2);softbox(16,5,12,14,0,2.2);
    softbox(2.2,18,0,6,-22,1.5);softbox(2.2,18,0,6,22,1.5);softbox(1.8,12,-24,5,0,1.5);softbox(1.8,12,24,5,0,1.5);
    let envRefreshes=0;
    const envSun=new THREE.Mesh(new THREE.SphereGeometry(2.6,16,12),new THREE.MeshBasicMaterial({color:0xffffff}));envScene.add(envSun);
    const generator=new THREE.PMREMGenerator(renderer);
    let cubeTarget=null,cubeCamera=null,envResult=null;
    const quality={...SCENE_DEFAULTS};
    const MOON=new THREE.Vector3(-.45,.8,.4).normalize();
    const sky={elevation:40,azimuth:180,pm:.5,target:{elevation:40,azimuth:180,pm:.5},mode:'auto',position:null,hourAngle:0,phase:''};
    const refreshEnvironment=()=>{
      envRefreshes++;
      cubeCamera.update(renderer,envScene);
      const next=generator.fromCubemap(cubeTarget.texture);scene.environment=next.texture;envResult?.dispose();envResult=next;
      sky.envElevation=sky.elevation;sky.envAzimuth=sky.azimuth;sky.envPm=sky.pm;sky.envAt=performance.now();
    };
    const applySky=()=>{
      const k=skyAt(sky.elevation,sky.pm),rad=Math.PI/180,el=sky.elevation*rad,az=sky.azimuth*rad;
      // Scene north is ahead of the car (+z); the car's real heading is not used.
      const sunDir=new THREE.Vector3(-Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el));
      // In the map's world the scene's ahead is the camera's heading, not north.
      if(worldOn()&&world.hCam!==null)sunDir.applyAxisAngle(new THREE.Vector3(0,1,0),world.hCam*Math.PI/180);
      const mix=clamp((sky.elevation+6)/8,0,1),lightDir=MOON.clone().lerp(sunDir,mix*mix*(3-2*mix));
      lightDir.y=Math.max(lightDir.y,.14);lightDir.normalize();
      const moved=sun.position.clone().normalize().distanceTo(lightDir)>.002;
      sun.position.copy(lightDir).multiplyScalar(16);sun.color.setRGB(...k.sun);sun.intensity=k.sunI;
      if(moved)renderer.shadowMap.needsUpdate=true;
      const u=skyDome.material.uniforms;fogColor.value.setRGB(...k.hor);u.uTop.value.setRGB(...k.top);u.uHor.value.setRGB(...k.hor);u.uGnd.value.setRGB(...k.gnd);
      u.uSun.value.copy(sunDir);u.uSunColor.value.setRGB(...k.sun).multiplyScalar(sky.elevation>-4?1:0);u.uStars.value=k.stars;
      const rich=quality.lights!=='bassa';
      for(const b of softboxes){b.m.visible=rich;b.m.material.color.setScalar(b.i*k.soft);}
      envSun.visible=quality.lights==='alta'&&sky.elevation>-3;envSun.position.copy(sunDir).multiplyScalar(24);envSun.material.color.setRGB(...k.sun).multiplyScalar(k.sunI*7);
      updateEnvCity?.(k,sky.elevation);scene.environmentIntensity=k.env;renderer.toneMappingExposure=k.exposure;sky.env=k.env;sky.exposure=k.exposure;
      road.material.uniforms.uTint.value=k.road;lineLight.value=k.line;
      beamBoost.value=k.beam;headU.value.z=Math.max(0,Math.min(1,(k.beam-.3)/.95));headGain.value=.35+.65*Math.max(0,Math.min(1,(k.beam-.3)/.95));for(const g of lampGlows)g.material.opacity=headGain.value;pools.reverse.material.opacity=Math.min(1,k.beam*1.1);
      castShadow.material.opacity=k.cast*(options.softShadow?.4:1);shadow.material.opacity=k.contact/.6*(options.softShadow?.7:1);
      world.layer?.setNight(clamp((2-sky.elevation)/8,0,1));
      const name=sky.mode==='auto'?dayPhase(sky.elevation,sky.hourAngle):SKY_PRESETS[sky.mode].name;
      if(name!==sky.phase||sky.mode!==sky.reported){sky.phase=name;sky.reported=sky.mode;options.onPhase?.({name,mode:sky.mode,elevation:sky.elevation});}
    };
    const skyTarget=()=>{
      if(sky.mode!=='auto')return SKY_PRESETS[sky.mode];
      // Without a GPS fix: central Italy's latitude and the longitude of the browser's standard time zone.
      const now=sky.at??Date.now(),winter=new Date(new Date(now).getFullYear(),0,1).getTimezoneOffset();
      const s=solarPosition(now,sky.position?.lat??42,sky.position?.lon??-winter/4);
      sky.hourAngle=s.hourAngle;return {elevation:s.elevation,azimuth:s.azimuth,pm:s.hourAngle>0?1:0};
    };
    const stepSky=(dt,instant)=>{
      const t=sky.target,k=instant?1:1-Math.exp(-dt/1.1),daz=((t.azimuth-sky.azimuth+540)%360)-180;
      const far=Math.abs(t.elevation-sky.elevation)>.03||Math.abs(daz)>.05||Math.abs(t.pm-sky.pm)>.003;
      if(far){sky.elevation+=(t.elevation-sky.elevation)*k;sky.azimuth=(sky.azimuth+daz*k+360)%360;sky.pm+=(t.pm-sky.pm)*k;applySky();}
      const stale=Math.abs(sky.elevation-sky.envElevation)>1||Math.abs(((sky.azimuth-sky.envAzimuth+540)%360)-180)>4||Math.abs(sky.pm-sky.envPm)>.1;
      // Costly: while moving at most every 260 ms, then once more to settle on the final light.
      const settle=!far&&(Math.abs(sky.elevation-sky.envElevation)>.25||Math.abs(sky.pm-sky.envPm)>.02);
      if((instant&&far)||(stale&&performance.now()-sky.envAt>260)||settle)refreshEnvironment();
      return far;
    };
    const configure=next=>{
      const before={...quality},first=!cubeTarget;
      Object.assign(quality,normalizeSettings({...quality,...next}));
      const size=QUALITY.lights[quality.lights];
      if(!cubeTarget||cubeTarget.width!==size){
        cubeTarget?.dispose();
        cubeTarget=new THREE.WebGLCubeRenderTarget(size,{type:THREE.HalfFloatType,generateMipmaps:false});
        cubeCamera=new THREE.CubeCamera(.5,80,cubeTarget);
      }
      const coat=quality.lights==='bassa'?0:1;
      if(MAT.paint.clearcoat!==coat){MAT.paint.clearcoat=coat;MAT.paint.needsUpdate=true;}
      const mapSize=QUALITY.shadows[quality.shadows];
      sun.castShadow=mapSize>0;castShadow.visible=mapSize>0;
      if(mapSize&&sun.shadow.mapSize.x!==mapSize){sun.shadow.map?.dispose();sun.shadow.map=null;sun.shadow.mapSize.set(mapSize,mapSize);}
      for(const m of carMeshes)m.receiveShadow=quality.shadows==='alta';
      renderer.shadowMap.needsUpdate=true;
      road.material.uniforms.uDetail.value=QUALITY.textures[quality.textures];
      lnU.uLnQ.value=QUALITY.reflections[quality.reflections];
      for(const key of Object.keys(LINE_COLORS))lineColors[key].set(quality[key]);
      const roadSpan=roadParams(Number(quality.roadDistance)),axes=fogAxes(Number(quality.fogDistance),Number(quality.fogSide)),side=roadSide(Number(quality.fogSide));
      road.scale.y=roadSpan.length/ROAD_LENGTH_M;road.material.uniforms.uRoadFade.value.set(...roadSpan.fade);
      realFade=[...roadSpan.lineFade];
      for(const line of Object.values(lines)){line.mesh.scale.y=road.scale.y;if(!line.simulated)line.targetFade=[...realFade];}
      camera.far=roadSpan.far;camera.updateProjectionMatrix();
      fogU.value.set(axes.side,axes.forward,QUALITY.fogShape[quality.fogShape]);fogGround.value=axes.forward<NO_FOG_M||axes.side<NO_FOG_M?1:0;
      road.scale.x=Math.max(1,side/13);road.material.uniforms.uSide.value.set(side*.46,side);
      applySky();
      // The reflection world is the costly part: only when its own quality changed.
      if(first||before.lights!==quality.lights)refreshEnvironment();
      if(width&&before.render!==quality.render)resize();
      if(before.textures!==quality.textures&&quality.textures!=='mappa'&&(gmap.mesh||gmap.origin))setGroundMap(null,null,0);
      city.layer?.setReach(camera.far-20);
      // A choice in the menu shows the new surroundings at once; in «Automatico» the map's zone, as last known.
      if(first||before.scenery!==quality.scenery)applyCity(!first);
      world.layer?.setReach(camera.far-20);
      if(!first&&(before.scenery!==quality.scenery||before.edifici!==quality.edifici))buildWorld();
      invalidate();
    };
    // Default view: from above and behind, centred on the tailgate, so both sides are readable at once.
    const camera=new THREE.PerspectiveCamera(22,1,.5,ROAD_LENGTH_M+60),VIEWS={hero:{az:Math.PI,el:.62},top:{az:Math.PI,el:1.5}};
    const body={accel:null,jerk:null,curvature:0,steerBend:0,pitch:0,roll:0,yaw:0,shown:''};
    const orbit={...VIEWS.hero,targetAz:VIEWS.hero.az,targetEl:VIEWS.hero.el,room:0,targetRoom:0,zoom:1,targetZoom:1,lookZ:0,targetLookZ:0,lookX:0,targetLookX:0,lookY:.55,targetLookY:.55},ZOOM_MIN=.6,ZOOM_MAX=2.6;
    const stage={on:false,xray:null};
    const cine={on:false,director:null,mood:null,savedZoom:1,speedKmh:null,lastSpeed:null,lastSpeedAt:0,accel:0,left:false,right:false,stop:false,doors:{}};
    const wrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
    const setCinematic=(on,stay=false)=>{
      if(on===cine.on||(on&&reduced()))return cine.on;
      cine.on=on;cine.mood=null;
      for(const s of badges.values())s.material.opacity=on?0:1;
      if(on){cine.savedZoom=orbit.targetZoom;cine.director=createDirector();}
      else{
        if(stay){orbit.targetAz=orbit.az;orbit.targetEl=orbit.el;orbit.targetZoom=orbit.zoom;}
        else{orbit.targetAz=orbit.az+wrapAngle(VIEWS.hero.az-orbit.az);orbit.targetEl=VIEWS.hero.el;orbit.targetZoom=cine.savedZoom;orbit.targetLookZ=0;}
      }
      options.onCinematic?.({on,mood:null});invalidate();return on;
    };
    const reduced=()=>root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame=0,last=0,width=0,height=0,lastDraw=0,onScreen=true;
    function draw() {
      const aspect=width&&height?width/height:1.5,t=2*Math.tan(camera.fov*Math.PI/360);
      const d=Math.max((4.3+.8*orbit.room)/(t*aspect),(3.5+1.0*orbit.room)/t)/orbit.zoom,h=Math.cos(orbit.el)*d;
      camera.aspect=aspect;
      camera.position.set(Math.sin(orbit.az)*h+orbit.lookX,Math.sin(orbit.el)*d+orbit.lookY,Math.cos(orbit.az)*h+orbit.lookZ);camera.lookAt(orbit.lookX,orbit.lookY,orbit.lookZ);camera.updateProjectionMatrix();
      // The sky is infinitely far: it follows the camera, or zooming out pushes its far side past the far plane.
      skyDome.position.copy(camera.position);
      // Meteo e luci (car-atmos.js): tono del brutto tempo, pozzanghere prima del disegno, gocce sul vetro dopo.
      if(atmos){renderer.toneMappingExposure=(sky.exposure??1)*atmos.exposure();scene.environmentIntensity=(sky.env??1)*atmos.envScale();atmos.beforeRender(camera);}
      renderer.render(scene,camera);atmos?.afterRender(camera);options.onFrame?.(canvas);
    }
    const applyPanels=()=>{for(const p of Object.values(pivots)){if(p.sign)p.pivot.rotation.y=p.sign*p.open*DOOR_ANGLE;else p.pivot.rotation.x=p.open*TRUNK_ANGLE;}};
    let frozen=false;
    // Surroundings: along the road's own curve, the kit's road pieces on the camera's lines (centre line on the left one, edge line on the right one).
    // The kit's road replaces the procedural asphalt, and the ground map replaces both; without them (no fix, setting changed) the asphalt is back.
    const syncCity=dt=>{
      // The map's world replaces the generated surroundings and the procedural asphalt; the camera's lines are lifted over its markings.
      const inWorld=worldOn();
      if(city.layer)city.layer.group.visible=quality.scenery!=='off'&&!inWorld;
      for(const line of Object.values(lines))line.mesh.position.y=inWorld?.03:.004;
      const cityOn=!!city.layer?.group.visible,mapShown=!!(gmap.mesh&&gmap.group.visible);
      const easing=cityOn&&city.layer.step(city.odometer,roadCurve.value,lines.left.x,lines.right.x,dt);
      if(city.layer)city.layer.roadPieces(cityOn&&!mapShown);
      road.visible=!mapShown&&!(cityOn&&city.layer.tiles)&&!inWorld&&!stage.on;
      return easing;
    };
    function tick(now) {
      if(frozen){frame=0;return;}
      frame=0;const real=Math.min(.25,(now-last)/1000||.016),dt=Math.min(.05,real);last=now;let busy=false;
      const asked=pending;pending=false;
      for(const p of Object.values(pivots)){
        const delta=p.target-p.open;
        if(Math.abs(delta)>.001){p.open=reduced()?p.target:p.open+Math.sign(delta)*Math.min(Math.abs(delta),dt*1.6);busy=true;renderer.shadowMap.needsUpdate=true;}else if(p.open!==p.target){p.open=p.target;renderer.shadowMap.needsUpdate=true;}
      }
      applyPanels();
      if(cine.on) {
        // The director only sets targets; a long time constant turns every change of shot into a slow glide.
        if(performance.now()-cine.lastSpeedAt>2500)cine.accel=0;
        const {mood,side,shot,age}=cine.director.step({speedKmh:cine.speedKmh,accel:cine.accel,stop:cine.stop,left:cine.left,right:cine.right,doors:cine.doors},now/1000);
        const pose=shotPose(shot,age,side);
        orbit.targetAz=orbit.az+wrapAngle(pose.az-orbit.az);orbit.targetEl=pose.el;orbit.targetZoom=pose.zoom;orbit.targetLookZ=pose.lookZ;
        if(mood!==cine.mood){cine.mood=mood;options.onCinematic?.({on:true,mood:MOOD_LABEL[mood]});}
        busy=true;
      }
      const da=orbit.targetAz-orbit.az,de=orbit.targetEl-orbit.el,dr=orbit.targetRoom-orbit.room,dz=orbit.targetZoom-orbit.zoom,dl=orbit.targetLookZ-orbit.lookZ,dx=orbit.targetLookX-orbit.lookX,dy=orbit.targetLookY-orbit.lookY;
      if(Math.abs(da)>.002||Math.abs(de)>.002||Math.abs(dr)>.002||Math.abs(dz)>.002||Math.abs(dl)>.002||Math.abs(dx)>.002||Math.abs(dy)>.002){
        const k=reduced()?1:cine.on?1-Math.exp(-real/1.5):Math.min(1,dt*7);
        orbit.az+=da*k;orbit.el+=de*k;orbit.room+=dr*Math.min(1,k*.6);orbit.zoom+=dz*k;orbit.lookZ+=dl*k;orbit.lookX+=dx*k;orbit.lookY+=dy*k;busy=true;
      }
      else{orbit.az=orbit.targetAz;orbit.el=orbit.targetEl;orbit.room=orbit.targetRoom;orbit.zoom=orbit.targetZoom;orbit.lookZ=orbit.targetLookZ;orbit.lookX=orbit.targetLookX;orbit.lookY=orbit.targetLookY;}
      if(stepSky(real,reduced()))busy=true;
      if(stepLines(real,reduced()))busy=true;
      {
        const d=steer.target-steer.value;
        if(Math.abs(d)>1e-4){steer.value+=reduced()?d:d*(1-Math.exp(-real/(garage.floor?.35:.09)));busy=true;}else steer.value=steer.target;
        if(steer.value!==steer.applied){steer.applied=steer.value;const a=ackermann(steer.value);wheels.get('LF').steer.rotation.y=a.left;wheels.get('RF').steer.rotation.y=a.right;}
      }
      // The car in the map's world: its heading turns the car, not the world (world.carYaw), before the attitude is applied.
      if(stepWorld(real,now))busy=true;
      {
        // Attitude: spring towards the targets (about 0.25 s), in step with what is shown; paused or reduced motion = level.
        const t=reduced()||motion.target<.05?{pitch:0,roll:0,yaw:0}:bodyMotion(body.accel??(performance.now()-cine.lastSpeedAt>2500?0:cine.accel),body.jerk??0,motion.speed,Number.isFinite(body.steerBend)?body.steerBend:0),k=1-Math.exp(-real/.25);
        let moving=false;
        for(const axis of ['pitch','roll','yaw']){const d=t[axis]-body[axis];if(Math.abs(d)>2e-4){body[axis]+=d*k;moving=true;}else body[axis]=t[axis];}
        const shown=`${body.pitch}${body.roll}${body.yaw}${world.carYaw}`;
        if(moving||body.shown!==shown){body.shown=shown;const yaw=body.yaw+world.carYaw;car.rotation.set(body.pitch,yaw,body.roll,'YXZ');wheelRig.rotation.y=yaw;ground.rotation.y=yaw;}
        if(moving)busy=true;
      }
      // Solid lines have no visible movement of their own: the asphalt and the dashes carry the speed.
      motion.speed+=(motion.target-motion.speed)*(1-Math.exp(-real/.7));
      const rolling=!reduced()&&Math.max(motion.speed,motion.target)>.05;
      if(rolling){
        roadScroll.value=((roadScroll.value+motion.speed*motion.dir*real)%600+600)%600;
        city.odometer+=motion.speed*motion.dir*real;
        // Forward is +z: a positive turn about +x carries the top of the wheel forward.
        {const step=wheelRate(motion.speed,quality.wheelSpin==='limitata')*(quality.wheelSpin==='ridotta'?WHEEL_REDUCED_FACTOR:1)*motion.dir*real;wheelTotal+=step;wheelAngle=(wheelAngle+step)%(Math.PI*2);
          // Each wheel turns at its own measured speed relative to the others (1 without the four speeds).
          for(const [key,{spin}] of wheels){
            const r=dyn.ratio[key],t=dyn.target[key];dyn.ratio[key]=Math.abs(t-r)<1e-3?t:r+(t-r)*(1-Math.exp(-real/.12));
            dyn.angles[key]=dyn.ratio[key]===1?wheelAngle:(dyn.angles[key]+step*dyn.ratio[key])%(Math.PI*2);spin.rotation.x=dyn.angles[key];
          }}
      }
      // Garage floor: the car drives on it. Its pose follows the speed and the wheels as shown (same arc as the tyres point to); the camera stays
      // with the car, so the slabs (and the puddles of car-atmos.js) run and turn under it. Motion blur: about one frame of travel.
      if(garage.floor){if(rolling)floorPose=floorStep(floorPose,motion.speed*motion.dir*real,floorCurvature(steer.value,motion.speed));syncFloor(rolling?motion.speed*.03:0);}
      // Ground map: the last GPS fix advanced by the speed along the heading (at most 2.5 s), and the pose eased towards it; no fix = nothing shown.
      for(const L of layers) {
        if(L.mesh&&L.fix&&L.pose){
          const f=L.fix,hr=f.h*Math.PI/180,ahead=Math.min(2.5,(performance.now()-f.at)/1000)*motion.speed*motion.dir,te=f.e+Math.sin(hr)*ahead,tn=f.n+Math.cos(hr)*ahead;
          const p=L.pose,jump=Math.hypot(te-p.e,tn-p.n)>25,k=reduced()||jump?1:1-Math.exp(-real/.25);
          p.e+=(te-p.e)*k;p.n+=(tn-p.n)*k;p.h+=(((f.h-p.h+540)%360)-180)*k;
          const t=root.WaveBuildings.sceneTransform(p.e,p.n,p.h);L.group.rotation.y=t.yaw;L.group.position.set(t.x,0,t.z);L.group.visible=true;
          if(Math.abs(te-p.e)+Math.abs(tn-p.n)>.02||Math.abs(f.h-p.h)>.2)busy=true;
        }else L.group.visible=false;
      }
      if(syncCity(real))busy=true;
      // Halo of the stability systems: pulses while a flag is on or a wheel's speed leaves the others; reduced motion keeps it steady.
      for(const [key,w] of wheels) {
        const h=dyn.halo[key],on=h.kind!==null&&!!w.halo;
        if(on){
          const pulse=reduced()?1:.65+.35*Math.sin(now/1000*(h.kind==='abs'?26:h.kind==='slip'?10:7));
          if(w.halo.material.color.getHex()!==HALO_COLORS[h.kind])w.halo.material.color.setHex(HALO_COLORS[h.kind]);
          w.halo.material.opacity=h.level*pulse;w.halo.visible=true;busy=true;
        }
        else if(w.halo?.visible){w.halo.visible=false;w.halo.material.opacity=0;busy=true;}
      }
      // Frecce e meteo tengono vivo il ciclo, ma disegnano solo quando serve: al cambio della freccia, al passo del meteo (60 o 30 al secondo).
      if(stepBlink(now))busy=true;
      const weatherOn=!!atmos&&atmos.step(real,now),alive=blink.active||weatherOn,due=weatherOn&&now-lastDraw>=atmos.interval-2;
      if(busy||due||(!rolling&&(!alive||asked))||(rolling&&now-lastDraw>=(quality.wheelSpin==='limitata'?30:18))){draw();lastDraw=now;}
      if((busy||rolling)&&onScreen)invalidate();
      else if(alive&&onScreen&&!frame)frame=requestAnimationFrame(tick);
    }
    let pending=false;
    function invalidate(){pending=true;if(!frame){if(!last||performance.now()-last>250)last=performance.now();frame=requestAnimationFrame(tick);}}
    const resize=()=>{
      const box=host.getBoundingClientRect();width=Math.max(1,box.width);height=Math.max(1,box.height);
      // The menu's choice, capped on very large canvases.
      renderer.setPixelRatio(Math.min(QUALITY.render[quality.render],2600/width));renderer.setSize(width,height,false);invalidate();
    };
    new ResizeObserver(resize).observe(host);resize();
    // Nothing to animate while the card is out of view.
    new IntersectionObserver(([entry])=>{onScreen=entry.isIntersecting;if(onScreen)invalidate();}).observe(host);
    // Drag to orbit; touch keeps vertical page scrolling (touch-action: pan-y).
    let drag=null;
    canvas.addEventListener('pointerdown',e=>{setCinematic(false,true);world.hold=performance.now()+6000;drag={x:e.clientX,y:e.clientY,touch:e.pointerType==='touch'};canvas.setPointerCapture?.(e.pointerId);host.dataset.dragging='true';});
    canvas.addEventListener('pointermove',e=>{if(!drag)return;
      orbit.targetAz-=(e.clientX-drag.x)*.008;clampAz();if(!drag.touch&&!options.lockPitch)orbit.targetEl=clamp(orbit.targetEl+(e.clientY-drag.y)*.006,.08,1.5);
      orbit.az=orbit.targetAz;orbit.el=orbit.targetEl;drag.x=e.clientX;drag.y=e.clientY;invalidate();});
    const release=()=>{drag=null;delete host.dataset.dragging;};
    canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);
    canvas.addEventListener('keydown',e=>{
      const step={ArrowLeft:[.2,0],ArrowRight:[-.2,0],ArrowUp:[0,options.lockPitch?0:.12],ArrowDown:[0,options.lockPitch?0:-.12]}[e.key];if(!step)return;
      e.preventDefault();setCinematic(false,true);orbit.targetAz+=step[0];clampAz();orbit.targetEl=clamp(orbit.targetEl+step[1],.08,1.5);invalidate();});
    canvas.addEventListener('keydown',e=>{if(e.key==='+'||e.key==='=')api.zoom(1);else if(e.key==='-')api.zoom(-1);});
    canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();host.dataset.state='unavailable';});
    canvas.addEventListener('webglcontextrestored',()=>{host.dataset.state='ready';invalidate();});
    configure(options.quality||{});
    sky.target=skyTarget();Object.assign(sky,{elevation:sky.target.elevation,azimuth:sky.target.azimuth,pm:sky.target.pm});applySky();refreshEnvironment();
    // The sun moves slowly: one look every 30 s is plenty, and the tween keeps it continuous.
    setInterval(()=>{if(sky.mode!=='auto')return;sky.target=skyTarget();
      // A real-time step is tiny: no tween, no continuous redraw, just the new light.
      if(Math.abs(sky.target.elevation-sky.elevation)<.5&&sky.target.pm===sky.pm){Object.assign(sky,{elevation:sky.target.elevation,azimuth:sky.target.azimuth});applySky();}
      if(onScreen)invalidate();},30000);
    host.dataset.state='ready';
    // Maintenance page: the car alone on a clear stage, seen through, with a camera that can look at any point of it.
    const XRAY={paint:.2,black:.28,interior:.26,glass:.1,lens:.25,chrome:.3,tyre:.5,rim:.45,rimDark:.45,red:.25,tailBar:.3,stopHigh:.3,turnL:.3,turnR:.3,lowBeam:.3,highBeam:.3};
    // `keepShadow`: the car alone, but standing on an invisible ground that only shows the sun's shadow and the contact shadow (webapp home).
    const groundHidden=new Map();
    const setStage=(on,keepShadow=false)=>{
      stage.on=!!on;stage.keepShadow=!!(on&&keepShadow);
      if(stage.keepShadow){
        ground.visible=true;
        for(const child of ground.children){if(!groundHidden.has(child))groundHidden.set(child,child.visible);child.visible=child===shadow||child===castShadow;}
      }else{
        for(const [child,was] of groundHidden)child.visible=was;groundHidden.clear();ground.visible=!on;
      }
      skyDome.visible=!on;if(city.layer&&!stage.keepShadow)city.layer.group.visible=!on&&quality.scenery!=='off';road.visible=stage.keepShadow?false:!on&&road.visible;renderer.shadowMap.enabled=!on||stage.keepShadow;
      for(const m of Object.values(MAT))m.needsUpdate=true;invalidate();};
    const setXray=on=>{
      if(on&&!stage.xray){stage.xray=new Map();
        for(const [name,m] of Object.entries(MAT)){stage.xray.set(name,{transparent:m.transparent,opacity:m.opacity,depthWrite:m.depthWrite});m.transparent=true;m.depthWrite=false;m.opacity=XRAY[name]??.3;m.needsUpdate=true;}}
      else if(!on&&stage.xray){for(const [name,v] of stage.xray)Object.assign(MAT[name],v,{needsUpdate:true});stage.xray=null;}
      invalidate();return !!stage.xray;};
    // ---- garage ------------------------------------------------------------------------------------------------------------------------------
    const garage={group:null,sign:null,blob:null,floor:null,signW:0,lights:[],envMeshes:[],text:'',center:0,limit:0};
    // Where the car is on the garage floor (floorStep) and what the floor shader shows: the camera frame trails the heading by the body's yaw lag.
    let floorPose={x:0,z:0,h:0};
    const syncFloor=blurM=>{
      const u=garage.floor?.material.uniforms;if(!u)return;
      const psi=floorPose.h-body.yaw,k=blurM/FLOOR_SLAB_M;
      u.uShift.value.set(floorPose.x,floorPose.z,Math.cos(psi),Math.sin(psi));u.uBlur.value.set(Math.sin(floorPose.h)*k,Math.cos(floorPose.h)*k);
      atmos?.floorShift?.(floorPose.x,floorPose.z,psi);
    };
    const clampAz=()=>{if(!garage.limit)return;const d=wrapAngle(orbit.targetAz-garage.center);orbit.targetAz=garage.center+Math.max(-garage.limit,Math.min(garage.limit,d));};
    function disposeGarage(){
      if(garage.group){scene.remove(garage.group);garage.group.traverse(o=>{o.geometry?.dispose();if(o.material){o.material.map?.dispose();o.material.uniforms?.uSlab?.value?.dispose();o.material.dispose();}});}
      for(const m of garage.envMeshes){envScene.remove(m);m.geometry.dispose();m.material.map?.dispose();m.material.dispose();}
      Object.assign(garage,{group:null,sign:null,blob:null,floor:null,lights:[],envMeshes:[],text:'',limit:0});atmos?.floorShift?.(0,0,0);
      if(envCityGroup)envCityGroup.visible=true;
      shadow.visible=true;castShadow.visible=true;
    }
    function setGarage(opts){
      if(!opts){disposeGarage();refreshEnvironment();invalidate();return;}
      const color=new THREE.Color(opts.color??0x8cf0cc),light=new THREE.Color(opts.light??0x9fe8ff);
      if(!garage.group){
        const RAD=16,g=new THREE.Group();garage.group=g;
        const tex=(w,h,draw)=>{const [cv,x]=canvas2d(w,h);draw(x,w,h);const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;return t;};
        const basic=(o)=>new THREE.MeshBasicMaterial({toneMapped:false,fog:false,...o});
        // floor: a soft pool of light under the car that fades into the page behind (the word and the backdrop are HTML)
        // The pool stays round the car; the concrete slabs in it are fixed to the ground, so they run under the car when it drives (garage.floor, tick).
        const slab=new THREE.CanvasTexture(slabCanvas());slab.wrapS=slab.wrapT=THREE.RepeatWrapping;slab.anisotropy=8;
        const floorMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,
          uniforms:{uSlab:{value:slab},uTint:{value:new THREE.Vector3(1,1,1)},uShift:{value:new THREE.Vector4(0,0,1,0)},uBlur:{value:new THREE.Vector2()},uR:{value:9},uK:{value:2.4}},
          vertexShader:'varying vec2 vP;void main(){vec4 w=modelMatrix*vec4(position,1.);vP=w.xz;gl_Position=projectionMatrix*viewMatrix*w;}',
          fragmentShader:`uniform sampler2D uSlab;uniform vec3 uTint;uniform vec4 uShift;uniform vec2 uBlur;uniform float uR,uK;varying vec2 vP;
void main(){
  float r=length(vP)/uR;if(r>=1.)discard;
  vec4 a=vec4(44.,64.,74.,242.)/255.,b=vec4(24.,40.,48.,178.)/255.,c=vec4(10.,22.,29.,56.)/255.,d=vec4(7.,17.,22.,0.)/255.;
  vec4 pool=r<.38?mix(a,b,r/.38):r<.75?mix(b,c,(r-.38)/.37):mix(c,d,(r-.75)/.25);
  vec2 q=(uShift.xy+vec2(vP.x*uShift.z+vP.y*uShift.w,-vP.x*uShift.w+vP.y*uShift.z))/${FLOOR_SLAB_M}.;
  float m=0.;for(int i=0;i<5;i++)m+=texture2D(uSlab,q+uBlur*(float(i)*.25-.5)).r;
  gl_FragColor=vec4(pool.rgb*uTint*(1.+(m*.2-.5)*uK),pool.a);
}`});
        const floor=new THREE.Mesh(new THREE.CircleGeometry(9,96),floorMat);floor.rotation.x=-Math.PI/2;floor.position.y=.002;g.add(floor);garage.floor=floor;
        garage.lights=[];const back=orbit.az+Math.PI;garage.center=orbit.az;
        // contact shadow under the wheels (the engine's own sun shadow would fall far from the car in the evening light)
        const blobTex=tex(256,256,(x,w,h)=>{const gr=x.createRadialGradient(w/2,h/2,0,w/2,h/2,w/2);gr.addColorStop(0,'rgba(0,0,0,.95)');gr.addColorStop(.55,'rgba(0,0,0,.7)');gr.addColorStop(1,'rgba(0,0,0,0)');x.fillStyle=gr;x.fillRect(0,0,w,h);});
        garage.blob=new THREE.Mesh(new THREE.PlaneGeometry(2.7,5.1),new THREE.MeshBasicMaterial({map:blobTex,transparent:true,depthWrite:false,toneMapped:false,fog:false}));garage.blob.rotation.x=-Math.PI/2;garage.blob.position.y=.012;g.add(garage.blob);
        scene.add(g);
        // reflections: the same rings and slits, without the city
        const envMat=new THREE.MeshBasicMaterial({color:0xffffff});garage.envMat=envMat;
        if(envCityGroup)envCityGroup.visible=false;
        shadow.visible=false;castShadow.visible=false;
      }
      // the backdrop's gradient in the reflections (opts.glows: [[colour, angle from the camera, height, size, strength]]): rebuilt only when the list changes (skin)
      const glowKey=JSON.stringify(opts.glows||[]);
      if(opts.glows&&garage.glowKey!==glowKey){
        garage.glowKey=glowKey;
        garage.envMeshes=garage.envMeshes.filter(m=>{if(!m.userData.glow)return true;envScene.remove(m);m.material.map?.dispose();m.material.dispose();m.geometry.dispose();return false;});
        for(const [hex,da,y,size,k] of opts.glows){
          const [cg,xg]=canvas2d(256,256),gr=xg.createRadialGradient(128,128,0,128,128,128);gr.addColorStop(0,'#fff');gr.addColorStop(.45,'rgba(255,255,255,.55)');gr.addColorStop(1,'rgba(255,255,255,0)');xg.fillStyle=gr;xg.fillRect(0,0,256,256);
          const t=new THREE.CanvasTexture(cg);t.colorSpace=THREE.SRGBColorSpace;
          const m=new THREE.Mesh(new THREE.PlaneGeometry(size,size),new THREE.MeshBasicMaterial({map:t,color:new THREE.Color(hex).multiplyScalar(k),transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending}));
          const a=garage.center+da;m.position.set(Math.sin(a)*18,y,Math.cos(a)*18);m.lookAt(0,1,0);m.userData.glow=true;envScene.add(m);garage.envMeshes.push(m);
        }
      }
      if(opts.tint&&garage.floor)garage.floor.material.uniforms.uTint.value.set(...opts.tint);
            garage.text=opts.text??garage.text;
      
      if(garage.signKey!==garage.text){
        garage.signKey=garage.text;
        const [cv2,x2]=canvas2d(2048,320);x2.clearRect(0,0,2048,320);x2.fillStyle='#fff';x2.font='500 230px system-ui, sans-serif';x2.textAlign='center';x2.textBaseline='middle';if('letterSpacing' in x2)x2.letterSpacing='40px';x2.fillText(String(garage.text).toUpperCase(),1024+20,172);
        // the banner in the reflection environment, opposite the camera: hood, windscreen and roof mirror the word
        if(garage.envSign){envScene.remove(garage.envSign);garage.envSign.material.map?.dispose();garage.envSign.material.dispose();garage.envSign.geometry.dispose();}
        const et=new THREE.CanvasTexture(cv2);et.colorSpace=THREE.SRGBColorSpace;
        const em=new THREE.Mesh(new THREE.PlaneGeometry(34,34*320/2048),new THREE.MeshBasicMaterial({map:et,transparent:true,side:THREE.DoubleSide,depthWrite:false}));
        const d=garage.center+Math.PI;em.position.set(Math.sin(d)*11,4.2,Math.cos(d)*11);em.lookAt(0,1,0);envScene.add(em);garage.envSign=em;garage.envMeshes.push(em);
      }
      garage.envSign.material.color.copy(color).multiplyScalar(3);
      refreshEnvironment();invalidate();
    }
    // keeps the word at about three quarters of the view width, whatever the shape of the card
    const api={
      configure,
      stage:setStage,xray:setXray,
      // Frames a point of the car (metres: x left, y up, z forward) from a given side; no argument goes back to the whole car.
      focus(pose){setCinematic(false,true);
        if(!pose){Object.assign(orbit,{targetLookX:0,targetLookY:.55,targetLookZ:0,targetZoom:1,targetAz:orbit.az+wrapAngle(VIEWS.hero.az-orbit.az),targetEl:VIEWS.hero.el});}
        else{orbit.targetLookX=pose.x??0;orbit.targetLookY=pose.y??.55;orbit.targetLookZ=pose.z??0;orbit.targetZoom=clamp(pose.zoom??3,.6,8);
          if(pose.az!==undefined)orbit.targetAz=orbit.az+wrapAngle(pose.az-orbit.az);if(pose.el!==undefined)orbit.targetEl=clamp(pose.el,.05,1.5);}
        invalidate();},
      // Garage (webapp home): a round room built in the same 3D scene as the car (a soft floor and the reflections of the word), so it moves with the camera.
      // `garage({text,color})` builds or updates it, `garage(null)` removes it. The word is also written on a banner in the reflection environment: the paint mirrors it.
      garage(opts){setGarage(opts);},
      // Meteo e luci realistiche (car-atmos.js, GUI-064): `weather(w)` con la risposta di /api/app/weather (null = sereno). Il primo uso crea fasci
      // volumetrici, pavimento bagnato, pioggia e gocce sul vetro; opts: {quality:'alta'|'media', instant, onFlash(level)}.
      weather(w,opts={}){
        if(!atmos){
          if(!root.WaveCarAtmos)return false;
          atmos=root.WaveCarAtmos.create(THREE,{scene,car,renderer,camera,host,quality:opts.quality||'alta',floorRadius:9,onFlash:opts.onFlash,hide:()=>[ground,garage.group,skyDome]});
          applyLights();
        }
        atmos.setAmbient?.(!!opts.ambient);atmos.setWeather(w,!!opts.instant);invalidate();return true;
      },
      // Vento (GUI-101): la scena del cockpit dice dove va l'auto e quanto corre; `weatherAir()` è il vento di adesso (null senza meteo).
      weatherMotion(m){atmos?.setMotion?.(m);},
      weatherAir:()=>atmos?.wind?.()??null,
      atmosphere:()=>atmos?.state()??null,
      internals:()=>({THREE,scene,car,camera,canvas,renderer,invalidate,orbit}),
      setTime(mode,instant=false){sky.mode=SKY_PRESETS[mode]?mode:'auto';sky.target=skyTarget();if(instant)stepSky(0,true);applySky();invalidate();},
      cinematic(on){return setCinematic(on);},
      zoom(direction){setCinematic(false,true);world.hold=performance.now()+6000;orbit.targetZoom=clamp(orbit.targetZoom*(direction>0?1.25:.8),ZOOM_MIN,ZOOM_MAX);invalidate();return {canIn:orbit.targetZoom<ZOOM_MAX-.001,canOut:orbit.targetZoom>ZOOM_MIN+.001};},
      wheelAngle:()=>wheelAngle,
      // Ground map: a picture of the map around `origin` {lon,lat}; the car's own position comes with update({geo:{lon,lat,heading}}).
      setGroundMap,groundMapState:()=>({origin:gmap.origin,visible:gmap.group.visible,wanted:quality.textures==='mappa',size:gmap.radius.value*2,roadVisible:road.visible}),
      // Surroundings: the zone the map says (WaveCity.createFeeder), and what is shown.
      // World from the map: features of the visible map's tiles around `origin` (WaveWorld.createFeeder), its state, and the camera's way of following.
      // Replay: the path of the whole trip (WaveDrivePath.build), or null; the replay time comes with update({replay}).
      setTrack(track){world.track=track||null;world.rclock=null;world.rshown=null;world.follow?.reset();world.match=null;world.route=null;prepareRoute();invalidate();},
      // Replay: the OpenStreetMap roads along the trip (WaveOsmRoads.load), or null: the world's roads and the car's route are made from them.
      setRoads(data){world.osm=data?.ways?.length?data:null;world.graph=null;world.match=null;world.route=null;buildWorld();},
      setWorldFeatures,worldState:()=>({wanted:worldWanted(),active:worldOn(),replay:!!world.track&&!!world.replay&&!world.cur&&!world.raw&&!!world.rshown,origin:world.origin,roads:world.data?.counts.roads??0,counts:world.data?.counts??null,
        pose:world.disp?{...world.disp}:null,hCam:world.hCam,carYaw:world.carYaw,camera:world.camera,snapped:!!world.cur||(!!world.rshown&&!!world.rsnapped&&!world.raw),offroad:!!world.raw,events:[...(world.events||[])],err:world.cur?.err??null,info:{...world.info},building:quality.edifici}),
      cameraMode(mode){if(['segui','rigida','nord','dinamica'].includes(mode)){world.camera=mode;if(mode!=='dinamica'){orbit.targetEl=VIEWS.hero.el;orbit.targetZoom=1;orbit.targetAz=orbit.az+wrapAngle(VIEWS.hero.az-orbit.az);}invalidate();}return world.camera;},
      setCityZone,setCityPlan,cityState:()=>({mode:quality.scenery,zone:quality.scenery==='off'?null:city.zone,auto:city.auto,stats:city.stats,loaded:!!city.layer,failed:city.failed,odometer:city.odometer,
        visible:!!city.layer?.group.visible,roadVisible:road.visible,...(city.layer?city.layer.state():{})}),
      // Test hook: per-wheel angle and speed ratio, deviation from the others, and the halo shown on each wheel.
      wheelsState:()=>Object.fromEntries(WHEEL_KEYS.map(k=>[k,{angle:dyn.angles[k],ratio:dyn.ratio[k],deviation:dyn.dev?.dev[k]??null,halo:dyn.halo[k].kind,visible:!!wheels.get(k)?.halo?.visible,opacity:wheels.get(k)?.halo?.material.opacity??0}])),
      // Test hooks: how many times the reflections were redrawn, and switching the lines out of them.
      wheelTyre:()=>wheels.get('LF').spin.children.some(c=>c.material===MAT.tyre),
      plan:()=>({shape:[...lines.left.targetShape],fade:[...lines.left.targetFade],floor:roadCurve.target}),
      rolling:()=>({scroll:roadScroll.value,wheel:wheelAngle,wheelTotal,speed:motion.speed,target:motion.target}),
      attitude:()=>({pitch:body.pitch,roll:body.roll,yaw:body.yaw,carRoll:car.rotation.z,groundRoll:ground.rotation.z,groundYaw:ground.rotation.y,accel:body.accel??cine.accel}),
      steering:()=>({target:steer.target,value:steer.value,left:wheels.get('LF').steer.rotation.y,right:wheels.get('RF').steer.rotation.y,floorCurve:roadCurve.value,reverseLamps:lights.reverse}),
      envRefreshes:()=>envRefreshes,setLineReflections(on){lnU.uLnQ.value=on?QUALITY.reflections[quality.reflections]:0;invalidate();},
      settings:()=>({...quality,roadScale:road.scale.y,far:camera.far,fog:{side:fogU.value.x,forward:fogU.value.y,shape:fogU.value.z},roadSide:road.material.uniforms.uSide.value.y,roadScaleX:road.scale.x,detail:road.material.uniforms.uDetail.value,reflectionQuality:lnU.uLnQ.value}),
      // How much the line reflections add to each half of the picture at a position of the road: the difference with the same frame without them.
      reflectionSignal(scroll){
        const shot=()=>{draw();const c=document.createElement('canvas');c.width=240;c.height=Math.round(240*canvas.height/canvas.width);const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(canvas,0,0,c.width,c.height);return x.getImageData(0,0,c.width,c.height);};
        const quality=lnU.uLnQ.value;roadScroll.value=scroll;lnU.uLnQ.value=0;const off=shot();lnU.uLnQ.value=quality;const on=shot();
        const sum=[0,0];for(let i=0;i<on.data.length;i+=4){const column=(i/4)%on.width;sum[column<on.width/2?0:1]+=Math.abs(on.data[i+1]-off.data[i+1]);}
        return sum;
      },
      // Test hook: the smoothed shape of each line and its lateral offset 30 m ahead.
      lanes:()=>Object.entries(lines).map(([name,line])=>({name,simulated:line.simulated,alpha:line.alpha,color:[line.color.r,line.color.g,line.color.b],kinds:[...line.kinds],shape:[...line.shape],offset30:laneOffset({slope:line.shape[0],curvature:line.shape[1],rate:line.shape[2]},30)})),
      update(state={}) {
        motion.dir=state.lights?.reverse==='on'?-1:1;
        body.accel=Number.isFinite(state.accel)?state.accel:null;body.jerk=Number.isFinite(state.jerk)?state.jerk:null;body.curvature=state.pathAhead?.curvature;
        // Acceleration from successive speed samples; too far apart they say nothing.
        const speed=Number.isFinite(state.speedKmh)?state.speedKmh:null,at=performance.now();
        if(speed!==null&&cine.lastSpeed!==null&&speed!==cine.lastSpeed){const dt=(at-cine.lastSpeedAt)/1000;if(dt>.1&&dt<3)cine.accel=cine.accel*.4+.6*motion.dir*((speed-cine.lastSpeed)/3.6/dt);}
        if(speed!==cine.lastSpeed){cine.lastSpeed=speed;cine.lastSpeedAt=at;}
        Object.assign(cine,{speedKmh:speed,left:!!state.lights?.left,right:!!state.lights?.right,stop:state.lights?.stop==='on',doors:state.doors||{}});
        // atMs: the recorded instant on a replay; without it the sun follows the browser's clock.
        if('atMs' in state)sky.at=Number.isFinite(state.atMs)?state.atMs:null;
        // replay: {ms, playing, rate} at the replay cursor, for the trip's path (setTrack).
        if('replay' in state)world.replay=state.replay&&Number.isFinite(state.replay.ms)?{ms:state.replay.ms,playing:!!state.replay.playing,rate:Number(state.replay.rate)||1,at:performance.now()}:null;
        if(state.position)sky.position=state.position;
        if((state.position||'atMs' in state)&&sky.mode==='auto')sky.target=skyTarget();
        for(const [name,value] of Object.entries(state.doors||{})){
          if(pivots[name])pivots[name].target=value==='open'?1:0;
          setBadge(`door:${name}`,value==='open'?'open':null);
        }
        setLights(state.lights);
        steer.target=wheelAngleFor(state.steering);body.steerBend=motion.dir*pathCurvature(state.steering,state.speedKmh);
        setLanes(state.lanes,state);
        {const geo=state.geo?{...state.geo,reverse:motion.dir<0,speedKmh:Number.isFinite(state.speedKmh)?state.speedKmh:null}:null;for(const L of layers){L.geo=geo;placeFix(L);}
          const key=geo?`${geo.lon},${geo.lat},${geo.heading}`:'';if(key!==world.geoKey){world.geoKey=key;world.geo=geo;placeWorldFix();}}
        dyn.wheels=state.wheels||null;dyn.assist=state.assist||null;dyn.target=wheelSpinRatios(dyn.wheels);
        dyn.dev=wheelDeviations(dyn.wheels,body.steerBend);dyn.halo=haloState(dyn.assist,dyn.dev);
        motion.target=Number.isFinite(state.speedKmh)?Math.max(0,state.speedKmh)/3.6:0;
        orbit.targetRoom=Object.values(pivots).some(p=>p.target>0)?1:(lights.low||lights.high)&&!garage.group?.45:0;
        if(state.label)canvas.setAttribute('aria-label',state.label);
        for(const seat of ['driver','passenger','rear'])setBadge(`belt:${seat}`,state.belts?.[seat]);
        invalidate();
      },
      view(name){setCinematic(false,true);const v=VIEWS[name]||VIEWS.hero;orbit.targetAz=v.az;orbit.targetEl=v.el;invalidate();},
      // Immediate state for tests and thumbnails.
      pose(az,el,open){orbit.az=orbit.targetAz=az;orbit.el=orbit.targetEl=el;
        if(open!==undefined){orbit.room=orbit.targetRoom=open>0?1:0;for(const p of Object.values(pivots))p.target=p.open=open;applyPanels();}
        orbit.zoom=orbit.targetZoom;renderer.shadowMap.needsUpdate=true;stepSky(0,true);stepLines(0,true);motion.speed=motion.target;syncCity(0);draw();},
      // Tests: a shot framed at once.
      frame(shot,age=0,side=null){const p=shotPose(shot,age,side);orbit.az=orbit.targetAz=p.az;orbit.el=orbit.targetEl=p.el;orbit.zoom=orbit.targetZoom=p.zoom;orbit.lookZ=orbit.targetLookZ=p.lookZ;draw();},
      // Tests: frozen clock, the road moved by a known distance, the dissolve advanced by a known time.
      freeze(on=true){frozen=on;if(!on)invalidate();},
      advance(metres){roadScroll.value=(roadScroll.value+metres)%600;city.odometer+=metres;syncCity(0);
        if(garage.floor){floorPose=floorStep(floorPose,metres,floorCurvature(steer.value,motion.speed));syncFloor(0);}draw();},
      // Test hook: the car's pose on the garage floor and the heading of the camera frame.
      floorState:()=>({...floorPose,psi:floorPose.h-body.yaw,on:!!garage.floor}),
      step(seconds){stepLines(seconds,false);draw();},
    };
    return api;
  }
  // Tyre texture over the lathe's UV: u runs around the wheel, v across the profile (0 and 1 are the beads, 0.43-0.57 the tread).
  function tyreTextures(THREE) {
    const w=1024,h=128,[c,x]=canvas2d(w,h),[b,y]=canvas2d(w,h);
    x.fillStyle='#16171a';x.fillRect(0,0,w,h);y.fillStyle='#808080';y.fillRect(0,0,w,h);
    const block=w/36;
    for(let i=0;i<36;i++){   // tread: slanted blocks with grooves between them, and a rib in the middle
      const left=i*block;
      x.fillStyle=i%2?'#202226':'#1b1c1f';x.fillRect(left+3,h*.43,block-6,h*.14);
      y.fillStyle='#ffffff';y.beginPath();y.moveTo(left+3,h*.43);y.lineTo(left+block-3,h*.45);y.lineTo(left+block-3,h*.57);y.lineTo(left+3,h*.55);y.fill();
      y.fillStyle='#000000';y.fillRect(left,h*.43,3,h*.14);
    }
    y.fillStyle='#000000';y.fillRect(0,h*.495,w,3);
    for(let i=0;i<96;i++){   // sidewall: fine radial ribs near the bead
      y.fillStyle='#b0b0b0';y.fillRect(i*w/96,h*.04,2,h*.12);y.fillRect(i*w/96,h*.84,2,h*.12);
      x.fillStyle='#1f2023';x.fillRect(i*w/96,h*.04,2,h*.12);x.fillRect(i*w/96,h*.84,2,h*.12);
    }
    x.fillStyle='#6b7077';x.font='bold 15px sans-serif';x.textBaseline='middle';
    x.fillText('205/45 R17  88V  TUBELESS',w*.12,h*.25);x.fillText('205/45 R17  88V  TUBELESS',w*.62,h*.75);
    x.fillStyle='#d7dade';x.beginPath();x.arc(w*.5,h*.25,5,0,7);x.fill();x.beginPath();x.arc(w*.5,h*.75,5,0,7);x.fill();   // the usual balance dot
    const color=new THREE.CanvasTexture(c),bump=new THREE.CanvasTexture(b);
    color.colorSpace=THREE.SRGBColorSpace;for(const t of [color,bump]){t.wrapS=THREE.RepeatWrapping;t.anisotropy=4;}
    return [color,bump];
  }
  const canvas2d=(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return [c,c.getContext('2d')];};
  // Garage floor: 12 m of smoothed concrete (4 x 4 slabs of 3 m), grey 128 = no change to the pool of light. Tileable: every mark is drawn
  // again one tile over, the joints sit on the tile edges. Seeded, so the floor is the same at every visit. Joints 3 m apart stay readable at
  // motorway speed (about 1.1 m per frame at 130 km/h): denser marks would strobe.
  function slabCanvas() {
    const S=1024,SLAB=S/4,[c,x]=canvas2d(S,S);let seed=208;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
    const grey=v=>`rgb(${v},${v},${v})`,wrapped=(fn)=>{for(const dx of [-S,0,S])for(const dy of [-S,0,S])fn(dx,dy);};
    for(let i=0;i<4;i++)for(let j=0;j<4;j++){x.fillStyle=grey(Math.round(128+(rnd()-.5)*12));x.fillRect(i*SLAB,j*SLAB,SLAB,SLAB);}
    // trowel clouds and stains, soft
    for(let k=0;k<46;k++){const px=rnd()*S,py=rnd()*S,r=30+rnd()*130,v=rnd()<.6?96:160,a=.05+rnd()*.08;
      wrapped((dx,dy)=>{const g=x.createRadialGradient(px+dx,py+dy,0,px+dx,py+dy,r);g.addColorStop(0,`rgba(${v},${v},${v},${a})`);g.addColorStop(1,`rgba(${v},${v},${v},0)`);x.fillStyle=g;x.fillRect(px+dx-r,py+dy-r,2*r,2*r);});}
    // tyre marks: long faint dark streaks along the floor
    for(let k=0;k<5;k++){const px=rnd()*S,py=rnd()*S,len=200+rnd()*420,ang=rnd()*Math.PI,w=8+rnd()*6;
      wrapped((dx,dy)=>{x.save();x.translate(px+dx,py+dy);x.rotate(ang);const g=x.createLinearGradient(-len/2,0,len/2,0);g.addColorStop(0,'rgba(70,70,70,0)');g.addColorStop(.5,'rgba(70,70,70,.16)');g.addColorStop(1,'rgba(70,70,70,0)');x.fillStyle=g;x.fillRect(-len/2,-w/2,len,w);x.fillRect(-len/2,-w/2+18,len,w);x.restore();});}
    // fine grain
    const img=x.getImageData(0,0,S,S),d=img.data;for(let i=0;i<d.length;i+=4){const n=(rnd()-.5)*14,v=Math.max(0,Math.min(255,d[i]+n));d[i]=d[i+1]=d[i+2]=v;}x.putImageData(img,0,0);
    // saw-cut joints: a dark groove with a lighter lip, on every slab edge
    for(let i=0;i<=4;i++){const p=i*SLAB;x.fillStyle=grey(40);x.fillRect(p-2,0,4,S);x.fillRect(0,p-2,S,4);x.fillStyle=grey(196);x.fillRect(p+2,0,2,S);x.fillRect(0,p+2,S,2);}
    return c;
  }
  function shadowTexture(THREE) {
    const [c,x]=canvas2d(288,512);
    x.filter='blur(18px)';x.fillStyle='rgba(0,0,0,.62)';x.beginPath();x.roundRect(62,62,164,388,64);x.fill();x.filter='none';
    const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
  }
  function plateTexture(THREE,code) {
    const W=1560,H=330,band=128,[c,x]=canvas2d(W,H);
    x.fillStyle='#f6f7f5';x.fillRect(0,0,W,H);
    x.fillStyle='#0a3d91';x.fillRect(0,0,band,H);x.fillRect(W-band,0,band,H);
    // EU stars and the country letter.
    x.fillStyle='#ffcc00';
    for(let i=0;i<12;i++){const a=i/12*2*Math.PI,cx=band/2+Math.cos(a)*42,cy=98+Math.sin(a)*42;x.beginPath();for(let k=0;k<10;k++){const r=k%2?3.4:8.5,b=k/10*2*Math.PI-Math.PI/2;x.lineTo(cx+Math.cos(b)*r,cy+Math.sin(b)*r);}x.closePath();x.fill();}
    x.fillStyle='#fff';x.textAlign='center';x.textBaseline='middle';x.font='700 104px Arial, sans-serif';x.fillText('I',band/2,242);
    // Plate characters are tall and narrow: a bold face squeezed horizontally.
    x.fillStyle='#14161a';x.font='700 250px "Arial Narrow", Arial, sans-serif';
    const label=plateLabel(code),room=W-2*band-90,w=x.measureText(label).width,sx=Math.min(.82,room/w);
    x.save();x.translate(W/2,H/2+12);x.scale(sx,1);x.fillText(label,0,0);x.restore();
    x.strokeStyle='#14161a';x.lineWidth=7;x.strokeRect(3.5,3.5,W-7,H-7);
    const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
  }
  function badgeTexture(THREE,color,glyph) {
    const [c,x]=canvas2d(128,128);
    x.beginPath();x.arc(64,64,58,0,7);x.fillStyle='#fff';x.fill();
    x.beginPath();x.arc(64,64,50,0,7);x.fillStyle=color;x.fill();
    x.strokeStyle='#fff';x.lineWidth=13;x.lineCap='round';x.lineJoin='round';x.beginPath();
    if(glyph==='check'){x.moveTo(40,66);x.lineTo(57,83);x.lineTo(89,47);}
    else if(glyph==='warn'){x.moveTo(64,36);x.lineTo(64,70);x.moveTo(64,92);x.lineTo(64,92.5);}
    else{x.fillStyle='#fff';x.font='700 72px Arial, sans-serif';x.textAlign='center';x.textBaseline='middle';x.fillText('?',64,68);}
    x.stroke();
    const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
  }
  root.WaveCar208={solarPosition,floorStep,floorCurvature,FLOOR_PERIOD_M,FLOOR_SLAB_M,wheelDeviations,wheelSpinRatios,haloState,WHEEL_KEYS,WHEEL_SLIP_FLAG,HALO_COLORS,mount,control,planPath,bodyMotion,WHEEL_X,TYRE_X,wheelHardware,wheelRate,WHEEL_RADIUS,normalizeSettings,lineColorKey,roadParams,fogAxes,fogMetric,fogAmount,roadSide,NO_FOG_M,SCENE_DEFAULTS,ROAD_RANGE_M,FOG_RANGE_M,laneIsTyped,laneShape,laneOffset,LANE_REACH_M,ROAD_LENGTH_M,ackermann,wheelAngleFor,pathCurvature,STEER_LOCK_DEG,WHEEL_LOCK_DEG,PATH_CURVATURE_CAP,wheelTriangles,wheelRate,WHEEL_Y,WHEEL_Z,WHEEL_MAX_RATE,parseModel,HINGE,solarPosition,dayPhase,skyAt,SKY_PRESETS,DEFAULT_QUALITY,QUALITY,SHOTS,driveMood,createDirector,shotPose,plateLabel,PLATE_SIZE,PLATE_MOUNTS};
  if(typeof module!=='undefined')module.exports=root.WaveCar208;
})(globalThis);
