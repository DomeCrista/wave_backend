/* WAVE Next — scena 3D del Replay e del cockpit (GUI-069, ADR-0138; strada, cielo e telecamera in GUI-082): la 208 della scheda Auto (car208.js: da qui
   si usa anche il suo calcolo del sole, esportato) su una strada che è quella percorsa. Tutto è ancorato alla strada (replay-lanes.js, o live-road.js
   nella Live), non all'auto: si disegna a ogni fotogramma dal metro in cui sta il cursore.
     carreggiata          asfalto largo almeno 10,4 m (fino alle linee esterne viste, più la banchina), bordi morbidi, giunti ogni 12 m che scorrono
     terreno              più scuro dell'asfalto, sfuma nell'orizzonte; niente edifici né cielo realistico: il cockpit resta un display scuro
     orizzonte            cupola con cielo, orizzonte e terreno che cambiano con l'altezza del sole all'ora e nel luogo del viaggio (nella Live: adesso)
     linea vista          piena, bianca; con LKA valida nel colore dell'accento
     linea tenuta         la stessa, più tenue (fra due viste distanti)
     linea stimata        filo punteggiato nel colore d'attenzione: non è una misura
     traiettoria          frecce sottili sulla strada dei prossimi secondi; dove c'è una manovra prendono il colore della sua gravità
     meteo                quello dell'ora del viaggio (setWeather, /api/app/weather?trip&at, WI-157): pioggia, neve e gocce dal motore della 208
                          (car-atmos.js), asfalto più scuro e lucido quando è bagnato
     vento (GUI-101)      la pioggia e la neve piegano col vento rispetto alla direzione di marcia (e con l'aria che l'auto in corsa si vede venire
                          incontro), le raffiche le fanno ondeggiare; nuvole tenui sulla cupola e banchi di nebbia bassi, fermi sul terreno,
                          derivano col vento; con la nebbia la strada sparisce prima. Direzione di marcia: quella del GPS nel Replay, setHeading nella Live.
   Luce: quella del sole vero (car208, modo «auto» con ora e posizione), ma di notte una luce diffusa tiene l'auto leggibile come sotto i lampioni.
   Telecamera (opzione alive, solo vista da dietro, niente con «riduci movimento»): più lontana con la velocità, verso l'esterno in curva, un po' più vicina
   in frenata; se la si trascina si ferma per 6 s e poi torna.
   create(host, opts) → {frame, update, setModel, setView, recolor, ready}. Un solo contesto WebGL, creato la prima volta che la scheda si vede. */
