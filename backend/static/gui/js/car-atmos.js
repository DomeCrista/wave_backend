/* Luci e meteo della 208 nella scena 3D (GUI-064, WI-147, ADR-0133).
   Parte pura (Node): meteo del backend -> parametri della scena, lampeggio delle frecce, luci reali + anteprima, nuvole SVG, gocce sul vetro.
   Parte 3D (create): fasci volumetrici (ray marching dentro un cono ellittico), luce dei fari sul pavimento, pavimento bagnato con pozzanghere
   che riflettono l'auto (passata speculare), pioggia/neve illuminate dai fari, gocce sul vetro che rifrangono la scena, lampi.
   Assi della 208 come in car208.js: +z avanti, +x lato guida (sinistra), y in alto, metri. */
(function (root) {
  'use strict';
  const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
  const num=(v,d=0)=>v!==null&&v!==''&&Number.isFinite(Number(v))?Number(v):d;

  // ---- meteo ---------------------------------------------------------------------------------------------------------------------------
  const KINDS=Object.freeze(['clear','partly','cloudy','overcast','fog','drizzle','rain','storm','snow']);
  // Aspetto di ogni cielo: copertura e buio delle nuvole, pioggia, neve, foschia (0..1), lampi.
  const LOOK={clear:{clouds:0,dark:0},partly:{clouds:.32,dark:.04},cloudy:{clouds:.6,dark:.16},overcast:{clouds:.9,dark:.34},
    fog:{clouds:.55,dark:.2,fog:1},drizzle:{clouds:.86,dark:.38,rain:.35,fog:.25},rain:{clouds:.95,dark:.48,rain:1,fog:.18},
    storm:{clouds:1,dark:.66,rain:1,fog:.2,lightning:1},snow:{clouds:.88,dark:.22,snow:1,fog:.25}};
  const DRY=['clear','partly','cloudy','overcast'];
  /** Meteo di /api/app/weather (o di un'anteprima) -> ciò che la scena disegna. null = sereno e asciutto. */
  function sceneWeather(w) {
    const kind=KINDS.includes(w?.kind)?w.kind:'clear',look={rain:0,snow:0,fog:0,lightning:0,...LOOK[kind]},i=clamp(num(w?.intensity,.6),0,1);
    const cover=Number.isFinite(w?.cloud_cover)?clamp(w.cloud_cover/100,0,1):null;
    // Nei cieli asciutti la copertura misurata conta più del codice; con pioggia, neve o nebbia decide il codice.
    const clouds=cover!==null&&DRY.includes(kind)?clamp(.15*look.clouds+.85*cover,0,1):look.clouds;
    const rain=look.rain?clamp(look.rain*(.25+.75*i),0,1):0,snow=look.snow?clamp(.3+.7*i,0,1):0;
    const wet=w?.wet||rain>0?1:0;
    return {kind,label:typeof w?.label==='string'?w.label:null,clouds,dark:look.dark*(DRY.includes(kind)?.4+.6*clouds:1),rain,snow,fog:look.fog,
      lightning:look.lightning,wet,puddles:wet?clamp(.3+num(w?.recent_precipitation_mm)/8+rain*.35,0,1):0,
      wind:clamp(num(w?.wind_kmh)/50,0,1),windDir:num(w?.wind_dir_deg),...windVector(w),day:w?.is_day!==false,temperature:Number.isFinite(w?.temperature_c)?w.temperature_c:null};
  }
  // ---- vento (GUI-101): Open-Meteo dà la velocità a 10 m, le raffiche e da dove soffia (gradi da nord) -------------------------------------
  /** Vento della scena in m/s: medio, raffiche (mai sotto il medio; senza dato 1,5 volte il medio) e il vettore verso cui va l'aria (est, nord).
   *  Si sfuma come vettore: un angolo sfumato come numero passerebbe da 350° a 10° girando dall'altra parte. */
  function windVector(w){
    const ms=Math.max(0,num(w?.wind_kmh))/3.6,gust=Math.max(ms,Number.isFinite(Number(w?.gust_kmh))&&w?.gust_kmh!==null?Number(w.gust_kmh)/3.6:ms*1.5),from=num(w?.wind_dir_deg)*Math.PI/180;
    return {windMs:ms,gustMs:gust,wx:-Math.sin(from)*ms,wy:-Math.cos(from)*ms};
  }
  const COMPASS=['nord','nord-est','est','sud-est','sud','sud-ovest','ovest','nord-ovest'];
  /** Da dove soffia, a parole: «sud-ovest». */
  const compass=deg=>COMPASS[Math.round((((num(deg)%360)+360)%360)/45)%8];
  /** Vento rispetto all'auto (cockpit): w = risposta di /api/app/weather, heading = direzione di marcia in gradi da nord (null = non nota).
   *  null senza dato; altrimenti {kmh, gust, from, rel, word, side}: rel = verso dove va l'aria rispetto al muso (0 = spinge avanti, ±180 = contro,
   *  + = verso destra, quindi arriva da sinistra), null se calmo o senza direzione di marcia. */
  function windRel(w,heading=null){
    if(!w||w.wind_kmh===null||w.wind_kmh===undefined||!Number.isFinite(Number(w.wind_kmh)))return null;
    const kmh=Math.max(0,Math.round(Number(w.wind_kmh))),g=Number(w.gust_kmh),gust=w.gust_kmh!==null&&w.gust_kmh!==undefined&&Number.isFinite(g)?Math.max(kmh,Math.round(g)):null;
    const from=((num(w.wind_dir_deg)%360)+360)%360,base={kmh,gust,from,rel:null,word:null,side:null};
    if(kmh<3)return {...base,word:'calma'};
    if(heading===null||heading===undefined||!Number.isFinite(Number(heading)))return base;
    const rel=((from+180-Number(heading))%360+540)%360-180,a=Math.abs(rel);
    return {...base,rel,word:a<=45?'a favore':a>=135?'contrario':'laterale',side:a>45&&a<135?(rel>0?'da sinistra':'da destra'):null};
  }
  /** Raffiche: 0..1 nel tempo (s), quasi sempre basso con qualche colpo ogni 5-10 s; senza scatti. */
  function gustLevel(t){
    const v=(Math.sin(t*.9)+.6*Math.sin(t*2.3+1.7)+.45*Math.sin(t*.37+4))/2.05;
    return Math.pow(clamp(.5+.5*v,0,1),3);
  }
  // Cieli dell'anteprima (menu della scheda): stessa forma della risposta del backend.
  const PREVIEW=Object.freeze({
    clear:{kind:'clear',label:'sereno',cloud_cover:4,is_day:true},
    cloudy:{kind:'overcast',label:'coperto',cloud_cover:96,is_day:true,wind_kmh:12},
    rain:{kind:'rain',label:'pioggia',intensity:.65,cloud_cover:100,wet:true,recent_precipitation_mm:4,wind_kmh:14,gust_kmh:30,wind_dir_deg:220,is_day:true},
    storm:{kind:'storm',label:'temporale',intensity:1,cloud_cover:100,wet:true,recent_precipitation_mm:9,wind_kmh:34,gust_kmh:68,wind_dir_deg:240,is_day:true},
    fog:{kind:'fog',label:'nebbia',cloud_cover:80,is_day:true},
    snow:{kind:'snow',label:'neve',intensity:.6,cloud_cover:95,is_day:true,wind_kmh:8}});

  // ---- luci ----------------------------------------------------------------------------------------------------------------------------
  // Frecce: 85 lampi al minuto (il codice della strada chiede 60-120), LED: salita 25 ms, spegnimento 70 ms.
  const BLINK_MS=700,BLINK_ON_MS=380,BLINK_RISE_MS=25,BLINK_FALL_MS=70;
  function blinkLevel(ms) {
    const t=((ms%BLINK_MS)+BLINK_MS)%BLINK_MS;
    if(t<BLINK_RISE_MS)return t/BLINK_RISE_MS;
    if(t<BLINK_ON_MS)return 1;
    if(t<BLINK_ON_MS+BLINK_FALL_MS)return 1-(t-BLINK_ON_MS)/BLINK_FALL_MS;
    return 0;
  }
  /** Luci reali (LiveModel.carState().lights) unite all'anteprima: l'anteprima accende, non spegne mai una luce reale. */
  function mergeLights(real,preview) {
    const r=real||{},p=preview||{},hazard=!!p.hazard;
    return {low:r.low==='on'||p.low||p.high?'on':'off',high:r.high==='on'||p.high?'on':'off',stop:r.stop==='on'||p.stop?'on':'off',
      reverse:r.reverse==='on'?'on':'off',left:!!r.left||!!p.left||hazard,right:!!r.right||!!p.right||hazard};
  }

  // ---- nuvole: rumore frattale periodico in orizzontale (la striscia si ripete senza giunture), illuminato dall'alto ----------------------
  // Restituisce alpha e luce per pixel (Float32Array); cloudsUrl lo dipinge in un canvas una volta sola, poi lo sposta il CSS.
  function cloudField({width=512,height=200,cover=.6,seed=3}={}) {
    const W=Math.max(8,width|0),H=Math.max(8,height|0),c=clamp(cover,0,1),base=3,cell=W/base;
    const hash=(x,y,o)=>{let n=(x*374761393+y*668265263+o*2147483647+seed*1274126177)|0;n=Math.imul(n^(n>>>13),1274126177);return ((n^(n>>>16))>>>0)/4294967296;};
    const noise=(x,y,o,cells)=>{const xi=Math.floor(x),yi=Math.floor(y),fx=x-xi,fy=y-yi,u=fx*fx*(3-2*fx),v=fy*fy*(3-2*fy),wrap=i=>((i%cells)+cells)%cells;
      const a=hash(wrap(xi),yi,o),b=hash(wrap(xi+1),yi,o),c2=hash(wrap(xi),yi+1,o),d=hash(wrap(xi+1),yi+1,o);return a+(b-a)*u+(c2-a)*v+(a-b-c2+d)*u*v;};
    const dens=new Float32Array(W*H);
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      let sum=0,amp=.5,norm=0;
      for(let o=0;o<6;o++){const cells=base<<o,k=cells/W;sum+=amp*noise(x*k,y*k*1.8,o,cells);norm+=amp;amp*=.5;}
      dens[y*W+x]=sum/norm+.1*(1-y/H)-.05;          // più dense in alto, si sfrangiano verso il basso
    }
    const th=.66-.3*c,alpha=new Float32Array(W*H),light=new Float32Array(W*H),up=Math.max(2,Math.round(H/48));
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const i=y*W+x,d=dens[i],t=clamp((d-th)/.16,0,1);alpha[i]=t*t*(3-2*t);
      const above=dens[Math.max(0,y-up)*W+x];light[i]=clamp(.6+(d-above)*6-.28*(y/H)*alpha[i],.15,1.1);   // lato verso la luce più chiaro, base in ombra
    }
    return {width:W,height:H,alpha,light};
  }
  function cloudsUrl({cover=.6,dark=0,day=true,seed=3,width=512,height=200}={}) {
    const f=cloudField({width,height,cover,seed}),cv=document.createElement('canvas');cv.width=f.width;cv.height=f.height;
    const x=cv.getContext('2d'),img=x.createImageData(f.width,f.height),k=clamp(dark,0,1);
    const lit=(day?[211,221,228]:[86,101,114]).map((v,i)=>v+([88,98,108][i]-v)*k*.75),shade=day?[93,106,117]:[29,38,46];
    for(let i=0;i<f.alpha.length;i++){const l=f.light[i];for(let ch=0;ch<3;ch++)img.data[i*4+ch]=Math.round(clamp(shade[ch]+(lit[ch]-shade[ch])*l,0,255));img.data[i*4+3]=Math.round(f.alpha[i]*235);}
    x.putImageData(img,0,0);return cv.toDataURL('image/png');
  }

  // ---- gocce sul vetro (CSS px della scena): piccole e ferme, le grandi scivolano, lasciano una scia e inglobano quelle che toccano -------
  const DROP_SLIDE_R=5.2;
  function createDrops(max=60,rnd=Math.random) {
    const list=[];let acc=0;
    return {list,step(dt,rain,w,h,slide=true){
      acc+=rain*9*dt*Math.sqrt(Math.max(1,w*h)/(400*300));
      while(acc>=1){acc--;if(list.length<max)list.push({x:rnd()*w,y:rnd()*h*.92,r:1+rnd()*rnd()*5.2*(.6+rain*.5),vy:0,age:0,trail:0});}
      for(const d of list){
        d.age+=dt;
        if(slide&&d.r>=DROP_SLIDE_R){
          d.vy=Math.min(d.vy+(110+d.r*16)*dt,240);d.y+=d.vy*dt;d.x+=Math.sin(d.age*6+d.r)*.25;d.trail+=d.vy*dt;
          if(d.trail>13){d.trail=0;d.r*=.985;if(list.length<max)list.push({x:d.x,y:d.y-d.r*1.2,r:.7+rnd()*1.1,vy:0,age:0,trail:0});}
        }else if(rain<.01)d.r-=dt*.35;   // senza pioggia evaporano piano
      }
      // Una goccia che scivola ingloba quelle che incontra.
      for(const d of list)if(d.vy>0)for(const o of list)if(o!==d&&o.r>0&&d.r>0&&Math.hypot(o.x-d.x,o.y-d.y)<(o.r+d.r)*.8){d.r=Math.min(11,Math.sqrt(d.r*d.r+o.r*o.r));o.r=0;}
      for(let i=list.length-1;i>=0;i--){const d=list[i];if(d.r<.6||d.y-d.r>h)list.splice(i,1);}
      return list;
    }};
  }

  // ---- scena 3D ------------------------------------------------------------------------------------------------------------------------
  // Luci della 208 come segnate dall'utente sul modello (GUI-066, 2026-11-18): [luce, centro, direzione, apertura orizzontale e verticale in gradi,
  // spessore m, punti della linea (uno solo = luce puntiforme)]. Metri nel sistema dell'auto: x + sinistra (guidatore), y altezza, z + avanti.
  const LAMPS=[
    ['low',[0.613,0.744,1.781],[-0.083,-0.242,0.967],[60,20],0.01,[[0.609,0.791,1.771],[0.617,0.697,1.79]]],
    ['low',[-0.665,0.753,1.74],[0,-0.174,0.985],[60,20],0.01,[[-0.665,0.807,1.723],[-0.664,0.699,1.756]]],
    ['low',[0.665,0.753,1.74],[0,-0.174,0.985],[60,20],0.01,[[0.665,0.807,1.723],[0.664,0.699,1.756]]],
    ['low',[0.701,0.598,1.761],[0,-0.242,0.97],[60,20],0.01,[[0.739,0.815,1.633],[0.719,0.685,1.71],[0.707,0.61,1.757],[0.598,0.376,1.836]]],
    ['low',[-0.701,0.598,1.761],[0,-0.242,0.97],[60,20],0.01,[[-0.739,0.815,1.633],[-0.719,0.685,1.71],[-0.707,0.61,1.757],[-0.598,0.376,1.836]]],
    ['high',[-0.569,0.727,1.814],[0,-0.04,0.999],[65,16],0.06,[[-0.569,0.727,1.814]]],
    ['high',[0.569,0.727,1.814],[0,-0.04,0.999],[65,16],0.06,[[0.569,0.727,1.814]]],
    ['left',[0.761,0.78,1.569],[0.407,-0.136,0.904],[120,60],0.03,[[0.761,0.826,1.514],[0.76,0.733,1.624]]],
    ['left',[0.911,1.014,0.555],[0.894,-0.447,0],[120,60],0.03,[[0.819,1.005,0.628],[0.875,1.01,0.592],[0.909,1.014,0.558],[0.931,1.016,0.52],[0.944,1.021,0.444]]],
    ['left',[0.63,0.898,-1.791],[0.407,-0.136,-0.904],[120,60],0.03,[[0.712,0.899,-1.729],[0.648,0.898,-1.781],[0.602,0.898,-1.806],[0.539,0.899,-1.841]]],
    ['right',[-0.761,0.78,1.569],[-0.407,-0.136,0.904],[120,60],0.03,[[-0.761,0.826,1.514],[-0.76,0.733,1.624]]],
    ['right',[-0.911,1.014,0.555],[-0.894,-0.447,0],[120,60],0.03,[[-0.819,1.005,0.628],[-0.875,1.01,0.592],[-0.909,1.014,0.558],[-0.931,1.016,0.52],[-0.944,1.021,0.444]]],
    ['right',[-0.63,0.898,-1.791],[-0.407,-0.136,-0.904],[120,60],0.03,[[-0.712,0.899,-1.729],[-0.648,0.898,-1.781],[-0.602,0.898,-1.806],[-0.539,0.899,-1.841]]],
    ['tail',[0.633,0.946,-1.78],[0,-0.119,-0.993],[110,50],0.03,[[0.711,0.945,-1.709],[0.654,0.945,-1.769],[0.579,0.947,-1.809],[0.54,0.947,-1.831]]],
    ['tail',[-0.633,0.946,-1.78],[0,-0.119,-0.993],[110,50],0.03,[[-0.711,0.945,-1.709],[-0.654,0.945,-1.769],[-0.579,0.947,-1.809],[-0.54,0.947,-1.831]]],
    ['stop',[0.636,0.968,-1.766],[0,-0.119,-0.993],[110,50],0.03,[[0.712,0.965,-1.69],[0.654,0.969,-1.752],[0.609,0.967,-1.788],[0.544,0.969,-1.82]]],
    ['stop',[-0.636,0.968,-1.766],[0,-0.119,-0.993],[110,50],0.03,[[-0.712,0.965,-1.69],[-0.654,0.969,-1.752],[-0.609,0.967,-1.788],[-0.544,0.969,-1.82]]],
    ['stop3',[0.001,1.305,-1.503],[0,-0.119,-0.993],[80,30],0.03,[[0.151,1.303,-1.503],[-0.149,1.307,-1.503]]],
    ['reverse',[0.617,0.874,-1.8],[0,-0.119,-0.993],[100,50],0.03,[[0.699,0.876,-1.742],[0.631,0.874,-1.792],[0.528,0.873,-1.847]]],
    ['reverse',[-0.617,0.874,-1.8],[0,-0.119,-0.993],[100,50],0.03,[[-0.699,0.876,-1.742],[-0.631,0.874,-1.792],[-0.528,0.873,-1.847]]]];
  const LAMP_COLOR={low:[1,.95,.88],high:[1,.97,.94],left:[1,.42,.04],right:[1,.42,.04],tail:[1,.05,.03],stop:[1,.05,.03],stop3:[1,.05,.03],reverse:[1,1,1]};
  // Cosa illumina ogni luce: l'asfalto (e la pioggia) tutte tranne il terzo stop. Ogni linea disegnata si accende sul gruppo ottico (anche zanne
  // degli anabbaglianti e retromarcia: nel playground la casella era rimasta sul valore predefinito); l'abbagliante è un punto, con il suo alone.
  const ON_ROAD=new Set(['low','high','left','right','tail','stop','reverse']),ON_BODY=new Set(['low','left','right','tail','stop','stop3','reverse']);
  // Intensità tarate sulle luci di prima (due anabbaglianti, tre frecce per lato...): con più sorgenti la stessa luce si divide tra loro.
  const GAIN={low:2.6,high:3.6,stop:1.7,tail:.27,left:1.5,right:1.5,reverse:1},TUNED={low:2,high:2,left:3,right:3,tail:2,stop:2,reverse:2};
  const tanHalf=deg=>Math.tan(deg*Math.PI/360),lampCount=key=>LAMPS.filter(l=>l[0]===key).length;
  // Sorgenti per pavimento e pioggia: [luce, posizione, direzione, tipo (0 anabbagliante con taglio, 1 abbagliante, 2 faro largo), apertura, apertura, colore, peso].
  // Tipo 0 e 1: tangenti delle mezze aperture; tipo 2: soglia del coseno a cui la luce è a metà (2 cos(a/2) - 1).
  const LIGHTS=LAMPS.filter(l=>ON_ROAD.has(l[0])).map(([key,pos,dir,ap])=>{const kind=key==='low'?0:key==='high'?1:2;
    return [key,pos,dir,kind,kind<2?tanHalf(ap[0]):2*Math.cos(Math.max(...ap)*Math.PI/360)-1,kind<2?tanHalf(ap[1]):0,LAMP_COLOR[key],TUNED[key]/lampCount(key)];});
  const NL=LIGHTS.length;
  // Fasci volumetrici: uno per lato per anabbaglianti e abbaglianti, dalla media delle loro sorgenti. [luce, posizione, direzione, tangenti, lunghezza m, intensità].
  const BEAMS=['low','high'].flatMap(key=>[1,-1].map(side=>{
    const own=LAMPS.filter(l=>l[0]===key&&Math.sign(l[1][0])===side),avg=i=>[0,1,2].map(k=>own.reduce((a,l)=>a+l[i][k],0)/own.length),d=avg(2),n=Math.hypot(...d)||1;
    return [key,avg(1),d.map(v=>v/n),tanHalf(own[0][3][0]),tanHalf(own[0][3][1]),key==='low'?11:18,key==='low'?1:1.25];}));
  // Strisce che si accendono sul gruppo ottico: [luce, punti, spessore m].
  const STRIPS=LAMPS.filter(l=>ON_BODY.has(l[0])&&l[5].length>1).map(([key,,,,w,path])=>[key,path,w]);

  // Profilo di una luce in un punto (GLSL condiviso da pavimento e pioggia): anabbagliante con taglio orizzontale e salita di 15° sul lato
  // destro (marciapiede), abbagliante senza taglio, gli altri fari larghi con il loro cono.
  const GLSL_LIGHTS=`#define NL ${NL}
uniform vec3 uLP[NL];uniform vec3 uLD[NL];uniform vec3 uLC[NL];uniform vec4 uLK[NL];
float lampProfile(int i,vec3 d,float dist){
  vec3 f=uLD[i];vec4 k=uLK[i];float p=0.;
  if(k.x<1.5){
    float along=max(dot(d,f),1e-4);
    vec3 right=normalize(cross(f,vec3(0.,1.,0.)));
    float lat=dot(d,right),ver=dot(d,cross(right,f)),hh=lat/(along*k.z),vv=ver/(along*k.w);   // verticale rispetto all'asse del faro: conta l'inclinazione
    p=(exp(-hh*hh*2.)*exp(-vv*vv*1.4)+.035*exp(-hh*hh*.6))*step(1e-3,dot(d,f));
    if(k.x<.5){float cut=max(0.,lat)*.27;p*=1.-smoothstep(cut-.02*along,cut+.02*along,ver);}
  }else p=smoothstep(k.y,1.,dot(d/dist,f));
  return p;
}`;
  const GLSL_NOISE=`float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec2 h22(vec2 p){float n=h21(p);return vec2(n,h21(p+n+.37));}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}`;

  function create(THREE,ctx) {
    const {scene,car,renderer}=ctx,hi=ctx.quality!=='media';
    const reduced=()=>!!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const group=new THREE.Group();group.name='atmos';scene.add(group);
    const weather={target:sceneWeather(null),now:sceneWeather(null)};
    const levels={low:0,high:0,stop:0,tail:0,reverse:0,left:0,right:0};
    const drops=createDrops(hi?70:40);
    let time=0,flash=0,flashT=0,nextFlash=5,flashShape=[],lastFlash=-1,stillKey=null;
    // marcia dell'auto (scena del cockpit): direzione in gradi da nord (null = non nota) e velocità sfumata; ambient = la nebbia deriva anche a
    // scena ferma (la disegna la scena del cockpit), quindi il disegno continua; le nuvole avanzano solo nei fotogrammi che ci sono comunque
    const motion={heading:null,kmh:0,shown:0};let ambient=false;
    const air={e:0,n:0,ms:0,gust:0,left:0,fwd:0,x:0,z:0,fog:0,clouds:0,dark:0,rain:0,snow:0};
    /** Vento di adesso con le raffiche: nel mondo (e, n), rispetto all'auto (left, fwd) e negli assi della scena (x, z), m/s; con nebbia, nuvole,
     *  buio, pioggia e neve sfumati (per la nebbia e le nuvole della scena del cockpit). */
    function windNow(){
      const n=weather.now,g=gustLevel(time),ms=n.windMs+(n.gustMs-n.windMs)*g,base=Math.hypot(n.wx,n.wy),k=base>1e-3?ms/base:0;
      air.e=n.wx*k;air.n=n.wy*k;air.ms=base>1e-3?ms:0;air.gust=g;air.fog=n.fog;air.clouds=n.clouds;air.dark=n.dark;air.rain=n.rain;air.snow=n.snow;
      // avanti = (sin h, cos h), sinistra = (−cos h, sin h) in (est, nord); nella scena l'auto è girata di yaw (avanti = (sin yaw, cos yaw))
      const h=(Number.isFinite(motion.heading)?motion.heading:0)*Math.PI/180,yaw=car?.rotation?.y||0;
      air.fwd=air.e*Math.sin(h)+air.n*Math.cos(h);air.left=-air.e*Math.cos(h)+air.n*Math.sin(h);
      air.x=air.left*Math.cos(yaw)+air.fwd*Math.sin(yaw);air.z=-air.left*Math.sin(yaw)+air.fwd*Math.cos(yaw);
      return air;
    }

    // luci, in coordinate del mondo, rinnovate a ogni fotogramma (la carrozzeria beccheggia)
    const lightU={uLP:{value:LIGHTS.map(()=>new THREE.Vector3())},uLD:{value:LIGHTS.map(()=>new THREE.Vector3())},uLC:{value:LIGHTS.map(()=>new THREE.Vector3())},uLK:{value:LIGHTS.map(()=>new THREE.Vector4())}};
    const levelOf=key=>key==='stop3'?levels.stop:levels[key]||0;
    const syncLights=()=>{
      car.updateWorldMatrix(true,false);const m=car.matrixWorld;
      LIGHTS.forEach(([key,p,d,kind,sx,sy,c,w],i)=>{
        lightU.uLP.value[i].set(...p).applyMatrix4(m);lightU.uLD.value[i].set(...d).normalize().transformDirection(m);
        lightU.uLC.value[i].set(...c).multiplyScalar(levelOf(key)*GAIN[key]*w);
        if(kind<2)lightU.uLK.value[i].set(kind,0,sx,sy);else lightU.uLK.value[i].set(2,sx,0,0);
      });
    };

    // ---- fasci volumetrici ----
    const beamGeo=new THREE.ConeGeometry(1,1,48,1,false);beamGeo.translate(0,-.5,0);beamGeo.rotateX(-Math.PI/2);   // apice nell'origine, asse +z, base di raggio 1 a z=1
    const beams=BEAMS.map(([key,pos,dir,ax,ay,len,gain])=>{
      const mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.BackSide,blending:THREE.CustomBlending,
        blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,blendSrcAlpha:THREE.ZeroFactor,blendDstAlpha:THREE.OneFactor,
        defines:{STEPS:hi?16:9},
        uniforms:{uCamL:{value:new THREE.Vector3()},uRowY:{value:new THREE.Vector4()},uSize:{value:new THREE.Vector3(ax*len,ay*len,len)},uLow:{value:key==='low'?1:0},
          uI:{value:0},uDensity:{value:.04},uTime:{value:0},uColor:{value:new THREE.Color(...LAMP_COLOR[key])}},
        vertexShader:'varying vec3 vL;varying vec3 vW;void main(){vL=position;vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}',
        fragmentShader:`uniform vec3 uCamL;uniform vec4 uRowY;uniform vec3 uSize;uniform float uLow,uI,uDensity,uTime;uniform vec3 uColor;varying vec3 vL;varying vec3 vW;
float hash(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
float vnoise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
void main(){
  vec3 o=uCamL,v=vL-uCamL;                       // raggio dalla camera alla faccia posteriore del cono: t in [0,1]
  float t0=0.,t1=1.;
  if(abs(v.z)>1e-6){float za=-o.z/v.z,zb=(1.-o.z)/v.z;t0=max(t0,min(za,zb));t1=min(t1,max(za,zb));}else if(o.z<0.||o.z>1.)discard;
  float a=v.x*v.x+v.y*v.y-v.z*v.z,b=2.*(o.x*v.x+o.y*v.y-o.z*v.z),c=o.x*o.x+o.y*o.y-o.z*o.z,disc=b*b-4.*a*c;   // dentro il cono: a t^2 + b t + c <= 0
  if(abs(a)<1e-6){if(abs(b)<1e-6){if(c>0.)discard;}else{float r=-c/b;if(b>0.)t1=min(t1,r);else t0=max(t0,r);}}
  else if(disc<0.){if(a>0.)discard;}
  else{float s=sqrt(disc),r1=(-b-s)/(2.*a),r2=(-b+s)/(2.*a),lo=min(r1,r2),hi=max(r1,r2);
    if(a>0.){t0=max(t0,lo);t1=min(t1,hi);}else if(t1>lo&&t0<hi){if(lo-t0>=t1-hi)t1=lo;else t0=hi;}}
  if(t1<=t0)discard;
  vec3 vm=normalize(v*uSize);float worldLen=length(vW-cameraPosition),acc=0.,jit=hash(vec3(gl_FragCoord.xy,fract(uTime)));
  for(int i=0;i<STEPS;i++){
    float t=t0+(t1-t0)*(float(i)+jit)/float(STEPS);vec3 p=o+v*t;
    if(dot(uRowY,vec4(p,1.))<0.)continue;        // sotto il pavimento la luce non passa
    vec3 m=p*uSize;float z=max(p.z,1e-3);vec2 q=p.xy/z;float r2=dot(q,q);
    float prof=pow(max(0.,1.-r2),1.5);
    if(uLow>.5){float cut=max(0.,-m.x)*.27;prof*=1.-smoothstep(-.015*m.z,.015*m.z,m.y-cut);}
    float fall=smoothstep(0.,.05,z)*(1.-smoothstep(.55,1.,z))/(1.+m.z*m.z*.05);
    float n=.45+.9*vnoise(m*1.7+vec3(uTime*.08,uTime*.05,-uTime*.12));
    float cs=dot(normalize(m),-vm),g=.55,ph=(1.-g*g)/pow(1.+g*g-2.*g*cs,1.5);
    acc+=prof*fall*n*ph;
  }
  acc*=(t1-t0)*worldLen/float(STEPS)*uDensity*uI;
  vec3 col=1.-exp(-uColor*acc);
  gl_FragColor=vec4(col,1.);
}`});
      const mesh=new THREE.Mesh(beamGeo,mat);mesh.position.set(...pos);mesh.rotation.set(-Math.asin(Math.max(-1,Math.min(1,dir[1]))),Math.atan2(dir[0],dir[2]),0,'YXZ');mesh.scale.set(ax*len,ay*len,len);
      mesh.renderOrder=8;mesh.visible=false;mesh.frustumCulled=false;mesh.userData={key,gain};
      const camL=new THREE.Vector3();
      mesh.onBeforeRender=(r,s,camera)=>{camera.getWorldPosition(camL);mesh.worldToLocal(mat.uniforms.uCamL.value.copy(camL));
        const e=mesh.matrixWorld.elements;mat.uniforms.uRowY.value.set(e[1],e[5],e[9],e[13]);};
      car.add(mesh);return mesh;
    });

    // ---- pavimento: luce dei fari, bagnato, pozzanghere che riflettono, cerchi della pioggia, neve ----
    const R=ctx.floorRadius||9;
    const reflection={rt:null,cam:new THREE.PerspectiveCamera(),texM:new THREE.Matrix4(),on:false};
    const floorMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.CustomBlending,
      blendSrc:THREE.OneFactor,blendDst:THREE.OneMinusSrcAlphaFactor,blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneMinusSrcAlphaFactor,
      defines:{RIPPLE:hi?1:0},
      uniforms:{...lightU,uTime:{value:0},uWet:{value:0},uPud:{value:0},uSnow:{value:0},uRain:{value:0},uReflOn:{value:0},uRefl:{value:null},uTexel:{value:new THREE.Vector2(.002,.002)},uTexM:{value:reflection.texM},uSky:{value:new THREE.Color(0x0e3442)},uR:{value:R},uShift:{value:new THREE.Vector4(0,0,1,0)}},
      vertexShader:'uniform mat4 uTexM;varying vec3 vW;varying vec4 vR;void main(){vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;vR=uTexM*w;gl_Position=projectionMatrix*viewMatrix*w;}',
      fragmentShader:`${GLSL_LIGHTS}
${GLSL_NOISE}
uniform float uTime,uWet,uPud,uSnow,uRain,uReflOn,uR;uniform vec2 uTexel;uniform vec3 uSky;uniform sampler2D uRefl;uniform vec4 uShift;varying vec3 vW;varying vec4 vR;
// Puddles, snow and ripples belong to the ground: sampled where the car is on it (uShift: x, z, cos and sin of the camera frame's heading,
// see floorShift). The noise repeats every 420 m like the car's pose, so the wrap of the pose does not show.
// cell indices reach about 9000 at the finest snow octave: scaled down before the hash, or float32 rounds its products into a regular pattern
float hw(vec2 i,float per){return h21(mod(i,per)*.0173);}
float vnw(vec2 p,float per){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hw(i,per),hw(i+vec2(1,0),per),f.x),mix(hw(i+vec2(0,1),per),hw(i+vec2(1,1),per),f.x),f.y);}
float fbm(vec2 p,float per){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vnw(p,per);p=p*2.+17.;per*=2.;a*=.5;}return s;}
vec2 ripples(vec2 p,float t){
  vec2 n=vec2(0.),c0=floor(p/.42);
  for(int i=-RIPPLE;i<=RIPPLE;i++)for(int j=-RIPPLE;j<=RIPPLE;j++){
    vec2 c=c0+vec2(i,j),h=h22(mod(c,1000.)*.0173),ctr=(c+.2+.6*h)*.42;float ph=fract(t*(.7+.6*h.x)+h.y),rad=ph*.24;
    vec2 d=p-ctr;float dl=length(d)+1e-4,w=(dl-rad)/.02;n+=d/dl*exp(-w*w)*sin(w*2.6)*(1.-ph)*(1.-ph);
  }
  return n;
}
void main(){
  float r=length(vW.xz),edge=1.-smoothstep(uR*.5,uR*.98,r);if(edge<=0.)discard;
  vec3 V=normalize(cameraPosition-vW);
  vec2 q=uShift.xy+vec2(vW.x*uShift.z+vW.z*uShift.w,-vW.x*uShift.w+vW.z*uShift.z);
  float pud=uPud>.01?smoothstep(.0,.05,fbm(q*.3+3.7,126.)-(.64-.2*uPud)):0.;
  vec2 rg=uRain>.01?ripples(q,uTime)*uRain:vec2(0.),rip=vec2(rg.x*uShift.z-rg.y*uShift.w,rg.x*uShift.w+rg.y*uShift.z);
  vec3 N=normalize(vec3(-rip.x*(.55*pud+.12),1.,-rip.y*(.55*pud+.12)));
  float rough=mix(.7,mix(.28,.05,pud),uWet),a2=pow(rough,4.);
  vec3 diff=vec3(0.),spec=vec3(0.);
  for(int i=0;i<NL;i++){
    vec3 col=uLC[i];if(col.r+col.g+col.b<1e-3)continue;
    vec3 d=vW-uLP[i];float dist=length(d),prof=lampProfile(i,d,dist);if(prof<=0.)continue;
    vec3 L=-d/dist;float inc=max(0.,L.y),att=1./(1.+dist*dist);
    diff+=col*prof*inc*(uLK[i].x<1.5?10./(1.+dist*dist*.15):1.6/(1.+dist*dist*1.6));   // i fari arrivano lontano, frecce e stop restano vicino all'auto
    vec3 H=normalize(L+V);float nh=max(dot(N,H),0.),dd=nh*nh*(a2-1.)+1.;
    spec+=col*prof*att*a2/(3.14159*dd*dd)*.06;
  }
  vec3 albedo=mix(vec3(.3,.34,.36),vec3(.85,.9,.95),uSnow*.7)*(1.-.45*uWet);
  vec3 lit=1.-exp(-(diff*albedo+spec*(.12+.88*uWet)*(1.-uSnow*.8))*1.4);
  float mirror=(pud*.95+uWet*.16*(1.-pud))*uReflOn;
  vec4 refl=vec4(0.);
  if(mirror>.001){
    vec2 uv=vR.xy/vR.w+rip*.035,px=uTexel*(1.5+2.5*(1.-pud));   // sfocato dalle increspature, più fuori dalle pozzanghere
    refl=(texture2D(uRefl,uv)*2.+texture2D(uRefl,uv+px)+texture2D(uRefl,uv-px)+texture2D(uRefl,uv+vec2(px.x,-px.y))+texture2D(uRefl,uv-vec2(px.x,-px.y)))/6.;
    refl.rgb=pow(refl.rgb/(1.+refl.rgb)*1.6,vec3(1./2.2));
  }
  float cv=max(dot(V,N),0.),F=mix(.22,1.,pow(1.-cv,4.));
  vec3 mir=(refl.rgb+uSky*(1.-refl.a))*F*mirror;
  float snowy=uSnow*(.22+.4*smoothstep(.45,.75,fbm(q*2.6+9.1,1092.)))*(1.-.6*pud);   // spolverata fine, più fitta a chiazze piccole
  float aw=uWet*.3+pud*.36,as=snowy*.55,a=(aw+as)*edge;
  vec3 base=(vec3(.012,.018,.022)*aw+vec3(.78,.82,.86)*as)*edge;
  gl_FragColor=vec4(base+(mir+lit)*edge,min(1.,a+refl.a*F*mirror*.5*edge));
}`});
    const floorGeo=new THREE.CircleGeometry(R,96);floorGeo.rotateX(-Math.PI/2);
    const floor=new THREE.Mesh(floorGeo,floorMat);floor.position.y=.006;floor.renderOrder=1;group.add(floor);

    // ---- pioggia e neve: quadrati istanziati, la posizione la calcola la GPU; illuminati dai fari ----
    const MAX_DROPS=hi?9000:3600;
    const rainGeo=new THREE.InstancedBufferGeometry();
    rainGeo.setAttribute('position',new THREE.Float32BufferAttribute([-1,0,0, 1,0,0, 1,1,0, -1,1,0],3));rainGeo.setIndex([0,1,2,0,2,3]);
    {const seeds=new Float32Array(MAX_DROPS*4);let s=17;const rnd=()=>{s=(s*16807)%2147483647;return s/2147483647;};for(let i=0;i<seeds.length;i++)seeds[i]=rnd();
      rainGeo.setAttribute('aSeed',new THREE.InstancedBufferAttribute(seeds,4));}
    rainGeo.instanceCount=0;
    const rainMat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,blendSrcAlpha:THREE.ZeroFactor,blendDstAlpha:THREE.OneFactor,
      uniforms:{...lightU,uTime:{value:0},uFall:{value:8},uStreak:{value:.045},uWidth:{value:.007},uPx:{value:.001},uMode:{value:0},uCenter:{value:new THREE.Vector3()},uBox:{value:new THREE.Vector3(22,10,22)},uWind:{value:new THREE.Vector2()},uSway:{value:.35},uAmb:{value:new THREE.Color(.05,.06,.07)},uOpacity:{value:1}},
      vertexShader:`${GLSL_LIGHTS}
attribute vec4 aSeed;uniform float uTime,uFall,uStreak,uWidth,uPx,uMode,uSway;uniform vec3 uCenter,uBox,uAmb;uniform vec2 uWind;varying vec2 vQ;varying vec3 vC;varying float vA;
void main(){
  float fall=uFall*(.75+.5*aSeed.w),y=uBox.y-mod(aSeed.z*uBox.y+uTime*fall,uBox.y);
  vec3 P=vec3((aSeed.x-.5)*uBox.x,y,(aSeed.y-.5)*uBox.z);
  P.xz+=uWind*(uBox.y-y)/fall;
  if(uMode>.5){P.x+=sin(uTime*1.3+aSeed.z*40.)*uSway;P.z+=cos(uTime*1.1+aSeed.x*30.)*uSway*.85;}
  P.xz=mod(P.xz+uBox.xz*.5,uBox.xz)-uBox.xz*.5;P+=vec3(uCenter.x,0.,uCenter.z);
  vec3 vel=vec3(uWind.x,-fall,uWind.y),tail=P-vel*uStreak*(1.-uMode);
  vec3 pv=(viewMatrix*vec4(P,1.)).xyz,tv=(viewMatrix*vec4(tail,1.)).xyz;
  vec2 dir=pv.xy-tv.xy;float len=length(dir);dir=len>1e-5?dir/len:vec2(0.,1.);vec2 side=vec2(-dir.y,dir.x);
  float wReal=uWidth*(.7+.6*aSeed.w)*(1.+uMode*3.),w=max(wReal,-pv.z*uPx);
  vec3 q=uMode>.5?pv+vec3(position.x*w,(position.y*2.-1.)*w,0.):mix(tv,pv,position.y)+vec3(side*position.x*w,0.);
  gl_Position=projectionMatrix*vec4(q,1.);
  vec3 lit=vec3(0.);
  for(int i=0;i<NL;i++){vec3 col=uLC[i];if(col.r+col.g+col.b<1e-3)continue;vec3 d=P-uLP[i];float dist=length(d);lit+=col*lampProfile(i,d,dist)/(1.+dist*dist*.35);}
  vQ=position.xy;vC=uAmb+lit*(.9+uMode*.6);
  vA=smoothstep(.5,2.,-pv.z)*(1.-smoothstep(uBox.x*.42,uBox.x*.5,length(P.xz-uCenter.xz)))*wReal/w;
}`,
      fragmentShader:'uniform float uMode,uOpacity;varying vec2 vQ;varying vec3 vC;varying float vA;void main(){float a;if(uMode<.5){a=1.-abs(vQ.x);a*=a*smoothstep(0.,.3,vQ.y);}else{vec2 c=vec2(vQ.x,vQ.y*2.-1.);a=max(0.,1.-dot(c,c));a*=a;}gl_FragColor=vec4(vC*a*vA*uOpacity,1.);}'});
    const rain=new THREE.Mesh(rainGeo,rainMat);rain.frustumCulled=false;rain.renderOrder=9;rain.visible=false;group.add(rain);

    // ---- aloni delle luci nell'aria umida ----
    const haloTex=(()=>{const c=document.createElement('canvas');c.width=c.height=128;const x=c.getContext('2d'),g=x.createRadialGradient(64,64,0,64,64,64);
      g.addColorStop(0,'rgba(255,255,255,1)');g.addColorStop(.2,'rgba(255,255,255,.5)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,128,128);
      const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;})();
    const halos=LIGHTS.map(([key,p,,,,,c,w])=>{const s=new THREE.Sprite(new THREE.SpriteMaterial({map:haloTex,color:new THREE.Color(...c),transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,opacity:0}));
      s.position.set(...p);s.scale.setScalar(key==='low'||key==='high'?1.1:.75);s.renderOrder=7;s.visible=false;s.userData={key,w};car.add(s);return s;});
    // ---- strisce LED sul gruppo ottico (dove l'utente le ha disegnate): nucleo acceso e alone, additivi, spenti = invisibili ----
    const strips=STRIPS.map(([key,path,w])=>{
      const curve=new THREE.CatmullRomCurve3(path.map(q=>new THREE.Vector3(...q)),false,'centripetal'),n=Math.max(8,path.length*10),c=new THREE.Color(...LAMP_COLOR[key]);
      const mat=(color,o={})=>new THREE.MeshBasicMaterial({color,transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,...o});
      const core=new THREE.Mesh(new THREE.TubeGeometry(curve,n,Math.max(.003,w*.25),8),mat(c.clone().lerp(new THREE.Color(1,1,1),.3).multiplyScalar(1.6)));
      const glow=new THREE.Mesh(new THREE.TubeGeometry(curve,n,w*.9,10),mat(c,{side:THREE.DoubleSide}));
      for(const m of [core,glow]){m.renderOrder=7;m.visible=false;car.add(m);}
      return {key,core,glow,dim:key==='tail'?.45:1};
    });

    // ---- lampi ----
    const sky=new THREE.HemisphereLight(0xdfe8ff,0x1c2a36,0);scene.add(sky);

    // ---- gocce sul vetro: copia del fotogramma e quadrati che la rifrangono (capovolta, come una lente) ----
    const DROP_MAX=hi?70:40,dropScene=new THREE.Scene(),dropCam=new THREE.OrthographicCamera(0,1,1,0,-1,1);
    const dropGeo=new THREE.InstancedBufferGeometry();
    dropGeo.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0],3));dropGeo.setIndex([0,1,2,0,2,3]);
    const dropData=new Float32Array(DROP_MAX*4),dropAttr=new THREE.InstancedBufferAttribute(dropData,4);dropAttr.setUsage(THREE.DynamicDrawUsage);dropGeo.setAttribute('aDrop',dropAttr);dropGeo.instanceCount=0;
    const dropMat=new THREE.ShaderMaterial({transparent:true,depthTest:false,depthWrite:false,blending:THREE.CustomBlending,
      blendSrc:THREE.OneFactor,blendDst:THREE.OneMinusSrcAlphaFactor,blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneMinusSrcAlphaFactor,
      uniforms:{uFrame:{value:null},uRes:{value:new THREE.Vector2(1,1)},uDpr:{value:1}},
      vertexShader:'attribute vec4 aDrop;varying vec2 vQ;varying vec4 vD;void main(){vQ=position.xy;vD=aDrop;vec2 p=aDrop.xy+position.xy*vec2(aDrop.z,aDrop.z*aDrop.w);gl_Position=projectionMatrix*viewMatrix*vec4(p,0.,1.);}',
      fragmentShader:`uniform sampler2D uFrame;uniform vec2 uRes;uniform float uDpr;varying vec2 vQ;varying vec4 vD;
void main(){
  vec2 q=vQ;float d=length(q);if(d>1.)discard;
  vec3 n=vec3(q,sqrt(max(0.,1.-d*d)));
  vec2 c=vec2(vD.x,vD.y)*uDpr;                                   // centro in pixel del disegno (y dal basso)
  vec2 uv=(c-q*vD.z*uDpr*2.4)/uRes;                              // la goccia è una lente: immagine capovolta e rimpicciolita
  vec4 f=texture2D(uFrame,clamp(uv,vec2(.001),vec2(.999)));
  // Sopra la scena la goccia mostra la scena capovolta; sopra lo sfondo HTML (trasparente nel canvas) resta trasparente: solo bordo e riflesso.
  float a=smoothstep(1.,.88,d),rim=smoothstep(.5,1.,d);
  vec3 col=f.rgb*mix(1.,.5,rim)*a+vec3(.95)*pow(max(0.,dot(n,normalize(vec3(-.45,.55,.7)))),40.)*.85*a;
  gl_FragColor=vec4(col,max(f.a*a,rim*a*.42));
}`});
    const dropMesh=new THREE.Mesh(dropGeo,dropMat);dropMesh.frustumCulled=false;dropScene.add(dropMesh);
    let frameTex=null;const size=new THREE.Vector2();

    // ---- passata speculare per le pozzanghere ----
    const normal=new THREE.Vector3(0,1,0),camPos=new THREE.Vector3(),look=new THREE.Vector3(),target=new THREE.Vector3(),rot=new THREE.Matrix4();
    const renderReflection=camera=>{
      renderer.getDrawingBufferSize(size);const scale=.5,w=Math.max(2,Math.round(size.x*scale)),h=Math.max(2,Math.round(size.y*scale));
      if(!reflection.rt||reflection.rt.width!==w||reflection.rt.height!==h){reflection.rt?.dispose();reflection.rt=new THREE.WebGLRenderTarget(w,h,{depthBuffer:true});floorMat.uniforms.uRefl.value=reflection.rt.texture;floorMat.uniforms.uTexel.value.set(1/w,1/h);}
      const vc=reflection.cam;camera.getWorldPosition(camPos);rot.extractRotation(camera.matrixWorld);
      look.set(0,0,-1).applyMatrix4(rot).add(camPos);
      vc.position.copy(camPos).reflect(normal);   // piano y=0: la camera sotto il pavimento
      target.copy(look).reflect(normal);vc.up.set(0,1,0).applyMatrix4(rot).reflect(normal);vc.lookAt(target);
      vc.far=camera.far;vc.near=camera.near;vc.updateMatrixWorld();vc.projectionMatrix.copy(camera.projectionMatrix);vc.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
      reflection.texM.set(.5,0,0,.5, 0,.5,0,.5, 0,0,.5,.5, 0,0,0,1).multiply(vc.projectionMatrix).multiply(vc.matrixWorldInverse);
      const hidden=[floor,rain,...(ctx.hide?.()||[])].filter(o=>o&&o.visible);hidden.forEach(o=>{o.visible=false;});
      const before=renderer.getRenderTarget(),clear=renderer.getClearAlpha();
      renderer.setRenderTarget(reflection.rt);renderer.setClearAlpha(0);renderer.clear();renderer.render(scene,vc);
      renderer.setRenderTarget(before);renderer.setClearAlpha(clear);hidden.forEach(o=>{o.visible=true;});
    };

    // Gli shader si compilano subito e in parallelo (KHR_parallel_shader_compile): accendere una luce o la pioggia non blocca la pagina.
    if(ctx.camera&&renderer.compileAsync){const off=[...beams,...halos,rain].filter(o=>!o.visible);off.forEach(o=>{o.visible=true;});rainGeo.instanceCount=1;
      renderer.compileAsync(scene,ctx.camera).catch(()=>{}).finally(()=>{});off.forEach(o=>{o.visible=false;});rainGeo.instanceCount=0;}
    const lerp=(a,b,k)=>a+(b-a)*k;
    const api={
      setWeather(w,instant=false){weather.target=sceneWeather(w);if(instant)weather.now={...weather.target};else weather.now={...weather.now,kind:weather.target.kind,label:weather.target.label,day:weather.target.day,temperature:weather.target.temperature};},
      setLights(next){Object.assign(levels,next);},
      /** Marcia dell'auto per il vento (cockpit): {heading: gradi da nord o null, kmh}. */
      setMotion({heading=null,kmh=0}={}){motion.heading=Number.isFinite(heading)?heading:null;motion.kmh=Number.isFinite(kmh)?Math.max(0,kmh):0;},
      setAmbient(on){ambient=!!on;},
      /** Vento di adesso (oggetto riusato: non tenerlo). */
      wind:()=>windNow(),
      weather:()=>({...weather.now}),
      // tono della scena col brutto tempo (car208.js lo applica sopra quello dell'ora del giorno)
      exposure:()=>1-.26*weather.now.dark+flash*.9,envScale:()=>1-.35*weather.now.dark,
      // passo del disegno: con pioggia, neve, gocce o lampi quello della qualità; con la sola nebbia che deriva bastano ~15 fotogrammi al secondo
      get interval(){const n=weather.now;return n.rain>.01||n.snow>.01||drops.list.length||flash>.002?(hi?16:33):66;},
      step(dt,now){
        const k=reduced()?1:1-Math.exp(-dt/1.6),t=weather.target,n=weather.now;let moving=false;
        n.windDir=t.windDir;
        for(const key of ['clouds','dark','rain','snow','fog','lightning','wet','puddles','wind','windMs','gustMs','wx','wy']){const d=t[key]-n[key];if(Math.abs(d)>.002){n[key]=lerp(n[key],t[key],k);moving=true;}else n[key]=t[key];}
        if(reduced()){
          // «Riduci movimento»: pioggia ferma, gocce sul vetro ferme (si vedono, non scivolano), niente lampi.
          flash=0;const key=Math.round(n.rain*20);
          if(key!==stillKey){stillKey=key;drops.list.length=0;const w=ctx.host?.clientWidth||400,h=ctx.host?.clientHeight||300;for(let i=0;i<40;i++)drops.step(.15,n.rain,w,h,false);}
          return moving;
        }
        time+=dt;motion.shown+=(motion.kmh-motion.shown)*(1-Math.exp(-dt/.5));
        // lampi: due o tre colpi ravvicinati ogni 5-14 s
        if(n.lightning>.5){nextFlash-=dt;if(nextFlash<=0){nextFlash=5+Math.random()*9;flashT=0;flashShape=[0,.09+Math.random()*.05,.22+Math.random()*.1].slice(0,2+(Math.random()<.5));}}
        flashT+=dt;flash=flashShape.reduce((s,at,i)=>s+(flashT>=at?Math.exp(-(flashT-at)*(i?11:16))*(i?.7:1):0),0);if(flashT>1.2)flashShape=[];
        if(Math.abs(flash-lastFlash)>.01){lastFlash=flash;ctx.onFlash?.(flash);}
        if(n.rain>.01||drops.list.length){const w=ctx.host?.clientWidth||400,h=ctx.host?.clientHeight||300;drops.step(dt,n.rain,w,h);}
        return moving||n.rain>.01||n.snow>.01||drops.list.length>0||flash>.002||(ambient&&n.fog>.03);
      },
      beforeRender(camera){
        syncLights();const n=weather.now,density=.035+n.fog*.32+n.rain*.12+n.snow*.18;
        for(const b of beams){const lv=levels[b.userData.key]||0;b.visible=lv>.01;b.material.uniforms.uI.value=lv*b.userData.gain;b.material.uniforms.uDensity.value=density;b.material.uniforms.uTime.value=time;}
        for(const s of halos){const lv=levelOf(s.userData.key)*Math.min(1,s.userData.w);s.visible=lv>.01;s.material.opacity=lv*clamp(.06+density*1.4,0,.75);}
        for(const t of strips){const lv=levelOf(t.key)*t.dim;t.core.visible=t.glow.visible=lv>.01;t.core.material.opacity=lv;t.glow.material.opacity=lv*.3;}
        const fu=floorMat.uniforms;fu.uTime.value=time;fu.uWet.value=n.wet;fu.uPud.value=n.puddles;fu.uSnow.value=n.snow;fu.uRain.value=n.rain;
        fu.uSky.value.setRGB(.055+.1*n.clouds*(1-n.dark),.13+.06*n.clouds*(1-n.dark),.16+.04*n.clouds).multiplyScalar(1+flash*3);
        sky.intensity=flash*3.2;
        // pioggia o neve intorno all'auto e tra l'auto e la camera
        const amount=Math.max(n.rain,n.snow),snow=n.snow>n.rain;rain.visible=amount>.01;
        if(rain.visible){
          const u=rainMat.uniforms;renderer.getDrawingBufferSize(size);
          rainGeo.instanceCount=Math.round(MAX_DROPS*clamp(amount,0,1));u.uTime.value=time;u.uMode.value=snow?1:0;u.uFall.value=snow?1.1:8.5;
          // vento con le raffiche (un po' meno del vero, la neve fino a 7 m/s, la pioggia fino a 11) e l'aria che l'auto in corsa si vede venire incontro
          const a=windNow(),cap=snow?7:11,kw=snow?.9:.8,yaw=car?.rotation?.y||0,run=Math.min(motion.shown/3.6*(snow?.3:.35),snow?9:12);
          let vx=a.x*kw,vz=a.z*kw;const m=Math.hypot(vx,vz);if(m>cap){vx*=cap/m;vz*=cap/m;}
          u.uWind.value.set(vx-Math.sin(yaw)*run,vz-Math.cos(yaw)*run);u.uSway.value=.35*(1+a.gust*1.4+Math.min(1,a.ms/8));
          u.uCenter.value.set(camera.position.x*.45,0,camera.position.z*.45);u.uPx.value=2*Math.tan((camera.fov||40)*Math.PI/360)/size.y*1.5;
          u.uAmb.value.setRGB(.11,.125,.14).multiplyScalar((n.day?1.5:1)*(1+flash*5));
        }
        reflection.on=n.wet>.01||n.puddles>.01;fu.uReflOn.value=reflection.on?1:0;
        if(reflection.on)renderReflection(camera);
      },
      afterRender(){
        const list=drops.list;dropGeo.instanceCount=0;if(!list.length)return;
        renderer.getDrawingBufferSize(size);
        if(!frameTex||frameTex.image.width!==size.x||frameTex.image.height!==size.y){frameTex?.dispose();frameTex=new THREE.FramebufferTexture(size.x,size.y);dropMat.uniforms.uFrame.value=frameTex;}
        try{renderer.copyFramebufferToTexture(frameTex);}catch{return;}
        const w=ctx.host?.clientWidth||size.x,h=ctx.host?.clientHeight||size.y;
        Object.assign(dropCam,{left:0,right:w,top:h,bottom:0});dropCam.updateProjectionMatrix();
        dropMat.uniforms.uRes.value.copy(size);dropMat.uniforms.uDpr.value=size.x/w;
        let i=0;for(const d of list){if(i>=DROP_MAX)break;dropData.set([d.x,h-d.y,d.r,d.vy>0?1.35:1],i*4);i++;}
        dropAttr.needsUpdate=true;dropGeo.instanceCount=i;
        const auto=renderer.autoClear;renderer.autoClear=false;renderer.render(dropScene,dropCam);renderer.autoClear=auto;
      },
      // The car's pose on the garage floor (car208.js floorStep): x, z in metres (wrapped every 420 m), psi = heading of the camera frame (rad).
      floorShift(x,z,psi){floorMat.uniforms.uShift.value.set(x,z,Math.cos(psi),Math.sin(psi));},
      state:()=>({weather:{...weather.now},target:{...weather.target},levels:{...levels},drops:drops.list.length,rain:rain.visible?rainGeo.instanceCount:0,beams:beams.filter(b=>b.visible).length,reflection:reflection.on,flash}),
      dispose(){
        scene.remove(group,sky);for(const b of beams){car.remove(b);b.material.dispose();}for(const s of halos){car.remove(s);s.material.dispose();}for(const t of strips)for(const m of [t.core,t.glow]){car.remove(m);m.geometry.dispose();m.material.dispose();}
        beamGeo.dispose();floorGeo.dispose();floorMat.dispose();rainGeo.dispose();rainMat.dispose();dropGeo.dispose();dropMat.dispose();haloTex.dispose();reflection.rt?.dispose();frameTex?.dispose();
      },
    };
    return api;
  }

  root.WaveCarAtmos={KINDS,LOOK,PREVIEW,sceneWeather,windVector,windRel,compass,gustLevel,blinkLevel,BLINK_MS,BLINK_ON_MS,mergeLights,cloudField,cloudsUrl,createDrops,DROP_SLIDE_R,LAMPS,LIGHTS,BEAMS,STRIPS,GAIN,TUNED,create};
  if(typeof module!=='undefined')module.exports=root.WaveCarAtmos;
})(globalThis);
