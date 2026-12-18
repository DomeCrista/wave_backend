/* WAVE Next — corsie del Replay (GUI-069, ADR-0138): le linee viste dalla telecamera diventano linee ferme sulla strada. Funzioni pure, provate in Node.
   Il sito classico sposta e dissolve quattro linee davanti all'auto a ogni campione (uno al secondo). Qui si usa il viaggio intero, anche il «dopo»:
     1. ogni osservazione (distanza della linea dal centro dell'auto, tipo, validità LKA) si appoggia al punto della strada in cui è stata fatta;
     2. le osservazioni della stessa linea si legano fra loro anche quando l'auto la scavalca (la sinistra diventa la destra): ogni linea ha una identità;
     3. fra due osservazioni la linea è una curva lungo la strada, quindi continua e tratteggiata cambiano nel punto vero e vengono incontro all'auto;
     4. se si vede una linea sola, l'altra si stima con la larghezza misurata lì intorno, ed è marcata come stima. Senza misura non si inventa nulla.
   Provenienza di ogni tratto: `measured` (vista), `held` (fra due viste distanti più di 1,5 s), `est` (stima). Assi: x + = sinistra, s = metri lungo la strada. */
(function(root){
  'use strict';
  const KIND_NAMES={1:'Continua',2:'Tratteggiata',3:'Doppia continua',5:'Bordo strada',6:'Barriera'};
  // JOIN_MS: oltre, due osservazioni non sono la stessa linea; HELD_MS: oltre, il tratto è «tenuto»; GATE_M: quanto può scostarsi una linea dal previsto;
  // WIDTH: larghezze credibili di una corsia (m); WIDTH_REACH_M: fin dove vale una larghezza misurata; MAX_D: oltre, la lettura non è una linea («nessun dato» vale 8,16 m).
  const JOIN_MS=2600,HELD_MS=1500,GATE_M=1.15,MAX_D=5.4,MAX_OUTER_D=7.8,MIN_D=-1.6,WIDTH=[2.3,5],WIDTH_REACH_M=160,SEAM_M=4,VX_MAX=1.6;
  const CAR_HALF_M=.8525;   // dal centro al fianco dello pneumatico (carreggiata 1,50 m, 205 mm)
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const FRAMES={1067:{side:'left',d:'DISTANCE_TO_LEFT_LINE',type:'LEFT_LINE_TYPE',lka:'LEFT_LINE_VALIDITY_LKA',k:'LEFT_LINE_ESTIMATED_CURVATURE'},
    1099:{side:'right',d:'DISTANCE_TO_RIGHT_LINE',type:'RIGHT_LINE_TYPE',lka:'RIGHT_LINE_VALIDITY_LKA',k:'RIGHT_LINE_ESTIMATED_CURVATURE'}};
  // 0x40B: le linee oltre la corsia. Sulla 208 osservata il frame vale sempre «nessun dato»: si usano solo se arrivano valori veri.
  const OUTER=[{side:'left',d:'SECONDARY_LEFT_LINE_DISTANCE',type:'SECONDARY_LEFT_LINE_TYPE',lka:'SECONDARY_LEFT_LINE_LKA_STATUS'},{side:'right',d:'SECONDARY_RIGHT_LINE_DISTANCE',type:'SECONDARY_RIGHT_LINE_TYPE',lka:'SECONDARY_RIGHT_LINE_LKA_STATUS'}];

  /** Osservazioni della telecamera dai campioni di /replay?vehicle=1: [{t, side, outer, x, type, lka, k}], una per linea e per istante, in ordine di tempo. */
  function observations(rows){
    const at=new Map();
    for(const r of rows||[])for(const v of r.vehicle||[]){
      if(v.can_id!==1067&&v.can_id!==1099&&v.can_id!==1035||!fin(v.t_ms))continue;
      const key=`${v.can_id}:${v.t_ms}`;let o=at.get(key);if(!o)at.set(key,o={id:v.can_id,t:v.t_ms,v:{}});
      o.v[v.signal_name]=v.quality===1&&fin(v.value)?v.value:null;
    }
    const out=[],add=(t,f,v,outer)=>{
      const d=v[f.d];if(!fin(d))return;
      const own=f.side==='left'?d:-d;
      if(own>(outer?MAX_OUTER_D:MAX_D)||own<(outer?2:MIN_D))return;
      out.push({t,side:f.side,outer,x:d,type:KIND_NAMES[v[f.type]]?v[f.type]:0,lka:v[f.lka]===1,k:f.k&&fin(v[f.k])&&Math.abs(v[f.k])<.05?v[f.k]:null});
    };
    for(const o of at.values())if(FRAMES[o.id])add(o.t,FRAMES[o.id],o.v,false);else for(const f of OUTER)add(o.t,f,o.v,true);
    return out.sort((a,b)=>a.t-b.t||(a.side<b.side?-1:1));
  }

  // ---- la strada: posizione e direzione lungo il percorso, in metri -------------------------------------------------------------------------------
  const EARTH=6378137,DEG=Math.PI/180;
  /** Da WaveDrivePath (percorso del viaggio dal GPS e dalle ruote): at(ms) → {i, s, speed}; pose(i, s) → {e, n, h} (h rad da nord, orario). */
  function fromTrack(track){
    if(!track)return null;const o=track.origin,kx=DEG*EARTH*Math.cos(o.lat*DEG),ky=DEG*EARTH;
    return {gps:true,at(ms){const p=track.at(ms);return p?{i:p.stretch,s:p.s,speed:p.speed}:null;},
      pose(i,s){const p=track.along(i,s);return {e:(p.lon-o.lon)*kx,n:(p.lat-o.lat)*ky,h:p.heading*DEG};},
      span:i=>({min:track.stretches[i].sMin,max:track.stretches[i].sMax})};
  }
  const below=(arr,x)=>{let a=0,b=arr.length;while(a<b){const m=(a+b)>>1;if(arr[m]<=x)a=m+1;else b=m;}return a-1;};
  /** Senza GPS: metri dalla velocità delle ruote e curve dalle linee viste (curvatura + = sinistra); dove non si vede nulla la strada è dritta. */
  function fromSpeed(speed,bends=[]){
    if(!speed||speed.t.length<2)return null;
    const t=speed.t,V=speed.v,s=[0];
    for(let i=1;i<t.length;i++){const dt=t[i]-t[i-1],a=V[i-1],b=V[i];s.push(s[i-1]+(dt<=JOIN_MS&&a!==null&&b!==null?(a+b)/2*dt/3600:0));}
    const total=s[s.length-1];
    const sAt=ms=>{
      const i=below(t,ms);if(i<0)return null;if(i>=t.length-1)return ms-t[i]<=JOIN_MS?s[i]:null;
      const n=t[i+1]-t[i];return n>JOIN_MS?(ms-t[i]<=JOIN_MS?s[i]:null):s[i]+(s[i+1]-s[i])*(ms-t[i])/n;
    };
    const kn=bends.map(b=>({s:sAt(b.t),k:b.k})).filter(b=>b.s!==null).sort((a,b)=>a.s-b.s),ks=kn.map(b=>b.s);
    const kAt=x=>{const i=below(ks,x),a=kn[i],b=kn[i+1];if(a&&b&&b.s-a.s<=60)return a.k+(b.k-a.k)*(x-a.s)/Math.max(.01,b.s-a.s);if(a&&x-a.s<=20)return a.k;if(b&&b.s-x<=20)return b.k;return 0;};
    const n=Math.max(2,Math.ceil(total)+1),E=new Float64Array(n),N=new Float64Array(n),H=new Float64Array(n);
    for(let i=1;i<n;i++){H[i]=H[i-1]-kAt(i-.5);const m=(H[i]+H[i-1])/2;E[i]=E[i-1]+Math.sin(m);N[i]=N[i-1]+Math.cos(m);}
    return {gps:false,at(ms){const x=sAt(ms);if(x===null)return null;const a=sAt(ms-300),b=sAt(ms+300);return {i:0,s:x,speed:a!==null&&b!==null?(b-a)/.6:0};},
      pose(_i,x){const q=Math.max(0,Math.min(n-1.001,x)),k=Math.floor(q),f=q-k;return {e:E[k]+(E[k+1]-E[k])*f,n:N[k]+(N[k+1]-N[k])*f,h:H[k]+(H[k+1]-H[k])*f};},
      span:()=>({min:0,max:total})};
  }
  /** Curvature viste (per la strada senza GPS): media delle linee dello stesso istante. */
  function bends(obs){
    const m=new Map();for(const o of obs)if(o.k!==null&&!o.outer){const k=Math.round(o.t/100);if(!m.has(k))m.set(k,{t:o.t,v:[]});m.get(k).v.push(o.k);}
    return [...m.values()].map(b=>({t:b.t,k:b.v.reduce((x,y)=>x+y,0)/b.v.length}));
  }

  // ---- linee con identità -------------------------------------------------------------------------------------------------------------------------
  const median=l=>{const a=[...l].sort((x,y)=>x-y),m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;};
  /** Lega le osservazioni in linee. La linea che l'auto scavalca resta la stessa (la sinistra diventa la destra). */
  function trackLines(obs,path){
    const done=[];let live=[];
    for(let a=0;a<obs.length;){
      let b=a;const t=obs[a].t;while(b<obs.length&&obs[b].t-t<120)b++;
      const here=[];
      // la stessa lettura può arrivare due volte a pochi ms (messaggi vicini): ne basta una per lato
      for(let k=a;k<b;k++){const o=obs[k];if(obs.slice(a,k).some(q=>q.side===o.side&&q.outer===o.outer))continue;const p=path.at(o.t);if(p)here.push({t:o.t,i:p.i,s:p.s,x:o.x,type:o.type,lka:o.lka,speed:p.speed});}
      a=b;if(!here.length)continue;
      live=live.filter(l=>{const q=l.pts[l.pts.length-1],ok=t-q.t<=JOIN_MS&&q.i===here[0].i;if(!ok)done.push(l);return ok;});
      const pairs=[];
      for(const l of live){
        const q=l.pts[l.pts.length-1],p=l.pts[l.pts.length-2],dt=(t-q.t)/1000;
        const vx=p&&q.t>p.t?Math.max(-VX_MAX,Math.min(VX_MAX,(q.x-p.x)/((q.t-p.t)/1000))):0,want=q.x+vx*Math.min(1.5,dt);
        for(const o of here){const e=Math.min(Math.abs(o.x-want),Math.abs(o.x-q.x));if(e<=GATE_M)pairs.push({l,o,e});}
      }
      pairs.sort((p,q)=>p.e-q.e);const usedL=new Set(),usedO=new Set();
      for(const {l,o} of pairs){if(usedL.has(l)||usedO.has(o))continue;usedL.add(l);usedO.add(o);l.pts.push(o);}
      for(const o of here)if(!usedO.has(o))live.push({pts:[o]});
    }
    return [...done,...live].filter(l=>l.pts.length>1).sort((x,y)=>x.pts[0].t-y.pts[0].t).map((l,id)=>smooth(l.pts,id));
  }
  // Mediana di tre (toglie una lettura isolata) e media leggera 1-2-1; i punti fatti da fermo contano una volta sola.
  function smooth(p,id){
    const med=p.map((q,k)=>k&&k<p.length-1?median([p[k-1].x,q.x,p[k+1].x]):q.x),x=med.map((v,k)=>k&&k<p.length-1?(med[k-1]+2*v+med[k+1])/4:v),pts=[];
    p.forEach((q,k)=>{
      const l=pts[pts.length-1];
      if(l&&q.s-l.s<.4){l.n++;l.x+=(x[k]-l.x)/l.n;l.t1=q.t;l.type=q.type||l.type;l.lka=q.lka;}
      else pts.push({n:1,t:q.t,t1:q.t,s:q.s,x:x[k],type:q.type,lka:q.lka,speed:q.speed});
    });
    return {id,pts,i:p[0].i,s0:pts[0].s,s1:pts[pts.length-1].s};
  }
  /** Cambi di corsia: una linea passa da un lato all'altro del centro dell'auto, in movimento. */
  function laneChanges(lines,{minSpeed=20/3.6,maxMs=12000}={}){
    const out=[];
    for(const l of lines){
      let far=-1;   // ultimo punto chiaramente da un lato
      l.pts.forEach((p,n)=>{
        if(Math.abs(p.x)<.35)return;
        const q=l.pts[far];
        if(q&&Math.sign(p.x)!==Math.sign(q.x)&&p.t-q.t1<=maxMs){
          let t=(q.t1+p.t)/2,speed=p.speed||0;
          for(let k=far+1;k<=n;k++){const a=l.pts[k-1],b=l.pts[k];if(Math.sign(b.x)!==Math.sign(a.x)){t=a.t1+(b.t-a.t1)*Math.abs(a.x)/(Math.abs(a.x)+Math.abs(b.x)||1);speed=b.speed||speed;break;}}
          if(speed>=minSpeed)out.push({t,from:q.t1,to:p.t,dir:q.x>0?'left':'right',speed,type:p.type||q.type});
        }
        far=n;
      });
    }
    out.sort((a,b)=>a.t-b.t);
    return out.filter((c,k)=>!k||c.t-out[k-1].t>1500||c.dir!==out[k-1].dir);
  }

  /** La linea al metro s: {x, type, lka, src, a} oppure null. Curva liscia fra le osservazioni (Hermite con pendenze limitate: non oltrepassa mai i punti). */
  function at(line,s){
    const p=line.pts;if(s<line.s0-SEAM_M||s>line.s1+SEAM_M)return null;
    if(p.length<2)return {x:p[0].x,type:p[0].type,lka:p[0].lka,src:'measured',a:Math.max(0,1-Math.abs(s-p[0].s)/SEAM_M)};
    const end=s<line.s0?line.s0-s:s>line.s1?s-line.s1:0;
    let lo=0,hi=p.length;while(lo<hi){const m=(lo+hi)>>1;if(p[m].s<=s)lo=m+1;else hi=m;}
    const k=Math.max(0,Math.min(p.length-2,lo-1)),A=p[k],C=p[k+1],h=Math.max(.01,C.s-A.s),f=Math.max(0,Math.min(1,(s-A.s)/h));
    const rate=j=>p[j]&&p[j+1]?(p[j+1].x-p[j].x)/Math.max(.01,p[j+1].s-p[j].s):null;
    const slope=j=>{const u=rate(j-1),v=rate(j);if(u===null||v===null)return u??v??0;return u*v<=0?0:2*u*v/(u+v);};
    const f2=f*f,f3=f2*f,x=(2*f3-3*f2+1)*A.x+(f3-2*f2+f)*h*slope(k)+(-2*f3+3*f2)*C.x+(f3-f2)*h*slope(k+1),near=f<.5?A:C;
    return {x,type:near.type||A.type||C.type,lka:A.lka&&C.lka,src:C.t-A.t1>HELD_MS?'held':'measured',a:end?Math.max(0,1-end/SEAM_M):1};
  }
  /** Modello delle corsie di un viaggio. `path` da fromTrack/fromSpeed, `obs` da observations (anche parziali: si ricostruisce quando ne arrivano altre). */
  function build(obs,path){
    const lines=path?trackLines(obs,path):[],changes=laneChanges(lines),by=new Map(),wIndex=new Map();
    for(const l of lines){if(!by.has(l.i))by.set(l.i,[]);by.get(l.i).push(l);}
    // larghezza della corsia dove si vedono tutte e due le linee
    for(const [i,ls] of by){
      const w=[];
      for(const l of ls)for(const p of l.pts){
        let L=Infinity,R=-Infinity;
        for(const q of ls){if(p.s<q.s0||p.s>q.s1)continue;const v=at(q,p.s);if(!v||v.src!=='measured')continue;if(v.x>0)L=Math.min(L,v.x);else R=Math.max(R,v.x);}
        if(L-R>=WIDTH[0]&&L-R<=WIDTH[1])w.push({s:p.s,w:L-R});
      }
      wIndex.set(i,w.sort((a,b)=>a.s-b.s));
    }
    /** Larghezza tipica intorno al metro s (mediana delle 9 misure più vicine entro WIDTH_REACH_M); null se non c'è. */
    function width(i,s){
      const a=wIndex.get(i);if(!a?.length)return null;
      let lo=0,hi=a.length;while(lo<hi){const m=(lo+hi)>>1;if(a[m].s<=s)lo=m+1;else hi=m;}
      const near=[];let l=lo-1,r=lo;
      while(near.length<9){const dl=l>=0?s-a[l].s:Infinity,dr=r<a.length?a[r].s-s:Infinity;if(Math.min(dl,dr)>WIDTH_REACH_M)break;near.push(dl<=dr?a[l--].w:a[r++].w);}
      return near.length>=2?median(near):null;
    }
    /** La corsia dell'auto al metro s: le linee mancanti si stimano solo da quella vista e dalla larghezza misurata. */
    function lane(i,s,near=by.get(i)||[]){
      let L=null,R=null;
      for(const l of near){const q=at(l,s);if(!q||q.a<=0||!q.type)continue;if(q.x>0){if(!L||q.x<L.x)L={...q,id:l.id};}else if(!R||q.x>R.x)R={...q,id:l.id};}
      if(L&&R&&L.x-R.x>WIDTH[1]+.6){if(L.x>-R.x)L=null;else R=null;}
      const both=!!(L&&R),typ=both?L.x-R.x:width(i,s);
      if(L&&!R&&typ&&L.x-typ<.3)R={x:L.x-typ,type:0,lka:false,src:'est',a:L.a};
      else if(R&&!L&&typ&&R.x+typ>-.3)L={x:R.x+typ,type:0,lka:false,src:'est',a:R.a};
      return {left:L,right:R,width:typ,both};
    }
    /** Linee da disegnare sui metri `grid` (crescenti) della striscia i: [{id, est, x[], a[], type[], lka[], held[]}] (a = 0 dove non c'è). */
    function draw(i,grid){
      const n=grid.length,out=[],blank=(id,est)=>({id,est,x:new Float32Array(n),a:new Float32Array(n),type:new Uint8Array(n),lka:new Uint8Array(n),held:new Uint8Array(n)});
      const near=(by.get(i)||[]).filter(l=>l.s1>=grid[0]-SEAM_M&&l.s0<=grid[n-1]+SEAM_M);
      for(const l of near){
        const o=blank(l.id,false);let any=false;
        for(let k=0;k<n;k++){const q=at(l,grid[k]);if(!q||!q.type)continue;any=true;o.x[k]=q.x;o.a[k]=q.a;o.type[k]=q.type;o.lka[k]=q.lka?1:0;o.held[k]=q.src==='held'?1:0;}
        if(any)out.push(o);
      }
      const eL=blank('estL',true),eR=blank('estR',true);let nl=0,nr=0;
      for(let k=0;k<n;k++){const q=lane(i,grid[k],near);if(q.left?.src==='est'){eL.x[k]=q.left.x;eL.a[k]=q.left.a;nl++;}if(q.right?.src==='est'){eR.x[k]=q.right.x;eR.a[k]=q.right.a;nr++;}}
      if(nl>1)out.push(eL);if(nr>1)out.push(eR);
      return out;
    }
    const side=o=>o?{x:o.x,gap:Math.max(0,Math.abs(o.x)-CAR_HALF_M),over:Math.abs(o.x)<CAR_HALF_M,type:o.type,name:KIND_NAMES[o.type]||null,lka:o.lka,src:o.src}:null;
    /** La corsia al tempo ms, per le schede: distanze dal fianco degli pneumatici, larghezza, posizione (0 = centro, + = verso sinistra). */
    function now(ms){
      const p=path?.at(ms);if(!p)return null;const q=lane(p.i,p.s);
      return {left:side(q.left),right:side(q.right),width:q.both?q.width:null,offset:q.both?-(q.left.x+q.right.x)/2:null,i:p.i,s:p.s};
    }
    return {lines,changes,lane,draw,now,width,count:obs.length};
  }
  const api={KIND_NAMES,CAR_HALF_M,observations,fromTrack,fromSpeed,bends,trackLines,laneChanges,at,build};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveNext=Object.assign(root.WaveNext||{},{rl:api});
})(globalThis);
