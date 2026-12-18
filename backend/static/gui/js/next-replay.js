/* WAVE Next — Replay del viaggio (GUI-069, ADR-0138): scheda «Replay» del viaggio selezionato, sul sito e nell'app. Una sessione (dati e cursore) e le schede della sua griglia.
   Dati: solo le API esistenti. /replay intero (percorso, velocità, giri, acceleratore, marcia), /maneuvers (Driving v3), e /replay?vehicle=1 a blocchi di un minuto: prima quelli intorno
   al cursore, poi gli altri in sottofondo, uno alla volta e solo a replay aperto (servono alle corsie). Nessun valore oltre un buco di registrazione.
   Le schede ricevono dalla sessione: `load` (stato del caricamento), `data` (momenti e corsie aggiornati), `frame` (ogni fotogramma o spostamento), `tick` (testi, 8 volte al secondo), `play`. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts,toast,segmented}=W,B=W.b,rm=W.rm,rl=W.rl,m=W.m,M=root.WaveAppModel;
  const TM=()=>root.WaveTripReplayModel,LM=()=>root.LiveModel;
  const RATES=[1,2,4,8,16],MAX_ROWS=12000,PAGE=1000,TO_MS=86400000,CHUNK=60000,KEEP_CHUNKS=6,MAX_CHUNKS=240,TICK_MS=125,STEP_MS=10000;
  const SEV_VAR={1:'var(--ok)',2:'var(--warn)',3:'var(--bad)'},SEV_PILL={1:'ok',2:'warn',3:'bad'};
  const wide=ctx=>ctx.mode==='desktop';
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const num=(v,d=0)=>v==null||!Number.isFinite(v)?'—':fmt.num(v,d);
  const setText=(el,t)=>{if(el._t!==t){el._t=t;el.textContent=t;}};
  const tok=(n,d)=>W.tokenColor(n,d);
  // colori CSS in numeri, per disegnare su canvas con i token dello stile attivo
  let probe=null;
  function rgb(css){
    probe=probe||Object.assign(document.createElement('canvas'),{width:1,height:1}).getContext('2d',{willReadFrequently:true});
    probe.clearRect(0,0,1,1);probe.fillStyle='#888';probe.fillStyle=css;probe.fillRect(0,0,1,1);const d=probe.getImageData(0,0,1,1).data;return [d[0],d[1],d[2],d[3]/255];
  }
  const mix=(a,b,f)=>a.map((v,i)=>v+(b[i]-v)*f),css=c=>`rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${(c[3]??1).toFixed(3)})`;
  /** Scala della velocità: da tenue a pieno nel colore dell'accento; la usano la mappa e il nastro (che le fa da legenda). */
  function speedScale(max){
    const solid=rgb(tok('--solid',tok('--surface','#fff'))),acc=rgb(tok('--accent','#0782a2')),txt=rgb(tok('--text','#000')),stops=[mix(solid,acc,.38),mix(solid,acc,.72),acc,mix(acc,txt,.5)].map(c=>[c[0],c[1],c[2],1]),n=stops.length-1;
    return v=>{const x=clamp((v||0)/(max||1),0,1)*n,i=Math.min(n-1,Math.floor(x));return css(mix(stops[i],stops[i+1],x-i));};
  }

  // ============================ sessione ================================================================================================
  const freshNet=()=>({bytes:0,routeBytes:0,hist:[],mans:'idle',mansCount:0});
  function session(ctx){
    const subs=new Set(),emit=what=>subs.forEach(s=>{try{s[what]?.();}catch(e){console.error(e);}});
    const S={id:null,state:'idle',error:'',progress:0,duration:0,clock:null,base:null,odo:null,track:null,road:null,lanes:null,limits:null,mans:[],manError:'',moments:[],marks:[],clips:[],pos:0,rate:1,playing:false,reel:false,scrub:false,
      loadedTo:null,laneDone:0,laneTotal:0,vmax:100,active:false,net:freshNet(),on:s=>{subs.add(s);return s;},emit};
    let netRaf=0,token=0,ctl=null,raf=0,last=0,lastTick=0,chunks=new Map(),obs=new Map(),failed=new Map(),busy=false,laneTimer=0,veh={key:'',rows:[]},cache={at:-1};
    // `kind` ('route' o 'mans') conta i byte mentre arrivano, per il riquadro di caricamento (GUI-073); i blocchi dell'auto in sottofondo non si contano.
    async function json(url,signal,kind=null){
      const r=await fetch(url,{cache:'no-store',signal});
      if(!r.ok){let b=null;try{b=await r.json();}catch{b=null;}throw Object.assign(Error(b?.message||b?.error||`errore ${r.status}`),{status:r.status});}
      if(!kind||!r.body?.getReader||typeof TextDecoder!=='function')return r.json();
      const rd=r.body.getReader(),parts=[];let n=0;
      for(;;){const {done,value}=await rd.read();if(done)break;parts.push(value);n+=value.length;count(kind,value.length);}
      const all=new Uint8Array(n);let o=0;for(const p of parts){all.set(p,o);o+=p.length;}
      return JSON.parse(new TextDecoder().decode(all));
    }
    function count(kind,n){
      const N=S.net,t=performance.now();N.bytes+=n;if(kind==='route')N.routeBytes+=n;
      N.hist.push([t,N.bytes]);while(N.hist.length>2&&t-N.hist[1][0]>2000)N.hist.shift();
      if(!netRaf)netRaf=requestAnimationFrame(()=>{netRaf=0;emit('net');});
    }
    // Una pagina di /replay. Sui viaggi lunghi il proxy può rispondere 502-504 (KNOWN_ISSUES F26): prima si riprova uguale (intanto il backend ha finito e tiene la risposta in cache),
    // poi con pagine più piccole (il cursore non dipende da quante righe si chiedono). `size` ricorda la misura che funziona.
    const size={replay:PAGE,vehicle:500};
    const page=(id,q,sig)=>{
      const kind=q.vehicle?'vehicle':'replay';
      return patient(()=>json(`${url(id,'replay')}?${new URLSearchParams({...q,limit:size[kind]})}`,sig,kind==='replay'&&S.state==='loading'?'route':null),sig,()=>{size[kind]=Math.max(100,Math.round(size[kind]/2));});
    };
    async function patient(ask,sig,shrink=null){
      for(let n=0;;n++){
        try{return await ask();}
        catch(e){
          if(e.name==='AbortError'||n>=4||!(e.status>=502&&e.status<=504))throw e;
          if(n)shrink?.();
          await new Promise(r=>setTimeout(r,700*(n+1)));if(sig?.aborted)throw Object.assign(Error('annullato'),{name:'AbortError'});
        }
      }
    }
    const url=(id,path)=>`/driving/devices/${encodeURIComponent(store.device)}/trips/${id}/${path}`;
    function clear(){
      ctl?.abort();ctl=null;token++;pause(true);chunks=new Map();obs=new Map();failed=new Map();veh={key:'',rows:[]};cache={at:-1};clearTimeout(laneTimer);laneTimer=0;busy=false;
      Object.assign(S,{state:'idle',error:'',progress:0,net:freshNet(),duration:0,clock:null,base:null,odo:null,track:null,road:null,lanes:null,limits:null,mans:[],manError:'',moments:[],marks:[],clips:[],pos:0,reel:false,scrub:false,loadedTo:null,laneDone:0,laneTotal:0});
    }
    async function load(id,at=0){
      clear();S.id=id;if(id==null||!store.device){emit('load');return;}
      const my=token;ctl=new AbortController();const sig=ctl.signal;S.state='loading';emit('load');
      try{
        const rows=[];let cursor=null;
        S.net.mans='loading';
        const mansP=loadManeuvers(id,sig).then(x=>{S.net.mans='done';S.net.mansCount=x.items.length;emit('net');return x;},e=>{if(e.name==='AbortError')throw e;S.net.mans='error';emit('net');return {error:e.message,items:[]};});mansP.catch(()=>{});
        do{
          const p=await page(id,{from_ms:0,to_ms:TO_MS,...(cursor?{cursor}:{})},sig);if(my!==token)return;
          if(!S.clock){S.clock=p.clock||null;S.duration=Number(p.clock?.duration_ms)||0;}
          rows.push(...p.items||[]);cursor=p.next_cursor;
          S.progress=S.duration&&rows.length?clamp(rows[rows.length-1].t_ms/S.duration,0,1):0;emit('load');
        }while(cursor&&rows.length<MAX_ROWS);
        // viaggio oltre il limite: la coda non è un buco di registrazione, è solo non caricata
        S.loadedTo=cursor?rows[rows.length-1].t_ms:null;
        if(!S.duration)S.duration=rows.length?rows[rows.length-1].t_ms:0;
        if(!rows.length||!S.duration){S.state='empty';emit('load');return;}
        await new Promise(r=>setTimeout(r,0));if(my!==token)return;
        S.base=rm.collect(rows,S.loadedTo??S.duration);S.odo=rm.odometer(S.base.series.speed);S.track=root.WaveDrivePath?.build(S.base.rows)||null;
        S.vmax=Math.max(50,Math.ceil(S.base.series.speed.v.reduce((a,v)=>v>a?v:a,0)*1.06/10)*10);
        S.laneTotal=Math.min(MAX_CHUNKS,Math.ceil((S.loadedTo??S.duration)/CHUNK));
        S.road=rl.fromTrack(S.track)||rl.fromSpeed(S.base.series.speed);
        const mans=await mansP;if(my!==token)return;
        S.mans=rm.maneuvers(mans.items,S.duration);S.manError=mans.error||'';
        moments();S.pos=clamp(at,0,S.duration);S.state='ready';emit('load');emit('data');frame(true);pump();loadLimits(id,my);
      }catch(e){if(my!==token||e.name==='AbortError')return;S.state='error';S.error=e instanceof TypeError?'il server non risponde. Controlla la connessione.':e.message;emit('load');}
    }
    // linea dei limiti letti dalla telecamera in tutto il viaggio (GUI-099): solo i cambi, una richiesta leggera dopo il percorso.
    // Errore = `tl: null` (le schede tornano al limite delle righe dell'auto), mai «nessun limite».
    async function loadLimits(id,my){
      const SL=W.speedlimit;if(!SL?.timeline)return;
      try{
        const r=await patient(()=>json(url(id,'speed-limits'),ctl?.signal),ctl?.signal);if(my!==token)return;
        const tl=SL.timeline(r.items);S.limits={tl,runs:SL.overRuns(tl,S.base.series.speed),truncated:!!r.truncated};
      }catch(e){if(my!==token||e.name==='AbortError')return;S.limits={tl:null,runs:[],error:e.message};}
      emit('data');
    }
    async function loadManeuvers(id,sig){
      const items=[];
      for(let offset=0;offset<2000;offset+=500){const p=await patient(()=>json(`${url(id,'maneuvers')}?limit=500&offset=${offset}`,sig,'mans'),sig);items.push(...p.items||[]);if((p.items||[]).length<500)break;}
      return {items};
    }
    function moments(){
      S.moments=rm.highlights({series:S.base.series,gaps:S.base.gaps,mans:S.mans,changes:S.lanes?.changes||[],duration:S.duration});
      S.clips=rm.reel(S.moments,S.duration);
      // «precedente» e «successivo»: manovre e momenti insieme
      const seen=new Set();S.marks=[...S.mans.map(x=>({t:x.start,at:rm.leadIn(x)})),...S.moments.filter(x=>x.kind!=='maneuver').map(x=>({t:x.t,at:rm.leadIn(x)}))].sort((a,b)=>a.at-b.at).filter(x=>{const k=Math.round(x.at/1500);if(seen.has(k))return false;seen.add(k);return true;});
    }
    // ---- blocchi con i dati dell'auto (telecamera, sterzo, luci, porte) ----------------------------------------------------------------------
    const chunkOf=ms=>Math.floor(clamp(ms,0,Math.max(0,S.duration-1))/CHUNK),okChunk=k=>k>=0&&k<S.laneTotal&&!chunks.has(k)&&!((failed.get(k)||0)>=2);
    function nextChunk(){
      const k=chunkOf(S.pos);
      for(const n of [k,k+1,k-1])if(okChunk(n))return {k:n,near:true};
      if(root.navigator?.connection?.saveData)return null;
      // in sottofondo: solo quelli di cui non si conoscono ancora le corsie
      for(let d=2;d<S.laneTotal;d++)for(const n of [k+d,k-d])if(n>=0&&n<S.laneTotal&&!obs.has(n)&&!((failed.get(n)||0)>=2))return {k:n,near:false};
      return null;
    }
    async function pump(){
      if(busy||!S.active||S.state!=='ready'||document.hidden)return;
      const want=nextChunk();if(!want)return;
      busy=true;const my=token,{k,near}=want;
      try{
        if(!near)await new Promise(r=>setTimeout(r,S.playing?400:150));
        if(my!==token)return;
        const rows=[];let cursor=null;
        do{
          const p=await page(S.id,{from_ms:k*CHUNK,to_ms:(k+1)*CHUNK-1,vehicle:1,...(cursor?{cursor}:{})},ctl.signal);if(my!==token)return;rows.push(...p.items||[]);cursor=p.next_cursor;
        }while(cursor&&rows.length<4000);
        if(!obs.has(k))S.laneDone++;
        obs.set(k,rl.observations(rows));
        if(near||Math.abs(k-chunkOf(S.pos))<=1){chunks.set(k,rows);trim();veh.key='';cache.at=-1;}
        near?lanes():later();
      }catch(e){if(my===token&&e.name!=='AbortError')failed.set(k,(failed.get(k)||0)+1);}
      finally{if(my===token){busy=false;pump();}}
    }
    function trim(){const k=chunkOf(S.pos);if(chunks.size>KEEP_CHUNKS)for(const c of [...chunks.keys()].sort((a,b)=>Math.abs(b-k)-Math.abs(a-k)).slice(0,chunks.size-KEEP_CHUNKS))chunks.delete(c);}
    function later(){if(!laneTimer)laneTimer=setTimeout(lanes,1200);}
    function lanes(){
      clearTimeout(laneTimer);laneTimer=0;if(S.state!=='ready')return;
      const all=[...obs.keys()].sort((a,b)=>a-b).flatMap(k=>obs.get(k));
      if(!S.road?.gps)S.road=rl.fromSpeed(S.base.series.speed,rl.bends(all));
      S.lanes=rl.build(all,S.road);moments();emit('data');if(!S.playing)frame(true);
    }
    function windowRows(){
      const k=chunkOf(S.pos),key=`${k}:${[k-1,k,k+1].map(n=>chunks.has(n)?1:0).join('')}`;
      if(veh.key!==key)veh={key,rows:[k-1,k,k+1].flatMap(n=>chunks.get(n)||[])};
      return veh.rows;
    }
    /** Stato dell'auto al cursore (una volta per posizione): record, segnali con le regole della Live, pronto = dati arrivati. */
    S.vehicle=()=>{
      if(cache.at===S.pos&&cache.key===veh.key)return cache;
      const rows=S.state==='ready'?windowRows():[],ready=chunks.has(chunkOf(S.pos));
      if(!rows.length){cache={at:S.pos,key:veh.key,ready,v:null,rec:null};return cache;}
      const rec=TM().vehicleRecord(rows,S.pos);
      cache={at:S.pos,key:veh.key,ready,rec,rows,v:LM().vehicleSignals(rec,0,true)};return cache;
    };
    S.value=(name,opt)=>S.base?rm.valueAt(S.base.series[name],S.pos,opt):null;
    /** Accelerazioni al cursore (m/s²): lungo = misurata dall'ABS o dalla velocità; lato = stima da velocità e percorso. */
    S.forces=()=>{
      const c=S.vehicle(),v=S.value('speed'),a=rm.valueAt(S.base?.series.speed,S.pos-500),b=rm.valueAt(S.base?.series.speed,S.pos+500);
      const long=c.v?.accelMs2??(a!==null&&b!==null?(b-a)/3.6:null),yaw=rm.yawRate(S.track,S.pos);
      return {long,measured:c.v?.accelMs2!=null,lat:v!==null&&yaw!==null?(v<3?0:v/3.6*yaw):null};
    };
    S.notLoaded=ms=>S.loadedTo!==null&&ms>S.loadedTo+1500;
    S.inGap=()=>!!S.base?.gaps.some(([a,b])=>S.pos>a+1500&&S.pos<b);
    S.wall=()=>rm.wallClock(S.clock,S.pos);

    // ---- cursore ------------------------------------------------------------------------------------------------------------------------
    function frame(force){emit('frame');const now=performance.now();if(force||now-lastTick>=TICK_MS){lastTick=now;emit('tick');}}
    function loop(now){
      raf=0;if(!S.playing)return;
      const dt=Math.min(250,now-last);last=now;
      if(!S.scrub){
        let pos=S.pos+dt*S.rate;
        if(S.reel){const r=rm.reelStep(S.clips,pos);if(r.done){S.reel=false;pause();S.pos=clamp(pos,0,S.duration);emit('play');frame(true);return;}pos=r.ms;}
        S.pos=Math.min(S.duration,pos);
        if(S.pos>=S.duration){pause();frame(true);return;}
        frame(false);pump();
      }
      raf=requestAnimationFrame(loop);
    }
    function play(){
      if(S.state!=='ready'||S.playing)return;
      if(S.reel){const end=S.clips[S.clips.length-1];if(end&&S.pos>=end.to-50)S.pos=S.clips[0].from;}
      else if(S.pos>=S.duration-60)S.pos=0;
      S.playing=true;last=performance.now();emit('play');cancelAnimationFrame(raf);raf=requestAnimationFrame(loop);
    }
    function pause(silent){const was=S.playing;S.playing=false;cancelAnimationFrame(raf);raf=0;if(was&&!silent){emit('play');emit('tick');}}
    S.toggle=()=>S.playing?pause():play();
    S.play=play;S.pause=pause;S.load=load;
    S.seek=(ms,{go=false}={})=>{if(S.state!=='ready')return;S.pos=clamp(ms,0,S.duration);frame(true);pump();if(go)play();};
    /** Porta a un momento o a una manovra (poco prima che accada) e fa partire la riproduzione. */
    S.watch=x=>{S.reel=false;emit('play');S.seek(rm.leadIn(x),{go:true});};
    S.setRate=r=>{S.rate=r;emit('play');};
    S.setReel=on=>{if(on&&!S.clips.length){toast('Nessun momento da riprodurre in questo viaggio');return;}S.reel=on;emit('play');if(on)play();};
    S.step=dir=>{
      const list=S.marks;
      const x=dir>0?list.find(q=>q.at>S.pos+400):[...list].reverse().find(q=>q.at<S.pos-1200);
      S.reel=false;S.seek(x?x.at:dir>0?S.duration:0);emit('play');
    };
    S.setActive=on=>{S.active=on;if(on)pump();else pause();};
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();else if(S.active)pump();});
    S.ghost=W.ghost.create(S,ctx);   // fantasma sul percorso abituale (GUI-095): auto e traccia sulle mappe, distacco, confronto finale
    return S;
  }

  // ============================ nastro del tempo ========================================================================================
  // Il viaggio intero come una striscia di registrazione: la velocità in altezza e colore (la stessa scala della mappa), sotto le manovre per gravità, sopra i momenti.
  function ribbon(S){
    const all=h('canvas.rp-ribbon__all'),done=h('canvas.rp-ribbon__done'),clip=h('div.rp-ribbon__clip',done),head=h('i.rp-ribbon__head'),tip=h('div.rp-ribbon__tip',{hidden:true});
    const el=h('div.rp-ribbon',{role:'slider',tabindex:'0','aria-label':'Posizione nel viaggio','aria-valuemin':'0','aria-valuemax':'0','aria-valuenow':'0'},all,clip,head,tip);
    const TOP=12,BOT=14;let w=0,hh=0,drawn='';
    const xOf=ms=>S.duration?ms/S.duration*w:0,msOf=x=>clamp(x/Math.max(1,w),0,1)*S.duration;
    function paint(canvas,played,scale,speed,cols){
      const dpr=Math.min(3,root.devicePixelRatio||1);canvas.width=Math.round(w*dpr);canvas.height=Math.round(hh*dpr);canvas.style.width=`${w}px`;canvas.style.height=`${hh}px`;
      const c=canvas.getContext('2d');c.setTransform(dpr,0,0,dpr,0,0);
      const base=hh-BOT-4,top=TOP+2,n=speed.length,step=w/n,y=v=>base-clamp(v/S.vmax,0,1)*(base-top);
      // colonne allineate ai pixel veri: nessuna riga fra una e l'altra
      const px=x=>Math.round(x*dpr)/dpr;
      for(let i=0;i<n;i++){
        const v=speed[i];if(v===null)continue;
        c.fillStyle=played?scale(v):cols.idle;const yy=y(v),x0=px(i*step);c.fillRect(x0,yy,px((i+1)*step)-x0,base-yy);
      }
      // linea di base: continua dove c'è registrazione, tratteggiata nei buchi
      c.fillStyle=cols.line;c.fillRect(0,base+1,w,1);
      // limite letto dalla telecamera (GUI-099): l'area oltre il limite in rosso, poi la linea a gradini del limite
      const tl=S.limits?.tl;
      if(tl?.length){
        const SL=W.speedlimit,lim=SL.profile(tl,0,S.duration,n);
        c.fillStyle=cols.over;c.globalAlpha=played?.85:.45;
        for(let i=0;i<n;i++){const v=speed[i],L=lim[i];if(v===null||L===null||L<30||v<=L+SL.tol(L))continue;const x0=px(i*step),yv=y(v),yl=y(L+SL.tol(L));c.fillRect(x0,yv,px((i+1)*step)-x0,yl-yv);}
        c.globalAlpha=played?.9:.55;c.strokeStyle=cols.limit;c.lineWidth=1.5;c.setLineDash([3,2]);c.beginPath();let pen=false;
        for(let i=0;i<n;i++){const L=lim[i];if(L===null){pen=false;continue;}const yy=Math.round(y(L))+.5,x0=i*step,x1=(i+1)*step;if(!pen){c.moveTo(x0,yy);pen=true;}else c.lineTo(x0,yy);c.lineTo(x1,yy);}
        c.stroke();c.setLineDash([]);c.globalAlpha=1;
      }
      for(const [a,b] of S.base.gaps){const x0=xOf(a),x1=Math.max(x0+2,xOf(b));c.save();c.beginPath();c.rect(x0,top,x1-x0,base-top+2);c.clip();c.strokeStyle=cols.gap;c.lineWidth=1;for(let x=x0-hh;x<x1;x+=6){c.beginPath();c.moveTo(x,base);c.lineTo(x+hh,base-hh);c.stroke();}c.restore();}
      for(const q of S.mans){const x=xOf(q.start),ww=Math.max(2,xOf(q.end)-x);c.globalAlpha=played?1:.55;c.fillStyle=cols.sev[q.severity]||cols.line;c.fillRect(x,hh-BOT+(q.severity===3?0:q.severity===2?3:6),ww,q.severity===3?BOT-1:q.severity===2?BOT-4:BOT-7);}
      c.globalAlpha=played?1:.6;
      for(const q of S.moments){if(q.kind==='gap'||q.kind==='run')continue;const x=clamp(xOf(q.t),4,w-4);c.fillStyle=cols.mark;c.beginPath();c.moveTo(x-4,1);c.lineTo(x+4,1);c.lineTo(x,9);c.closePath();c.fill();}
      c.globalAlpha=1;
    }
    function draw(){
      if(S.state!=='ready')return;w=el.clientWidth;hh=el.clientHeight;if(!w||!hh)return;
      const sig=[w,hh,S.id,S.moments.map(x=>x.id).join(),S.mans.length,S.limits?.tl?.length??-1,document.documentElement.dataset.skin,document.documentElement.dataset.theme].join('|');
      if(sig!==drawn){
        drawn=sig;const n=Math.max(40,Math.round(w/2)),speed=rm.profile(S.base.series.speed,0,S.duration,n),a=c=>css(rgb(tok(...c)));
        const cols={idle:css([...rgb(tok('--text','#000')).slice(0,3),.16]),line:css([...rgb(tok('--text','#000')).slice(0,3),.22]),gap:css([...rgb(tok('--text','#000')).slice(0,3),.2]),mark:a(['--text','#000']),sev:{1:a(['--ok','#0a0']),2:a(['--warn','#a80']),3:a(['--bad','#c33'])},over:a(['--bad','#c33']),limit:a(['--text','#000'])};
        paint(all,false,null,speed,cols);paint(done,true,speedScale(S.vmax),speed,cols);
      }
      move();
    }
    function move(){
      if(!w)return;const x=xOf(S.pos);clip.style.width=`${x.toFixed(1)}px`;head.style.transform=`translateX(${x.toFixed(1)}px)`;
    }
    function aria(){
      el.setAttribute('aria-valuemax',String(Math.round(S.duration/1000)));el.setAttribute('aria-valuenow',String(Math.round(S.pos/1000)));
      const v=S.value('speed');el.setAttribute('aria-valuetext',`${rm.mmss(S.pos)} di ${rm.mmss(S.duration)}${v===null?'':`, ${num(v)} km/h`}`);
    }
    function hover(x){
      if(S.state!=='ready'){tip.hidden=true;return;}
      const ms=msOf(x),near=S.mans.filter(q=>Math.abs(xOf(q.start)-x)<5).sort((a,b)=>b.severity-a.severity)[0],mo=S.moments.find(q=>q.kind!=='gap'&&q.kind!=='run'&&Math.abs(xOf(q.t)-x)<5),v=rm.valueAt(S.base.series.speed,ms);
      setText(tip,[rm.mmss(ms),mo?mo.title:near?`${m.MAN_TYPES[near.type]||'Manovra'} ${(m.MAN_SEVERITIES[near.severity]||'').toLowerCase()}`:S.notLoaded(ms)?'non caricato':v===null?'nessun dato':`${num(v)} km/h`].join('  '));
      tip.hidden=false;const tw=tip.offsetWidth;tip.style.transform=`translateX(${clamp(x-tw/2,0,Math.max(0,w-tw))}px)`;
    }
    let down=false;
    const local=e=>e.clientX-el.getBoundingClientRect().left;
    el.addEventListener('pointerdown',e=>{if(S.state!=='ready'||e.button)return;down=true;try{el.setPointerCapture(e.pointerId);}catch{/* non supportato */}S.scrub=true;S.reel=false;S.emit('play');S.seek(msOf(local(e)));hover(local(e));});
    el.addEventListener('pointermove',e=>{if(down){S.seek(msOf(local(e)));hover(local(e));}else if(e.pointerType==='mouse')hover(local(e));});
    const up=()=>{if(!down)return;down=false;S.scrub=false;tip.hidden=true;};
    el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);el.addEventListener('pointerleave',()=>{if(!down)tip.hidden=true;});
    el.addEventListener('keydown',e=>{
      const d={ArrowRight:5000,ArrowUp:5000,ArrowLeft:-5000,ArrowDown:-5000,PageUp:60000,PageDown:-60000}[e.key];
      if(d){e.preventDefault();e.stopPropagation();S.seek(S.pos+d);}else if(e.key==='Home'||e.key==='End'){e.preventDefault();S.seek(e.key==='Home'?0:S.duration);}
    });
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>draw()).observe(el);
    for(const ev of ['wave:skin','wave:theme'])document.addEventListener(ev,()=>requestAnimationFrame(draw));
    S.on({load(){drawn='';el.classList.toggle('is-ready',S.state==='ready');el.setAttribute('aria-disabled',String(S.state!=='ready'));draw();},data:draw,frame:move,tick:aria});
    return el;
  }

  // ============================ mappa ==================================================================================================
  function replayMap(S){
    const mapEl=h('div.map.rp-map'),msg=h('p.map-msg',{hidden:true});
    const el=h('div.map-wrap.rp-map-wrap',mapEl,msg);
    let mp=null,loading=null,failed=false,route=null,runs=[],car=null,arrow=null,follow=true,bounds=null,busy=0,lastEnd=0,shown=-1,builtFor='',wheelAt=0,onFollow=()=>{};
    const ensure=()=>mp?Promise.resolve(mp):failed?Promise.resolve(null):(loading=loading||W.createMap(mapEl).then(x=>{
      mp=x;const map=x.map;
      // trascinare la mappa con la mano ferma «Segui»; durante uno zoom la mappa non si tocca (Leaflet la anima con una trasformazione)
      map.on('dragstart',()=>setFollow(false));map.on('zoomstart',()=>busy++);map.on('zoomend',()=>{busy=Math.max(0,busy-1);frame(true);});
      return x;
    },()=>{failed=true;return null;}));
    const SEG_MS=3000;
    function build(){
      if(!mp||S.state!=='ready')return;
      const sig=[S.id,S.mans.length,S.limits?.runs?.length??-1,document.documentElement.dataset.skin,document.documentElement.dataset.theme].join('|');if(sig===builtFor)return;
      const first=!builtFor.startsWith(`${S.id}|`);builtFor=sig;
      const {L,map,layer}=mp;layer.clearLayers();runs=[];car=null;route=null;shown=-1;
      const fixes=TM().gpsFixes(S.base.rows);
      if(fixes.length<2){msg.textContent='Nessuna posizione GPS registrata in questo viaggio.';msg.hidden=false;bounds=null;return;}
      msg.hidden=true;
      // canvas con margine ampio: la mappa scorre sotto l'auto senza lasciare bordi vuoti
      const renderer=build.renderer||(build.renderer=L.canvas({padding:.6})),scale=speedScale(S.vmax),speed=S.base.series.speed,segs=[];let part=[fixes[0]];
      for(let i=1;i<fixes.length;i++){const a=fixes[i-1],b=fixes[i];if(b.t_ms-a.t_ms>SEG_MS||a.segment_key!==b.segment_key||a.boot_id!==b.boot_id){if(part.length>1)segs.push(part);part=[];}part.push(b);}
      if(part.length>1)segs.push(part);
      S.ghost.attachMap(mp,renderer);   // il fantasma sta sotto il percorso
      const ll=f=>[f.latitude,f.longitude],all=fixes.map(ll);
      L.polyline(segs.map(s=>s.map(ll)),{renderer,color:tok('--faint','#93a0a8'),weight:4,opacity:.6,lineJoin:'round',interactive:false}).addTo(layer);
      // tratti oltre il limite letto dalla telecamera (GUI-099): alone sotto il percorso, ambra fino a +10, rosso oltre (come i punti critici)
      for(const r of S.limits?.runs||[]){
        const pts=fixes.filter(f=>f.t_ms>=r.from-1000&&f.t_ms<=r.to+1000).map(ll);if(pts.length<2)continue;
        L.polyline(pts,{renderer,color:tok(r.band==='up_to_10'?'--warn':'--bad','#c33'),weight:12,opacity:.42,lineJoin:'round',lineCap:'round',interactive:false}).addTo(layer);
      }
      // tratto percorso: spezzoni dello stesso colore (10 gradini di velocità), accesi man mano
      for(const s of segs){
        let run=null;
        for(let i=1;i<s.length;i++){
          const v=rm.valueAt(speed,(s[i-1].t_ms+s[i].t_ms)/2),lv=v===null?0:Math.min(9,Math.floor(v/S.vmax*10));
          if(!run||run.lv!==lv||run.pts.length>60){run={lv,pts:[s[i-1]],line:L.polyline([],{renderer,color:v===null?tok('--muted','#777'):scale((lv+.5)/10*S.vmax),weight:5,opacity:1,lineJoin:'round',lineCap:'round',interactive:false}).addTo(layer),done:-1};runs.push(run);}
          run.pts.push(s[i]);
        }
      }
      const pin=k=>L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${k}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});
      L.marker(all[0],{icon:pin('a'),interactive:false,keyboard:false}).addTo(layer);L.marker(all[all.length-1],{icon:pin('b'),interactive:false,keyboard:false}).addTo(layer);
      for(const q of S.mans){
        const p=q.item.start_position,g=p?.lat_e7!=null&&p.lon_e7!=null?[p.lat_e7/1e7,p.lon_e7/1e7]:(x=>x?[x.latitude,x.longitude]:null)(TM().gpsAt(fixes,q.start));if(!g)continue;
        L.circleMarker(g,{renderer,radius:q.severity===3?7:6,color:'#fff',weight:2,fillColor:tok({1:'--ok',2:'--warn',3:'--bad'}[q.severity],'#888'),fillOpacity:1}).addTo(layer)
          .bindTooltip(`${m.MAN_TYPES[q.type]||'Manovra'} ${(m.MAN_SEVERITIES[q.severity]||'').toLowerCase()}, ${rm.mmss(q.start)}`).on('click',()=>S.watch(q));
      }
      arrow=h('span.rp-car',h('i'));arrow.innerHTML='<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="17"/><path d="M18 5.5 27.5 28 18 23.2 8.5 28z"/></svg>';
      const ic=L.divIcon({className:'pin-wrap',html:arrow,iconSize:[36,36],iconAnchor:[18,18]});car=L.marker(all[0],{icon:ic,interactive:false,keyboard:false,zIndexOffset:900}).addTo(layer);
      route=fixes;bounds=L.latLngBounds(all);map.invalidateSize();
      if(first)map.fitBounds(bounds,{padding:[34,34],maxZoom:16,animate:false});
      frame(true);
    }
    function paintRuns(){
      for(const r of runs){
        const a=r.pts[0].t_ms,b=r.pts[r.pts.length-1].t_ms,state=S.pos>=b?2:S.pos<=a?0:1;
        if(state!==1){if(r.done===state)continue;r.done=state;r.line.setLatLngs(state?r.pts.map(f=>[f.latitude,f.longitude]):[]);continue;}
        r.done=1;const at=TM().gpsAt(route,S.pos),pts=r.pts.filter(f=>f.t_ms<=S.pos).map(f=>[f.latitude,f.longitude]);if(at)pts.push([at.latitude,at.longitude]);r.line.setLatLngs(pts);
      }
    }
    let heading=null,paintAt=0;
    function frame(force){
      if(!mp||!car||busy||!route)return;
      const at=TM().gpsAt(route,S.pos);
      const now=performance.now();if(force||now-paintAt>70){paintAt=now;paintRuns();}
      arrow.classList.toggle('is-lost',!at);if(!at)return;
      const p=mp.L.latLng(at.latitude,at.longitude);car.setLatLng(p);
      const hd=TM().headingFromFixes(route,S.pos);if(hd!==null){heading=heading===null||force?hd:heading+(((hd-heading+540)%360)-180)*.2;arrow.firstChild.style.transform=`rotate(${heading.toFixed(1)}deg)`;}
      if(follow&&(S.playing||S.scrub||force))center(p,now);
    }
    function center(p,now){
      const {map}=mp,size=map.getSize();if(!size.x)return;
      if(map.getZoom()<14&&S.playing&&!center.zoomed){center.zoomed=true;map.setView(p,16,{animate:!W.reduced()});return;}
      const c=map.latLngToContainerPoint(p),dx=c.x-size.x/2,dy=c.y-size.y/2,d=Math.hypot(dx,dy);
      if(d<.6)return;
      // lontano (salto, ricerca): riposiziona; vicino: la mappa scorre sotto l'auto, e ogni tanto si aggiornano tile e tracciato
      if(d>Math.max(size.x,size.y)*.75||!S.playing){map.setView(p,map.getZoom(),{animate:false});lastEnd=now;return;}
      const k=Math.min(1,.18+d/400);map._rawPanBy(mp.L.point(dx*k,dy*k));map.fire('move');
      if(now-lastEnd>350){lastEnd=now;map.fire('moveend');}
    }
    function setFollow(on){follow=on;if(on)center.zoomed=mp?mp.map.getZoom()>=14:false;onFollow(on);if(on)frame(true);}
    const fit=()=>{setFollow(false);if(mp&&bounds)mp.map.fitBounds(bounds,{padding:[34,34],maxZoom:16,animate:!W.reduced()});};
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>mp?.map.invalidateSize()).observe(mapEl);
    for(const ev of ['wave:skin','wave:theme'])document.addEventListener(ev,()=>requestAnimationFrame(build));
    S.on({load(){
      el.classList.toggle('is-loading',S.state==='loading');
      if(S.state==='loading'){builtFor='';heading=null;center.zoomed=false;msg.hidden=true;setFollow(true);}
      if(S.state==='ready')ensure().then(x=>{if(x)build();else{msg.textContent='Mappa non disponibile: il resto del replay funziona.';msg.hidden=false;}});
    },data(){if(S.state==='ready'&&mp)build();},frame:()=>frame(false),play(){if(S.playing)frame(true);}});
    return {el,fit,setFollow,follow:()=>follow,onFollow:f=>{onFollow=f;},heading:()=>heading,zoom:d=>mp?.map.setZoom(mp.map.getZoom()+d),resize(){mp?.map.invalidateSize();}};
  }

  // ============================ schede ==================================================================================================
  const still=el=>{el.dataset.gridStill='';return el;};
  const playBtn=(S,cls='')=>{
    const b=h(`button.rp-play${cls}`,{type:'button',onclick:()=>S.toggle()});
    const paint=()=>{const k=S.playing?'pause':'play';if(b._k===k)return;b._k=k;b.replaceChildren(icon(k));b.setAttribute('aria-label',S.playing?'Metti in pausa':'Avvia il replay');b.title=S.playing?'Pausa (spazio)':'Avvia (spazio)';};
    paint();S.on({play:paint,load(){paint();b.disabled=S.state!=='ready';}});return b;
  };
  /** Comandi del replay (tempo, nastro, velocità, precedente / play / successivo, solo i momenti): li usano la scheda «Replay» e «Comandi» (GUI-079). */
  function transportBar(ctx,S){
    const rib=ribbon(S),t0=h('strong','0:00'),t1=h('span','0:00'),wall=h('span.rp-wall','');
    const prev=h('button.icon-btn.rp-step',{type:'button','aria-label':'Momento o manovra precedente',title:'Precedente (Maiusc + ←)',onclick:()=>S.step(-1)},icon('skipprev')),
      next=h('button.icon-btn.rp-step',{type:'button','aria-label':'Momento o manovra successiva',title:'Successivo (Maiusc + →)',onclick:()=>S.step(1)},icon('skipnext'));
    const rateBox=h('div.rp-rate'),reel=h('button.chip.rp-reel',{type:'button','aria-pressed':'false',title:'Riproduci solo i momenti salienti',onclick:()=>S.setReel(!S.reel)},icon('star'),h('span',wide(ctx)?'Solo i momenti':'Momenti'));
    const rateSeg=wide(ctx)?segmented(RATES.map(r=>[String(r),`${r}×`]),'1',v=>S.setRate(Number(v))):null;
    const rateChip=wide(ctx)?null:h('button.chip.rp-rate__chip',{type:'button','aria-label':'Velocità di riproduzione',onclick:()=>S.setRate(RATES[(RATES.indexOf(S.rate)+1)%RATES.length])},'1×');
    rateBox.append(rateSeg||rateChip);
    const nodes=[h('div.rp-times',t0,wall,t1),rib,h('div.rp-ctl',rateBox,h('div.rp-ctl__mid',prev,playBtn(S),next),h('div.rp-ctl__end',reel))];
    return {nodes,buttons:[prev,next,reel],
      state(ready){for(const b of [prev,next,reel])b.disabled=!ready;setText(t1,ready?rm.mmss(S.duration):'');if(S.state==='loading')setText(wall,'');},
      tick(){const ms=S.wall();setText(t0,rm.mmss(S.pos));setText(wall,ms?new Date(ms).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'');},
      play(){
        reel.setAttribute('aria-pressed',String(S.reel));
        if(rateChip)setText(rateChip,`${S.rate}×`);
        // la velocità si può cambiare da più schede: il selettore segue (il clic sposta anche l'indicatore)
        const rb=rateSeg&&[...rateSeg.querySelectorAll('button')].find(b=>b.textContent===`${S.rate}×`);if(rb&&rb.getAttribute('aria-pressed')!=='true')rb.click();
      }};
  }
  function playerCard(ctx,S){
    const map=replayMap(S),T=transportBar(ctx,S);
    const speed=h('strong.rp-hud__n','—'),sub=h('span.rp-hud__sub',''),hud=h('div.rp-hud',{hidden:true},h('div.rp-hud__v',speed,h('span','km/h')),sub);
    const overlay=h('div.rp-state'),part=h('div.rp-part',{hidden:true});map.el.append(hud,part,overlay,S.ghost.hud());
    const follow=h('button.icon-btn',{type:'button','aria-label':'Segui l’auto sulla mappa',title:'Segui l’auto','aria-pressed':'true',onclick:()=>map.setFollow(!map.follow())},icon('follow')),
      fit=h('button.icon-btn',{type:'button','aria-label':'Mostra tutto il percorso',title:'Tutto il percorso',onclick:()=>map.fit()},icon('frame'));
    map.onFollow(on=>follow.setAttribute('aria-pressed',String(on)));
    const el=B.card({title:'Replay',icon:'rewind',action:h('div.row.rp-head',S.ghost.button(),follow,fit),cls:'.rp-player'},map.el,...T.nodes);
    still(el.body);
    function state(){
      const ready=S.state==='ready';hud.hidden=!ready;overlay.hidden=ready||S.state==='loading';
      if(!ready&&S.state!=='loading'){
        const retry=()=>h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>S.load(S.id,S.pos)},'Riprova');
        overlay.replaceChildren(S.state==='error'?h('div.rp-state__in',h('p',`Replay non disponibile: ${S.error}`),retry())
          :S.state==='empty'?h('div.rp-state__in',h('p','Questo viaggio non ha campioni registrati da rivedere.')):h('div.rp-state__in',h('p','Scegli un viaggio dall’elenco.')));
      }
      T.state(ready);for(const b of [follow,fit])b.disabled=!ready;
      part.hidden=!ready||S.loadedTo===null;if(!part.hidden)setText(part,`Viaggio molto lungo: caricato fino a ${rm.mmss(S.loadedTo)}`);
      el.classList.toggle('is-ready',ready);
    }
    function tick(){
      if(S.state!=='ready')return;
      const v=S.value('speed'),r=S.value('rpm'),g=S.value('gear',{step:true});
      setText(speed,num(v));T.tick();
      setText(sub,S.notLoaded(S.pos)?'parte non caricata':S.inGap()?'nessun dato registrato qui':[g!==null&&g>0&&g<9?`${Math.round(g)}ª marcia`:null,r!==null?`${num(Math.round(r/10)*10)} giri`:null].filter(Boolean).join('  '));
    }
    function play(){T.play();el.classList.toggle('is-playing',S.playing);}
    S.on({load(){state();tick();play();},tick,play,frame(){if(S.state==='ready')setText(speed,num(S.value('speed')));}});state();
    return {el,resize(){map.resize();}};
  }
  /** «Comandi» (GUI-079): solo tempo, nastro e comandi, senza mappa; sta sotto il cockpit, che a schermo intero ha i suoi. */
  function controlsCard(ctx,S){
    const T=transportBar(ctx,S),el=B.card({title:'Comandi',icon:'play',cls:'.rp-controls'},...T.nodes);still(el.body);
    const state=()=>T.state(S.state==='ready'),tick=()=>{if(S.state==='ready')T.tick();},play=()=>{T.play();el.classList.toggle('is-playing',S.playing);};
    S.on({load(){state();tick();play();},tick,play});state();
    return {el};
  }
  /** La scena 3D con strada e corsie guidata dalla sessione: la usano «Auto e corsie» e il cockpit. `note(testo)` riceve cosa vede la telecamera. */
  function sceneDriver(ctx,S,host,note=()=>{},lanes=()=>{},{alive=false}={}){
    const scene=W.replayScene(host,{quality:wide(ctx)?'alta':'media',alive});let on=false;
    function tick(){
      if(!on)return;
      const ready=S.state==='ready',c=ready?S.vehicle():null,l=ready?S.lanes?.now(S.pos):null;
      lanes({left:!!l?.left&&l.left.src!=='est',right:!!l?.right&&l.right.src!=='est'});
      note(!ready?'':!c.ready?'Carico i dati dell’auto…':l&&(l.left||l.right)?laneText(l):S.value('speed')!==null&&S.value('speed')<3?'Auto ferma':'Nessuna linea vista dalla telecamera');
      if(!ready||!scene.ready()||!c.v)return;
      const next=LM().carState(c.v),dyn=TM().dynamics(c.rows,S.pos,rec=>{const v=LM().vehicleSignals(rec,0,true);return {speedKmh:v.speedKmh,accel:v.accelMs2};});
      // pausa: l'auto resta nello stato registrato e la strada si ferma (come nel replay classico)
      if(!S.playing)Object.assign(next,{speedKmh:0,wheels:null,assist:{esp:null,tcs:null,abs:null}});
      // cinture e porte si leggono nella scheda «Stato dell’auto»: qui niente simboli sopra il tetto
      // ora del momento del viaggio: il sole della scena è quello di allora (GUI-082)
      next.atMs=S.wall()||null;next.geo=null;next.belts={};next.accel=S.playing?dyn.accel:null;next.jerk=S.playing?dyn.jerk:null;
      // al motore servono solo per i riflessi sulla carrozzeria (bianchi: le linee vere le disegna la scena)
      const side=q=>q&&q.src!=='est'?{distance:q.x,type:q.type,valid:false,curvature:null,curvatureRate:null,heading:null}:{distance:null,type:0,valid:false};
      next.lanes={left:side(l?.left),right:side(l?.right),leftOuter:null,rightOuter:null};
      scene.update(next);
    }
    const feed=()=>scene.setModel({path:S.road,lanes:S.lanes,mans:S.mans});
    // meteo dell'ora del viaggio (WI-157): uno per viaggio e ora, chiesto quando il cursore entra in un'ora nuova; senza risposta resta sereno
    let wxKey='',wxNow=null;
    async function weather(){
      const at=S.state==='ready'?S.wall():null;if(!at||S.id==null)return;
      const key=`${S.id}|${Math.floor(at/3600000)}`;if(key===wxKey)return;wxKey=key;
      const r=await W.settle(W.get(store.withDevice(`/api/app/weather?trip=${encodeURIComponent(S.id)}&at=${Math.round(at)}`)));
      if(wxKey===key){wxNow=r.ok?r.value?.weather||null:null;scene.setWeather(wxNow);}
    }
    scene.setRunning(false);
    S.on({load(){if(S.state==='ready')feed();else if(S.state==='loading'){scene.setModel({path:null,lanes:null,mans:[],zones:[]});wxKey='';wxNow=null;scene.setWeather(null);}tick();if(on)weather();},data:feed,frame(){if(on&&scene.ready()&&S.state==='ready')scene.frame(S.pos);},tick(){tick();if(on)weather();},play(){scene.setRunning(S.playing);tick();}});
    for(const ev of ['wave:skin','wave:theme'])document.addEventListener(ev,()=>requestAnimationFrame(()=>scene.recolor()));
    return {scene,weather:()=>wxNow,show(){on=true;tick();weather();},hide(){on=false;}};
  }
  function sceneCard(ctx,S){
    const host=h('div.rp-scene__3d'),note=h('span.rp-scene__note'),legend=h('div.rp-scene__legend',{'aria-hidden':'true'},h('span',h('i.is-seen'),'vista'),h('span',h('i.is-lka'),'letta dall’assistenza'),h('span',h('i.is-est'),'stimata'));
    const NAMES={chase:'Da dietro',side:'Di lato',top:'Dall’alto',front:'Davanti'};
    const D=sceneDriver(ctx,S,host,t=>setText(note,t)),scene=D.scene,viewBtn=h('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Cambia vista',title:'Cambia vista',onclick(){const k=scene.VIEWS;scene.setView(k[(k.indexOf(scene.view())+1)%k.length]);setText(viewLabel,NAMES[scene.view()]);}},icon('camera'));
    const viewLabel=h('span',NAMES.chase);viewBtn.append(viewLabel);
    const stage=h('div.rp-scene',host,h('div.rp-scene__bar',playBtn(S,'.rp-play--sm'),note),legend);
    const el=B.card({title:'Auto e corsie',icon:'car',action:viewBtn,cls:'.rp-scene-card'},B.chart(stage));still(el.body);
    return {el,show:D.show,hide:D.hide};
  }
  /** Cockpit (GUI-076): quadro strumenti con l'auto 3D sulle corsie, la mappa, i valori al cursore e i comandi del replay, tutto in una scheda. */
  function clusterCard(ctx,S){
    const C=W.cluster({title:'Cockpit',about:'Velocità, giri, auto 3D con le corsie, mappa e comandi del replay'});
    const D=sceneDriver(ctx,S,C.view,t=>C.setNote(t),x=>C.setLanes(x),{alive:true}),map=replayMap(S),t0=h('strong','0:00'),t1=h('span','');
    // velocità di riproduzione (1×…16×): un tocco passa alla successiva, come nella scheda Replay sul telefono
    const rate=h('button.chip.cl-rate',{type:'button','aria-label':'Velocità di riproduzione',title:'Velocità di riproduzione',onclick:()=>S.setRate(RATES[(RATES.indexOf(S.rate)+1)%RATES.length])},'1×');
    C.map.append(map.el);C.transport.append(playBtn(S,'.rp-play--sm'),h('span.cl-transport__t',t0,' ',t1),rate,ribbon(S));C.transport.hidden=false;
    // fantasma (GUI-095): il pulsante è tra gli strumenti della mappa, il distacco sta fuori dalla mappa (che in 3D si inclina)
    C.el.querySelector('.cl-tools__zoom').before(S.ghost.button({variant:'tool'}));C.el.querySelector('.cl').append(S.ghost.hud());
    S.on({play:()=>setText(rate,`${S.rate}×`)});
    C.onResize(()=>map.resize());C.bindMap(map);
    let on=false;
    const needles=()=>S.state==='ready'?C.needles(S.value('speed'),S.value('rpm')):C.needles(null,null);
    function tick(){
      if(!on)return;needles();
      const ok=S.state==='ready',c=ok?S.vehicle():null,br=ok?LM()?.brakeReading?.(c?.v?.brakeBar??null):null,stop=c?.v?.lights?.stop||'';
      const gr=ok?S.value('gear',{step:true}):null,adv=ok&&gr!==null?LM()?.gearAdvice?.(Math.round(gr),S.value('rpm'),S.value('speed')):null;
      C.set({gear:gr,advice:adv||null,fuel:ok?rm.instantFuel(rm.fuelAt(c?.rows,S.pos),S.value('speed'),true):null,
        brake:br||{text:/^Accesi$/.test(stop)?'Premuto':/^Spenti$/.test(stop)?'Rilasciato':null},pedal:ok?S.value('pedal'):null,steer:c?.v?.steeringDeg??null});
      const R=W.speedlimit.replayNow(S);C.setLimit(ok?R.limit:null,{margin:R.margin,next:W.speedlimit.nextText(R.next)});
      // vento dell'ora del viaggio rispetto alla direzione di marcia al cursore (GUI-101)
      const wx=ok?D.weather():null;C.setWind(wx&&root.WaveCarAtmos?.windRel?root.WaveCarAtmos.windRel(wx,D.scene.heading()):null);
      setText(t0,rm.mmss(S.pos));setText(t1,ok?`/ ${rm.mmss(S.duration)}`:'');
    }
    // riga di stato (GUI-080): play o pausa, tempo e velocità di riproduzione; i messaggi del viaggio (vuoto, errore) stanno al centro della scena
    const status=()=>{
      const ok=S.state==='ready';
      C.setStatus(ok?{tone:S.playing?'play':'pause',label:'Replay',detail:`${rm.mmss(S.pos)} / ${rm.mmss(S.duration)}${S.rate!==1?` · ${S.rate}×`:''}`}
        :{tone:'off',label:'Replay',detail:S.state==='loading'?'carico il viaggio…':''});
    };
    function state(){
      const st=S.state,retry=()=>h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>S.load(S.id,S.pos)},'Riprova');
      C.setState(st==='ready'||st==='loading'?null:st==='error'?h('div',h('p',`Replay non disponibile: ${S.error}`),retry())
        :st==='empty'?h('p','Questo viaggio non ha campioni registrati da rivedere.'):h('p','Scegli un viaggio dall’elenco.'));
      status();
    }
    // a ogni fotogramma anche freno, acceleratore e volante (valori interpolati sul tempo del viaggio), non solo al tick
    const pedals=()=>{if(!on||S.state!=='ready')return;const c=S.vehicle(),br=LM()?.brakeReading?.(c?.v?.brakeBar??null),stop=c?.v?.lights?.stop||'';
      C.set({brake:br||{text:/^Accesi$/.test(stop)?'Premuto':/^Spenti$/.test(stop)?'Rilasciato':null},pedal:S.value('pedal'),steer:c?.v?.steeringDeg??null});};
    S.on({load(){state();tick();},tick(){tick();status();},play:status,frame(){if(on){needles();pedals();}}});state();
    return {el:C.el,show(){on=true;D.show();tick();},hide(){on=false;D.hide();C.close();},resize(){map.resize();}};
  }
  const cm=v=>`${num(v,2)} m`;
  function laneText(l){
    const L=l.left,R=l.right;
    if(L?.over&&L.src!=='est'||R?.over&&R.src!=='est')return 'Sopra la linea';
    if(l.width!==null)return `Corsia larga ${num(l.width,1)} m, ${Math.abs(l.offset)<.15?'al centro':l.offset>0?`${num(Math.abs(l.offset),1)} m verso sinistra`:`${num(Math.abs(l.offset),1)} m verso destra`}`;
    return L&&L.src!=='est'?'Vista solo la linea sinistra':'Vista solo la linea destra';
  }
  function cockpitCard(ctx,S){
    const arc=W.dash.speedArc(),speed=h('strong.cp-speed__n','—'),gear=h('strong','—'),rpmV=h('strong','—'),SEGS=30;
    const segs=Array.from({length:SEGS},(_,i)=>h(`i${i>=SEGS*.78?(i>=SEGS*.9?'.is-red':'.is-amber'):''}`));
    const wheel=h('span.rp-wheel',icon('steer')),steerV=h('strong','—'),pedal=h('i'),pedalV=h('strong','—');
    // Freno (WI-155): percentuale e pressione del cilindro maestro; la barra prende il colore di dolce / deciso / forte. Senza pressione, le luci di stop.
    const brakeV=h('strong','—'),brakeP=h('span.cp-stat__u'),brakeFill=h('i'),brakeMeter=h('div.meter',brakeFill);
    const el=B.card({title:'Cruscotto',icon:'gauge',cls:'.rp-cockpit'},B.chart(h('div.rp-cp',{dataset:{fit:'scale'}},
      h('div.cp-rpm',h('div.cp-rpm__k',h('span','Giri motore'),h('span',rpmV,' giri/min')),h('div.cp-rpm__bar',{role:'img','aria-label':'Giri motore'},segs)),
      h('div.rp-cp__main',h('div.cp-speed',arc,h('div.cp-speed__in',speed,h('span.cp-speed__u','km/h'),h('div.cp-gear',h('span','Marcia'),gear))),
        h('div.rp-cp__side',h('div.cp-stat',h('span.cp-stat__k','Acceleratore'),pedalV,h('div.meter',pedal)),
          h('div.cp-stat.rp-brake',h('span.cp-stat__k','Freno'),h('div.row',brakeV,brakeP),brakeMeter),
          h('div.cp-stat',h('span.cp-stat__k','Volante'),h('div.row',wheel,steerV)))))));
    still(el.body);let on=false;
    function tick(){
      if(!on)return;
      const ok=S.state==='ready',v=ok?S.value('speed'):null,r=ok?S.value('rpm'):null,p=ok?S.value('pedal'):null,g=ok?S.value('gear',{step:true}):null,c=ok?S.vehicle():null,st=c?.v?.steeringDeg??null,b=c?.v?.lights?.stop||'';
      setText(rpmV,num(r===null?null:Math.round(r/10)*10));setText(gear,g===null||g<1||g>8?'—':String(Math.round(g)));
      setText(pedalV,p===null?'—':`${num(p)} %`);frame();
      setText(steerV,st===null?'—':Math.abs(st)<1?'Dritto':`${num(Math.abs(st))}° ${st>0?'sx':'dx'}`);wheel.style.transform=`rotate(${st===null?0:-st}deg)`;wheel.classList.toggle('is-off',st===null);
      const br=LM()?.brakeReading?.(c?.v?.brakeBar??null)||null;
      if(br){setText(brakeV,`${br.percent} %`);setText(brakeP,`${num(br.bar,br.bar<10?1:0)} bar`);}
      else{setText(brakeV,/^Accesi$/.test(b)?'Premuto':/^Spenti$/.test(b)?'Rilasciato':'—');setText(brakeP,'');}
      brakeFill.style.setProperty('--w',`${br?br.percent:0}%`);
      const lv=br?.level||'none';if(brakeMeter.dataset.level!==lv){brakeMeter.dataset.level=lv;brakeMeter.classList.toggle('is-warn',lv==='firm');brakeMeter.classList.toggle('is-bad',lv==='hard');}
    }
    // ago, giri e pedale seguono il cursore a ogni fotogramma
    let lit=-1;
    function frame(){
      if(!on)return;const ok=S.state==='ready',v=ok?S.value('speed'):null,r=ok?S.value('rpm'):null,p=ok?S.value('pedal'):null;
      setText(speed,num(v));arc.set(v);pedal.style.setProperty('--w',`${clamp(p||0,0,100).toFixed(1)}%`);
      const n=r===null?0:Math.round(clamp(r/6000,0,1)*SEGS);if(n!==lit){lit=n;segs.forEach((s,i)=>s.classList.toggle('on',i<n));}
    }
    S.on({load:tick,tick,frame});
    return {el,show(){on=true;tick();},hide(){on=false;}};
  }
  function momentsCard(ctx,S){
    const reel=h('button.btn.btn--soft.btn--sm',{type:'button',title:'Riproduci solo i momenti salienti',onclick:()=>S.setReel(!S.reel)},icon('play'),h('span','Riproduci'));
    const el=B.card({title:'Momenti salienti',icon:'star',action:reel});let sig='',rows=[];
    function draw(){
      const ready=S.state==='ready',now=ready?[S.id,S.moments.map(x=>x.id).join(),S.laneDone>=S.laneTotal].join('|'):`${S.state}|${S.id}`;reel.hidden=!ready||!S.clips.length;
      if(now===sig)return;sig=now;rows=[];
      if(!ready){B.fill(el,S.state==='loading'?B.skeleton(120):B.empty('star','I momenti salienti arrivano con i dati del viaggio.'));return;}
      rows=S.moments.map(x=>({x,el:B.row({icon:x.icon,tone:x.tone,title:x.title,sub:x.detail,side:rm.mmss(x.t),onclick:()=>S.watch(x),cls:'.rp-row'})}));
      B.fill(el,rows.length?B.list(rows.map(r=>r.el)):B.empty('star','Nessun momento particolare in questo viaggio.'),rows.length&&S.laneTotal&&S.laneDone<S.laneTotal?B.foot('I cambi di corsia si aggiungono mentre leggo la telecamera.'):null);
      tick();
    }
    const tick=()=>{let cur=null;for(const r of rows)if(S.pos>=rm.leadIn(r.x)-50&&S.pos<=(r.x.kind==='run'?r.x.t+6000:Math.max(r.x.to,r.x.t+3500)))cur=r;for(const r of rows)r.el.classList.toggle('is-now',r===cur);};
    S.on({load:draw,data:draw,tick,play(){const k=S.reel&&S.playing;reel.firstChild.replaceWith(icon(k?'pause':'play'));setText(reel.lastChild,S.reel?'Solo i momenti':'Riproduci');reel.setAttribute('aria-pressed',String(S.reel));}});
    draw();return {el,show:draw};
  }
  const pill=(t,k)=>h(`span.pill${k?`.pill--${k}`:''}`,t);
  function nowCard(ctx,S){
    const open=h('button.btn.btn--ghost.btn--sm',{type:'button',hidden:true,onclick(){if(cur)W.pages.maneuverPick(ctx,cur.item);}},'Dettaglio');
    const el=B.card({title:'Manovra al momento',icon:'gforce',action:open,cls:'.rp-now'});let cur=null,sig='';
    const bar=h('i'),left=B.foot();
    function tick(){
      if(S.state!=='ready'){const k=`${S.state}|${S.id}`;if(sig!==k){sig=k;cur=null;open.hidden=true;B.fill(el,S.state==='loading'?B.skeleton(72):B.empty('pulse','Nessun viaggio aperto.'));}return;}
      const a=rm.around(S.mans,S.pos),x=a.now||a.next||a.prev,kind=a.now?'now':a.next?'next':a.prev?'prev':'none',k=`${S.id}|${kind}|${x?.id}`;
      if(k!==sig){
        sig=k;cur=x;open.hidden=!x;
        if(!x){B.fill(el,B.empty(S.manError?'wifioff':'check',S.manError?`Manovre non disponibili: ${S.manError}`:'Nessuna manovra in questo viaggio.'));return;}
        const p=x.item.peaks||{};el.style.setProperty('--sc',SEV_VAR[x.severity]);
        B.fill(el,h('div.rp-now__t',h('span.man-row__icon',icon(m.MAN_ICON[x.type]||'gauge')),h('div.b-stat__t',h('strong',m.MAN_TYPES[x.type]||'Manovra'),h('span',kind==='now'?'in corso':kind==='next'?'la prossima':'l’ultima del viaggio')),pill(m.MAN_SEVERITIES[x.severity]||'—',SEV_PILL[x.severity])),
          kind==='now'?h('div.meter.rp-now__bar',bar):null,
          B.kv([['Velocità',p.speed_start_kmh!=null?`${num(p.speed_start_kmh)} → ${num(p.speed_end_kmh)} km/h`:null,null],x.type===3?['Accelerazione laterale',p.max_lat_accel!=null?`${num(p.max_lat_accel,1)} m/s²`:null,null]:['Picco',x.peak?`${num(x.peak,1)} ${x.type<=2?'m/s²':'m/s³'}`:null,null],['Durata',m.manDuration(x.item.duration_ms),null]]),
          kind==='now'?null:left);
      }
      if(!x)return;
      if(kind==='now')bar.style.setProperty('--w',`${clamp((S.pos-x.start)/Math.max(300,x.end-x.start),0,1)*100}%`);
      else setText(left,kind==='next'?`tra ${rm.spoken(Math.max(0,x.start-S.pos))}`:`${rm.spoken(Math.max(0,S.pos-x.end))} fa`);
    }
    still(left);S.on({load:tick,data:tick,tick});tick();return {el,show:tick};
  }
  function maneuversCard(ctx,S){
    const chips=h('div.row.wrap'),list=B.slot(),el=B.card({title:'Tutte le manovre',icon:'list'},chips,list);let type=0,sig='',rows=[];
    function draw(){
      const ready=S.state==='ready',now=ready?`${S.id}|${type}|${S.mans.length}`:`${S.state}|${S.id}`;if(now===sig)return;sig=now;rows=[];
      if(!ready){chips.replaceChildren();B.fill(list,S.state==='loading'?B.skeleton(120):B.empty('pulse','Nessun viaggio aperto.'));return;}
      const count=t=>S.mans.filter(x=>!t||x.type===t).length,NAMES={0:'Tutte',1:'Frenate',2:'Accelerazioni',3:'Sterzate',4:'Strattoni'};
      chips.replaceChildren(...(S.mans.length?[0,1,2,3,4].filter(t=>!t||count(t)).map(t=>h('button.chip',{type:'button','aria-pressed':String(t===type),onclick(){type=t;draw();}},`${NAMES[t]} ${count(t)}`)):[]));
      rows=S.mans.filter(x=>!type||x.type===type).map(x=>({x,el:B.row({cls:'.man-row.rp-row',attrs:{style:{'--sc':SEV_VAR[x.severity]}},icon:m.MAN_ICON[x.type]||'gauge',title:m.MAN_TYPES[x.type]||'Manovra',sub:m.manDuration(x.item.duration_ms),side:rm.mmss(x.start),sideSub:pill(m.MAN_SEVERITIES[x.severity]||'—',SEV_PILL[x.severity]),onclick:()=>S.watch(x)})}));
      B.fill(list,rows.length?B.list(rows.map(r=>r.el)):B.empty(S.manError?'wifioff':'check',S.manError?`Manovre non disponibili: ${S.manError}`:'Nessuna manovra in questo viaggio.'));tick();
    }
    const tick=()=>{const a=rm.around(S.mans,S.pos);for(const r of rows)r.el.classList.toggle('is-now',r.x===a.now);};
    S.on({load:draw,data:draw,tick});draw();return {el,show:draw};
  }
  function trendCard(ctx,S){
    const META={speed:['Velocità','km/h',0],rpm:['Giri','giri/min',0],pedal:['Acceleratore','%',0],lane:['Corsia','m dal centro',2]},box=h('div.rp-trend'),head=h('i.rp-trend__head'),val=h('span.rp-trend__val'),foot=B.foot();still(val);
    let metric='speed',span='all',win=null,sig='',svg=null,on=false;
    const metricSeg=segmented(Object.entries(META).map(([k,x])=>[k,x[0]]),metric,v=>{metric=v;sig='';draw();}),spanSeg=segmented([['all','Tutto'],['300','5 min'],['60','1 min']],span,v=>{span=v;sig='';draw();});
    const el=B.card({title:'Andamento al cursore',icon:'chart',action:val,cls:'.rp-trend-card'},h('div.rp-trend__seg',metricSeg,spanSeg),B.chart(box),foot);
    const laneAt=ms=>{const l=S.lanes?.now(ms);return l?.offset??null;};
    const valueAt=ms=>metric==='lane'?laneAt(ms):rm.valueAt(S.base.series[metric],ms);
    function draw(){
      if(!on)return;
      if(S.state!=='ready'){const k=`${S.state}|${S.id}`;if(sig!==k){sig=k;svg=null;box.replaceChildren(S.state==='loading'?B.skeleton(150):B.empty('pulse','Nessun viaggio aperto.'));setText(foot,'');}return;}
      const len=span==='all'?S.duration:Math.min(S.duration,Number(span)*1000);
      if(!win||win.len!==len||S.pos<win.a||S.pos>win.a+len)win={a:span==='all'?0:clamp(S.pos-len*.15,0,S.duration-len),len};
      const k=[S.id,metric,span,Math.round(win.a),metric==='lane'?S.laneDone:0,metric==='speed'?S.limits?.tl?.length??-1:0].join('|');if(k===sig){move();return;}sig=k;
      const N=150,w=win.len/N,vals=metric==='lane'?Array.from({length:N},(_,i)=>laneAt(win.a+(i+.5)*w)):rm.profile(S.base.series[metric],win.a,win.a+win.len,N),labels=Array.from({length:N},(_,i)=>rm.mmss(win.a+(i+.5)*w)),[name,unit,dig]=META[metric];
      if(!vals.some(v=>v!==null)){svg=null;box.replaceChildren(B.empty('pulse',metric==='lane'?(S.laneDone<S.laneTotal?'Leggo la telecamera…':'La telecamera non ha visto le due linee in questo tratto.'):`Nessun dato di ${name.toLowerCase()} qui.`));setText(foot,'');return;}
      // velocità: la linea a gradini del limite letto dalla telecamera e, in rosso, i tratti oltre il limite più la tolleranza (GUI-099)
      const tl=metric==='speed'?S.limits?.tl:null,SL=W.speedlimit,lim=tl?.length?SL.profile(tl,win.a,win.a+win.len,N):null;
      const extra=lim?[{values:lim,color:'var(--bad)',proj:true},{values:vals.map((v,i)=>v!==null&&lim[i]!==null&&lim[i]>=30&&v>lim[i]+SL.tol(lim[i])?v:null),fill:true,color:'var(--bad)'}]:[];
      svg=charts.lineChart({series:[{values:vals,fill:metric!=='lane'},...extra],labels,width:wide(ctx)?640:340,height:200,unit:v=>fmt.num(v,dig?1:0),valueLabel:v=>`${fmt.num(v,dig)} ${unit}`});svg.still=true;
      svg.addEventListener('click',seekTo);box.replaceChildren(svg,head);
      setText(foot,metric==='lane'?'Quanto l’auto è spostata dal centro della corsia: sopra lo zero a sinistra, sotto a destra. Vuoto dove non si vedono le due linee.':`${name} in ${unit}.${lim?' Tratteggio rosso: limite letto dalla telecamera; in rosso i tratti oltre.':''} Tocca il grafico per andare a quel punto.`);requestAnimationFrame(move);
    }
    function scale(){const g=svg?.querySelector('.grid');if(!g)return null;const vb=svg.viewBox.baseVal.width||1,r=svg.getBoundingClientRect().width/vb;return {x0:Number(g.getAttribute('x1'))*r,x1:Number(g.getAttribute('x2'))*r};}
    function seekTo(e){const s=scale();if(!s)return;const x=e.clientX-svg.getBoundingClientRect().left;if(x<s.x0-4||x>s.x1+4)return;S.seek(win.a+clamp((x-s.x0)/(s.x1-s.x0),0,1)*win.len);}
    function move(){
      if(!svg||!win)return;const s=scale();if(!s||!(s.x1>s.x0))return;
      head.style.transform=`translateX(${(s.x0+clamp((S.pos-win.a)/win.len,0,1)*(s.x1-s.x0)).toFixed(1)}px)`;
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(move).observe(box);
    const tick=()=>{if(!on)return;if(S.state==='ready'&&win&&(S.pos<win.a||S.pos>win.a+win.len))draw();const v=S.state==='ready'?valueAt(S.pos):null;setText(val,v===null?'—':`${fmt.num(v,META[metric][2])} ${META[metric][1]}`);};
    S.on({load(){win=null;draw();tick();},data:draw,frame(){if(on)move();},tick});
    return {el,show(){on=true;draw();tick();},hide(){on=false;}};
  }
  function forcesCard(ctx,S){
    const cv=h('canvas',{role:'img','aria-label':'Forze sull’auto: accelerazione e frenata in verticale, curve in orizzontale'}),box=h('div.rp-forces',cv),longV=h('span','—'),latV=h('span','—'),foot=B.foot('Frenata e accelerazione misurate; in curva è una stima da velocità e percorso.');
    const el=B.card({title:'Forze',icon:'bolt',cls:'.rp-forces-card'},B.chart(box,h('div.rp-forces__v',h('span',h('small','Avanti'),longV),h('span',h('small','Di lato'),latV))),foot);still(el.querySelector('.b-chart'));
    let on=false,trail=[],lastPos=-1,dot=null;const G=9.81,MAX=.8;
    function draw(){
      const w=box.clientWidth,hh=box.clientHeight;if(!w||!hh||!on)return;
      const dpr=Math.min(3,root.devicePixelRatio||1);if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(hh*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(hh*dpr);cv.style.width=`${w}px`;cv.style.height=`${hh}px`;}
      const c=cv.getContext('2d');c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,hh);
      const cx=w/2,cy=hh/2,R=Math.max(10,Math.min(w,hh)/2-14),line=tok('--line-2','rgba(0,0,0,.16)'),mut=tok('--muted','#777');
      c.strokeStyle=line;c.lineWidth=1;for(const f of [.2,.4,.6,.8]){c.beginPath();c.arc(cx,cy,R*f/MAX,0,7);c.stroke();}
      c.beginPath();c.moveTo(cx-R,cy);c.lineTo(cx+R,cy);c.moveTo(cx,cy-R);c.lineTo(cx,cy+R);c.stroke();
      c.fillStyle=mut;c.font=`600 10px ${tok('--font','sans-serif')}`;c.textAlign='center';c.fillText('accelera',cx,Math.max(9,cy-R-4));c.fillText('frena',cx,Math.min(hh-2,cy+R+11));c.textAlign='left';c.fillText('0,4 g',cx+R*.5+3,cy-3);
      const acc=rgb(tok('--accent','#0782a2'));
      trail.forEach((p,i)=>{c.fillStyle=css([acc[0],acc[1],acc[2],(i+1)/trail.length*.4]);c.beginPath();c.arc(cx+p.x*R,cy+p.y*R,2.4,0,7);c.fill();});
      const p=trail[trail.length-1]?.live?dot:null;if(p){c.fillStyle=css(acc);c.beginPath();c.arc(cx+p.x*R,cy+p.y*R,7,0,7);c.fill();c.strokeStyle=tok('--solid',tok('--surface','#fff'));c.lineWidth=2;c.stroke();}
    }
    function tick(){
      if(!on)return;
      if(S.state!=='ready'){trail=[];setText(longV,'—');setText(latV,'—');draw();return;}
      const f=S.forces();if(lastPos<0||Math.abs(S.pos-lastPos)>4000)trail=[];lastPos=S.pos;
      setText(longV,f.long===null?'—':`${num(f.long/G,2)} g`);setText(latV,f.lat===null?'—':`${num(Math.abs(f.lat)/G,2)} g${Math.abs(f.lat)>.4?(f.lat>0?' sx':' dx'):''}`);
      trail.forEach(p=>{p.live=false;});
      // il punto va dove ti spinge la strada: curva a sinistra = punto a sinistra, frenata = punto in basso
      if(f.long!==null&&f.lat!==null){const x=clamp(-f.lat/G/MAX,-1,1),y=clamp(-f.long/G/MAX,-1,1);trail.push({x,y,live:true});if(trail.length>28)trail.shift();if(!S.playing||!dot)dot={x,y};}
      draw();
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(draw).observe(box);
    for(const ev of ['wave:skin','wave:theme'])document.addEventListener(ev,()=>requestAnimationFrame(draw));
    // il punto raggiunge dolcemente l'ultima misura
    const ease=()=>{const p=trail[trail.length-1];if(!on||!p?.live||!S.playing)return;dot=dot?{x:dot.x+(p.x-dot.x)*.18,y:dot.y+(p.y-dot.y)*.18}:{x:p.x,y:p.y};draw();};
    S.on({load(){trail=[];dot=null;tick();},tick,frame:ease});
    return {el,show(){on=true;tick();},hide(){on=false;}};
  }
  function laneCard(ctx,S){
    const el=B.card({title:'Corsia',icon:'lane',cls:'.rp-lane',attrs:{dataset:{soft:'on'}}}),k=['Sinistra','Destra','Larghezza','Posizione','Cambi di corsia'],kv=B.kv(k.map(x=>[x,'00,00 m, tratteggiata',null])),dd=[...kv.querySelectorAll('dd')],foot=B.foot('Distanze dal fianco delle ruote, viste dalla telecamera.');
    B.fill(el,kv,foot);still(el.body);let on=false,at=0;
    const side=o=>!o?'—':o.src==='est'?`${cm(o.gap)}, stima`:o.over?`sulla linea${o.name?`, ${o.name.toLowerCase()}`:''}`:`${cm(o.gap)}${o.name?`, ${o.name.toLowerCase()}`:''}`;
    const put=(i,t,s=null)=>{setText(dd[i],t);if(s)dd[i].dataset.state=s;else delete dd[i].dataset.state;};
    function tick(){
      if(!on)return;const now=performance.now();if(S.playing&&now-at<400)return;at=now;
      const l=S.state==='ready'?S.lanes?.now(S.pos):null;
      put(0,side(l?.left),l?.left?.over&&l.left.src!=='est'?'warn':l?.left?.src==='est'||!l?.left?'off':null);put(1,side(l?.right),l?.right?.over&&l.right.src!=='est'?'warn':l?.right?.src==='est'||!l?.right?'off':null);
      put(2,l?.width!=null?`${num(l.width,1)} m`:'—');put(3,l?.offset!=null?(Math.abs(l.offset)<.15?'al centro':`${num(Math.abs(l.offset),1)} m a ${l.offset>0?'sinistra':'destra'}`):'—');
      put(4,S.lanes?`${S.lanes.changes.length}${S.laneDone<S.laneTotal?' finora':''}`:'—');
    }
    S.on({load(){at=0;tick();},data(){at=0;tick();},tick});
    return {el,show(){on=true;at=0;tick();},hide(){on=false;}};
  }
  function vehicleCard(ctx,S){
    const el=B.card({title:'Stato dell’auto',icon:'door'});let sig='',on=false;
    const assist=v=>v===true?'Intervento':v===false?'Inattivo':'Non disponibile';
    function tick(){
      if(!on)return;
      const c=S.state==='ready'?S.vehicle():null,v=c?.v;
      if(!v){const k=`${S.state}|${c?.ready}`;if(sig!==k){sig=k;B.fill(el,S.state==='loading'||S.state==='ready'&&!c.ready?B.skeleton(140):B.empty('door','Nessun dato dell’auto in questo punto.'));}return;}
      const doors=Object.entries({driver:'guida',passenger:'passeggero',rearLeft:'post. sinistra',rearRight:'post. destra',trunk:'bagagliaio'}).filter(([d])=>/^Aperto/.test(v.doors[d])).map(x=>x[1]),known=Object.values(v.doors).some(x=>/^(Aperto|Chiuso)/.test(x)),a=v.assist;
      const plain=t=>t.split(' · ')[0];
      const rows=[['Porte',known?(doors.length?`Aperte: ${doors.join(', ')}`:'Chiuse'):'Non disponibile',known?(doors.length?'bad':'ok'):'off'],['Cintura guida',plain(v.driverBelt)],['Cintura passeggero',plain(v.passengerBelt)],['Anabbaglianti',plain(v.lights.low)],['Abbaglianti',plain(v.lights.high)],['Frecce',plain(v.lights.turn),/^(Sinistra|Destra|Emergenza)/.test(v.lights.turn)?'warn':null],
        ['ESP',assist(a.esp),a.esp?'warn':a.esp===null?'off':null],['ABS',assist(a.abs),a.abs?'warn':a.abs===null?'off':null]];
      const k=rows.map(r=>r[1]).join('|');if(k===sig)return;sig=k;B.fill(el,B.kv(rows));
    }
    S.on({load(){sig='';tick();},data:tick,tick});
    return {el,show(){on=true;tick();},hide(){on=false;}};
  }
  // tessere singole (dal pulsante Aggiungi): un valore al cursore
  const TILES={
    'r-dist':['Distanza percorsa','route',S=>[`${num(S.odo?.(S.pos),1)} km`,'dalla velocità delle ruote',S.duration?S.pos/S.duration*100:null]],
    'r-clock':['Ora del viaggio','clock',S=>{const t=S.wall();return [t?new Date(t).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}):'—',t?fmt.short(t):'orario non disponibile'];}],
    'r-speed':['Velocità al cursore','gauge',S=>[`${num(S.value('speed'))} km/h`,`massima ${num(S.base.series.speed.v.reduce((a,v)=>v>a?v:a,0))} km/h`]],
    'r-rpm':['Giri al cursore','pulse',S=>[num(S.value('rpm')===null?null:Math.round(S.value('rpm')/10)*10),'giri al minuto']],
    'r-pedal':['Acceleratore','up',S=>{const p=S.value('pedal');return [p===null?'—':`${num(p)} %`,'pedale',p];}],
    'r-gear':['Marcia','sliders',S=>{const g=S.value('gear',{step:true});return [g===null||g<1||g>8?'—':String(Math.round(g)),'inserita'];}],
    'r-left':['Tempo che manca','clock',S=>[rm.mmss(Math.max(0,S.duration-S.pos)),'alla fine del viaggio']],
    'r-moments':['Momenti salienti','star',S=>[String(S.moments.length),`${S.mans.length} manovre`]]};
  function tile(id,S){
    const [label,ic,f]=TILES[id],el=B.tile({tile:id,icon:ic,label});el.classList.add('rp-tile');let on=false,sig='';
    el.set('000,0 km/h','');still(el);
    const tick=()=>{if(!on)return;const r=S.state==='ready'?f(S):['—',''],k=r.join('|');if(k!==sig){sig=k;el.set(r[0],r[1]||'',r[2]??null);}};
    S.on({load:tick,tick});return {el,show(){on=true;tick();},hide(){on=false;}};
  }

  // ============================ caricamento (GUI-073) ======================================================================================
  /** Riquadro sopra tutto il replay mentre arrivano i dati principali: anello che gira con la percentuale del viaggio coperta, barra, MB ricevuti
   *  e stimati, velocità e tempo che resta, e le tre parti (percorso, manovre, dati dell'auto che arrivano dopo, a blocchi). Si chiude da solo. */
  function loader(ctx,S){
    const P=B.loadPanel({title:'Preparo il replay',label:'Caricamento del replay',delay:120});
    let timer=0;
    function draw(){
      if(S.state!=='loading'){clearInterval(timer);timer=0;P.close();return;}
      P.open();if(!timer)timer=setInterval(draw,500);
      const share=S.duration?clamp(S.progress,0,1):0,t=rm.transfer(S.net,share,performance.now()),m=S.net.mans;
      P.set({sub:store.trip(S.id)?.title||'',pct:share,
        done:!S.net.bytes?'Il server prepara i dati…':t.total?`${t.done} di circa ${t.total}`:`${t.done} ricevuti`,
        rate:t.waiting?'il server prepara la parte successiva…':[t.rate,t.eta?`ancora ${t.eta}`:null].filter(Boolean).join(' · '),
        steps:[{key:'route',label:'Percorso, velocità, giri e pedali',state:'run',info:S.duration?`${rm.mmss(share*S.duration)} di ${rm.mmss(S.duration)}`:''},
          {key:'mans',label:'Manovre',state:m==='done'?'ok':m==='error'?'off':'run',info:m==='done'?(S.net.mansCount?String(S.net.mansCount):'nessuna'):m==='error'?'non disponibili':''},
          {key:'car',label:'Telecamera, volante e luci',state:'later',info:'mentre guardi'}]});
    }
    S.on({load:draw,net:draw});
    return P.el;
  }

  // ============================ vista =====================================================================================================
  /** La scheda «Replay» di un viaggio: {el, show(id, secondi?), hide(), session}. */
  function create(ctx){
    const S=session(ctx);
    const card=(title,ic,about,kind,build)=>({title,icon:ic,about,kind,group:'Replay',build:()=>build(ctx,S)});
    const catalog={
      cluster:{...card('Cockpit','gauge','Quadro strumenti: velocità, giri, marcia, consumo, freno, auto 3D con le corsie e mappa in una scheda','full',clusterCard),fresh:true},
      controls:{...card('Comandi','play','Play, nastro del tempo, velocità e momenti, senza mappa','full',controlsCard),fresh:true},
      limits:{...card('Limiti','limit','Limite letto dalla telecamera al cursore, il prossimo cambio con i metri e i tratti oltre',undefined,(c,s)=>W.speedlimit.replayCard(c,s)),fresh:true},
      player:card('Replay','rewind','Mappa, nastro del tempo e comandi','full',playerCard),
      scene:card('Auto e corsie','car','L’auto in 3D sulla strada percorsa, con le linee viste dalla telecamera','scene',sceneCard),
      cockpit:card('Cruscotto','gauge','Velocità, giri, marcia, pedali e volante','chart',cockpitCard),
      moments:card('Momenti salienti','star','Il meglio e il peggio del viaggio, in ordine di tempo',undefined,momentsCard),
      now:card('Manovra al momento','gforce','La manovra in corso, o la prossima',undefined,nowCard),
      maneuvers:card('Tutte le manovre','list','Elenco con filtro: un tocco e la rivedi',undefined,maneuversCard),
      trend:card('Andamento al cursore','chart','Velocità, giri, acceleratore o posizione in corsia','chart',trendCard),
      elevation:{...card('Altimetria al cursore','mountain','Profilo della quota del viaggio con la posizione e la pendenza al cursore','chart',(c,s)=>W.elevation.replayCard(c,s)),fresh:true},
      forces:card('Forze','bolt','Frenate, accelerazioni e curve nel cerchio','chart',forcesCard),
      lane:card('Corsia','lane','Distanza dalle linee, larghezza, cambi di corsia',undefined,laneCard),
      vehicle:card('Stato dell’auto','door','Porte, cinture, luci e assistenze al cursore',undefined,vehicleCard)};
    for(const [id,[label,ic]] of Object.entries(TILES))catalog[id]={title:label,icon:ic,about:'Un valore al cursore',group:'Replay · tessere',build:()=>tile(id,S)};
    // GUI-080: il cockpit è il centro della pagina; Replay (mappa e comandi), Auto e corsie e Cruscotto ne ripetevano dei pezzi: restano nel catalogo
    const grid=W.grid({id:'replay',catalog,ctx,defaults:['cluster','controls','limits','moments','now','trend','elevation','maneuvers','forces','lane','vehicle'],retire:['player','scene','cockpit']});
    // il replay è già interpolato sul tempo del viaggio: niente passaggi automatici (soft.js), salvo dove riammessi
    const el=h('div.view-replay',{dataset:{soft:'off'}},grid.el,loader(ctx,S));let on=false;
    // tasti: spazio, frecce (±5 s), Maiusc+frecce (manovra o momento), Inizio e Fine
    document.addEventListener('keydown',e=>{
      if(!on||S.state!=='ready'||grid.editing()||!el.getClientRects().length||e.ctrlKey||e.metaKey||e.altKey||e.defaultPrevented)return;
      if(e.target.closest?.('input,textarea,select,[contenteditable],.modal,.sheet,.pet-panel')||document.querySelector('.modal,.sheet'))return;
      const btn=e.target.closest?.('button,a,[role=slider],.leaflet-container,canvas');
      if(e.key===' '&&!e.target.closest?.('button,a')){e.preventDefault();S.toggle();}
      else if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&!(btn&&!btn.matches('button,a'))){e.preventDefault();const d=e.key==='ArrowRight'?1:-1;e.shiftKey?S.step(d):S.seek(S.pos+d*5000);}
      else if(e.key==='Home'&&!btn){e.preventDefault();S.seek(0);}else if(e.key==='End'&&!btn){e.preventDefault();S.seek(S.duration);}
    });
    return {el,session:S,grid,
      show(id,sec=null){
        const fresh=!on;on=true;S.setActive(true);
        if(fresh)grid.show();
        if(id!==S.id||S.state==='idle'||S.state==='error')S.load(id,(sec||0)*1000).then(()=>{if(sec!=null&&S.state==='ready'&&S.id===id)S.play();});
        else if(sec!=null){S.seek(sec*1000,{go:true});}
        else if(fresh){S.emit('load');S.emit('data');S.emit('frame');S.emit('tick');}
      },
      hide(){if(!on)return;on=false;S.setActive(false);grid.hide();},
      update(what){if(what==='car'&&on&&S.id!=null&&S.state==='idle'&&store.device)S.load(S.id);grid.update(what);}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{replay:{create,session,TILES}});
})(globalThis);