(function(root){
  'use strict';
  const W=root.WaveNext;
  // metri disegnati dietro e davanti all'auto, passo dei vertici (fissi sulla strada: STEP è il passo dei metri «interi»), metri dopo cui il disegno sfuma
  const BACK=26,AHEAD=96,STEP=1.5,N=Math.ceil((BACK+AHEAD)/STEP)+3,LINES=8,PERIOD=420,FADE=[46,92];
  // strisce: 0 carreggiata, 1..LINES linee, ultima traiettoria (nell'ordine in cui si disegnano)
  const ROAD=0,PATH=LINES+1,STRIPS=LINES+2,ROAD_HALF_M=5.2,SHOULDER_M=1.4,SKY_R=220,VIS_M=112;
  const VIEWS={chase:{az:Math.PI,el:.23,zoom:.52,lookY:.6,lookZ:3.4},side:{az:Math.PI*.5+.35,el:.2,zoom:.72,lookY:.7,lookZ:.6},top:{az:Math.PI,el:1.3,zoom:.27,lookY:0,lookZ:5},front:{az:.5,el:.2,zoom:.8,lookY:.7,lookZ:0}};
  const lowEnd=()=>(navigator.hardwareConcurrency||8)<=4||(navigator.deviceMemory||8)<=3;
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),mix=(a,b,f)=>a.map((x,i)=>x+(b[i]-x)*f);
  const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};

  // colori in sRGB (gli shader scrivono già in sRGB): notte, giorno, e il caldo del tramonto sull'orizzonte. Spenti, perché sopra ci sono gli strumenti.
  const PAL={night:{top:[.02,.031,.043],hor:[.07,.098,.125],gnd:[.022,.028,.036],road:[.1,.122,.14]},
    day:{top:[.094,.133,.173],hor:[.27,.325,.37],gnd:[.06,.076,.09],road:[.19,.222,.245]},warm:[.23,.16,.14]};

  const FLOOR_VS='varying vec2 vP;void main(){vec4 w=modelMatrix*vec4(position,1.);vP=position.xy;gl_Position=projectionMatrix*viewMatrix*w;}';
  // terreno ai lati della strada, in metri di mondo (periodo 420 m): grana larga, sfuma nel colore del terreno dell'orizzonte
  const FLOOR_FS=`uniform vec4 uPose;uniform vec3 uTint,uGround;uniform float uVis;varying vec2 vP;
    float h(vec2 p){p=mod(p,420.);return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
    void main(){
      vec2 q=uPose.xy+vec2(-vP.x*uPose.z+vP.y*uPose.w,vP.x*uPose.w+vP.y*uPose.z);
      float g=.5+(n(q*.3)-.5)*.7+(n(q*2.5)-.5)*.3*(1.-smoothstep(8.,30.,length(vP)));
      vec3 c=uGround*uTint*(.85+g*.4);
      gl_FragColor=vec4(c,1.-smoothstep(uVis*.36,uVis,length(vP)));}`;
  const LINE_VS='attribute vec2 aUS;attribute vec4 aColor;attribute float aKind;varying vec2 vUS;varying vec4 vC;varying float vK;void main(){vUS=aUS;vC=aColor;vK=aKind;gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);}';
  const LINE_FS=`varying vec2 vUS;varying vec4 vC;varying float vK;
    float band(float x,float w){float e=fwidth(x)+.004;return 1.-smoothstep(w-e,w+e,abs(x));}
    float dash(float s,float on,float all){float e=fwidth(s)+.01,t=mod(s,all);return smoothstep(0.,e,t)*(1.-smoothstep(on-e,on,t));}
    float hs(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
    uniform float uWet;
    void main(){
      float u=vUS.x,s=vUS.y,a=0.;int k=int(vK+.5);vec3 c=vC.rgb;
      if(k==1)a=band(u,.08);else if(k==2)a=band(u,.08)*dash(s,3.,7.5);else if(k==3)a=max(band(u-.13,.055),band(u+.13,.055));
      else if(k==5)a=band(u,.15)*(.7+.3*step(.5,fract(s/1.5)));else if(k==6)a=band(u,.2)*step(.42,fract(s));
      else if(k==8)a=band(u,.035)*dash(s,.45,1.5);
      else if(k==10){
        // carreggiata: bordi morbidi, grana fine, giunti ogni 12 m (scorrono con la velocità)
        a=1.-smoothstep(.8,1.,abs(u));float g=hs(floor(vec2(u*60.,s*9.)));float j=abs(fract(s/12.+.5)-.5)*12.;
        c*=(.93+g*.12)*(1.-(1.-smoothstep(.04,.11,j))*.32);
        // filo più chiaro sul bordo: la carreggiata si legge anche di notte
        c+=vec3(.09)*band(abs(u)-.9,.012);
        // bagnato: più scuro e un velo lucido freddo (le luci le riflette il pavimento bagnato del motore attorno all'auto)
        c=mix(c,c*.58+vec3(.028,.036,.046),uWet);}
      else if(k==11){
        // traiettoria: frecce sottili ogni 5 m, punta in avanti
        float t=mod(s,5.)-2.5+abs(u)*1.05;a=band(t,.1)*(1.-smoothstep(.82,1.,abs(u)));}
      if(a*vC.a<.004)discard;gl_FragColor=vec4(c,a*vC.a);}`;
  const SKY_VS='varying vec3 vD;void main(){vD=normalize(position);gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);}';
  // rumore periodico (k celle): le nuvole e la nebbia scorrono senza salti quando lo spostamento ricomincia dal periodo
  const NOISE=`float hk(vec2 p,float k){p=mod(p,k);return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float nk(vec2 p,float k){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hk(i,k),hk(i+vec2(1,0),k),f.x),mix(hk(i+vec2(0,1),k),hk(i+vec2(1,1),k),f.x),f.y);}`;
  // cielo: nuvole tenui (copertura del meteo) che scorrono col vento; con la nebbia l'orizzonte si chiude
  const SKY_FS=`uniform vec3 uTop,uHor,uGnd,uCloudC;uniform float uCloud,uFog;uniform vec2 uOff;varying vec3 vD;${NOISE}
    void main(){float y=vD.y;
    vec3 c=y>0.?mix(uHor,uTop,smoothstep(0.,.42,y)):mix(uHor,uGnd,smoothstep(0.,.05,-y));
    if(uCloud>.01&&y>0.){vec2 p=vD.xz/(y+.12)*1.4-uOff;float f=nk(p,256.)*.55+nk(p*2.,256.)*.3+nk(p*4.,256.)*.15;
      c=mix(c,uCloudC,smoothstep(.95-uCloud*.75,1.2-uCloud*.75,f)*smoothstep(0.,.08,y)*.6);}
    c=mix(c,uHor,uFog*.7*(1.-smoothstep(0.,.45,abs(y))));
    gl_FragColor=vec4(c,1.);}`;
  // banchi di nebbia: tre veli bassi fermi sul terreno (coordinate del mondo come il terreno, periodo 420 m) che il vento sposta; sfumano vicino
  // alla telecamera e oltre la visibilità
  const FOG_FS=`uniform vec4 uPose;uniform vec2 uOff;uniform vec3 uCol;uniform float uAmt,uVis,uLayer;varying vec2 vP;${NOISE}
    void main(){
      vec2 q=uPose.xy+vec2(-vP.x*uPose.z+vP.y*uPose.w,vP.x*uPose.w+vP.y*uPose.z)-uOff,p=q*(32./420.)+uLayer*7.;
      float f=nk(p,32.)*.55+nk(p*2.,64.)*.3+nk(p*4.,128.)*.15,d=length(vP);
      gl_FragColor=vec4(uCol,smoothstep(.36,.8,f)*uAmt*smoothstep(4.,16.,d)*(1.-smoothstep(uVis*.55,uVis,d)));}`;
  const FOG_LAYERS=[[.45,.5,1],[1.05,.36,1.25],[1.65,.24,1.5]];   // altezza (m), densità, quanto più veloce del vento a terra

  function create(host,{quality='alta',alive=false}={}){
    let car=null,T=null,I=null,loading=null,view='chase',model={path:null,lanes:null,mans:[],speed:null},colors=null,lastPose=null,lastMs=0,group=null,floor=null,strip=null,buf=null,base=0;
    let wx={w:null,set:false},sky=null,fill=null,fogs=[],amb={t:0,cloud:[0,0],fog:[0,0],vis:1},heading=null,running=true,light={key:'',d:0,w:0},road={l:ROAD_HALF_M,r:-ROAD_HALF_M},tall=false,dyn={kmh:0,accel:null,turn:0},cam={last:null,paused:0};
    const grid=new Float64Array(N),P=Array.from({length:N},()=>({x:0,z:0,nx:1,nz:0}));
    const ready=()=>!!car;
    function readColors(){
      // gli shader scrivono già in sRGB: niente conversione in uscita
      const c=n=>{const x=new T.Color();try{x.set(n);}catch{x.set('#ffffff');}return x.convertLinearToSRGB();},tok=(n,d)=>W.tokenColor(n,d);
      const tint=tok('--scene-tint','1 1 1').split(/\s+/).map(Number),glow=c(tok('--scene-glow-a','#1fb4dc'));
      colors={line:c('#eef4f7'),lka:c(tok('--hero-accent','#6fdcf3')),est:c(tok('--hero-warn','#e9b872')),path:c(tok('--hero-accent','#6fdcf3')),ok:c('#5fd7a6'),warn:c(tok('--hero-warn','#e9b872')),bad:c(tok('--hero-bad','#e88c8c')),
        glow:[glow.r,glow.g,glow.b],tint:tint.length===3&&tint.every(Number.isFinite)?tint:[1,1,1],road:new T.Color()};
      if(floor)floor.material.uniforms.uTint.value.set(...colors.tint);
      light.key='';paintLight();
    }
    function buildGroup(){
      group=new T.Group();group.name='replay-road';
      floor=new T.Mesh(new T.PlaneGeometry(240,240,1,1),new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{uPose:{value:new T.Vector4(0,0,1,0)},uTint:{value:new T.Vector3(1,1,1)},uGround:{value:new T.Vector3(.05,.06,.07)},uVis:{value:VIS_M}},vertexShader:FLOOR_VS,fragmentShader:FLOOR_FS}));
      floor.rotation.x=-Math.PI/2;floor.scale.y=-1;floor.material.side=T.DoubleSide;floor.renderOrder=-7;floor.position.y=-.006;group.add(floor);
      const verts=STRIPS*N*2,index=[];
      buf={pos:new Float32Array(verts*3),us:new Float32Array(verts*2),col:new Float32Array(verts*4),kind:new Float32Array(verts)};
      for(let l=0;l<STRIPS;l++)for(let k=0;k<N-1;k++){const b=(l*N+k)*2;index.push(b,b+2,b+1,b+1,b+2,b+3);}
      const g=new T.BufferGeometry(),attr=(a,n)=>{const x=new T.BufferAttribute(a,n);x.setUsage(T.DynamicDrawUsage);return x;};
      g.setAttribute('position',attr(buf.pos,3));g.setAttribute('aUS',attr(buf.us,2));g.setAttribute('aColor',attr(buf.col,4));g.setAttribute('aKind',attr(buf.kind,1));g.setIndex(index);
      strip=new T.Mesh(g,new T.ShaderMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,uniforms:{uWet:{value:0}},vertexShader:LINE_VS,fragmentShader:LINE_FS}));
      strip.frustumCulled=false;strip.renderOrder=-5;group.add(strip);I.scene.add(group);
      // orizzonte: cupola attorno all'auto (la telecamera vede fino a 300 m), disegnata per prima
      sky=new T.Mesh(new T.SphereGeometry(SKY_R,32,16),new T.ShaderMaterial({side:T.BackSide,depthWrite:false,depthTest:false,uniforms:{uTop:{value:new T.Vector3()},uHor:{value:new T.Vector3()},uGnd:{value:new T.Vector3()},uCloudC:{value:new T.Vector3()},uCloud:{value:0},uFog:{value:0},uOff:{value:new T.Vector2()}},vertexShader:SKY_VS,fragmentShader:SKY_FS}));
      sky.renderOrder=-20;sky.frustumCulled=false;I.scene.add(sky);
      // il cielo si disegna a ogni fotogramma: lì nuvole e nebbia si spostano col vento
      sky.onBeforeRender=()=>ambientTick();
      fogs=(lowEnd()||quality==='media'?FOG_LAYERS.slice(0,2):FOG_LAYERS).map(([y,,speed],i)=>{
        const m=new T.Mesh(new T.PlaneGeometry(220,220,1,1),new T.ShaderMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,
          uniforms:{uPose:floor.material.uniforms.uPose,uOff:{value:new T.Vector2()},uCol:{value:new T.Vector3()},uAmt:{value:0},uVis:{value:VIS_M},uLayer:{value:i}},vertexShader:FLOOR_VS,fragmentShader:FOG_FS}));
        m.rotation.x=-Math.PI/2;m.scale.y=-1;m.position.y=y;m.renderOrder=2+i;m.visible=false;m.userData={speed,off:[0,0]};group.add(m);return m;});
      // luce diffusa della notte (lampioni): l'auto non diventa mai una sagoma nera
      fill=new T.HemisphereLight(0xc9d6e6,0x202830,0);I.scene.add(fill);
    }
    /** Cielo, terreno, asfalto e luce di riempimento secondo il sole (d = giorno 0..1, w = tramonto 0..1). */
    function paintLight(){
      if(!sky||!colors)return;
      const {d,w}=light,P0=PAL.night,P1=PAL.day,g=colors.glow;
      const top=mix(P0.top,P1.top,d),gnd=mix(P0.gnd,P1.gnd,d),hor=mix(mix(mix(P0.hor,P1.hor,d),PAL.warm,w*.55),g,.07),rd=mix(P0.road,P1.road,d);
      const u=sky.material.uniforms;u.uTop.value.set(...top);u.uHor.value.set(...hor);u.uGnd.value.set(...gnd);
      floor.material.uniforms.uGround.value.set(...gnd);colors.road.setRGB(...rd);
      // nuvole e nebbia: poco più chiare del cielo (di notte appena), mai bianche: il cockpit resta un display scuro
      u.uCloudC.value.set(...mix(top.map(v=>v*1.7+.018),hor.map(v=>v*1.12+.05),d));light.fog=mix(hor.map(v=>v*1.9+.035),hor.map(v=>v*1.2+.06),d);
      fill.intensity=(1-d)*1.7;I?.invalidate();
    }
    /** Altezza del sole all'ora e nel luogo dati (car208.solarPosition): cambia cielo e luce solo quando serve. */
    function setClock(atMs,pos){
      const at=Number.isFinite(root.__waveSceneAt)?root.__waveSceneAt:Number.isFinite(atMs)?atMs:Date.now();
      const lat=pos?.lat??42,lon=pos?.lon??12.5,key=`${Math.round(at/60000)}|${lat}|${lon}`;
      if(key===light.key||!root.WaveCar208?.solarPosition)return at;
      const e=root.WaveCar208.solarPosition(at,lat,lon).elevation;
      light={key,d:smooth(-8,14,e),w:Math.exp(-Math.pow(e/5,2))*(e>-9?1:0)};paintLight();return at;
    }
    function mount(){
      if(car||loading||!root.WaveCar208)return loading||Promise.resolve(false);
      const light_=lowEnd()||quality==='media';
      return loading=root.WaveCar208.mount(host,{quality:{render:light_?'media':'alta',lights:'alta',shadows:'bassa',textures:'bassa',reflections:light_?'bassa':'media',scenery:'off',wheelSpin:'limitata'},softShadow:true,envCity:true})
        .then(c=>{
          // il sole è quello vero: ora e posizione arrivano con lo stato (atMs, position)
          car=c;I=c.internals();T=I.THREE;c.stage(true,true);c.setTime?.('auto',true);buildGroup();readColors();setClock(null,null);
          const v=VIEWS[view];Object.assign(I.orbit,{az:v.az,targetAz:v.az,el:v.el,targetEl:v.el});applyView();
          host.classList.add('is-ready');if(wx.set)applyWeather();if(lastPose||model.path)frame(lastMs);I.invalidate();return true;
        }).catch(()=>{host.dataset.state='unavailable';return false;}).finally(()=>{loading=null;});
    }
    function applyView(){
      if(!I)return;const v=VIEWS[view],o=I.orbit;tall=host.clientHeight>host.clientWidth*.95;
      const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
      o.targetAz=o.az+wrap(v.az-o.az);o.targetEl=v.el;o.targetZoom=v.zoom*(tall?1.12:1);o.targetLookY=v.lookY;o.targetLookZ=v.lookZ;
      if(W.reduced())Object.assign(o,{az:o.targetAz,el:o.targetEl,zoom:o.targetZoom,lookY:o.targetLookY,lookZ:o.targetLookZ});
      cam.last=null;I.invalidate();
    }
    // telecamera viva (solo vista da dietro): velocità → più lontana e più avanti; curva → verso l'esterno; frenata → un po' più vicina
    function liveCamera(){
      if(!alive||view!=='chase'||!I||W.reduced())return;
      const o=I.orbit,now=performance.now(),L=cam.last;
      if(L&&(Math.abs(o.targetAz-L.az)>1e-4||Math.abs(o.targetZoom-L.zoom)>1e-4||Math.abs(o.targetEl-L.el)>1e-4))cam.paused=now+6000;
      if(now<cam.paused){cam.last={az:o.targetAz,zoom:o.targetZoom,el:o.targetEl};return;}
      const v=VIEWS.chase,f=smooth(15,125,dyn.kmh),brk=clamp(-(dyn.accel??0)/6,0,1);
      o.targetAz=Math.PI+clamp(-dyn.turn*.4,-.11,.11);o.targetEl=v.el;o.targetZoom=v.zoom*(tall?1.12:1)*(1-.16*f)*(1+.05*brk);o.targetLookZ=v.lookZ+2.2*f;o.targetLookY=v.lookY;
      cam.last={az:o.targetAz,zoom:o.targetZoom,el:o.targetEl};I.invalidate();
    }
    /** Meteo (risposta di /api/app/weather, null = sereno): al motore della 208 la pioggia e le gocce, alla strada l'asfalto bagnato. */
    function applyWeather(){
      const w=wx.w;strip.material.uniforms.uWet.value=w?.wet?1:0;
      // la prima volta che serve davvero (sereno non crea niente): il motore prepara fasci, pioggia e gocce; ambient: nebbia e nuvole si muovono
      if(w||car.weatherOn){car.weatherOn=car.weather(w,{quality:quality==='media'||lowEnd()?'media':'alta',ambient:true})||car.weatherOn;}
      I.invalidate();
    }
    /** Direzione di marcia (gradi da nord): quella del percorso GPS nel Replay, altrimenti quella data da setHeading (Live), o null. */
    const headingNow=()=>model.path?.gps&&lastPose?((lastPose.h*180/Math.PI)%360+360)%360:heading;
    /** A ogni fotogramma (prima del cielo): nuvole e nebbia si spostano col vento (niente con «riduci movimento»), la visibilità segue la nebbia. */
    function ambientTick(){
      const now=performance.now(),dt=amb.t?Math.min(.1,(now-amb.t)/1000):0;amb.t=now;
      const a=car?.weatherAir?.(),su=sky.material.uniforms;
      if(!a){su.uCloud.value=0;su.uFog.value=0;for(const f of fogs)f.visible=false;return;}
      const still=W.reduced(),k=still?0:dt,P=420;
      // nuvole lontane: solo il vento (negli assi della scena), lente; la nebbia è ferma sul terreno: vento nel mondo, più forte in alto
      amb.cloud[0]=(amb.cloud[0]+a.x*k*.0035)%256;amb.cloud[1]=(amb.cloud[1]+a.z*k*.0035)%256;su.uOff.value.set(amb.cloud[0],amb.cloud[1]);
      su.uCloud.value=a.clouds*(1-.5*a.fog);su.uFog.value=a.fog;
      const vis=VIS_M*(1-.62*a.fog-.12*Math.max(a.rain,a.snow));amb.vis=vis/VIS_M;floor.material.uniforms.uVis.value=vis;
      fogs.forEach((f,i)=>{
        const amt=(a.fog+.25*Math.max(a.rain,a.snow))*FOG_LAYERS[i][1],o=f.userData.off,u=f.material.uniforms;f.visible=amt>.01;if(!f.visible)return;
        // il terreno è nel mondo solo col percorso GPS (Replay); nella Live la strada è un arco nel riferimento dell'auto (est = destra, nord = avanti)
        const ve=model.path?.gps?a.e:-a.left,vn=model.path?.gps?a.n:a.fwd;
        o[0]=(o[0]+ve*k*f.userData.speed)%P;o[1]=(o[1]+vn*k*f.userData.speed)%P;u.uOff.value.set(o[0],o[1]);
        u.uAmt.value=amt;u.uVis.value=vis;if(light.fog)u.uCol.value.set(...light.fog);
      });
    }
    function setHeading(deg){heading=Number.isFinite(deg)?((deg%360)+360)%360:null;}
    /** Il Replay in pausa: l'auto è ferma, la pioggia non le viene più incontro (la Live corre sempre con la sua velocità). */
    function setRunning(on){running=!!on;if(ready())car.weatherMotion?.({heading:headingNow(),kmh:running?dyn.kmh:0});}
    function setWeather(w){wx={w:w||null,set:true};if(ready())applyWeather();}
    /** Strada, corsie e manovre del viaggio (anche parziali: si richiama quando arrivano altri dati). */
    function setModel(m){Object.assign(model,m);if(model.path&&model.mans)model.zones=zonesOf();if(ready())frame(lastMs);}
    // tratti di strada con una manovra: [striscia, metro iniziale, metro finale, gravità]
    function zonesOf(){return model.mans.map(m=>{const a=model.path.at(m.start),b=model.path.at(m.end);return a&&b&&a.i===b.i?[a.i,a.s-1,Math.max(b.s,a.s+3),m.severity]:null;}).filter(Boolean);}
    function writeStrip(l,half,kindOf,xOf,colorOf,alphaOf,used){
      let o=l*N*2;const norm=l===ROAD||l===PATH;
      for(let k=0;k<N;k++,o+=2){
        const p=P[k],x=xOf(k),alpha=used?alphaOf(k):0,c=used&&alpha>0?colorOf(k):colors.line,kd=used?kindOf(k):0;
        for(let s=0;s<2;s++){
          const u=s?half:-half,i=o+s,q=x+u;
          buf.pos[i*3]=p.x+p.nx*q;buf.pos[i*3+1]=.006+l*.0006;buf.pos[i*3+2]=p.z+p.nz*q;
          buf.us[i*2]=norm?u/half:u;buf.us[i*2+1]=grid[k]-base;buf.col[i*4]=c.r;buf.col[i*4+1]=c.g;buf.col[i*4+2]=c.b;buf.col[i*4+3]=alpha;buf.kind[i]=kd;
        }
      }
    }
    /** Disegna la strada al tempo `ms` del viaggio. */
    function frame(ms){
      lastMs=ms;if(!ready())return;
      const at=model.path?.at(ms)||null,yaw=I.car.rotation.y;group.rotation.y=yaw;
      if(!at){strip.visible=false;if(lastPose)I.invalidate();return;}
      const {i,s}=at,span=model.path.span(i),me=model.path.pose(i,s),sh=Math.sin(me.h),ch=Math.cos(me.h);lastPose=me;
      // assi dell'auto: avanti = (sin h, cos h), sinistra = (-cos h, sin h) in (est, nord)
      const first=Math.ceil((s-BACK)/STEP)*STEP;base=Math.floor(first/PERIOD)*PERIOD;
      for(let k=0;k<N;k++){
        const want=first+k*STEP,q=Math.max(span.min,Math.min(span.max,want)),a=model.path.pose(i,q),over=want-q,de=a.e+Math.sin(a.h)*over-me.e,dn=a.n+Math.cos(a.h)*over-me.n,p=P[k];
        grid[k]=want;p.x=-ch*de+sh*dn;p.z=sh*de+ch*dn;
        const d=me.h-a.h;p.nx=Math.cos(d);p.nz=-Math.sin(d);
      }
      // per la telecamera: velocità e quanto gira la strada nei prossimi 20 m
      const ahead=model.path.pose(i,Math.min(span.max,s+20));dyn.kmh=Number.isFinite(at.speed)?at.speed*3.6:dyn.kmh;dyn.turn=((ahead.h-me.h+3*Math.PI)%(2*Math.PI))-Math.PI;
      // con la nebbia la strada sparisce prima (amb.vis: 1 = visibilità piena)
      const f0=FADE[0]*amb.vis,f1=FADE[1]*amb.vis,fade=k=>{const z=grid[k]-s,f=z>0?(z-f0)/(f1-f0):(-z-BACK+10)/9;return Math.max(0,Math.min(1,1-f));};
      const lines=model.lanes?model.lanes.draw(i,grid):[];
      // prima le linee viste più vicine all'auto, poi le stime
      const here=Math.min(N-1,Math.round((s-grid[0])/STEP));
      const order=lines.map(l=>({l,d:l.est?99:Math.min(...Array.from({length:5},(_,j)=>{const k=Math.min(N-1,here+j*4);return l.a[k]?Math.abs(l.x[k]):50;}))})).sort((x,y)=>x.d-y.d).slice(0,LINES).map(x=>x.l);
      // carreggiata: almeno ±5,2 m, fino alle linee esterne viste più la banchina; si allarga e si stringe piano (è la strada, non la corsia)
      let L=ROAD_HALF_M,R=-ROAD_HALF_M;for(const l of order){if(!l.a[here])continue;const x=l.x[here];if(x>0)L=Math.max(L,x+SHOULDER_M);else R=Math.min(R,x-SHOULDER_M);}
      road.l+=(L-road.l)*.04;road.r+=(R-road.r)*.04;
      const rc=(road.l+road.r)/2,rh=(road.l-road.r)/2;
      writeStrip(ROAD,rh,()=>10,()=>rc,()=>colors.road,k=>fade(k)*.97,true);
      for(let l=0;l<LINES;l++){
        const Ln=order[l];
        writeStrip(1+l,.3,k=>Ln.est?8:Ln.type[k],k=>Ln?Ln.x[k]:0,k=>Ln.est?colors.est:Ln.lka[k]?colors.lka:colors.line,k=>Ln.a[k]*fade(k)*(Ln.est?.75:Ln.held[k]?.4:Ln.lka[k]?.95:.82),!!Ln);
      }
      const zone=model.zones||[];
      writeStrip(PATH,.7,()=>11,()=>0,k=>{const z=zone.find(q=>q[0]===i&&grid[k]>=q[1]-2&&grid[k]<=q[2]+2);return z?[colors.path,colors.ok,colors.warn,colors.bad][z[3]]||colors.path:colors.path;},
        k=>{const z=grid[k]-s;if(z<3.5||grid[k]>span.max)return 0;const hot=zone.some(q=>q[0]===i&&grid[k]>=q[1]-2&&grid[k]<=q[2]+2);return Math.min(1,(z-3.5)/5)*Math.max(0,1-(z-24)/26)*(hot?.85:.5);},true);
      for(const a of Object.values(strip.geometry.attributes))a.needsUpdate=true;
      strip.visible=true;
      const u=floor.material.uniforms,m=v=>((v%PERIOD)+PERIOD)%PERIOD;
      // pavimento: p.x = sinistra, p.y = avanti (piano ruotato); mondo = auto + sinistra·x + avanti·y
      u.uPose.value.set(m(me.e),m(me.n),ch,sh);
      liveCamera();
      car.weatherMotion?.({heading:headingNow(),kmh:running?dyn.kmh:0});
      I.invalidate();
    }
    /** Stato dell'auto al cursore (LiveModel.carState) con atMs (ora del momento) e position: ruote, sterzo, assetto, luci, porte, cinture, sole. */
    function update(state){
      if(!state)return;dyn.accel=Number.isFinite(state.accel)?state.accel:null;
      if(car){const at=setClock(state.atMs,state.position);car.update({...state,atMs:at});}
    }
    if(typeof IntersectionObserver==='function')new IntersectionObserver(([e])=>{if(e.isIntersecting)mount();}).observe(host);
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>applyView()).observe(host);
    const api={frame,update,setModel,setWeather,setHeading,setRunning,heading:()=>ready()?headingNow():heading,mount,ready,recolor(){if(ready()){readColors();frame(lastMs);}},
      setView(v){if(!VIEWS[v])return;view=v;applyView();},view:()=>view,VIEWS:Object.keys(VIEWS),debug:()=>({group,strip,buf,grid,P,lastPose,colors,light,road,dyn,sky,fogs,running,air:car?.weatherAir?.()?{...car.weatherAir()}:null})};
    host.__scene=api;return api;
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{replayScene:create});
})(globalThis);
