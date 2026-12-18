/* WAVE Next — Fantasma sul percorso abituale nel replay (GUI-095, WI-171, ADR-0157): il replay di oggi affiancato a un altro tuo viaggio sullo stesso percorso.
   Dati: `GET …/trips/{id}/ghosts` (viaggi confrontabili) e `GET …/trips/{id}/ghost-track` (posizioni con tempo dall'inizio e distanza cumulata, sole osservazioni GPS).
   Il fantasma si muove con lo stesso tempo trascorso dalla partenza; il distacco si misura alla stessa distanza percorsa, in frazione del percorso (così due tracce
   di lunghezza un po' diversa arrivano insieme): «+0:42» = sei dietro di 42 s, «−0:15» = sei avanti di 15 s.
   Parte pura in cima (provata in Node: test/frontend/next-ghost.test.cjs), poi il controllo per sessione di replay: `create(S, ctx)` → {button, hud, attachMap, …}. */
(function(root){
  'use strict';
  const HOLD_MS=30000,MAX_KMH=250,HEAD_HALF_MS=1500,HEAD_MIN_M=6,BREAK_MS=3000,END_MS=400;
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lerp=(a,b,f)=>a+(b-a)*f,fin=Number.isFinite;
  const pad=n=>String(n).padStart(2,'0');

  // ============================ parte pura ================================================================================================
  /** Metri tra due punti (piano locale, tratti brevi): la stessa misura del backend. */
  function meters(lat0,lon0,lat1,lon1){const k=Math.cos((lat0+lat1)/2*Math.PI/180);return Math.hypot((lat1-lat0)*111320,(lon1-lon0)*111320*k);}
  /** Traccia confrontabile: tempi crescenti (ms dall'inizio del viaggio), posizione, distanza cumulata (m) e `brk` (1 = inizia una nuova linea). */
  function fromPoints(points){
    const t=[],lat=[],lon=[],d=[],brk=[];
    for(const p of points||[]){
      if(!Array.isArray(p)||![p[0],p[1],p[2],p[3]].every(fin))continue;
      if(t.length&&p[0]<=t[t.length-1])continue;
      t.push(p[0]);lat.push(p[1]);lon.push(p[2]);d.push(p[3]);brk.push(p[4]?1:0);
    }
    if(brk.length)brk[0]=1;
    return {t,lat,lon,d,brk,n:t.length,total:t.length?d[t.length-1]:0};
  }
  /** Dalla risposta di `ghost-track`. */
  const fromBody=body=>fromPoints(body?.points);
  /** Dai fix GPS del viaggio aperto ({t_ms, latitude, longitude, segment_key, boot_id}, `TripReplayModel.gpsFixes`): stessa regola della distanza del backend. */
  function fromFixes(fixes){
    const out=[];let total=0,prev=null;
    for(const f of fixes||[]){
      if(!fin(f?.t_ms)||!fin(f.latitude)||!fin(f.longitude))continue;
      let brk=!prev||f.segment_key!==prev.segment_key||f.boot_id!==prev.boot_id||f.t_ms-prev.t_ms>BREAK_MS;
      if(prev){
        const dt=(f.t_ms-prev.t_ms)/1000;if(dt<=0)continue;
        const step=meters(prev.latitude,prev.longitude,f.latitude,f.longitude);
        if(step/dt*3.6<=MAX_KMH)total+=step;else brk=true;
      }
      out.push([f.t_ms,f.latitude,f.longitude,Math.round(total),brk?1:0]);prev=f;
    }
    return fromPoints(out);
  }
  /** Indice dell'ultimo punto con t <= ms (-1 prima del primo). */
  function floorIndex(tr,ms){let lo=0,hi=tr.n;while(lo<hi){const m=(lo+hi)>>1;if(tr.t[m]<=ms)lo=m+1;else hi=m;}return lo-1;}
  /** Posizione al tempo `ms`: ferma alla partenza prima del primo fix e all'arrivo dopo l'ultimo (`state`); in linea retta tra due fix, anche attraverso un buco breve
      (galleria), ferma prima di un buco lungo o di un salto del ricevitore. */
  function at(tr,ms){
    if(!tr||!tr.n)return null;
    const i=floorIndex(tr,ms);
    if(i<0)return {lat:tr.lat[0],lon:tr.lon[0],d:0,state:'waiting'};
    if(i>=tr.n-1)return {lat:tr.lat[tr.n-1],lon:tr.lon[tr.n-1],d:tr.total,state:'arrived'};
    const dt=tr.t[i+1]-tr.t[i],here={lat:tr.lat[i],lon:tr.lon[i],d:tr.d[i],state:'moving'};
    if(dt>HOLD_MS||meters(tr.lat[i],tr.lon[i],tr.lat[i+1],tr.lon[i+1])/(dt/1000)*3.6>MAX_KMH)return here;
    const f=(ms-tr.t[i])/dt;
    return {lat:lerp(tr.lat[i],tr.lat[i+1],f),lon:lerp(tr.lon[i],tr.lon[i+1],f),d:lerp(tr.d[i],tr.d[i+1],f),state:'moving'};
  }
  /** Direzione di marcia in gradi da nord, dai punti 1,5 s prima e dopo; null se l'auto si è mossa meno di 6 m. */
  function heading(tr,ms){
    const a=at(tr,ms-HEAD_HALF_MS),b=at(tr,ms+HEAD_HALF_MS);if(!a||!b)return null;
    const k=Math.cos((a.lat+b.lat)/2*Math.PI/180),dy=(b.lat-a.lat)*111320,dx=(b.lon-a.lon)*111320*k;
    return Math.hypot(dx,dy)<HEAD_MIN_M?null:(Math.atan2(dx,dy)*180/Math.PI+360)%360;
  }
  /** Quanta parte del percorso (0..1) è stata fatta al tempo `ms`; null se la traccia non ha strada. */
  function progressAt(tr,ms){
    if(!tr||!tr.n||!(tr.total>0))return null;
    const i=floorIndex(tr,ms);
    if(i<0)return 0;if(i>=tr.n-1)return 1;
    return lerp(tr.d[i],tr.d[i+1],(ms-tr.t[i])/(tr.t[i+1]-tr.t[i]))/tr.total;
  }
  /** Primo istante in cui la traccia raggiunge la frazione `p` del percorso. */
  function timeAtProgress(tr,p){
    if(!tr||!tr.n||!(tr.total>0))return null;
    const target=clamp(p,0,1)*tr.total;
    let lo=0,hi=tr.n-1;while(lo<hi){const m=(lo+hi)>>1;if(tr.d[m]>=target)hi=m;else lo=m+1;}
    if(lo===0||tr.d[lo]<=tr.d[lo-1])return tr.t[lo];
    return lerp(tr.t[lo-1],tr.t[lo],(target-tr.d[lo-1])/(tr.d[lo]-tr.d[lo-1]));
  }
  /** Distacco dal fantasma al tempo `ms`: `gap` > 0 = sei dietro (arrivi allo stesso punto più tardi), < 0 = sei avanti. null prima del primo fix o senza strada. */
  function gap(cur,ghost,ms){
    if(!cur?.n||!ghost?.n||!(cur.total>0)||!(ghost.total>0)||ms<cur.t[0])return null;
    const p=progressAt(cur,ms),tg=timeAtProgress(ghost,p);
    return tg===null?null:{gap:ms-tg,p};
  }
  /** m:ss (h:mm:ss oltre l'ora) di una durata in ms. */
  function mmss(ms){const s=Math.round(Math.abs(ms)/1000),h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h?`${h}:${pad(m)}:${pad(s%60)}`:`${m}:${pad(s%60)}`;}
  /** «+0:42» (dietro), «−0:15» (avanti), «0:00» (alla pari, entro un secondo). */
  const formatGap=ms=>Math.abs(ms)<1000?'0:00':`${ms>0?'+':'−'}${mmss(ms)}`;
  const gapWord=ms=>Math.abs(ms)<1000?'alla pari':ms>0?'dietro':'avanti';
  /** Il fantasma scelto: 'fast' (durata minima), 'eco' (consumo minimo, stima), 'manual' (un viaggio dell'elenco). null se non c'è. */
  function pick(data,mode,manualId){
    if(!data?.items?.length)return null;
    const id=mode==='eco'?data.thriftiest_id:mode==='manual'?manualId:data.fastest_id;
    return data.items.some(x=>x.trip_id===id)?id:null;
  }
  /** Il confronto finale. Durate in ms, consumi in l/100 km (stima); la differenza è «tuo − fantasma», quindi positiva = più lento / più consumo. */
  function summary({curMs,ghostMs,curFuel,ghostFuel}){
    const time=fin(curMs)&&fin(ghostMs)?curMs-ghostMs:null,fuel=fin(curFuel)&&fin(ghostFuel)&&ghostFuel>0?curFuel-ghostFuel:null,pct=fuel===null?null:Math.round(fuel/ghostFuel*100);
    return {timeDiff:time,timeText:time===null?'—':Math.abs(time)<1000?'stesso tempo':`${mmss(time)} ${time>0?'più lento':'più veloce'}`,
      fuelDiff:fuel,fuelPct:pct,fuelText:fuel===null?'—':pct===0?'stesso consumo':`${Math.abs(pct)}% ${fuel>0?'in più':'in meno'}`};
  }
  const MODES={fast:'il più veloce',eco:'il più parsimonioso',manual:'scelto da te'};
  /** Linee [[lat, lon], …] della traccia, spezzate dove il GPS si è interrotto. */
  function lines(tr){
    const out=[];let cur=null;
    for(let i=0;i<tr.n;i++){if(tr.brk[i]||!cur){cur=[];out.push(cur);}cur.push([tr.lat[i],tr.lon[i]]);}
    return out.filter(l=>l.length>1);
  }

  // ============================ controllo per sessione di replay =========================================================================
  const SVG='<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16"/><path d="M18 6 26.5 27 18 22.6 9.5 27z"/></svg>';
  const GHOST_ICON='<path d="M6 20.5V11a6 6 0 0112 0v9.5l-2.5-2-2 2-1.5-2-1.5 2-2-2z"/><path d="M9.8 11h.01M14.2 11h.01"/>';
  function create(S,ctx){
    const W=root.WaveNext,{h,icon,fmt,store,toast,settle,get,overlay}=W,TM=()=>root.WaveTripReplayModel;
    W.ICONS.ghost=GHOST_ICON;
    const wide=()=>ctx?.mode==='desktop',tok=(n,d)=>W.tokenColor(n,d);
    const G={phase:'off',data:null,mode:'fast',id:null,manualId:null,message:'',sessionId:null};   // phase: off | asking | none | loading | on
    let token=0,ghost=null,cur=null,tracks=new Map(),dismissed=false,forced=false,head=null,lastGap=null;
    const maps=new Map(),huds=new Set(),buttons=new Set(),listeners=new Set();
    const emit=()=>{for(const f of [...listeners])try{f();}catch(e){console.error(e);}paintButtons();tick();};
    const url=(id,path)=>`/driving/devices/${encodeURIComponent(store.device)}/trips/${id}/${path}`;
    async function ask(path,id){
      for(let n=0;;n++){
        const r=await settle(get(url(id,path)));if(r.ok)return r.value;
        if(n>=1||![502,503,504].includes(r.error?.status))throw r.error;
        await new Promise(x=>setTimeout(x,1500));
      }
    }
    const available=()=>S.state==='ready'&&S.loadedTo===null&&store.device&&S.id!=null;
    const dateText=ms=>{try{const d=new Date(ms);return `${d.toLocaleDateString('it-IT',{weekday:'short',day:'numeric',month:'short'})}, ${d.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'})}`;}catch{return '';}};
    const item=()=>G.data?.items.find(x=>x.trip_id===G.id)||null;
    const setText=(el,t)=>{if(el._t!==t){el._t=t;el.textContent=t;}};

    // ---- stato ----------------------------------------------------------------------------------------------------------------------------
    function reset(){
      token++;ghost=null;cur=null;tracks=new Map();maps.clear();dismissed=forced=false;head=null;lastGap=null;
      Object.assign(G,{phase:'off',data:null,mode:'fast',id:null,manualId:null,message:''});emit();
    }
    async function enable(){
      if(!available()){toast(S.state==='ready'&&S.loadedTo!==null?'Il fantasma non c’è sui viaggi molto lunghi':'Il replay non è ancora pronto');return;}
      if(G.phase==='asking'||G.phase==='loading')return;
      if(G.data){if(G.data.items.length)select(G.mode,G.manualId);else noGhost();return;}
      const my=++token;G.phase='asking';emit();
      try{
        const data=await ask('ghosts',S.id);if(my!==token)return;
        G.data=data;
        if(!data.items?.length){noGhost();return;}
        select('fast');
      }catch(e){if(my!==token)return;G.phase='off';emit();toast(`Fantasma non disponibile: ${e?.message||'errore'}`,true);}
    }
    function noGhost(){G.phase='none';G.message=G.data?.route===false?'Questo viaggio non ha un percorso riconoscibile: niente da confrontare.':'Nessun altro viaggio sullo stesso percorso.';emit();toast(G.message);}
    /** Sceglie il fantasma ('fast', 'eco' o 'manual' con l'id) e ne carica la traccia; se non riesce resta quello di prima. */
    async function select(mode,manual=null){
      const id=pick(G.data,mode,manual);
      if(id===null){toast(mode==='eco'?'Nessun viaggio con un consumo stimato abbastanza affidabile':'Viaggio non disponibile');if(!ghost&&G.phase!=='off'){G.phase='off';emit();}return;}
      const my=++token,prev={mode:G.mode,id:G.id,manual:G.manualId,phase:ghost?'on':'off'};
      Object.assign(G,{mode,id,manualId:mode==='manual'?id:G.manualId,phase:'loading'});emit();
      const back=message=>{Object.assign(G,{mode:prev.mode,id:prev.id,manualId:prev.manual,phase:prev.phase});emit();toast(message,true);};
      try{
        let tr=tracks.get(id);
        if(!tr){tr=fromBody(await ask('ghost-track',id));if(my!==token)return;tracks.set(id,tr);}
        if(!cur)cur=fromFixes(TM().gpsFixes(S.base.rows));
        if(cur.n<2||!(cur.total>0))return back('Questo viaggio non ha posizioni GPS: niente da confrontare');
        if(tr.n<2||!(tr.total>0))return back('Quel viaggio non ha posizioni GPS da seguire');
        ghost=tr;G.phase='on';dismissed=false;forced=false;head=null;
        for(const rec of maps.values())render(rec);
        emit();paintMaps();
      }catch(e){if(my===token)back(`Fantasma non disponibile: ${e?.message||'errore'}`);}
    }
    function disable(){token++;G.phase='off';ghost=null;for(const rec of maps.values())render(rec);emit();}

    // ---- mappa -----------------------------------------------------------------------------------------------------------------------------
    /** La mappa del replay (`{L, map, layer}` di W.createMap e il suo canvas) a ogni costruzione: ridisegna la traccia tenue sotto il percorso e l'auto fantasma. */
    function attachMap(mp,renderer){const rec={mp,renderer,line:null,car:null,arrow:null};maps.set(mp,rec);render(rec);return rec;}
    function render(rec){
      try{rec.line?.remove();rec.car?.remove();}catch{/* già tolti dalla mappa */}
      rec.line=rec.car=rec.arrow=null;
      if(G.phase!=='on'||!ghost)return;
      const {L,layer}=rec.mp,el=h('span.gh-car');el.innerHTML=SVG;rec.arrow=el.firstChild;
      rec.line=L.polyline(lines(ghost),{renderer:rec.renderer,color:tok('--text-2',tok('--muted','#667')),weight:3,opacity:.4,dashArray:'1 7',lineCap:'round',lineJoin:'round',interactive:false}).addTo(layer);
      rec.line.bringToBack?.();
      const p=at(ghost,S.pos);
      rec.car=L.marker([p.lat,p.lon],{icon:L.divIcon({className:'pin-wrap',html:el,iconSize:[30,30],iconAnchor:[15,15]}),interactive:false,keyboard:false,zIndexOffset:800}).addTo(layer);
    }
    function paintMaps(){
      if(G.phase!=='on'||!ghost||!maps.size)return;
      const p=at(ghost,S.pos),hd=heading(ghost,S.pos);
      if(hd!==null)head=head===null?hd:head+(((hd-head+540)%360)-180)*.2;
      for(const rec of maps.values()){
        if(!rec.car||rec.mp.map._animatingZoom)continue;
        rec.car.setLatLng([p.lat,p.lon]);if(head!==null)rec.arrow.style.transform=`rotate(${head.toFixed(1)}deg)`;
        rec.arrow.classList.toggle('is-arrived',p.state==='arrived');
      }
    }

    // ---- confronto: distacco sulla mappa e riepilogo finale --------------------------------------------------------------------------------
    const atEnd=()=>S.state==='ready'&&S.duration>0&&S.pos>=S.duration-END_MS;
    function compare(){
      const it=item(),here=G.data?.this;
      return summary({curMs:S.duration,ghostMs:it?.duration_min!=null?it.duration_min*60000:null,curFuel:here?.l_per_100km,ghostFuel:it?.l_per_100km});
    }
    const summaryShown=()=>forced||(atEnd()&&!dismissed);
    /** Distacco («+0:42 dietro al fantasma») e, a fine replay o a un tocco, il confronto di tempo e consumo. Si monta sopra la mappa. */
    function hud(){
      const n=h('strong.gh-hud__n','—'),word=h('span.gh-hud__w',''),
        chip=h('button.gh-hud__chip',{type:'button','aria-expanded':'false','aria-label':'Confronto con il fantasma',onclick(){if(summaryShown()){forced=false;dismissed=true;}else{forced=true;dismissed=false;}tick();}},icon('ghost'),h('span.gh-hud__v',n,word));
      const sTitle=h('strong.gh-sum__t',''),sBody=h('div.gh-sum__rows'),
        sClose=h('button.icon-btn.gh-sum__x',{type:'button','aria-label':'Chiudi il confronto',onclick(){forced=false;dismissed=true;tick();}},icon('x'));
      const sum=h('div.gh-sum',{hidden:true,role:'group','aria-label':'Confronto con il fantasma'},h('div.gh-sum__h',sTitle,sClose),sBody);
      const el=h('div.gh-hud',{hidden:true},sum,chip);
      huds.add({el,n,word,chip,sum,sTitle,sBody});return el;
    }
    const row=(label,mine,theirs,note,tone)=>h('div.gh-sum__r',h('span.gh-sum__l',label),h('span.gh-sum__m',mine),h('span.gh-sum__g',theirs),h(`span.gh-sum__d${tone?`.gh-${tone}`:''}`,note));
    function paintSum(rec,show){
      rec.sum.hidden=!show;rec.chip.setAttribute('aria-expanded',String(show));if(!show)return;
      const it=item(),here=G.data?.this,c=compare();
      setText(rec.sTitle,`Col viaggio di ${it?dateText(it.start_ms):'—'} (${MODES[G.mode]})`);
      const sig=[G.id,G.mode,S.duration,here?.l_per_100km].join('|');if(rec.sBody._sig===sig)return;rec.sBody._sig=sig;
      const f=v=>v==null?'—':`${fmt.num(v,1)} l/100 km`;
      rec.sBody.replaceChildren(
        h('div.gh-sum__r.gh-sum__r--head',h('span'),h('span.gh-sum__m','tu'),h('span.gh-sum__g','fantasma'),h('span')),
        row('Tempo',mmss(S.duration),it?.duration_min!=null?mmss(it.duration_min*60000):'—',c.timeText,c.timeDiff===null||Math.abs(c.timeDiff)<1000?'':c.timeDiff>0?'bad':'ok'),
        row('Consumo',f(here?.l_per_100km),f(it?.l_per_100km),c.fuelText,c.fuelDiff===null||c.fuelPct===0?'':c.fuelDiff>0?'bad':'ok'),
        h('p.gh-sum__n','Il consumo è una stima del modello, non una misura.'));
    }
    function tick(){
      const on=G.phase==='on'&&!!ghost&&S.state==='ready';
      if(!atEnd())dismissed=false;   // lasciare la fine riarma la comparsa automatica del riepilogo
      lastGap=on?gap(cur,ghost,S.pos):null;const g=lastGap;
      for(const rec of huds){
        rec.el.hidden=!on;if(!on){paintSum(rec,false);continue;}
        setText(rec.n,g?formatGap(g.gap):'—');setText(rec.word,g?gapWord(g.gap):'nessun confronto');rec.chip.title=g?`${gapWord(g.gap)==='alla pari'?'Alla pari':gapWord(g.gap)==='dietro'?'Dietro':'Avanti'}${gapWord(g.gap)==='alla pari'?'':` al fantasma di ${mmss(g.gap)}`}`:'Confronto con il fantasma';
        rec.chip.dataset.tone=!g||Math.abs(g.gap)<1000?'even':g.gap>0?'behind':'ahead';
        paintSum(rec,summaryShown());
      }
    }

    // ---- pulsante e scelta del fantasma ----------------------------------------------------------------------------------------------------
    function paintButtons(){
      const ready=S.state==='ready',busy=G.phase==='asking'||G.phase==='loading',long=ready&&S.loadedTo!==null,none=G.phase==='none',on=G.phase==='on';
      const title=long?'Fantasma: non disponibile sui viaggi molto lunghi':none?`Fantasma: ${G.message}`:on?'Fantasma acceso: scegli un altro viaggio o spegnilo':busy?'Fantasma: cerco i viaggi sullo stesso percorso…':'Fantasma: affianca un tuo altro viaggio sullo stesso percorso';
      for(const b of buttons){
        b.setAttribute('aria-pressed',String(on));b.setAttribute('aria-busy',String(busy));b.classList.toggle('is-none',none||long);b.disabled=!ready;b.title=title;b.setAttribute('aria-label',title);
      }
    }
    function press(){if(G.phase==='on'||G.phase==='loading'){if(G.data?.items.length)chooser();else disable();}else if(G.phase==='none')toast(G.message);else enable();}
    /** Il pulsante «Fantasma»: spento lo accende (con il viaggio più veloce), acceso apre la scelta, dove si spegne. `variant` 'tool' = strumento della mappa del cockpit. */
    function button({variant='icon'}={}){
      const b=h(`button.${variant==='tool'?'cl-tool':'icon-btn'}.gh-btn`,{type:'button','aria-pressed':'false',onclick:press},icon('ghost'));
      buttons.add(b);paintButtons();return b;
    }
    function chooser(){
      if(!G.data?.items.length)return;
      const list=h('div.gh-list',{role:'radiogroup','aria-label':'Viaggi sullo stesso percorso'}),me=h('p.gh-pop__me'),
        box=h('div.gh-pop',h('h3','Fantasma'),h('p.gh-pop__sub','Un altro tuo viaggio sullo stesso percorso: corre accanto al replay con lo stesso tempo dalla partenza, e il distacco si calcola alla stessa distanza percorsa.'),me,list);
      let ov=null;
      const meta=x=>[mmss((x.duration_min||0)*60000),x.distance_km!=null?`${fmt.num(x.distance_km,1)} km`:null,x.l_per_100km?`${fmt.num(x.l_per_100km,1)} l/100 km`:null].filter(Boolean).join(' · ');
      const opt=(x,mode)=>{
        const tags=[x.trip_id===G.data.fastest_id?'il più veloce':null,x.trip_id===G.data.thriftiest_id?'il più parsimonioso':null,x.usable?null:'pochi dati'].filter(Boolean);
        return h('button.gh-opt',{type:'button',role:'radio','aria-checked':String(x.trip_id===G.id&&G.phase!=='off'),onclick(){select(mode,x.trip_id);}},
          h('span.gh-opt__d',dateText(x.start_ms)),h('span.gh-opt__m',meta(x)),tags.length?h('span.gh-opt__t',tags.join(' · ')):null);
      };
      function draw(){
        const {fastest_id:f,thriftiest_id:t,items}=G.data,by=id=>items.find(x=>x.trip_id===id),rows=[];
        if(by(f)){rows.push(h('p.gh-list__h','Scelti per te'),opt(by(f),'fast'));if(by(t)&&t!==f)rows.push(opt(by(t),'eco'));}
        else if(by(t))rows.push(h('p.gh-list__h','Scelti per te'),opt(by(t),'eco'));
        const rest=items.filter(x=>x.trip_id!==f&&x.trip_id!==t);
        if(rest.length)rows.push(h('p.gh-list__h','Tutti gli altri'),...rest.map(x=>opt(x,'manual')));
        list.replaceChildren(...rows);
        const mine=G.data.this;setText(me,`Questo viaggio: ${mmss(S.duration)}${mine?.l_per_100km?` · ${fmt.num(mine.l_per_100km,1)} l/100 km`:''}`);
      }
      draw();listeners.add(draw);
      box.append(h('div.gh-pop__end',h('button.btn.btn--soft',{type:'button',onclick(){ov.close();disable();}},'Spegni il fantasma'),h('button.btn.btn--ghost',{type:'button',onclick(){ov.close();}},'Chiudi')));
      ov=overlay(box,{sheet:!wide(),onClose(){listeners.delete(draw);}});if(wide())ov.box.classList.add('gh-modal');
    }

    S.on({
      load(){if(S.state==='loading'||S.id!==G.sessionId)reset();G.sessionId=S.id;paintButtons();tick();},
      frame(){if(G.phase==='on'&&ghost){paintMaps();if(!S.playing)tick();}},
      tick,
      play:tick
    });
    Object.assign(G,{button,hud,attachMap,press,enable,disable,select,chooser,gap:()=>lastGap,track:()=>ghost,own:()=>cur});
    return G;
  }

  const api={meters,fromPoints,fromBody,fromFixes,at,heading,progressAt,timeAtProgress,gap,mmss,formatGap,gapWord,pick,summary,lines,floorIndex,MODES,create};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveNext=Object.assign(root.WaveNext||{},{ghost:api});
})(globalThis);
