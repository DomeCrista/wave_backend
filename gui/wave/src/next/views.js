/* WAVE Next — viste condivise (ADR-0131). Ogni vista è {el, update(what), show(), hide()}: la crea una volta la shell (desktop o telefono) e la tiene,
   così lo stato (ricerca, mappa, 3D) resta. ctx = {mode:'desktop'|'mobile', href(route), go(route)}. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts,toast,segmented,countTo}=W,M=root.WaveAppModel,C=root.WaveCostsModel;
  const wide=ctx=>ctx.mode==='desktop';
  const GLYPH={'fa-gas-pump':'fuel','fa-square-parking':'pin','fa-wand-magic-sparkles':'spark','fa-wrench':'wrench','fa-calendar-week':'calendar','fa-road':'route','fa-droplet':'fuel','fa-euro-sign':'euro','fa-tag':'euro','fa-bell':'bell'};
  const HASH={'#costi':'spese/fuel','#viaggi':'trips','#altro':'more','#notifiche':'notifications'};
  const section=(title,...kids)=>h('section.sec',h('h2.sec__title',title),...kids);
  // blocchi standard delle schede (blocks.js): griglia di valori e stato vuoto
  const dl=items=>W.b.facts(items);
  const empty=(ic,text)=>W.b.empty(ic,text);
  const tripRowEl=(t,ctx,{active=false,onpick}={})=>{
    const r=M.tripRow(t);
    return h(`a.item.trip-row${active?'.is-active':''}`,{href:ctx.href(`trip/${r.id}`),dataset:{trip:r.id},onclick(e){if(onpick){e.preventDefault();onpick(r.id);}}},
      h('span.item__icon',icon('route')),
      h('span.item__main',h('strong',r.title),h('span',`${r.time} · ${r.duration}${r.consumption?` · ${r.consumption}`:''}`)),
      h('span.item__side',h('strong',r.km),h('span',r.cost||'')),W.trophies?.rowBadge(r.id),store.favorites.has(r.id)?icon('star','fav'):null,icon('right','item__go'));
  };
  const lastTrip=()=>[...store.allTrips()].sort((a,b)=>b.start_ms-a.start_ms)[0]||null;

  // ============================ Viaggi ===================================================================================
  function trips(ctx,{onpick,selected=()=>null}={}){
    let query='',fav=false;const S=W.sections;
    const search=h('input.field',{type:'search',placeholder:'Cerca per nome o data',autocomplete:'off','aria-label':'Cerca un viaggio per nome o data',oninput(){query=S.norm(search.value);draw();}});
    const range=segmented(W.RANGES.map(([d,l],i)=>[String(i),l.replace(' giorni',' g').replace(' mesi',' m')]),String(store.range),v=>store.setRange(Number(v)));
    const totals=h('dl.dl'),list=h('div'),more=h('p.muted.small');
    const el=h('div.view.view-trips',h('div.row.wrap.trips-tools',h('div.grow',{style:{minWidth:'180px'}},search),h('button.chip',{type:'button','aria-pressed':'false',onclick(e){fav=!fav;e.currentTarget.setAttribute('aria-pressed',String(fav));draw();}},icon('star'),'Preferiti'),range),h('section.card.compact',totals),list);
    function draw(){
      const all=store.allTrips();
      if(!store.loaded.summary){list.replaceChildren(...[0,1,2,3].map(()=>h('div.item',h('span.skel',{style:{width:'38px',height:'38px'}}),h('span.item__main',h('span.skel',{style:{width:'60%'}}),h('span.skel',{style:{width:'40%'}})))));return;}
      const now=Date.now(),found=all.filter(t=>(!query||S.matches(query,S.tripText(t,now)))&&(!fav||store.favorites.has(t.trip_id)));
      const km=found.reduce((s,t)=>s+(t.distance_km||0),0),cost=found.reduce((s,t)=>s+(t.cost||0),0),withCost=found.some(t=>t.cost!=null);
      totals.replaceChildren(...[['Viaggi',String(found.length)],['Chilometri',`${fmt.num(km,0)} km`],['Costo stimato',withCost?fmt.eur(cost):'—']].map(([k,v])=>h('div',h('dt',k),h('dd',v))));
      if(!found.length){list.replaceChildren(empty('route',all.length?'Nessun viaggio corrisponde alla ricerca.':'Nessun viaggio in questo periodo.'));return;}
      const sel=selected();
      list.replaceChildren(...M.groupTrips(found,Date.now()).map(g=>h('div.day',h('h3.group-title',g.label),h('div.list',g.items.map(t=>tripRowEl(t,ctx,{active:sel===t.trip_id,onpick}))))));
    }
    return {el,update(what){if(['summary','car','favorites','trophies'].includes(what))draw();},show(){draw();},hide(){},refresh:draw};
  }

  const STYLES=[['calm','Calma','leaf'],['normal','Normale','smile'],['sporty','Sportiva','bolt']];
  const PIN=(L,kind)=>L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${kind}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});
  /** Dettaglio viaggio. La mappa è una sola e resta: cambiando viaggio cambia solo il tracciato, che si disegna dalla partenza all'arrivo
   *  con la camera che scivola (senza animazioni se l'utente ha scelto meno movimento). */
  function tripDetail(ctx){
    const title=h('h1.trip-title','Viaggio'),when=h('p.trip-when'),mapEl=h('div.map.map--trip'),mapMsg=h('p.map-msg',{hidden:true}),loadBar=h('div.map-loading',{hidden:true}),
      mapWrap=h('div.map-wrap',mapEl,mapMsg,loadBar),routeBox=h('div.route-box',{hidden:true}),stats=W.b.slot(),aiAction=h('span'),ai=W.b.card({title:'Assistente',icon:'spark',action:aiAction,cls:'.ai',attrs:{hidden:true}}),
      style=h('div.row.wrap'),styleNote=W.b.foot('Il tuo giudizio aiuta a tarare il punteggio di guida.'),classic=h('a.btn.btn--ghost.btn--sm.trip-classic',{target:'_blank',rel:'noopener',title:'Dettaglio completo nel sito classico','aria-label':'Dettaglio completo nel sito classico'},icon('external'),h('span','Dettaglio completo'));
    const placeholder=h('div.empty',icon('route'),'Scegli un viaggio dall\'elenco.');
    const ex=W.pages.tripExtras(ctx);
    const star=h('button.icon-btn',{type:'button','aria-pressed':'false','aria-label':'Aggiungi ai preferiti',onclick(){if(current!=null)store.toggleFavorite(current).catch(e=>toast(e.message,true));}},icon('star'));
    const shareBtn=W.share.button('Condividi il viaggio',()=>{if(current!=null&&store.device)W.share.open(ctx,{trip:current});});
    const syncStar=()=>{const on=current!=null&&store.favorites.has(current);star.classList.toggle('is-on',on);star.setAttribute('aria-pressed',String(on));star.setAttribute('aria-label',on?'Rimuovi dai preferiti':'Aggiungi ai preferiti');};
    // Le schede del viaggio: quelle già costruite qui (numeri, giudizio, assistente, manovre, coaching, costo) più le KPI e i grafici del sito classico.
    const own=(title,ic,about,kind,el)=>{el.classList.add('wcard');return {title,icon:ic,about,kind:typeof kind==='string'?kind:undefined,group:'Viaggio',build:()=>el};};
    const tctx={...ctx,tripId:()=>current};
    const tcat={numbers:own('I numeri','list','Distanza, durata, velocità, consumo, costo',null,W.b.card({title:'I numeri',icon:'list'},stats)),
      style:own('Com’è andata','smile','Il tuo giudizio sulla guida',null,W.b.card({title:'Com’è andata',icon:'smile'},style,styleNote)),
      ai:own('Assistente','spark','Il commento dell’assistente',null,ai),maneuvers:own('Manovre','gforce','Le manovre di questo viaggio',null,ex.man),coaching:own('Coaching','smile','Confronto con il tuo solito',null,ex.coach),
      cost:own('Costo del viaggio','euro','Quanto è costato',null,ex.cost),
      trophies:{title:'Coppe',icon:'trophy',about:'Le coppe vinte con questo viaggio',group:'Viaggio',fresh:true,build:c=>W.trophies.tripCard(c)},...W.cards.tripCatalog(),
      types:{title:'Manovre per tipo',icon:'gforce',about:'Frenate, accelerazioni, sterzate, strattoni',kind:'chart',group:'Viaggio',build:c=>W.cards.typesCard(c)},
      tyres:{title:'Gomme',icon:'tpms',about:'Confronto fra le ruote (sperimentale)',group:'Viaggio',build:c=>W.tyres.tripCard(c)},
      brakes:{title:'Freni',icon:'down',about:'Quante frenate, quanto dolci, il picco di pressione',group:'Viaggio',build:c=>W.cards.brakesCard(c)},
      grip:{title:'Aderenza',icon:'abs',about:'Interventi di ESP, controllo di trazione e ABS',group:'Viaggio',build:c=>W.drive.gripCard(c)},
      drivemode:{title:'Modalità di guida',icon:'knob',about:'Quanto tempo in Eco, Normale e Sport, e i consumi',group:'Viaggio',build:c=>W.drive.modeCard(c)},
      elevation:{title:'Altimetria',icon:'mountain',about:'Profilo della quota, salita e discesa, consumo per pendenza',kind:'chart',group:'Viaggio',build:c=>W.elevation.card(c)},
      climate:{title:'Clima',icon:'thermo',about:'Minuti col clima acceso, temperature, andamento',group:'Viaggio',build:c=>W.climate.tripCard(c)},
      speedlimit:{title:'Limiti di velocità',icon:'limit',about:'Il limite letto dalla telecamera e quanto tempo oltre',group:'Viaggio',build:c=>W.speedlimit.card(c)},
      trends:{title:'Andamenti',icon:'chart',about:'Velocità, giri e acceleratore lungo il viaggio',kind:'chart',group:'Viaggio',build:c=>W.cards.trendsCard(c)},
      tools:{title:'Altri strumenti',icon:'external',about:'Modifica, unione, esportazione (sito classico)',group:'Viaggio',build:()=>{
        const q=()=>new URLSearchParams({...(store.device?{device:store.device}:{}),trip:current??''});
        return {el:W.b.card({title:'Altri strumenti',icon:'external'},W.b.note('Questi restano nel sito classico: si aprono sul viaggio scelto.'),
          W.b.list([['Replay classico, con il mondo 3D','route'],['Modifica confini, divisione e unione','sliders'],['Esporta i dati registrati','download'],['Cronologia delle modifiche','clock']].map(([t,ic])=>W.b.row({href:'/trip',icon:ic,title:t,go:'external',attrs:{target:'_blank',rel:'noopener',onclick(e){e.currentTarget.href=`/trip?${q()}`;}}}))))};}}};
    const grid=W.grid({id:'trip',catalog:tcat,ctx:tctx,defaults:['k-distance','k-duration','k-speed','k-speed_max','k-fuel','k-l100','k-maneuvers','k-score','style','ai','trophies','trends','types','brakes','grip','drivemode','elevation','speedlimit','maneuvers','coaching','cost','tools']});
    const loadUi=W.b.loadPanel({title:'Preparo il riepilogo',label:'Caricamento del riepilogo',delay:200});
    const body=h('div.trip-body',loadUi.el,h('div.hero.trip-hero',h('div.aurora'),h('div.hero__bar.trip-bar',h('div.trip-meta',title,when),h('div.row.trip-actions',shareBtn,star,classic)),mapWrap,routeBox),
      grid.el);
    // Riepilogo, Replay e Grafici dello stesso viaggio: tre schede in alto, una griglia ciascuna. Replay e Grafici si creano la prima volta che si aprono.
    const tabBox=h('div'),tabTools=h('div.row.trip-tabs__tools'),tabs=h('div.row.wrap.trip-tabs',tabBox,h('span.grow'),tabTools),replayHost=h('div',{hidden:true}),chartsHost=h('div',{hidden:true});
    let tab='sum',replay=null,chartsView=null,tabShown='';
    function drawTabs(){
      if(tabShown!==tab){tabShown=tab;tabBox.replaceChildren(segmented([['sum','Riepilogo','list'],['replay','Replay','play'],['charts','Grafici','chart']],tab,v=>{tabShown=v;location.replace(ctx.href(`trips/${current}${v==='sum'?'':`/${v}`}`));}));}
    }
    const el=h('div.view.view-trip',placeholder,tabs,body,replayHost,chartsHost);body.hidden=true;tabs.hidden=true;
    let M0=null,mapP=null,mapFail=false,viewSet=false,current=null,anim=0;
    const ensureMap=()=>{
      if(mapFail)return Promise.resolve(null);
      return mapP||(mapP=W.createMap(mapEl).then(m=>{M0=m;return m;},()=>{mapFail=true;mapWrap.hidden=true;return null;}));
    };
    const statsOf=(t,o)=>dl([['Distanza',t?M.tripRow(t).km:'—'],['Durata',t?M.duration(t.duration_min):'—'],['Velocità media',o?.speed_mean_kmh!=null?`${fmt.num(o.speed_mean_kmh,0)} km/h`:'—'],
      ['Velocità max',o?.speed_max_kmh!=null?`${fmt.num(o.speed_max_kmh,0)} km/h`:'—'],['Consumo',o?.fuel?.l_per_100km!=null?`${fmt.num(o.fuel.l_per_100km,1)} L/100 km`:t?.l_per_100km!=null?`${fmt.num(t.l_per_100km,1)} L/100 km`:'—','stima'],['Costo',t?.cost!=null?fmt.eur(t.cost):'—','stima']]);
    function drawStyle(id,cur){
      style.replaceChildren(...STYLES.map(([value,label,ic])=>h('button.chip',{type:'button','aria-pressed':String(cur?.style===value),async onclick(){
        const next=cur?.style===value?null:value;
        try{cur=await store.setStyle(id,next,cur?.note||'');drawStyle(id,cur);toast(next?'Giudizio salvato':'Giudizio tolto');}catch(e){toast(`Non salvato: ${e.message}`,true);}}},icon(ic),label)));
    }
    // Il tracciato cresce dalla partenza all'arrivo seguendo la distanza reale; in testa un punto che pulsa, all'arrivo compare la bandiera.
    function animateRoute(m,paths,token){
      const {L,map,layer}=m,segs=paths.map(p=>p.map(([lon,lat])=>[lat,lon])).filter(s=>s.length>1);
      const flat=segs.flat(),a=flat[0],b=flat[flat.length-1];
      const accent=getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()||'#0782a2';
      const lens=segs.map(s=>s.slice(1).map((p,i)=>map.distance(s[i],p))),total=lens.flat().reduce((x,y)=>x+y,0)||1;
      const bounds=L.latLngBounds(flat);map.invalidateSize();
      const calm=W.reduced(),fly=!calm&&viewSet;
      if(!fly)map.fitBounds(bounds,{padding:[30,30],maxZoom:17,animate:false});else map.flyToBounds(bounds,{padding:[30,30],maxZoom:17,duration:.9});
      viewSet=true;
      const line=L.polyline([],{color:accent,weight:5,opacity:.95,lineJoin:'round',lineCap:'round',interactive:false}).addTo(layer);
      L.marker(a,{icon:PIN(L,'a'),interactive:false,keyboard:false}).addTo(layer).bindTooltip('Partenza');
      let head=null,paused=false,pausedAt=0,off=[];
      const finish=()=>{for(const [ev,fn] of off)map.off(ev,fn);off=[];line.setLatLngs(segs);if(head)layer.removeLayer(head);L.marker(b,{icon:PIN(L,'b'),interactive:false,keyboard:false}).addTo(layer).bindTooltip('Arrivo');};
      if(calm){finish();return;}
      head=L.marker(a,{icon:PIN(L,'head'),interactive:false,keyboard:false}).addTo(layer);
      const dur=Math.min(3400,Math.max(1500,total/9));let t0=null;
      // Durante uno zoom Leaflet anima i livelli con una trasformazione: ridisegnare il tracciato in quel momento lo staccherebbe dalla mappa. Si ferma e riprende dopo.
      const hold=()=>{paused=true;},release=()=>{paused=false;};
      for(const [ev,fn] of [['zoomstart',hold],['zoomend',release]]){map.on(ev,fn);off.push([ev,fn]);}
      const frame=now=>{
        if(token!==anim){for(const [ev,fn] of off)map.off(ev,fn);return;}
        if(paused){if(!pausedAt)pausedAt=now;requestAnimationFrame(frame);return;}
        if(pausedAt){if(t0!=null)t0+=now-pausedAt;pausedAt=0;}
        if(t0==null)t0=now;
        const k=Math.min(1,(now-t0)/dur),eased=1-Math.pow(1-k,3);let left=eased*total,done=[],tip=a;
        for(let s=0;s<segs.length;s++){
          const part=[segs[s][0]];let i=0;
          while(i<lens[s].length&&left>=lens[s][i]){left-=lens[s][i];i++;part.push(segs[s][i]);}
          if(i<lens[s].length){const f=left/lens[s][i],p0=segs[s][i],p1=segs[s][i+1];tip=[p0[0]+(p1[0]-p0[0])*f,p0[1]+(p1[1]-p0[1])*f];part.push(tip);done.push(part);left=0;break;}
          done.push(part);tip=segs[s][segs[s].length-1];
        }
        line.setLatLngs(done);head.setLatLng(tip);
        if(k<1)requestAnimationFrame(frame);else finish();
      };
      // Parte quando la camera ha finito di muoversi (con un limite di tempo), così il tracciato nasce già attaccato alla mappa.
      let started=false;const go=()=>{if(started||token!==anim)return;started=true;requestAnimationFrame(frame);};
      if(fly){map.once('moveend',go);setTimeout(go,1400);}else go();
    }
    // Il commento dell'assistente: salvato, oppure da scrivere (e da riscrivere) con un tocco.
    function drawAi(id,insight){
      const out=insight?.output||null,by=insight?.model?root.WaveModelLabel?.label(insight.model)||insight.model:null;
      const btn=text=>h('button.btn.btn--soft.btn--sm',{type:'button',async onclick(e){
        const b=e.currentTarget;b.disabled=true;b.textContent='Scrivo…';
        try{await store.writeComment(id,!!out);const r=await W.settle(W.get(`/api/insights/devices/${encodeURIComponent(store.device)}/trips/${id}/ai`));if(current===id)drawAi(id,r.ok?r.value.insight:null);toast('Commento pronto');}
        catch(err){b.disabled=false;b.textContent=text;toast(err.status===409?"L'assistente è spento: manca la chiave di Gemini.":err.status===503?"L'assistente non risponde adesso: riprova tra poco.":err.message,true);}}},text);
      aiAction.replaceChildren(btn(out?'Riscrivi':'Scrivi il commento'));
      W.b.fill(ai,out?[h('p.ai__summary',out.summary),out.driving?.comment?h('p.muted',out.driving.comment):null,out.coaching?.focus?h('p',h('strong','Su cosa lavorare: '),out.coaching.focus):null,out.tip?W.b.foot(out.tip):null,by?h('p.muted.small.ai__by',`Scritto da ${by}`):null]
        :W.b.empty('spark','Nessun commento per questo viaggio.'));
      ai.hidden=false;
    }
    let summaryOf=null,noDevice=false;
    // ---- caricamento del riepilogo (GUI-074): tutte le letture di questo viaggio, dal primo tocco finché l'ultima è arrivata ------------------
    // Le schede leggono da sole (panoramica, dettaglio, andamenti, manovre, coaching, costo, commento, giudizio): le si ascolta da W.get (core.js).
    const PARTS=[['overview',/\/overview$/,'Percorso e numeri'],['detail',/\/detail$/,'Statistiche del viaggio'],['trends',/\/replay$/,'Andamenti di velocità e giri'],
      ['mans',/\/maneuvers$/,'Manovre'],['coach',/\/coaching$/,'Coaching'],['cost',/^\/api\/costs\//,'Costo'],['ai',/\/ai$/,'Commento dell’assistente'],['style',/\/style$/,'Il tuo giudizio'],['other',/$^/,'Altri dati']];
    let watch=null;
    function track(id){
      watch?.stop();
      const re=new RegExp(`/trips/${id}(/|$)`),reqs=new Map(),hist=[],order=PARTS.map(x=>x[0]);let got=0,raf=0,idleT=0,timer=0,stopped=false,resolve;
      const done=new Promise(r=>{resolve=r;});
      const draw=()=>{
        raf=0;if(stopped||!loadUi.isOpen())return;
        const st=W.rm.requests([...reqs.values()],order,hist,performance.now());
        loadUi.set({sub:store.trip(id)?.title||'',pct:st.pct,done:got?(st.total?`${st.done} di ${st.total}`:`${st.done} ricevuti`):'Il server prepara i dati…',
          rate:!got?'':st.waiting?'il server sta calcolando…':[st.rate,st.eta?`ancora ${st.eta}`:null].filter(Boolean).join(' · '),
          steps:st.parts.map(x=>({key:x.key,label:PARTS.find(q=>q[0]===x.key)[2],state:x.state,info:x.state==='off'?'non disponibile':x.bytes?W.rm.bytes(x.bytes):''}))});
      };
      const ask=()=>{if(!raf)raf=requestAnimationFrame(draw);};
      const stop=()=>{if(stopped)return;stopped=true;W.net.activity.delete(on);clearInterval(timer);clearTimeout(idleT);cancelAnimationFrame(raf);loadUi.close();resolve();};
      // finito quando ogni lettura è arrivata e per un attimo non ne parte un'altra (gli andamenti arrivano a pagine)
      const settle=()=>{clearTimeout(idleT);if([...reqs.values()].every(r=>r.ended))idleT=setTimeout(stop,250);};
      function on(kind,req){
        if(stopped)return;
        let path=req.url;try{path=new URL(req.url,location.href).pathname;}catch{/* resta l'indirizzo così com'è */}
        if(!re.test(path))return;
        let r=reqs.get(req);
        if(kind==='start'){r={part:(PARTS.find(x=>x[1].test(path))||PARTS[PARTS.length-1])[0],length:null,bytes:0,ended:false,ok:false};reqs.set(req,r);clearTimeout(idleT);loadUi.open();if(!timer)timer=setInterval(ask,500);}
        if(!r)return;
        if(kind==='head')r.length=req.length;
        if(kind==='bytes'){got+=req.bytes-r.bytes;r.bytes=req.bytes;const t=performance.now();hist.push([t,got]);while(hist.length>2&&t-hist[1][0]>2000)hist.shift();}
        if(kind==='end'){r.ended=true;r.ok=req.ok;r.bytes=req.bytes;settle();}
        ask();
      }
      W.net.activity.add(on);settle();
      return watch={stop,done};
    }
    /** Apre il viaggio `id` su Riepilogo, Replay o Grafici (`at.tab`), eventualmente a un secondo del replay (`at.sec`). */
    function show(id,at={}){
      const next=id!=null&&(at.tab==='replay'||at.tab==='charts')?at.tab:'sum',was=tab;tab=next;current=id;
      placeholder.hidden=id!=null;tabs.hidden=id==null;body.hidden=id==null||next!=='sum';replayHost.hidden=id==null||next!=='replay';chartsHost.hidden=id==null||next!=='charts';
      drawTabs();
      if(next!=='replay')replay?.hide();
      if(next!=='charts')chartsView?.hide();
      if(id==null){if(was==='sum')grid.hide();summaryOf=null;watch?.stop();return Promise.resolve();}
      if(next==='charts'){watch?.stop();
        if(was==='sum'&&summaryOf!=null)grid.hide();summaryOf=null;anim++;
        if(!chartsView){chartsView=W.tripCharts.create(ctx);chartsHost.append(chartsView.el);}
        chartsView.show(id);return Promise.resolve();
      }
      if(next==='replay'){watch?.stop();
        if(was==='sum'&&summaryOf!=null)grid.hide();summaryOf=null;anim++;
        if(!replay){replay=W.replay.create(ctx);replayHost.append(replay.el);}
        const sec=at.sec??null;
        // il secondo chiesto vale una volta sola: tornando sulla pagina non si riparte da lì
        if(sec!=null){at.sec=null;history.replaceState(null,'',ctx.href(`trips/${id}/replay`));}
        replay.show(id,sec);return Promise.resolve();
      }
      return summary(id);
    }
    async function summary(id){
      if(summaryOf===id)return;summaryOf=id;
      anim++;const token=anim;const w=store.device?track(id):null;syncStar();ex.show(id);grid.show();grid.each(a=>a.setTrip?.(id));
      const t=store.trip(id);title.textContent=t?.title||`Viaggio ${id}`;when.textContent=t?W.sections.tripWhen(t.start_ms,t.duration_min):'';
      classic.href=`/trip?${new URLSearchParams({...(store.device?{device:store.device}:{}),trip:id})}`;
      stats.replaceChildren(statsOf(t,null));drawStyle(id,null);ai.hidden=true;mapMsg.hidden=true;
      mapWrap.classList.add('is-loading');loadBar.hidden=false;
      const mp=await ensureMap();
      if(token!==anim)return;
      if(!store.device){loadBar.hidden=true;mapWrap.classList.remove('is-loading');noDevice=true;return;}
      const r=await store.loadTrip(id);if(current!==id||token!==anim)return;
      stats.replaceChildren(statsOf(t,r.overview.ok?r.overview.value:null));
      const paths=r.overview.ok?(r.overview.value.route?.paths||[]).filter(p=>p&&p.length>1):[];
      loadBar.hidden=true;mapWrap.classList.remove('is-loading');
      if(mp)mp.layer.clearLayers();
      if(!r.overview.ok||!paths.length){
        const text=r.overview.ok?'Nessuna posizione GPS registrata in questo viaggio.':`Percorso non disponibile: ${r.overview.error.message}`;
        if(mp){mapMsg.textContent=text;mapMsg.hidden=false;}else routeBox.replaceChildren(empty('route',text)),routeBox.hidden=false;
      }else if(mp){
        // il tracciato si disegna quando il riquadro di caricamento si è chiuso, così si vede nascere
        if(w)await w.done;if(current!==id||token!==anim)return;animateRoute(mp,paths,token);
      }
      else{const svg=charts.routeSvg(r.overview.value.route.paths,{width:320,height:200});routeBox.replaceChildren(svg||empty('route','Percorso GPS non disponibile.'));routeBox.hidden=false;}
      drawAi(id,r.ai.ok?r.ai.value.insight:null);
      drawStyle(id,r.style.ok?r.style.value:null);
    }
    return {el,show,tools:tabTools,update(what){replay?.update(what);chartsView?.update(what);
      // pagina aperta direttamente sul viaggio: il dispositivo arriva dopo
      if(what==='car'&&noDevice&&store.device){noDevice=false;if(tab==='sum'&&summaryOf!=null){summaryOf=null;summary(current);}}
      if(what==='favorites')syncStar();if(what==='summary'&&current!=null){const t=store.trip(current);if(t)title.textContent=t.title||`Viaggio ${current}`;}},hide(){replay?.hide();grid.hide();summaryOf=null;watch?.stop();},current:()=>current};
  }

  // ============================ Costi ====================================================================================
  function costs(ctx){
    const B=W.b,forecastBox=h('section.hero.cost-hero',h('div.aurora')),kpis=B.slot(),chartBox=h('div.chart-box'),legend=h('div.legend',{hidden:true},h('span',h('i'),'Speso'),h('span',h('i.proj'),'Previsione')),note=B.foot(),
      monthChart=h('div'),totals=B.slot(),monthBox=B.card({title:'Spesa nel periodo',icon:'euro'},B.chart(monthChart),totals),refuelBox=h('div.list.b-list');
    const clim=W.climate.costCard(),slope=W.trends.slopeCard();   // GUI-099: consumo per pendenza dai riassunti
    const head=h('div.cost-hero__body');forecastBox.append(head);
    const periodSeg=segmented(W.RANGES.map(([d,l],i)=>[String(i),l]),String(store.range),v=>store.setRange(Number(v))),addBtn=h('button.btn.btn--soft.btn--sm',{type:'button','aria-label':'Aggiungi rifornimento',title:'Aggiungi rifornimento',onclick:()=>W.pages.refuelForm(ctx,null)},icon('plus'),'Aggiungi');
    const litBox=h('div'),settingsHost=h('div.wrapcard'),pricesHost=h('div.wrapcard');let settingsBuilt=false;
    const grid=W.grid.of('costs',ctx,[['hero','Previsione','euro','full',forecastBox],
      ['trend','Andamento del mese','chart','chart',B.card({title:'Andamento del mese',icon:'chart'},B.chart(chartBox,legend),note)],
      ['kpi','In sintesi','list',null,B.card({title:'In sintesi',icon:'list'},kpis)],
      ['spend','Spesa nel periodo','euro','chart',monthBox],
      ['litres','Litri comprati e consumati','fuel','chart',B.card({title:'Litri comprati e consumati',icon:'fuel'},B.chart(litBox,W.charts.legend([['Comprati','var(--chart-1)'],['Consumati (stima)','var(--chart-3)']])))],
      ['refuels','Ultimi rifornimenti','fuel',null,B.card({title:'Ultimi rifornimenti',icon:'fuel',action:addBtn},refuelBox)],
      ['climate','Clima e consumi','thermo',null,clim.el],['slope','Consumo in salita e in discesa','route',null,slope.el,true],
      ['settings','Impostazioni dei costi','gear','full',settingsHost],['prices','Prezzi dei carburanti','fuel',null,pricesHost]]);
    const el=h('div.view.view-costs',h('div.row.wrap',periodSeg),grid.el);
    const WL=wide(ctx)?520:320,HL=wide(ctx)?210:170,WB=wide(ctx)?1000:320,HB=wide(ctx)?230:170;
    // #/spese/fuel/<n> (link «Modifica» di Telegram): il rifornimento si apre appena arrivano i dati, una volta sola
    let wanted=null;
    function openWanted(){
      if(wanted==null||!store.data.summary)return;
      const r=(store.data.summary.refuels||[]).find(x=>x.id===wanted);wanted=null;
      root.history.replaceState(root.history.state,'',ctx.href('spese/fuel'));
      if(r)W.pages.refuelForm(ctx,r);else toast('Rifornimento non trovato tra quelli del periodo',true);
    }
    function draw(){
      const f=store.data.forecast,v=store.forecastView();
      if(v){
        const spent=f.actual?.cost,total=f.forecast?.cost,pct=spent!=null&&total?Math.min(100,spent/total*100):0;
        const big=h('strong.cost-hero__value',{id:'costs-headline'},'—');
        head.replaceChildren(h('span.eyebrow',f.forecast?'Previsione a fine mese':'Speso finora questo mese'),big,h('p.muted',v.range),
          v.chart?h('div.meter.is-ok',{'aria-hidden':'true'},h('i',{style:{'--w':`${pct}%`}})):null,v.chart?h('p.muted.small',`${fmt.eur(spent)} spesi su ${fmt.eur(total)} previsti`):null);
        big.textContent=v.headline;
        B.fill(kpis,v.kpis.length?dl(v.kpis.map(k=>[k.label,k.value,k.note])):empty('euro','Nessun dato per il mese.'));
        note.textContent=v.note;
        chartBox.replaceChildren();legend.hidden=!v.chart;
        if(v.chart)chartBox.append(charts.lineChart({series:[{values:v.chart.projected,proj:true},{values:v.chart.actual,fill:true,dot:(()=>{let last=-1;v.chart.actual.forEach((x,i)=>{if(x!=null)last=i;});return last<0?null:last;})()}],
          labels:v.chart.labels,width:WL,height:HL,unit:x=>`${Math.round(x)}€`}));
        else chartBox.append(empty('pulse','Il grafico arriva con la previsione.'));
      }else head.replaceChildren(h('span.skel',{style:{width:'160px',height:'48px'}}));
      const s=store.data.summary;
      if(s){
        const series=(s.series||[]),g=store.group(),sp=C.spendChart(series,g),short=l=>l.replace(/ \d{4}$/,'').replace('sett. ','');
        monthChart.replaceChildren(series.length?charts.barChart({bars:sp.labels.map((l,i)=>({label:short(l),value:(sp.trips[i]||0)+0})),width:WB,height:HB,unit:x=>`${Math.round(x)}€`}):empty('euro','Nessun dato nel periodo.'));
        const t=s.totals||{};
        B.fill(totals,(dl([['Costo ogni 100 km',t.cost_per_100km!=null?fmt.eur(t.cost_per_100km):'—','stima'],['Prezzo medio',t.avg_price!=null?`${fmt.num(t.avg_price,3)} €/L`:'—']])));
        const rf=[...(s.refuels||[])].reverse().slice(0,12);
        refuelBox.replaceChildren(...(rf.length?rf.map(r=>B.row({icon:'fuel',title:[r.brand,r.station_name].filter(Boolean).join(' · ')||'Rifornimento',
          sub:`${fmt.short(r.occurred_ms)} · ${fmt.num(r.litres,1)} L${r.price_eur_l!=null?` a ${fmt.num(r.price_eur_l,3)} €/L`:''}${r.status==='auto'?' · da confermare':''}`,side:fmt.eur(r.cost),
          sideSub:B.acts(
            r.status==='auto'?h('button.btn.btn--soft.btn--sm',{type:'button',async onclick(e){const b=e.currentTarget;b.disabled=true;try{await store.confirmRefuel(r.id);toast('Rifornimento confermato');}catch(err){b.disabled=false;toast(err.message,true);}}},'Conferma'):null,
            h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>W.pages.refuelForm(ctx,r)},'Modifica'),
            r.status==='auto'?h('button.btn.btn--ghost.btn--sm',{type:'button',async onclick(){if(!confirm('Scartare questo rifornimento rilevato? Non verrà conteggiato.'))return;try{await W.send('PATCH',`/api/costs/refuels/${r.id}`,{status:'dismissed'});toast('Rifornimento scartato');await store.load();}catch(err){toast(err.message,true);}}},'Scarta'):null)})):[empty('fuel','Nessun rifornimento nel periodo.')]));
        const lc=C.litresChart(series,g);
        litBox.replaceChildren(series.length?W.charts.groupChart({labels:lc.labels.map(short),sets:[{label:'Comprati',values:lc.bought,color:'var(--chart-1)'},{label:'Consumati (stima)',values:lc.burned,color:'var(--chart-3)'}],width:WL,height:HL,unit:x=>`${Math.round(x)} L`}):empty('fuel','Nessun dato nel periodo.'));
      }
    }
    return {el,open(id){wanted=id;openWanted();},update(what){if(['forecast','summary'].includes(what))draw();if(what==='summary')openWanted();grid.update(what);},show(){grid.show();draw();clim.show();slope.show();if(!settingsBuilt&&W.pages.costSettings){settingsBuilt=true;const cs=W.pages.costSettings(ctx);settingsHost.append(cs.el);pricesHost.append(cs.prices);cs.load();}},hide(){grid.hide();}};
  }

  // ============================ Assistente ===============================================================================
  const CHIPS=['Quanto spenderò questo mese?','Quanti km ho fatto questa settimana?','Qual è stato il viaggio più lungo?','Cosa devo fare sull\'auto?','Su cosa devo lavorare?'];
  function assistant(ctx,{page=()=>'live'}={}){
    const log=h('ol.chat-log',{'aria-live':'polite'}),input=h('input.field',{type:'text',placeholder:'Chiedi dei tuoi viaggi, consumi, spese…',maxlength:300,'aria-label':'Domanda'}),send=h('button.btn',{type:'submit'},icon('send'),'Chiedi');
    const chips=h('div.row.wrap',CHIPS.map(c=>h('button.chip',{type:'button',onclick:()=>ask(c)},c)));
    const form=h('form.chat-form.row',{onsubmit(e){e.preventDefault();const t=input.value;if(t.trim()){input.value='';ask(t);}}},h('div.grow',input),send);
    let busy=false;
    const el=h('div.view.view-chat',h('section.card.chat-card',h('div.card__head',icon('spark'),h('h2','Assistente'),h('span.pill.pill--accent','con i tuoi dati')),log,chips,form));
    function draw(){
      if(!store.chat.length)store.chat.push({from:'coach',text:'Ciao! Chiedimi di viaggi, consumi, spese o manutenzione: rispondo con i tuoi dati.'});
      log.replaceChildren(...store.chat.map(e=>h(`li.msg.msg--${e.from}${e.kind==='error'?'.is-error':''}`,h('p',e.pending?'Sto leggendo i tuoi dati…':e.text),e.model?h('small.msg__by',`Domanda letta da ${root.WaveModelLabel?.label(e.model)||e.model}`):null)));
      log.scrollTop=log.scrollHeight;
    }
    async function ask(text){
      text=(text||'').trim();if(!text||busy)return;busy=true;send.disabled=true;
      const pending={from:'coach',pending:true};store.chat.push({from:'you',text},pending);draw();
      Object.assign(pending,await store.ask(text,page()));pending.pending=false;busy=false;send.disabled=false;draw();
    }
    return {el,update(){},show(){draw();},hide(){},prefill(q){input.value=q;setTimeout(()=>input.focus({preventScroll:true}),350);}};
  }

  // ============================ Altro ====================================================================================
  const CLASSIC=[['/live','Live','gauge'],['/trips','Storico viaggi','route'],['/driving','Driving Events','pulse'],['/coaching','Coaching','smile'],['/costs','Costi','euro'],['/maintenance','Manutenzione','wrench'],
    ['/notifications','Notifiche e regole','bell'],['/assistant','Assistente','spark'],['/system','Sistema','server'],['/settings','Impostazioni','gear'],['/guide','Guida','list']];
  function more(ctx,{otherUi}={}){
    const themeBox=h('div'),themeNote=h('p.muted.small',{style:{marginTop:'10px'}}),fontBox=h('div.row.wrap'),notesBox=h('div.list'),maintBox=h('div.list'),ver=h('p.muted.small','WAVE');
    const off=h('p.pill.pill--warn',{hidden:true},icon('wifioff'),'Dati salvati: sei offline');
    const readAll=h('button.btn.btn--soft.btn--sm',{type:'button',hidden:true,async onclick(){try{await store.markRead();toast('Tutte lette');}catch(e){toast(e.message,true);}}},'Segna tutte come lette');
    // «Altro» sul telefono: le sezioni a gruppi, gli stessi della barra laterale del sito (sections.js)
    const hubRow=([r,l,ic,d])=>h('a.item',{href:ctx.href(r)},h('span.item__icon',icon(ic)),h('span.item__main',h('strong',l),h('span',d)),icon('right','item__go'));
    const hubCard=ctx.hub?h('section.card.hub',h('div.card__head',h('h2','Sezioni')),...W.sections.GROUPS.map(([g,label])=>{const its=ctx.hub.filter(x=>x[4]===g);
      return its.length?h('div.hub__group',h('h3.hub__title',label),h('div.list',its.map(hubRow))):null;})):null;
    const el=h('div.view.view-more',hubCard,h('div.cols',
      h('section.card',h('div.card__head',h('h2','Aspetto')),h('h3',{style:{margin:'0 0 8px',fontSize:'.95rem'}},'Stile dell’interfaccia'),W.skinPicker(),
        h('h3',{style:{margin:'18px 0 8px',fontSize:'.95rem'}},'Tema'),themeBox,themeNote,
        h('h3',{style:{margin:'16px 0 8px',fontSize:'.95rem'}},'Font della scritta sull’auto'),fontBox,off),
      h('section.card',h('div.card__head',h('h2','Interfaccia classica')),h('p.muted',{style:{marginBottom:'8px'}},'La versione precedente resta sempre disponibile, con tutte le pagine.'),
        h('div.list',[...(otherUi?[otherUi]:[]),...CLASSIC.map(([href,label,ic])=>[href,label,ic])].map(([href,label,ic])=>h('a.item',{href},h('span.item__icon',icon(ic)),h('span.item__main',h('strong',label)),icon('external','item__go')))))),ver);
    function draw(){
      const lock=W.Theme.locked();
      themeBox.replaceChildren(segmented([['auto','Auto','auto'],['light','Chiaro','sun'],['dark','Scuro','moon']],lock||W.Theme.mode(),v=>W.Theme.set(v)));
      themeBox.style.opacity=lock?'.45':'';themeBox.style.pointerEvents=lock?'none':'';
      themeNote.textContent=lock?`Lo stile «${W.Skin.def(W.Skin.current()).label}» usa sempre il tema ${lock==='dark'?'scuro':'chiaro'}: scegli «Attuale» per cambiarlo.`:'«Auto» passa allo scuro la sera (19–7). La scelta vale anche per il sito classico.';
      fontBox.replaceChildren(...W.Fonts.list.map(f=>h('button.chip',{type:'button','aria-pressed':String(W.Fonts.current()===f.key),style:f.family?{fontFamily:f.family,fontWeight:f.weight}:{},onclick:()=>W.Fonts.set(f.key)},f.label)));
      const notes=store.data.notes;readAll.hidden=!notes?.unread_count;
      notesBox.replaceChildren(...(notes?.items?.length?notes.items.slice(0,12).map(n=>h(`div.item${n.read_at_ms?'.is-read':''}`,h('span.item__icon',{class:n.severity==='warning'||n.severity==='critical'?'is-bad':''},icon('bell')),
        h('span.item__main',h('strong',n.rule_name),h('span',n.message)),h('span.item__side',h('span',M.ago(n.created_at_ms,Date.now()))))):[empty('bell','Nessuna notifica.')]));
      const items=(store.data.maint?.items||[]).filter(i=>i.level in {overdue:1,soon:1,ok:1}).slice(0,8);
      maintBox.replaceChildren(...(items.length?items.map(i=>h('div.item',h('span.item__icon',{class:i.level==='overdue'?'is-bad':''},icon('wrench')),h('span.item__main',h('strong',i.name),h('span',M.maintenanceTile({items:[i]}).sub)),
        h('span.item__side',h(`span.pill.pill--${i.level==='overdue'?'bad':i.level==='soon'?'warn':'ok'}`,i.level==='overdue'?'Scaduta':i.level==='soon'?'In arrivo':'In regola')))):[empty('wrench','Nessuna voce di manutenzione.')]));
      off.hidden=!W.net.offline;
    }
    W.net.listeners.add(()=>{off.hidden=!W.net.offline;});
    document.addEventListener('wave:thememode',()=>draw());document.addEventListener('wave:skin',()=>draw());document.addEventListener('wave:fontchange',()=>draw());
    return {el,update(what){if(['notes','maint'].includes(what))draw();},async show(){draw();const v=await store.version();ver.textContent=v?.version?`WAVE ${v.version}${v.build?` · build ${v.build}`:''} · interfaccia Next`:'WAVE · interfaccia Next';},hide(){}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{views:{trips,tripDetail,costs,assistant,more,tripRowEl}});
})(globalThis);
