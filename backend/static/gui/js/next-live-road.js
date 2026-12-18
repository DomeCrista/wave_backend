/* WAVE Next — strada della Live per la scena del Replay (GUI-082): la scena (replay-scene.js) vuole un percorso {at, span, pose} e le linee {draw};
   nella Live non c'è un percorso registrato, quindi la strada è un arco davanti all'auto che curva come la strada vera:
     curvatura   dalle linee della telecamera quando ci sono (media di sinistra e destra), altrimenti dallo sterzo sopra 5 km/h (bicicletta:
                 tan(angolo volante / rapporto) / passo); mai più stretta di un raggio di 12 m; scorre nel tempo, non salta.
     avanzamento la strada scorre con la velocità (s, metri percorsi): l'asfalto della scena si muove con s.
     linee       distanza e angolo visti dalla telecamera, rispetto alla strada (la curvatura è già nel percorso, non si somma di nuovo).
   Assi della scena: x + = sinistra, s = metri lungo la strada; pose in (est, nord, direzione da nord in radianti, + = destra).
   Funzioni pure, provate in test/frontend/next-live-road.test.cjs. */
(function(root){
  'use strict';
  const STEER_RATIO=15.6,WHEELBASE_M=2.54,MIN_RADIUS_M=12,STEER_MIN_KMH=5,SMOOTH_S=.6,AHEAD_M=60;
  const fin=Number.isFinite;

  /** Curvatura (1/m, + = verso sinistra) dalla diretta: {lanes: {left, right} della Live, steerDeg (+ sinistra), speedKmh}. */
  function curvature({lanes=null,steerDeg=null,speedKmh=null}={}){
    const seen=[lanes?.left,lanes?.right].filter(l=>l&&fin(l.distance)&&fin(l.curvature)).map(l=>l.curvature);
    let k=seen.length?seen.reduce((a,b)=>a+b,0)/seen.length:null;
    if(k===null)k=fin(steerDeg)&&fin(speedKmh)&&speedKmh>=STEER_MIN_KMH?Math.tan(steerDeg/STEER_RATIO*Math.PI/180)/WHEELBASE_M:0;
    const lim=1/MIN_RADIUS_M;return Math.max(-lim,Math.min(lim,k));
  }
  /** Punto a dz metri dall'auto (che sta in s, verso nord) su un arco di curvatura k. */
  function arc(dz,k,s=0){
    if(Math.abs(k)<1e-7)return {e:0,n:s+dz,h:0};
    return {e:(Math.cos(k*dz)-1)/k,n:s+Math.sin(k*dz)/k,h:-k*dz};
  }
  /** Distanza dal centro auto di una linea vista dalla telecamera, dz metri più avanti (rispetto alla strada); dietro resta dov'è. */
  function lineAt(l,dz){return l.distance+(dz>0?Math.tan((fin(l.heading)?l.heading:0)*Math.PI/180)*dz:0);}

  function create(){
    let s=0,kmh=0,k=0,want=0,lanes={left:null,right:null};
    const path={gps:false,at:()=>({i:0,s,speed:kmh/3.6}),span:()=>({min:-1e9,max:1e9}),pose:(_i,q)=>arc(q-s,k,s)};
    const model={
      draw(_i,grid){
        const n=grid.length,out=[];
        for(const [id,l] of Object.entries(lanes)){
          if(!l||!fin(l.distance))continue;
          const o={id,est:false,x:new Float32Array(n),a:new Float32Array(n),type:new Uint8Array(n),lka:new Uint8Array(n),held:new Uint8Array(n)};
          for(let j=0;j<n;j++){const dz=grid[j]-s;o.x[j]=lineAt(l,dz);o.a[j]=dz>AHEAD_M?0:1;o.type[j]=l.type||1;o.lka[j]=l.valid?1:0;}
          out.push(o);
        }
        return out;
      }};
    return {path,lanes:model,
      /** Dati della diretta: velocità, linee della telecamera, sterzo. */
      set({speedKmh=null,lanes:L=null,steerDeg=null}={}){kmh=fin(speedKmh)&&speedKmh>0?speedKmh:0;lanes=L||{left:null,right:null};want=curvature({lanes:L,steerDeg,speedKmh});},
      /** Un passo di dt secondi: la strada scorre e la curvatura va verso quella voluta. */
      advance(dt){if(!(dt>0))return;s+=kmh/3.6*dt;k+=(want-k)*(1-Math.exp(-dt/SMOOTH_S));},
      moving:()=>kmh>0||Math.abs(want-k)>1e-5,
      state:()=>({s,k,want,kmh})};
  }
  const api={curvature,arc,lineAt,create,STEER_RATIO,WHEELBASE_M,MIN_RADIUS_M,STEER_MIN_KMH};
  root.WaveNext=Object.assign(root.WaveNext||{},{liveRoad:api});
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(globalThis);
