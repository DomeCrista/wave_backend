/* WAVE Next — Auto e Live come griglie di widget (ADR-0131). Le due pagine pescano dallo stesso catalogo: ogni scheda può stare in una o nell'altra,
   spostata e ridimensionata (grid.js). Qui anche il cruscotto della Live e la vista dell'auto che cambia con lo stato (parcheggiata, in viaggio, attenzione). */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts,toast}=W,M=root.WaveAppModel,C=root.WaveCostsModel,B=W.b;
  const wide=ctx=>ctx.mode==='desktop';
  const GLYPH={'fa-gas-pump':'fuel','fa-square-parking':'pin','fa-wand-magic-sparkles':'spark','fa-wrench':'wrench','fa-calendar-week':'calendar','fa-road':'route','fa-droplet':'fuel','fa-euro-sign':'euro','fa-tag':'euro','fa-bell':'bell'};
  const HASH={'#costi':'spese/fuel','#viaggi':'trips','#altro':'more','#notifiche':'notifications'};
  const empty=B.empty;
  const LM=()=>root.LiveModel;
  const num=(v,d=0)=>fmt.num(v,d);


  // ---- cruscotto ----------------------------------------------------------------------------------------------------------------
  const SEGS=30,ARC={r:128,from:135,sweep:270,max:200};
  const LIVE_GLIDE_MS=300;   // strumenti della Live: tempo massimo per arrivare al dato nuovo (ADR-0139, aggiornamento 2026-12-03)
  const polar=(cx,cy,r,a)=>[cx+r*Math.cos(a*Math.PI/180),cy+r*Math.sin(a*Math.PI/180)];
  const arcPath=(cx,cy,r,a0,a1)=>{const [x0,y0]=polar(cx,cy,r,a0),[x1,y1]=polar(cx,cy,r,a1);return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1-a0>180?1:0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;};
  const svgEl=(n,a)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',n);for(const k in a)e.setAttribute(k,a[k]);return e;};

  /** Arco della velocità (cruscotto della Live e del Replay): `set(km/h | null)`. */
  /** Arco del tachimetro (0–200 km/h). Con `max`, `step` e `label` diventa un altro strumento (il contagiri del cockpit: 0–6000, etichette in migliaia). */
  /** Arco del tachimetro. `limit` (cockpit, GUI-101): tacca sul limite e tratto oltre il limite colorato col margine; svg.limit(kmh|null, livello). */
  function speedArc({max=ARC.max,step=40,label=String,zones=[.62,.8],limit=false}={}){
    const svg=svgEl('svg',{viewBox:'0 8 300 250',class:'cp-arc','aria-hidden':'true'}),R=ARC.r,end=ARC.from+ARC.sweep,d=arcPath(150,150,R,ARC.from,end);
    const track=svgEl('path',{class:'cp-arc__track',d,pathLength:100}),val=svgEl('path',{class:'cp-arc__val',d,pathLength:100,'stroke-dasharray':'0 100'});
    svg.append(track,val);
    const over=limit?svgEl('path',{class:'cp-arc__over',d,pathLength:100,'stroke-dasharray':'0 100'}):null,notch=limit?svgEl('path',{class:'cp-arc__lim',d:''}):null;
    if(limit)svg.append(over,notch);
    for(let k=0;k<=max;k+=step){const [x0,y0]=polar(150,150,R+14,ARC.from+ARC.sweep*k/max),t=svgEl('text',{x:x0.toFixed(1),y:(y0+4).toFixed(1),'text-anchor':'middle',class:'cp-arc__tick'});t.textContent=label(k);svg.append(t);}
    const frac=v=>Math.max(0,Math.min(1,(v||0)/max));let cur=0,lim=null,hot=false;
    const paintOver=()=>{if(!over)return;const p=frac(cur),p0=lim===null?null:frac(lim);
      over.setAttribute('stroke-dasharray',p0===null||!hot||p<=p0?'0 100':`0 ${(p0*100).toFixed(2)} ${((p-p0)*100).toFixed(2)} 100`);};
    svg.set=v=>{cur=v||0;const p=frac(v);val.setAttribute('stroke-dasharray',`${(p*100).toFixed(1)} 100`);val.dataset.zone=p>zones[1]?'hi':p>zones[0]?'mid':'lo';paintOver();};
    svg.limit=(kmh,level='none')=>{
      if(!notch)return;lim=Number.isFinite(kmh)&&kmh>0?kmh:null;hot=level==='warn'||level==='bad';over.dataset.level=level;
      if(lim===null)notch.setAttribute('d','');
      else{const a=ARC.from+ARC.sweep*frac(lim),[x0,y0]=polar(150,150,R-13,a),[x1,y1]=polar(150,150,R+10,a);notch.setAttribute('d',`M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}`);}
      notch.dataset.level=level;paintOver();
    };
    return svg;
  }
  function cockpit(ctx){
    const dot=h('span.dot'),state=h('strong','In collegamento…'),age=h('span.muted.small'),dev=h('span.chip',{hidden:true}),shareBtn=W.share.button('Condividi la diretta',()=>W.share.open(ctx)),
      banner=h('div.live-banner',{hidden:true},icon('clock'),h('span'));
    // fascia dei giri: 30 segmenti che si accendono da sinistra; gli ultimi si colorano come la zona rossa
    const segs=Array.from({length:SEGS},(_,i)=>h(`i${i>=SEGS*.78?(i>=SEGS*.9?'.is-red':'.is-amber'):''}`));
    const rpmVal=h('strong','—'),rpmBar=h('div.cp-rpm__bar',{role:'img','aria-label':'Giri motore'},segs);
    const svg=speedArc();
    const softArc=W.soft.drive(v=>svg.set(v),{max:LIVE_GLIDE_MS}),softRpm=W.soft.drive(v=>{const lit=Math.round((v||0)/100*SEGS);if(softRpm.lit!==lit){softRpm.lit=lit;segs.forEach((s,i)=>s.classList.toggle('on',i<lit));}},{max:LIVE_GLIDE_MS});
    const speed=h('strong.cp-speed__n','0'),gear=h('strong','—'),advice=h('span.cp-advice',{hidden:true});
    const center=h('div.cp-speed',svg,h('div.cp-speed__in',speed,h('span.cp-speed__u','km/h'),h('div.cp-gear',h('span','Marcia'),gear,advice)));
    const fuelPct=h('strong','—'),fuelBar=h('div.meter.cp-fuel',h('i')),fuelSub=h('span.muted.small','—'),tempV=h('strong','—'),rateV=h('strong','—'),rangeV=h('strong','—');
    const left=h('div.cp-side',h('div.cp-stat',h('span.cp-stat__k',icon('fuel'),'Carburante'),fuelPct,fuelBar,fuelSub),h('div.cp-stat',h('span.cp-stat__k',icon('route'),'Autonomia'),rangeV,h('span.muted.small','dal computer di bordo')));
    const right=h('div.cp-side',h('div.cp-stat',h('span.cp-stat__k',icon('thermo'),'Esterna'),tempV,h('span.muted.small','temperatura')),h('div.cp-stat',h('span.cp-stat__k',icon('pulse'),'Consumo ora'),rateV,h('span.muted.small','stima')));
    const tells=h('div.cp-tells'),tell=(ic,label,s)=>h('span.tell',{dataset:{state:s}},icon(ic),label);
    const el=h('section.card.cockpit',{dataset:{softMax:String(LIVE_GLIDE_MS)}},
      h('div.cp-top',h('div.row',dot,state,age),h('span.grow'),dev,shareBtn),banner,
      h('div.cp-rpm',h('div.cp-rpm__k',h('span','Giri motore'),h('span',rpmVal,' giri/min')),rpmBar),
      h('div.cp-main',{dataset:{fit:'scale'}},left,center,right),tells);
    let active=false;
    function draw(){
      const snap=store.live.snapshot,v=store.liveView(),now=Date.now();
      dot.className=`dot${v.online?' is-live':''}`;el.classList.toggle('is-off',!!snap&&!v.online);
      state.textContent=snap?(v.online?'In diretta':'Auto spenta'):store.device?'In collegamento…':'Nessuna auto collegata';
      age.textContent=snap?`ultimo dato ${M.ago(snap.last_seen_ms,now)}`:'';dev.hidden=!store.device;shareBtn.hidden=!v.online;dev.textContent=store.device||'';
      banner.hidden=!(snap&&!v.online);if(!banner.hidden)banner.lastChild.textContent=`Dati salvati: ${v.status}. Vedi gli ultimi valori ricevuti.`;
      speed.textContent=v.speed==null?'—':String(v.speed);el.classList.toggle('is-stale',v.speed!=null&&!v.speedFresh);
      softArc(v.speed);
      softRpm(v.rpmPercent||0);rpmVal.textContent=v.rpm==null?'—':num(v.rpm);
      gear.textContent=v.gear==null?'—':String(v.gear);advice.hidden=!v.advice;if(v.advice)advice.replaceChildren(icon(v.advice==='up'?'up':'down'),String(v.advised));
      const f=v.fuel;fuelPct.textContent=f?`${num(f.percent)} %`:'—';fuelBar.firstChild.style.setProperty('--w',`${f?Math.max(0,Math.min(100,f.percent)):0}%`);fuelBar.classList.toggle('is-low',!!f&&f.percent<15);
      fuelSub.textContent=f?.liters!=null?`${num(f.liters,1)} L nel serbatoio`:'livello non disponibile';
      rangeV.textContent=v.range!=null?`${num(v.range)} km`:'—';tempV.textContent=v.temp!=null?`${num(v.temp,1)} °C`:'—';rateV.textContent=v.trip?.rate!=null?`${num(v.trip.rate,1)} L/h`:'—';
      // spie: si accendono solo quando c'è qualcosa da sapere
      const open=/^Aperte/.test(v.doors||''),beltOff=/^Cintura non/.test(v.belts||''),low=!!f&&f.percent<15,any=open||beltOff||low;
      tells.replaceChildren(...[open?tell('door',v.doors,'warn'):tell('door',v.doors||'Porte: n.d.',v.doors?'ok':'off'),beltOff?tell('belt',v.belts,'bad'):tell('belt',v.belts||'Cinture: n.d.',v.belts?'ok':'off'),
        low?tell('fuel','Riserva','bad'):null,any?null:h('span.tell.tell--calm',{dataset:{state:snap?'ok':'off'}},icon('check'),snap?'Nessun avviso':'In attesa dei dati')].filter(Boolean));
    }
    return {el,update(what){if(active&&['live','live-tick','car'].includes(what))draw();},show(){active=true;store.startLive();draw();},hide(){active=false;store.stopLive();}};
  }

  // ---- schede dei dati dell'auto (le «card» della home) -----------------------------------------------------------------------------
  /** Barre delle tessere che il modello condiviso con il sito classico non dà: speso del mese rispetto alla previsione, avanzamento della prossima scadenza. */
  const LEVEL_ORDER={overdue:0,soon:1,ok:2};
  function extraMeter(id,d){
    if(id==='month'){const f=d.forecast,a=f?.actual?.cost,t=f?.forecast?.cost;return a!=null&&t>0?{percent:a/t*100,tone:'ok'}:null;}
    if(id==='maint'){
      const next=(d.maint?.items||[]).filter(i=>i.level in LEVEL_ORDER).sort((a,b)=>LEVEL_ORDER[a.level]-LEVEL_ORDER[b.level]||(b.progress||0)-(a.progress||0))[0];
      return next&&Number.isFinite(next.progress)?{percent:Math.min(100,next.progress*100),tone:next.level==='overdue'?'bad':next.level==='soon'?'warn':null}:null;
    }
    return null;
  }
  function tileWidget(ctx,id){
    const body=h('div'),el=h('div.wtile');el.append(body);
    const data=()=>({car:store.data.car,forecast:store.data.forecast,maint:store.data.maint,summary:store.data.summary,notes:store.data.notes});
    function draw(){
      const meta=M.TILES[id],c=M.tileContent(id,data(),Date.now(),navigator.userAgent,{forecastView:C.forecastView}),link=c.href&&!c.disabled;
      const attrs={class:`card tile${c.low?' is-low':''}`,dataset:{tile:id,...(c.level?{level:c.level}:{})}};let tag='div';
      if(link){tag='a';if(c.href[0]==='#'){attrs.href=ctx.href(HASH[c.href]||'home');}else{attrs.href=c.href;attrs.target='_blank';attrs.rel='noopener';}}
      const extra=c.percent===undefined?extraMeter(id,data()):null;
      el.replaceChildren(h(tag,attrs,B.kpi({icon:GLYPH[meta.glyph]||'pulse',label:meta.label,value:c.value,sub:c.sub,valueId:`tile-${id}-value`,subId:`tile-${id}-sub`}),
        c.percent!==undefined?B.meter(c.percent,{low:c.low,id:`tile-${id}-bar`}):extra?B.meter(extra.percent,{tone:extra.tone,id:`tile-${id}-bar`}):null));
      // il contenitore della scheda è lo stesso della griglia: la scheda interna lo riempie
      el.firstChild.classList.add('wcard');
    }
    draw();
    return {el:h('div.wrapcard',el),update(what){if(['car','system','forecast','summary','maint','notes'].includes(what))draw();}};
  }
  // misure della Live, una per scheda (stesse del cruscotto, ma componibili)
  const LIVE_TILES={
    'l-fuel':{title:'Carburante in viaggio',icon:'fuel',about:'Livello e litri nel serbatoio',f:v=>[v.fuel?`${num(v.fuel.percent)} %`:'—',v.fuel?.liters!=null?`${num(v.fuel.liters,1)} L nel serbatoio`:'livello non disponibile',v.fuel?.percent??null,v.fuel&&v.fuel.percent<15?'warn':null]},
    'l-range':{title:'Autonomia',icon:'route',about:'Chilometri che puoi ancora fare',f:v=>[v.range!=null?`${num(v.range)} km`:'—','dal computer di bordo']},
    'l-rate':{title:'Consumo ora',icon:'pulse',about:'Litri all\'ora, stima',f:v=>[v.trip?.rate!=null?`${num(v.trip.rate,1)} L/h`:'—','stima']},
    'l-temp':{title:'Temperatura',icon:'thermo',about:'Temperatura esterna',f:v=>[v.temp!=null?`${num(v.temp,1)} °C`:'—','esterna']},
    'l-dist':{title:'Distanza viaggio',icon:'route',about:'Chilometri del viaggio in corso',f:v=>[v.trip?.distanceKm!=null?`${num(v.trip.distanceKm,1)} km`:'—','viaggio in corso']},
    'l-time':{title:'Durata viaggio',icon:'clock',about:'Da quanto sei partito',f:v=>[v.trip?.duration||'—','viaggio in corso']},
    'l-l100':{title:'Consumo medio',icon:'fuel',about:'Litri ogni 100 km nel viaggio',f:v=>[v.trip?.l100!=null?`${num(v.trip.l100,1)} L/100 km`:'—','stima']},
    // GUI-099: la modalità scelta col selettore (0x56E), come nella scheda del viaggio
    'l-mode':{title:'Modalità di guida',icon:'knob',about:'Eco, Normale o Sport, dal selettore dell’auto',f:v=>{const k=v.trip?.mode,t={ECO:'Eco',NORMAL:'Normale',SPORT:'Sport'}[k];return [t||'—',t?'scelta col selettore':'non disponibile',null,k==='SPORT'?'warn':null];}},
    'l-used':{title:'Carburante usato',icon:'fuel',about:'Litri consumati nel viaggio',f:v=>[v.trip?.liters!=null?`${num(v.trip.liters,2)} L`:'—','stima']}};
  function liveTile(ctx,id){
    const d=LIVE_TILES[id],el=B.tile({tile:id,icon:d.icon,label:d.title});
    const draw=()=>{const [a,b,p,t]=d.f(store.liveView());el.set(a,b,p??null,t??null);};
    return {el,update(what){if(['live','live-tick','car'].includes(what))draw();},show(){store.startLive();draw();},hide(){store.stopLive();}};
  }

  function streamCard(ctx){
    const s=charts.streamChart({width:wide(ctx)?560:340,height:wide(ctx)?170:140,seconds:60,series:[{color:'var(--chart-1)',max:240},{color:'var(--chart-3)',max:7000}]});
    const el=B.card({title:'Ultimi 60 secondi',icon:'chart',action:h('div.legend',h('span',h('i'),'Velocità'),h('span',h('i',{style:{background:'var(--chart-3)'}}),'Giri motore'))},B.chart(s));
    const flow=charts.flow(s);
    return {el,update(what){if(what==='live'){const v=store.liveView();if(store.live.snapshot&&v.online)s.push([v.speed,v.rpm],Date.now());}if(what==='live-tick')flow.tick();},show(){store.startLive();flow.start();},hide(){flow.stop();store.stopLive();}};
  }

  function tripCard(){
    const el=B.card({title:'Viaggio in corso',icon:'route'});
    function draw(){const v=store.liveView(),t=v.trip;B.fill(el,B.stat({title:t?.title||'—'}),B.kv([['Modalità',t?.mode&&t.mode!=='Non disponibile'?t.mode:null],['Posizione',v.position?`${v.position.lat.toFixed(4)}, ${v.position.lon.toFixed(4)}`:null]]));}
    draw();
    return {el,update(what){if(['live','car'].includes(what))draw();},show(){store.startLive();draw();},hide(){store.stopLive();}};
  }
  function maneuversCard(ctx){
    const el=B.card({title:'Manovre recenti',icon:'gforce'});let at=0,alive=false;
    async function load(){
      if(!store.device||Date.now()-at<10000)return;at=Date.now();
      const r=await W.settle(W.get(`/driving/devices/${encodeURIComponent(store.device)}/maneuvers?limit=6`));if(!r.ok||!alive)return;
      const items=r.value.items||[];
      B.fill(el,items.length?B.list(items.map(i=>W.pages.maneuverRow(ctx,i,it=>W.pages.maneuverPick(ctx,it)))):empty('pulse','Nessuna manovra registrata.'));
    }
    return {el,update(what){if(alive&&['live','car'].includes(what))load();},show(){alive=true;at=0;load();},hide(){alive=false;}};
  }
  function mapCard(ctx){
    const mapEl=h('div.map',{role:'img','aria-label':'Mappa della posizione'}),note=h('span.muted.small'),el=B.card({title:'Mappa',icon:'map',action:note,cls:'.map-card'},mapEl);
    return {el,...liveMap(mapEl,t=>{note.textContent=t;})};
  }
  /** Mappa della Live (scheda «Mappa» e cockpit): in viaggio il percorso fatto e la posizione, altrimenti dove è parcheggiata. `say(testo)` riceve la nota. */
  function liveMap(mapEl,say){
    const note={set textContent(t){say(t);}};
    let active=false,map=null,mapP=null,sig=null,fitted=false,viewKey=null,mark=null,tail=null,base=null,at=null;
    // «Segui» (cockpit, GUI-079): spento di base, così la scheda «Mappa» resta com'era; acceso, la mappa scorre sotto l'auto. Trascinare lo spegne.
    let follow=false,onFollow=()=>{},course=null,lastPos=null,lastEnd=0,endT=0;
    function pan(p){
      const m=map?.map,s=m?.getSize();if(!s?.x)return;
      // mappa appena creata e senza vista: prima la si mette sull'auto (spostarla darebbe errore e la lascerebbe vuota, nera nel cockpit)
      if(!m._loaded){m.setView(p,Math.max(16,m.getZoom()||16),{animate:false});return;}
      const c=m.latLngToContainerPoint(p),dx=c.x-s.x/2,dy=c.y-s.y/2,d=Math.hypot(dx,dy);if(d<.6)return;
      if(d>Math.max(s.x,s.y)*.75){m.setView(p,m.getZoom(),{animate:false});return;}
      m._rawPanBy(map.L.point(dx,dy));m.fire('move');
      const now=performance.now();if(now-lastEnd>350){lastEnd=now;m.fire('moveend');}
      clearTimeout(endT);endT=setTimeout(()=>m.fire('moveend'),400);
    }
    function setFollow(on){follow=!!on;onFollow(follow);const p=at||lastPos;if(follow&&map&&p)map.map.setView(p,Math.max(16,map.map.getZoom()||16),{animate:false});}
    // la posizione scorre fra due dati vicini; un salto (più di 400 m, altro viaggio) è di colpo
    const glide=W.soft.drive(p=>{at=p;if(!p||!mark)return;mark.setLatLng(p);if(tail)tail.setLatLngs(base?[base,p]:[]);if(follow)pan(p);},{far:(a,b)=>Math.hypot((a[0]-b[0])*111320,(a[1]-b[1])*111320*Math.cos(a[0]*Math.PI/180))>400});
    async function drawMap(){
      const v=store.liveView(),snap=store.live.snapshot,parking=store.data.car?.parking,boot=snap?.boot_id,trip=snap?.trip_number,driving=!!(v.online&&v.position&&boot!=null&&trip!=null),key=driving?`${boot}/${trip}`:'park';
      if(driving){const T=store.live.track;if(T.key!==key){T.key=null;T.points=[];}store.loadTrack(boot,trip).then(ok=>{if(ok&&active)drawMap();});}
      const here=v.position?[v.position.lat,v.position.lon]:null,pk=parking&&Number.isFinite(Number(parking.latitude))&&Number.isFinite(Number(parking.longitude))?[Number(parking.latitude),Number(parking.longitude)]:null;
      const track=driving?store.live.track.points:[],last=driving?here:(pk||here);
      if(!last){note.textContent='Posizione non disponibile';return;}
      note.textContent=driving?'Percorso fatto e posizione attuale':"Ultima posizione dell'auto";
      lastPos=last;if(driving&&Number.isFinite(v.position?.course)&&!(v.speedFresh&&v.speed!=null&&v.speed<3))course=v.position.course;
      const s=`${key}|${track.length}|${last.join(',')}`;if(sig===s)return;
      try{
        mapP=mapP||W.createMap(mapEl);map=await mapP;if(!active)return;sig=s;map.layer.clearLayers();
        if(!map.dragOff){map.dragOff=true;map.map.on('dragstart',()=>{if(follow)setFollow(false);});}
        const cs=getComputedStyle(document.documentElement),tok=(n,d)=>cs.getPropertyValue(n).trim()||d,accent=tok('--accent','#0782a2'),okc=tok('--ok','#0f9d74'),badc=tok('--bad','#d63a43'),line=[...track];
        if(driving&&(!line.length||line[line.length-1][0]!==last[0]||line[line.length-1][1]!==last[1]))line.push(last);
        if(viewKey!==key){glide.stop();at=null;}
        const here0=at||last,body=line.length>1&&driving?line.slice(0,-1):line;base=driving&&line.length>1?line[line.length-2]:null;
        if(body.length>1)map.L.polyline(body,{color:accent,weight:5,opacity:.95,lineJoin:'round'}).addTo(map.layer);
        tail=base?map.L.polyline([base,here0],{color:accent,weight:5,opacity:.95,lineJoin:'round'}).addTo(map.layer):null;
        if(driving&&line.length>1)map.L.circleMarker(line[0],{radius:6,color:'#fff',weight:2,fillColor:okc,fillOpacity:1}).addTo(map.layer);
        mark=map.L.circleMarker(here0,{radius:9,color:'#fff',weight:3,fillColor:driving?accent:badc,fillOpacity:1}).addTo(map.layer).bindTooltip(driving?'Posizione attuale':'Ultima posizione');glide(last);
        map.map.invalidateSize();
        if(follow){if(viewKey!==key){map.map.setView(here0,Math.max(16,map.map.getZoom()||16),{animate:false});viewKey=key;}}
        else if(viewKey!==key||(line.length>1&&!fitted&&driving)){if(driving&&line.length>1){map.map.fitBounds(map.L.latLngBounds(line),{padding:[24,24],maxZoom:17});fitted=true;}else{map.map.setView(last,16);fitted=false;}viewKey=key;}
        else if(!map.map.getBounds().contains(last))map.map.panTo(last);
      }catch{if(!map){mapP=null;mapEl.hidden=true;note.textContent='Mappa non disponibile';}}
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>map?.map.invalidateSize()).observe(mapEl);
    return {update(what){if(active&&['live','car'].includes(what))drawMap();},show(){active=true;drawMap();setTimeout(()=>map?.map.invalidateSize(),60);},hide(){active=false;},resize(){map?.map.invalidateSize();},
      setFollow,follow:()=>follow,onFollow:f=>{onFollow=f;},heading:()=>course,zoom:d=>map?.map.setZoom(map.map.getZoom()+d)};
  }

  // ---- cockpit (GUI-076, GUI-080): quadro strumenti con l'auto 3D sulla strada, le corsie viste dalla telecamera e la mappa -------------------------
  // La scena è quella del Replay (replay-scene.js): stesso asfalto, stesse linee, stessa luce. La strada (live-road.js, GUI-082) curva come quella vera
  // (curvatura della telecamera, o dello sterzo in movimento) e scorre con la velocità; le linee vengono dalla telecamera.
  /** La scena del Replay guidata dalla diretta: la strada avanza solo quando si vede e l'auto si muove. */
  function liveScene(host,ctx){
    const scene=W.replayScene(host,{quality:wide(ctx)?'alta':'media',alive:true}),road=W.liveRoad.create();let on=false,raf=0,t0=0,fed=false;
    const feed=()=>{if(!fed&&scene.ready()){fed=true;scene.setModel({path:road.path,lanes:road.lanes,mans:[]});}};
    function loop(now){
      raf=0;if(!on||document.hidden)return;feed();
      const dt=t0?Math.min(.1,(now-t0)/1000):0;t0=now;road.advance(dt);if(scene.ready())scene.frame(0);
      if(road.moving())raf=requestAnimationFrame(loop);else t0=0;
    }
    const kick=()=>{if(on&&!raf)raf=requestAnimationFrame(loop);};
    // meteo di adesso dove è l'auto (come la scheda Auto, ADR-0133): pioggia e asfalto bagnato anche nella scena della Live; ogni 15 minuti
    let wxAt=0,wxNow=null;
    async function weather(){if(Date.now()-wxAt<900000)return;wxAt=Date.now();const r=await W.settle(W.get(store.withDevice('/api/app/weather')));if(r.ok){wxNow=r.value?.weather||null;scene.setWeather(wxNow);}}
    for(const ev of ['wave:skin','wave:theme'])document.addEventListener(ev,()=>requestAnimationFrame(()=>scene.recolor()));
    document.addEventListener('visibilitychange',kick);
    return {
      update(st,speed,lanes){
        road.set({speedKmh:speed,lanes,steerDeg:st?.steering??null});
        // come nel Replay: niente simboli sopra il tetto e linee per i soli riflessi (quelle vere le disegna la scena)
        if(st){st.geo=null;st.belts={};const side=q=>q?.distance!=null?{distance:q.distance,type:q.type,valid:false,curvature:null,curvatureRate:null,heading:null}:{distance:null,type:0,valid:false};
          st.lanes={left:side(lanes?.left),right:side(lanes?.right),leftOuter:null,rightOuter:null};scene.update(st);}
        kick();
      },
      // direzione di marcia dal GPS (gradi da nord, null = non nota): orienta il vento della scena e la freccia del vento
      heading(deg){scene.setHeading(deg);},weather:()=>wxNow,
      show(){on=true;kick();weather();},hide(){on=false;}};
  }
  const laneNote=L=>{
    const f=x=>x?.distance!=null?`${num(Math.max(0,Math.abs(x.distance)-.85),1)} m`:null,l=f(L?.left),r=f(L?.right);
    return l&&r?`Linee: sinistra a ${l}, destra a ${r}`:l?`Vista solo la linea sinistra, a ${l}`:r?`Vista solo la linea destra, a ${r}`:'Nessuna linea vista dalla telecamera';
  };
  function clusterCard(ctx){
    // «Condividi la diretta» (WI-149, GUI-098): nel cockpit della Live, accanto allo schermo intero; visibile solo con un viaggio in corso
    const shareBtn=W.share.button('Condividi la diretta',()=>W.share.open(ctx),'.cl-tool.cl-fs');shareBtn.hidden=true;
    const C=W.cluster({title:'Cockpit',about:'Velocità, giri, auto 3D con le corsie e mappa della diretta',extra:shareBtn}),scene=liveScene(C.view,ctx);
    const mapEl=h('div.map',{role:'img','aria-label':'Mappa della posizione'});C.map.append(mapEl);const map=liveMap(mapEl,()=>{});C.onResize(()=>map.resize());
    map.setFollow(true);C.bindMap(map);
    // la diretta arriva circa una volta al secondo: aghi e numeri vanno al dato nuovo in LIVE_GLIDE_MS (non scorrono fino al dato dopo: sarebbe ~1 s di ritardo)
    const G={max:LIVE_GLIDE_MS};
    let sp=null,rp=null;const softSpeed=W.soft.drive(v=>{sp=v;C.needles(sp,rp);},G),softRpm=W.soft.drive(v=>{rp=v;C.needles(sp,rp);},G);
    // freno (bar), acceleratore e volante scorrono anche loro fra due dati (GUI-081); null passa subito
    let stopText=null;
    const softBrake=W.soft.drive(bar=>{const br=bar==null?null:LM()?.brakeReading?.(bar);C.set({brake:br||{text:stopText}});},G),softPedal=W.soft.drive(p=>C.set({pedal:p}),G),softSteer=W.soft.drive(s=>C.set({steer:s}),G);
    let on=false,course=null;
    function draw(){
      const s=store.live.snapshot,L=LM();
      if(!s?.publish||!L){
        shareBtn.hidden=true;softSpeed(null);softRpm(null);stopText=null;softBrake(null);softPedal(null);softSteer(null);C.set({gear:null,advice:null,fuel:null,stale:false});C.setLanes({});C.setLimit(null);C.setWind(null);C.setNote('');scene.update(null,0,null);
        C.setStatus({tone:'off',label:store.device?'In attesa':'Nessuna auto',detail:store.device?'dei dati dall’auto':'collegata'});return;
      }
      const online=!!s.online,elapsed=Date.now()-store.live.at,v=store.liveView(),sig=L.vehicleSignals(s.publish,elapsed,online);
      const ped=L.quality(s.publish.measurements?.find(m=>m.signal_id===5),elapsed,online),br=L.brakeReading?.(sig.brakeBar??null),stop=sig.lights?.stop||'';
      shareBtn.hidden=!online;softSpeed(v.speedFresh?v.speed:null);softRpm(v.rpm);
      stopText=/^Accesi$/.test(stop)?'Premuto':/^Spenti$/.test(stop)?'Rilasciato':null;
      softBrake(br?br.bar:null);softPedal(ped.fresh?ped.value:null);softSteer(sig.steeringDeg??null);
      C.set({gear:v.gear,advice:online&&v.advice?{arrow:v.advice,advised:v.advised}:null,fuel:W.rm.instantFuel(v.trip?.rate,v.speedFresh?v.speed:null,true),stale:!online});
      // limite letto dalla telecamera (WI-173): l'ultimo del viaggio in corso, solo in linea e per lo stesso viaggio
      const ct=s.current_trip,sameTrip=ct&&String(ct.boot_id)===String(s.boot_id)&&ct.trip_number===s.trip_number;
      const SL=W.speedlimit.live(store);
      C.setLimit(online&&sameTrip?ct.speed_limit:null,{margin:SL.margin,next:W.speedlimit.learnedShort(SL.learned)});
      C.setNote(online?laneNote(sig.lanes):v.status);C.setLanes({left:online&&sig.lanes?.left?.distance!=null,right:online&&sig.lanes?.right?.distance!=null});
      C.setStatus({tone:online?'live':'off',label:online?'In diretta':'Non in linea',detail:s.last_seen_ms?M.ago(s.last_seen_ms,Date.now()):''});
      let st=null;try{st=L.carState(L.currentTrip(s,elapsed,online));}catch{st=null;}
      // vento rispetto all'auto (GUI-101): direzione del GPS quando l'auto si muove (ferma resta l'ultima vista: è parcheggiata lì)
      if(online&&Number.isFinite(v.position?.course)&&!(v.speedFresh&&v.speed!=null&&v.speed<3))course=v.position.course;else if(!online)course=null;
      scene.heading(course);const wx=scene.weather(),A=root.WaveCarAtmos;C.setWind(wx&&A?.windRel?A.windRel(wx,course):null);
      scene.update(st,online&&v.speedFresh?v.speed:0,online?sig.lanes:null);
    }
    return {el:C.el,update(what){map.update(what);if(on&&['live','live-tick','car'].includes(what))draw();},
      show(){on=true;store.startLive();map.show();scene.show();draw();},hide(){on=false;store.stopLive();map.hide();scene.hide();C.close();},resize(){map.resize();}};
  }

  // ---- schede di riepilogo (le altre card della home) ------------------------------------------------------------------------------
  function lastTripCard(ctx){
    // le azioni della scheda stanno nell'intestazione (standard), così il corpo è solo il viaggio
    const el=B.card({title:'Ultimo viaggio',icon:'route',action:h('a.btn.btn--ghost.btn--sm',{href:ctx.href('trips')},'Tutti')});
    const draw=()=>{const t=[...store.allTrips()].sort((a,b)=>b.start_ms-a.start_ms)[0];B.fill(el,t?B.list(W.views.tripRowEl(t,ctx)):empty('route','Nessun viaggio recente.'));};
    draw();return {el,update(what){if(['summary','car','favorites'].includes(what))draw();}};
  }
  function maintCard(ctx){
    const el=B.card({title:'Scadenze',icon:'wrench',action:h('a.btn.btn--ghost.btn--sm',{href:ctx.href('spese/maint')},'Apri')});
    const draw=()=>{const items=(store.data.maint?.items||[]).filter(i=>['overdue','soon'].includes(i.level)).slice(0,4);
      B.fill(el,items.length?B.list(items.map(i=>B.row({icon:'wrench',tone:i.level==='overdue'?'bad':null,title:i.name,sub:M.maintenanceTile({items:[i]}).sub}))):empty('check','Nessuna scadenza vicina.'));};
    draw();return {el,update(what){if(what==='maint')draw();}};
  }
  function notesCard(ctx){
    const el=B.card({title:'Novità',icon:'bell',action:h('a.btn.btn--ghost.btn--sm',{href:ctx.href('notifications')},'Tutte')});
    const draw=()=>{const notes=(store.data.notes?.items||[]).slice(0,3);
      B.fill(el,notes.length?B.list(notes.map(n=>B.row({icon:'bell',title:n.rule_name,sub:n.message,sideSub:M.ago(n.created_at_ms,Date.now())}))):empty('bell','Nessuna notifica.'));};
    draw();return {el,update(what){if(what==='notes')draw();}};
  }

  // ---- la vista dell'auto: cambia con lo stato (parcheggiata, in viaggio, attenzione) -----------------------------------------------------
  /** Stati: park (ferma, tutto bene), drive (in viaggio), warn (attenzione), crit (critico), none (nessun dato). */
  const heroState=(status,loaded)=>!loaded?'none':status.driving?'drive':status.level==='critical'?'crit':status.level==='warning'?'warn':'park';
  // Meteo e luci della scena (GUI-064, WI-147, ADR-0133): il meteo di adesso dove l'auto è stata vista l'ultima volta; luci dalla Live in viaggio.
  // Anteprima: luci e cielo scelti a mano, solo in questa pagina (all'auto non arriva nessun comando).
  const AT=()=>root.WaveCarAtmos;
  const FX_LIGHTS=[['left','Freccia sx'],['right','Freccia dx'],['hazard','Emergenza'],['stop','Stop'],['low','Anabbaglianti'],['high','Abbaglianti']];
  const FX_SKY=[['real','Reale'],['clear','Sereno'],['cloudy','Nuvoloso'],['rain','Pioggia'],['storm','Temporale'],['fog','Nebbia'],['snow','Neve']];
  const WEATHER_MS=15*60000;
  const lowEnd=()=>(navigator.hardwareConcurrency||8)<=4||(navigator.deviceMemory||8)<=3;
  const cap=t=>t?t[0].toUpperCase()+t.slice(1):t;
  function carHero(ctx){
    let car3d=null,loading=false,visible=false,signText='',signKey='',skyKey='';
    const fx={lights:{},sky:'real',real:null,at:0,timer:0,shown:undefined};
    const carEl=h('div.stage__in',{role:'img','aria-label':'Peugeot 208 GT grigio metallizzato in un garage'}),word=h('span.status-word.hero__word',{'data-level':'ok'},'…'),line=h('p.hero__line.muted','Controllo…');
    const bell=h('a.icon-btn',{href:ctx.href('more'),'aria-label':'Notifiche'},icon('bell'),h('span.badge',{hidden:true}));
    const chips=h('div.hero__chips'),go=h('a.btn.btn--soft.btn--sm',{href:ctx.href('live')},icon('speedo'),'Apri la Live');
    // cielo dietro la scritta: nuvole (SVG rasterizzato una volta, spostato in CSS), velo del brutto tempo, foschia, lampi
    const sky=h('div.hero__sky',{'aria-hidden':'true'},h('i.hero__clouds.hero__clouds--far'),h('i.hero__clouds.hero__clouds--near'),h('i.hero__mist'));
    const fxBtn=h('button.icon-btn',{type:'button','aria-label':'Anteprima luci e meteo',title:'Anteprima luci e meteo','aria-expanded':'false','aria-haspopup':'dialog'},icon('sliders'));
    const fxNote=h('p.hero__fx-note');
    const lightBtns=FX_LIGHTS.map(([k,label])=>h('button.fxchip',{type:'button','aria-pressed':'false',dataset:{fx:k},onclick:()=>{fx.lights[k]=!fx.lights[k];paintFx();applyFx();}},label));
    const skyBtns=FX_SKY.map(([k,label])=>h('button.fxchip',{type:'button','aria-pressed':String(k==='real'),dataset:{sky:k},onclick:()=>{fx.sky=k;paintFx();applyFx();}},label));
    const fxPanel=h('div.hero__fx',{hidden:true,role:'dialog','aria-label':'Anteprima luci e meteo'},
      h('div.hero__fx-head',h('strong','Anteprima'),h('button.icon-btn',{type:'button','aria-label':'Chiudi',onclick:()=>{openFx(false);fxBtn.focus();}},icon('x'))),
      h('p.hero__fx-t','Luci'),h('div.hero__fx-row',lightBtns),h('p.hero__fx-t','Meteo'),h('div.hero__fx-row',skyBtns),fxNote);
    // L'auto e il garage sono un'unica scena 3D che riempie la scheda; testo e pulsanti stanno sopra.
    const el=h('section.hero.home-hero.wcard',{dataset:{state:'none',ink:'light',level:'ok',weather:'clear'}},sky,h('div.hero__3d',carEl),h('div.hero__bar',h('span.hero__name','Peugeot 208 GT'),h('div.hero__tools',fxBtn,...(wide(ctx)?[]:[bell]))),
      word,h('div.hero__status',line,chips,go),fxPanel);
    const chip=(ic,k,vv)=>h('span.hchip',icon(ic),h('small',k),h('strong',vv));
    function openFx(on){fxPanel.hidden=!on;fxBtn.setAttribute('aria-expanded',String(on));if(on)fxPanel.querySelector('.fxchip')?.focus();}
    fxBtn.addEventListener('click',()=>openFx(fxPanel.hidden));
    fxPanel.addEventListener('keydown',e=>{if(e.key==='Escape'){openFx(false);fxBtn.focus();}});
    document.addEventListener('pointerdown',e=>{if(!fxPanel.hidden&&!fxPanel.contains(e.target)&&!fxBtn.contains(e.target))openFx(false);});
    function paintFx(){
      lightBtns.forEach(b=>b.setAttribute('aria-pressed',String(!!fx.lights[b.dataset.fx])));
      skyBtns.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.sky===fx.sky)));
      const w=fx.real,temp=Number.isFinite(w?.temperature_c)?` · ${num(w.temperature_c)} °C`:'';
      fxNote.textContent=`${w?`Meteo dove l'auto è stata vista: ${w.label}${temp}.`:'Meteo reale non disponibile: cielo sereno.'} L'anteprima resta su questa pagina: all'auto non arriva nessun comando.`;
    }
    paintFx();

    // colori della scritta e delle luci del garage (stato: tutto ok, attenzione, critico, in viaggio)
    // colori della scena dello stile attivo (token --scene-*, --hero-*): scritta, riflessi sulla carrozzeria e pavimento; si riapplicano al cambio di stile
    const TOK=(n,d)=>W.tokenColor(n,d);
    const sceneColors=()=>({sign:{ok:'#eef2f4',warning:TOK('--hero-warn','#e9b872'),critical:TOK('--hero-bad','#e88c8c'),drive:'#e3edf2'},
      tint:TOK('--scene-tint','1 1 1').split(/\s+/).map(Number),
      glows:(()=>{const A=TOK('--scene-glow-a','#1fb4dc'),B=TOK('--scene-glow-b','#2f6fe0');return [[A,Math.PI-1.1,11,30,4.5],[B,Math.PI+1.2,4,28,4],[A,-.9,10,24,3],[B,1,3,24,3],[A,Math.PI,16,26,2.4]];})()});
    function applyGarage(){
      if(!car3d?.garage||!signText||signText==='…')return;
      const k=el.classList.contains('is-driving')?'drive':el.dataset.level;
      const C=sceneColors();car3d.garage({text:signText,color:C.sign[k]||C.sign.ok,glows:C.glows,tint:C.tint.length===3&&C.tint.every(Number.isFinite)?C.tint:null});
    }
    document.addEventListener('wave:skin',()=>{if(car3d)applyGarage();});
    function apply3d(){
      if(!car3d)return;
      car3d.setTime?.('sera',true);
      const I=car3d.internals?.();if(!I)return;
      // inquadratura: l'auto in basso, la parete con la scritta sopra
      // la scheda può essere larga (desktop) o alta (telefono): la camera si adatta per tenere l'auto in basso e la scritta sulla parete sopra
      const asp=carEl.clientWidth/Math.max(1,carEl.clientHeight),zoom=asp>=1.3?.78:asp>=.9?.9:1;
      I.orbit.lookY=I.orbit.targetLookY=asp>=1.3?1.15:asp>=.9?1.0:1.0;I.orbit.zoom=I.orbit.targetZoom=zoom;
      I.invalidate();
    }
    // cielo HTML: copertura, buio e foschia come variabili CSS; le nuvole si ridisegnano solo quando cambiano davvero
    function paintSky(p){
      el.dataset.weather=p.kind;
      for(const [k,v] of [['--wx-dark',p.dark],['--wx-fog',p.fog],['--wx-clouds',p.clouds],['--wx-rain',Math.max(p.rain,p.snow)]])el.style.setProperty(k,v.toFixed(3));
      el.style.setProperty('--wx-drift',`${Math.round(240/(.35+p.wind*1.6))}s`);
      // verso delle nuvole col vento (GUI-101): l'aria che va verso est le porta a destra, come su una mappa; senza vento restano verso sinistra
      el.style.setProperty('--wx-dir',(p.wx||0)>.3?'reverse':'normal');
      const key=p.clouds<.03?'none':`${Math.round(p.clouds*20)}|${p.day}|${Math.round(p.dark*10)}`;
      if(key===skyKey)return;skyKey=key;
      const [far,near]=sky.querySelectorAll('.hero__clouds');
      if(key==='none'){far.style.backgroundImage=near.style.backgroundImage='none';return;}
      far.style.backgroundImage=`url("${AT().cloudsUrl({cover:p.clouds*.8,dark:p.dark,day:p.day,seed:7})}")`;
      near.style.backgroundImage=`url("${AT().cloudsUrl({cover:p.clouds,dark:Math.min(1,p.dark*1.25),day:p.day,seed:19})}")`;
    }
    const flashSky=level=>el.style.setProperty('--wx-flash',level.toFixed(3));
    const liveLights=()=>el.dataset.state==='drive'?store.liveView().lights:null;
    function applyFx(){
      const A=AT();if(!A)return;
      const w=fx.sky==='real'?fx.real:A.PREVIEW[fx.sky];
      paintSky(A.sceneWeather(w));
      if(!car3d)return;
      sync();
      if(car3d.weather&&fx.shown!==w){fx.shown=w;car3d.weather(w,{quality:wide(ctx)&&!lowEnd()?'alta':'media',onFlash:flashSky});}
    }
    async function loadWeather(force=false){
      if(!force&&Date.now()-fx.at<WEATHER_MS)return;fx.at=Date.now();
      const r=await W.settle(W.get(store.withDevice('/api/app/weather')));
      if(r.ok)fx.real=r.value?.weather||null;
      paintFx();applyFx();draw();
    }

    function draw(){
      const status=store.status(),st=heroState(status,store.loaded.car),text=!store.loaded.car?'…':status.driving?'In viaggio':status.word;
      word.textContent=text;word.dataset.level=status.level;line.textContent=status.line;
      el.dataset.state=st;el.dataset.level=status.level;el.classList.toggle('is-driving',status.driving);
      const key=`${text}|${status.level}|${status.driving}`;if(key!==signKey){signKey=key;signText=text;applyGarage();}
      const n=store.data.notes?.unread_count||0,b=bell.querySelector('.badge');b.hidden=!n;b.textContent=n>99?'99+':String(n);
      go.hidden=st!=='drive';
      // in viaggio la vista mostra i dati vivi; negli altri stati ciò che serve sapere (dov'è, cosa non va, che tempo fa)
      if(st==='drive'){
        const v=store.liveView(),t=v.trip;
        chips.replaceChildren(chip('gauge','Velocità',v.speed!=null?`${v.speed} km/h`:'—'),chip('pulse','Giri',v.rpm!=null?num(v.rpm):'—'),chip('route','Distanza',t?.distanceKm!=null?`${num(t.distanceKm,1)} km`:'—'),chip('fuel','Consumo',t?.l100!=null?`${num(t.l100,1)} L/100`:'—'));
      }else if(st==='warn'||st==='crit'){
        const probs=(store.data.system?.overall?.reasons||store.data.system?.overall?.messages||[]).slice(0,3);
        chips.replaceChildren(...probs.map(p=>h('span.hchip.hchip--alert',icon('bell'),h('strong',typeof p==='string'?p:p.message||p.name||'Controlla il sistema'))),h('a.btn.btn--soft.btn--sm',{href:ctx.href('system')},'Vedi il sistema'));
      }else{
        const pk=store.data.car?.parking,f=store.data.car?.fuel,w=fx.real;
        chips.replaceChildren(...[pk?chip('pin','Parcheggio',M.ago(pk.since_ms||store.data.car.last_seen_ms,Date.now())):null,f?.percent!=null?chip('fuel','Carburante',`${num(f.percent)} %`):null,f?.range_km!=null?chip('route','Autonomia',`${num(f.range_km)} km`):null,
          w?chip('thermo','Meteo',`${cap(w.label)}${Number.isFinite(w.temperature_c)?` · ${num(w.temperature_c)} °C`:''}`):null].filter(Boolean));
      }
      if(visible)sync();
    }
    function mountCar(){
      if(car3d||loading||!root.WaveCar208)return;loading=true;
      root.WaveCar208.mount(carEl,{quality:{render:'alta',lights:'alta',shadows:'bassa',textures:'bassa',reflections:'alta',scenery:'off',wheelSpin:'limitata'},softShadow:true,envCity:true})
        .then(c=>{c.stage(true,true);c.pose(.62,.2);car3d=c;apply3d();applyGarage();applyFx();el.classList.add('has-3d');carEl.classList.add('is-ready');sync();})
        .catch(()=>{carEl.dataset.state='unavailable';}).finally(()=>{loading=false;});
    }
    function sync(){
      const car=store.data.car,pos=car?.parking||store.live.snapshot?.publish?.gps,lat=Number(pos?.latitude),lon=Number(pos?.longitude),known=Number.isFinite(lat)&&Number.isFinite(lon);
      const A=AT();
      // in viaggio l'auto cammina sul pavimento con i dati del firmware (GUI-065): ruote, sterzo, assetto; negli altri stati velocità e volante tornano a zero
      const mv=el.dataset.state==='drive'?store.liveView().motion:null;
      if(car3d)car3d.update({...(known?{position:{lat,lon}}:{}),...(A?{lights:A.mergeLights(liveLights(),fx.lights)}:{}),
        steering:mv?.steering??null,speedKmh:mv?.speedKmh??null,accel:mv?.accel??null,wheels:mv?.wheels??null,assist:mv?.assist??null});
      const sun=root.WaveCar208?.solarPosition?root.WaveCar208.solarPosition(Date.now(),known?lat:42,known?lon:12):null;
      el.dataset.daylight=sun?M.daylight(sun.elevation):'day';
    }
    if(typeof ResizeObserver==='function'){let raf=0;new ResizeObserver(()=>{if(raf)return;raf=requestAnimationFrame(()=>{raf=0;apply3d();});}).observe(carEl);}
    draw();
    return {el,update(what){if(['car','system','notes'].includes(what)||(what==='live'&&el.dataset.state==='drive'))draw();if(what==='car'&&visible){syncLive();loadWeather();}},
      show(){visible=true;draw();mountCar();syncLive();apply3d();loadWeather();clearInterval(fx.timer);fx.timer=setInterval(()=>{if(visible)loadWeather();},60000);},
      hide(){visible=false;clearInterval(fx.timer);openFx(false);if(liveOn){store.stopLive();liveOn=false;}},resize(){car3d?.resize?.();}};
    function syncLive(){const drive=el.dataset.state==='drive';if(drive&&!liveOn){store.startLive();liveOn=true;}else if(!drive&&liveOn){store.stopLive();liveOn=false;}}
  }
  let liveOn=false;

  // ---- catalogo (condiviso da Auto e Live) -------------------------------------------------------------------------------------------
  function catalog(ctx){
    const c={
      car:{title:'Auto',icon:'car',about:'La 208 in 3D con lo stato: parcheggiata, in viaggio, attenzione',kind:'hero',build:carHero},
      cluster:{title:'Cockpit',icon:'speedo',about:'Quadro strumenti: velocità, giri, marcia, consumo, freno, auto 3D con le corsie e mappa in una scheda',kind:'full',fresh:true,build:clusterCard},
      cockpit:{title:'Cruscotto',icon:'speedo',about:'Velocità, giri, marcia, carburante, spie',kind:'full',build:cockpit},
      stream:{title:'Ultimi 60 secondi',icon:'chart',about:'Velocità e giri nel tempo',kind:'chart',build:streamCard},
      map:{title:'Mappa',icon:'map',about:"Posizione e percorso del viaggio",kind:'map',build:mapCard},
      trip:{title:'Viaggio in corso',icon:'route',about:'Titolo, modalità e posizione',build:tripCard},
      maneuvers:{title:'Manovre recenti',icon:'gforce',about:'Le ultime manovre registrate',build:maneuversCard},
      lastTrip:{title:'Ultimo viaggio',icon:'route',about:'Il viaggio più recente',build:lastTripCard},
      maintList:{title:'Scadenze',icon:'wrench',about:'Manutenzione in arrivo o scaduta',build:maintCard},
      notes:{title:'Novità',icon:'bell',about:'Le ultime notifiche',build:notesCard}};
    for(const [id,m] of Object.entries(M.TILES))c[`t-${id}`]={title:m.label,icon:GLYPH[m.glyph]||'pulse',about:m.about,build:cx=>tileWidget(cx,id)};
    for(const [id,d] of Object.entries(LIVE_TILES))c[id]={title:d.title,icon:d.icon,about:d.about,build:cx=>liveTile(cx,id)};
    if(W.speedlimit?.liveCard)c['l-limit']={title:'Limite corrente',icon:'limit',about:'Il limite letto dalla telecamera, la tua velocità e il limite successivo appreso dai tuoi viaggi',fresh:true,build:()=>W.speedlimit.liveCard(ctx)};
    if(W.elevation?.liveTile)c['l-elev']={title:'Quota e pendenza',icon:'mountain',about:'Quota dal GPS e pendenza della strada, stima',build:()=>W.elevation.liveTile()};
    if(W.health?.card)c.health={title:'Spia motore e guasti',icon:'engine',about:'Stato della spia motore e dei guasti che l’auto trasmette, con lo storico',fresh:true,build:()=>W.health.card(ctx)};
    return {...c,...W.cards.catalog(),...W.cards.tripCatalog()};
  }
  const HOME_DEFAULT=['car','t-fuel','t-park','t-month','t-maint','k-distance','k-duration','k-speed','k-l100','lastTrip','maintList','health','s-system','notes','d-gnss','d-battery','d-mobile'];
  const LIVE_DEFAULT=['cluster','l-limit','stream','v-doors','v-lights','v-steer','v-assist','d-gnss','d-mobile','d-battery','d-health','l-dist','l-time','l-l100','l-used','map','trip','maneuvers','s-system','d-device','s-chart','s-signals','s-diag','v-wheels','v-lanes'];

  // GUI-080: il Cruscotto ripeteva velocità e giri del cockpit; resta nel catalogo, esce una volta dalle disposizioni salvate della Live
  const view=(ctx,id,defaults,retire=[])=>{
    const g=W.grid({id,catalog:catalog(ctx),defaults,retire,ctx,note:'Le schede sono le stesse su Auto e Live: scegli dove metterle.'});
    const el=h(`div.view.view-${id}`,g.el);
    return {el,update:g.update,show:g.show,hide:g.hide,grid:g};
  };
  root.WaveNext=Object.assign(root.WaveNext||{},{dash:{speedArc,home:ctx=>view(ctx,'home',HOME_DEFAULT),live:ctx=>view(ctx,'live',LIVE_DEFAULT,['cockpit']),catalog,heroState,LIVE_TILES}});
})(globalThis);
