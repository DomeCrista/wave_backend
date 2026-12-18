/* WAVE Next — schede «Percorsi» (WI-152) e «Punti critici» (WI-153) della pagina Guida, ADR-0142.
   Percorsi: i viaggi con la stessa partenza e lo stesso arrivo, confrontati su durata, consumo e ora di partenza (la striscia delle ore).
   Punti critici: dove frenate, accelerazioni e curve decise tornano più spesso, su una mappa a cerchi (grandezza = quante volte, colore = gravità). */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-places.test.cjs) -------------------------------------------------------------------------------
  const CATS={braking:['Frenate','down'],acceleration:['Accelerazioni','up'],steering:['Curve','leftright'],hard_brake:['Frenate forti','bolt'],jerk:['Vibrazioni','pulse'],slip:['Aderenza persa','abs'],speeding:['Oltre il limite','limit']};
  const CAT_NOTE={braking:'manovre di frenata rilevate dall’auto',acceleration:'accelerazioni decise',steering:'curve prese con forza laterale alta',
    hard_brake:'pressione dei freni da 25 bar in su',jerk:'sobbalzi: buche o fondo rovinato (sperimentale)',
    slip:'interventi di ESP, controllo di trazione o ABS: fondo scivoloso (un campione al secondo)',
    speeding:'tratti sopra il limite letto dalla telecamera dell’auto, oltre la tolleranza di 5 km/h'};
  const DEFAULT_CATS=['braking','acceleration','steering','hard_brake'];
  const WEEKDAYS=['lunedì','martedì','mercoledì','giovedì','venerdì','sabato','domenica'];
  const pad=n=>String(n).padStart(2,'0');
  const num=(v,d=0)=>v==null||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  const between=hh=>`tra le ${hh} e le ${(hh+1)%24}`;
  const routeName=r=>r.loop?`Giro da ${r.from?.name||'Luogo'}`:`${r.from?.name||'Luogo'} → ${r.to?.name||'Luogo'}`;
  /** Le 24 ore della striscia: altezza = durata mediana (più alta = più lunga), l'ora migliore e la peggiore segnate. */
  function hourStrip(slots,best){
    const by=new Map((slots||[]).filter(s=>s.duration_min!=null).map(s=>[s.hour,s])),vals=[...by.values()].map(s=>s.duration_min);
    const lo=Math.min(...vals),hi=Math.max(...vals);
    return Array.from({length:24},(_,hour)=>{
      const s=by.get(hour);if(!s)return {hour,empty:true};
      return {hour,value:s.duration_min,trips:s.trips,days:s.days,comparable:!!s.comparable,best:best?.hour===hour,worst:best?.worst_hour===hour,
        level:hi>lo?.3+.7*(s.duration_min-lo)/(hi-lo):.6};
    });
  }
  function bestText(b){
    if(!b)return null;
    return `Partendo ${between(b.hour)} ci metti di solito ${num(b.value,0)} min: ${num(b.gain,0)} min meno che ${between(b.worst_hour)}.`;
  }
  function cheapText(c){
    if(!c||!(c.gain>0))return null;
    return `Il consumo più basso è ${between(c.hour)}: ${num(c.value,1)} L/100 km di solito.`;
  }
  function deltaText(d){
    if(d==null)return null;
    if(Math.abs(d)<1)return 'come al solito';
    return `${d>0?'+':'−'}${num(Math.abs(d),0)} min`;
  }
  const deltaTone=d=>d==null||Math.abs(d)<1?null:d<0?'ok':d>=3?'bad':'warn';
  const when=t=>`${WEEKDAYS[t.weekday]||''} alle ${pad(t.hour)}:${pad(t.minute||0)}`.trim();
  const spotRadius=(count,max)=>Math.round(7+Math.sqrt(count/Math.max(1,max))*17);
  function spotTitle(c){return (CATS[c.main]||['Eventi'])[0];}
  function spotSub(c){
    const times=`${c.count} ${c.count===1?'volta':'volte'}`;
    return c.days?`${times} in ${c.days} ${c.days===1?'giorno':'giorni diversi'}`:times;
  }
  const spotMix=c=>Object.entries(c.by_category||{}).sort((a,b)=>b[1]-a[1]).map(([k,n])=>`${(CATS[k]||[k])[0].toLowerCase()} ${n}`).join(', ');
  // ---- mappa di calore (WI-162): ogni viaggio è un tratto quasi trasparente; dove i tratti si sommano la densità sale e diventa colore
  /** Tavolozza di 256 colori RGBA per la densità 0..255: trasparente → colore del tema → `peak` (bianco nei temi scuri). */
  function heatPalette(accent,peak){
    const stops=[[0,[...accent,0]],[.12,[...accent,110]],[.45,[...accent,235]],[1,[...peak,255]]],out=new Uint8ClampedArray(256*4);
    for(let i=0;i<256;i++){
      const x=i/255,k=stops.findIndex(s=>s[0]>=x),[x1,c1]=stops[Math.max(1,k)],[x0,c0]=stops[Math.max(0,k-1)],f=x1>x0?(x-x0)/(x1-x0):1;
      for(let j=0;j<4;j++)out[i*4+j]=Math.round(c0[j]+(c1[j]-c0[j])*Math.min(1,Math.max(0,f)));
    }
    return out;
  }
  /** Spessore del tratto in px: sottile da lontano, più largo vicino alla strada. */
  const heatWidth=zoom=>Math.min(6,Math.max(2,2.4+(zoom-10)*.6));
  /** Opacità di un passaggio: con pochi viaggi ognuno si vede, con tanti solo le strade ripetute si accendono. */
  const heatAlpha=n=>Math.min(.45,Math.max(.07,1.6/Math.sqrt(Math.max(1,n))));
  if(typeof module!=='undefined'&&module.exports){module.exports={CATS,DEFAULT_CATS,routeName,hourStrip,bestText,cheapText,deltaText,deltaTone,when,spotRadius,spotTitle,spotSub,spotMix,heatPalette,heatWidth,heatAlpha};return;}

  const W=root.WaveNext,{h,icon,store,overlay,settle,get,segmented}=W;
  const tok=(n,d)=>W.tokenColor(n,d);
  const SEV_VAR={1:'--ok',2:'--warn',3:'--bad'},SEV_FALL={1:'#0f9d74',2:'#c98a12',3:'#d63a43'};
  const wide=ctx=>ctx.mode==='desktop';
  const devPath=()=>store.device?`/devices/${encodeURIComponent(store.device)}`:'';
  const PIN=(L,kind)=>L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${kind}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});

  // ============================ Percorsi =============================================================================================
  function strip(r){
    const cells=hourStrip(r.slots,r.best_time);
    const el=h('div.hstrip',{role:'img','aria-label':r.best_time?bestText(r.best_time):'Durata per ora di partenza'},
      h('div.hstrip__bars',cells.map(c=>h(`span.hstrip__h${c.empty?'.is-empty':''}${c.best?'.is-best':''}${c.worst?'.is-worst':''}${!c.empty&&!c.comparable?'.is-once':''}`,
        {style:c.empty?{}:{'--lv':c.level.toFixed(3)},title:c.empty?`${pad(c.hour)}:00 nessuna partenza`:`${pad(c.hour)}:00 · ${num(c.value,0)} min di solito · ${c.trips} ${c.trips===1?'viaggio':'viaggi'} in ${c.days} ${c.days===1?'giorno':'giorni'}`},
        c.best?h('b',`${num(c.value,0)}′`):null))),
      h('div.hstrip__axis',[0,6,12,18,23].map(hh=>h('span',{style:{'--at':(hh/23).toFixed(4)}},hh===23?'24':String(hh)))));
    return el;
  }
  function routeDetail(ctx,r,reopen){
    const B=W.b,mapEl=h('div.map.map--sm.route-map'),trips=r.trip_list||[];
    const back=r.return_id?h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>reopen(r.return_id)},icon('refresh'),'Vedi il ritorno'):null;
    const facts=B.facts([['Di solito',`${num(r.duration_min,0)} min`,r.duration_best_min!=null?`da ${num(r.duration_best_min,0)} a ${num(r.duration_worst_min,0)} min`:null],
      ['Consumo',r.l_per_100km!=null?`${num(r.l_per_100km,1)} L/100 km`:'—','stima, valore mediano'],['Distanza',`${num(r.distance_km,1)} km`],
      ['Velocità media',r.speed_mean_kmh!=null?`${num(r.speed_mean_kmh,0)} km/h`:'—'],
      ['Frenate forti',r.brake_hard_per_100km!=null?`${num(r.brake_hard_per_100km,1)} ogni 100 km`:'—','dalla pressione dei freni']]);
    const advice=[bestText(r.best_time),cheapText(r.cheapest_time)].filter(Boolean);
    const box=h('div.col.route-detail',
      h('div.route-head',h('span.route-head__ic',icon(r.loop?'refresh':'route')),h('div.grow',h('h2',routeName(r)),
        h('p.muted',`${r.trips} viaggi in ${r.days} ${r.days===1?'giorno':'giorni'}, fiducia ${r.confidence||'bassa'}`)),back),
      h('section',h('h3','Quando conviene partire'),strip(r),
        advice.length?advice.map(t=>B.text(t)):B.note('Per consigliarti un orario servono partenze in almeno due ore diverse, ognuna vista in due giorni.')),
      facts,
      h('div.cols.route-split',h('div.col',h('h3','Dove'),mapEl,h('p.muted.small','Partenza e arrivo approssimati al chilometro; la linea è l’ultimo viaggio.')),
        h('div.col',h('h3','Viaggio per viaggio'),trips.length?h('div.list',trips.map(t=>h('a.item',{href:ctx.href(`trip/${t.trip_id}`)},
          h('span.item__main',h('strong',when(t)),h('span',[`${num(t.duration_min,0)} min`,t.l_per_100km!=null?`${num(t.l_per_100km,1)} L/100 km`:null,t.usable?null:'dati incompleti'].filter(Boolean).join(' · '))),
          h('span.item__side',deltaText(t.duration_delta_min)?W.pages.pill(deltaText(t.duration_delta_min),deltaTone(t.duration_delta_min)):null,
            t.fuel_delta_percent!=null&&Math.abs(t.fuel_delta_percent)>=5?h('span',`consumo ${t.fuel_delta_percent>0?'+':'−'}${Math.abs(t.fuel_delta_percent)} %`):null)))):B.empty('route','Nessun viaggio.'))));
    setTimeout(async()=>{
      let M;try{M=await W.createMap(mapEl,{zoomControl:wide(ctx)});}catch{mapEl.replaceChildren(h('p.map-msg',{style:{position:'static'}},'Mappa non disponibile'));return;}
      const A=r.start,Bp=r.end,accent=tok('--accent','#0782a2');
      M.L.marker(A,{icon:PIN(M.L,'a'),interactive:false}).addTo(M.layer).bindTooltip(r.from?.name||'Partenza');
      if(!r.loop)M.L.marker(Bp,{icon:PIN(M.L,'b'),interactive:false}).addTo(M.layer).bindTooltip(r.to?.name||'Arrivo');
      let bounds=M.L.latLngBounds([A,Bp]).pad(.3);
      M.map.fitBounds(bounds,{padding:[24,24],maxZoom:15,animate:false});
      const o=await settle(get(`/driving/devices/${encodeURIComponent(store.device)}/trips/${r.last_trip_id}/overview`));
      const paths=o.ok?(o.value.route?.paths||[]).map(p=>p.map(([lon,lat])=>[lat,lon])).filter(p=>p.length>1):[];
      if(paths.length){M.L.polyline(paths,{color:accent,weight:4,opacity:.9,lineJoin:'round',interactive:false}).addTo(M.layer);bounds=M.L.latLngBounds(paths.flat());M.map.fitBounds(bounds,{padding:[24,24],maxZoom:16,animate:!W.reduced()});}
    },420);
    return box;
  }
  function openRoute(ctx,id){
    const holder=h('div.route-detail',W.b.skeleton(220));
    const ov=overlay(holder,{sheet:!wide(ctx)});if(wide(ctx))ov.box.classList.add('modal--wide');
    (async()=>{
      const r=await settle(get(`/api/insights${devPath()}/routes/${id}`));
      if(!r.ok){holder.replaceChildren(W.b.empty('route',r.error.status===404?'Questo percorso non c’è più: i viaggi sono cambiati.':`Percorso non disponibile: ${r.error.message}`));return;}
      holder.replaceWith(routeDetail(ctx,r.value.route,next=>{ov.close();setTimeout(()=>openRoute(ctx,next),200);}));
    })();
  }
  // Colore CSS qualsiasi (token del tema) → [r, g, b], letto dal browser.
  function rgbOf(css,fallback){
    try{const c=document.createElement('canvas').getContext('2d');c.fillStyle=fallback;c.fillStyle=css;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data].slice(0,3);}
    catch{return [7,130,162];}
  }
  function themePalette(){
    const bg=rgbOf(tok('--bg','#fff'),'#fff'),dark=(bg[0]*299+bg[1]*587+bg[2]*114)/1000<128;
    return heatPalette(rgbOf(tok('--accent','#0782a2'),'#0782a2'),dark?[255,255,255]:rgbOf(tok('--text','#12181d'),'#12181d'));
  }
  /** Livello Leaflet su canvas: i tratti si sommano in trasparenza, poi la densità (canale alfa) diventa colore con la tavolozza del tema. */
  function heatLayer(L){
    return new (L.Layer.extend({
      onAdd(map){this._map=map;this._c=L.DomUtil.create('canvas','heat-canvas leaflet-zoom-hide',map.getPane('overlayPane'));map.on('moveend zoomend resize',this._draw,this);this._draw();},
      onRemove(map){this._c.remove();map.off('moveend zoomend resize',this._draw,this);},
      set(tracks,trips,palette){this._t=(tracks||[]).map(p=>({p,b:L.latLngBounds(p)}));this._n=trips;this._pal=palette;if(this._map)this._draw();},
      palette(p){this._pal=p;if(this._map)this._draw();},
      _draw(){
        const map=this._map,c=this._c;if(!map||!c)return;
        const size=map.getSize(),dpr=Math.min(2,root.devicePixelRatio||1);
        L.DomUtil.setPosition(c,map.containerPointToLayerPoint([0,0]));
        c.width=Math.round(size.x*dpr);c.height=Math.round(size.y*dpr);c.style.width=`${size.x}px`;c.style.height=`${size.y}px`;
        const g=c.getContext('2d');if(!this._t?.length||!this._pal||!c.width||!c.height)return;
        g.setTransform(dpr,0,0,dpr,0,0);g.lineCap='round';g.lineJoin='round';g.lineWidth=heatWidth(map.getZoom());
        g.strokeStyle=`rgba(255,255,255,${heatAlpha(this._n||this._t.length)})`;
        const view=map.getBounds().pad(.1);
        for(const {p,b} of this._t){
          if(!view.intersects(b))continue;
          g.beginPath();p.forEach((ll,i)=>{const q=map.latLngToContainerPoint(ll);i?g.lineTo(q.x,q.y):g.moveTo(q.x,q.y);});g.stroke();
        }
        const img=g.getImageData(0,0,c.width,c.height),d=img.data,pal=this._pal;
        for(let i=3;i<d.length;i+=4){const a=d[i];if(!a)continue;const k=a*4;d[i-3]=pal[k];d[i-2]=pal[k+1];d[i-1]=pal[k+2];d[i]=pal[k+3];}
        g.setTransform(1,0,0,1,0,0);g.putImageData(img,0,0);
      }
    }))();
  }
  function heatCard(ctx,onReady){
    const B=W.b,st={range:'all',seq:0,data:null,on:false};
    const mapEl=h('div.map.heat-map',{role:'img','aria-label':'Mappa di calore dei percorsi: più chiaro dove passi più spesso'}),note=h('span.muted.small');
    const seg=segmented([['30d','30 giorni'],['90d','90 giorni'],['365d','Un anno'],['all','Sempre']],st.range,v=>{st.range=v;load();});
    const foot=B.slot();
    const card=B.card({title:'Mappa di calore',icon:'map',action:note,cls:'.map-card'},h('div.row.wrap.heat-tools',seg),mapEl,foot);
    let M=null,mapP=null,layer=null,fitted=null,moved=false;
    // inquadra tutte le strade; finché non muovi la mappa si rinquadra anche quando la scheda cambia misura (la griglia si assesta dopo)
    const fit=()=>{const b=st.data?.bounds;if(!M||!b||moved||!mapEl.clientWidth||!mapEl.clientHeight)return;M.map.invalidateSize();M.map.fitBounds(b,{padding:[24,24],maxZoom:15,animate:false});};
    for(const ev of ['pointerdown','wheel','keydown'])mapEl.addEventListener(ev,()=>{moved=true;},{passive:true});
    async function draw(){
      const d=st.data;if(!d||!st.on)return;
      note.textContent=d.trips?`${d.trips} ${d.trips===1?'viaggio':'viaggi'}`:'';
      B.fill(foot,d.tracks_missing?B.foot(`Sto ancora leggendo ${d.tracks_missing} viaggi: riapri la scheda tra poco per vederli.`)
        :B.foot(d.trips?'Più chiaro dove passi più spesso. Solo i tratti con il GPS: niente linee dove il segnale mancava.':'Nessun viaggio con il GPS in questo periodo.'));
      try{mapP=mapP||W.createMap(mapEl,{zoomControl:wide(ctx)});M=await mapP;}catch{mapP=null;note.textContent='Mappa non disponibile';return;}
      if(!st.on)return;
      M.map.invalidateSize();
      if(!layer)layer=heatLayer(M.L).addTo(M.map);
      layer.set(d.tracks,d.trips,themePalette());
      const key=`${st.range}:${JSON.stringify(d.bounds)}`;
      if(fitted!==key){fitted=key;moved=false;}
      onReady?.();fit();
    }
    async function load(){
      if(!store.device&&!store.loaded.summary)return;
      const seq=++st.seq,r=await settle(get(`/api/insights${devPath()}/heatmap?range=${st.range}`));if(seq!==st.seq)return;
      if(!r.ok){note.textContent='';B.fill(foot,B.empty('map',`Mappa non disponibile: ${r.error.message}`));return;}
      st.data=r.value;draw();
    }
    const repaint=()=>{if(layer&&st.on)layer.palette(themePalette());};
    document.addEventListener('wave:theme',repaint);document.addEventListener('wave:skin',()=>setTimeout(repaint,60));
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>{M?.map.invalidateSize();fit();}).observe(mapEl);
    return {card,show(){st.on=true;if(st.data)draw();else load();},hide(){st.on=false;},reload(){if(!st.data)load();}};
  }
  function routesPane(ctx){
    const B=W.b,st={seq:0,data:null,on:false};
    const kt=W.pages.tileSet([['rt-n','Percorsi abituali','pins'],['rt-share','Viaggi su un percorso abituale','check'],['rt-top','Il più frequente','star']]);
    const list=B.card({title:'I tuoi percorsi',icon:'pins'},B.skeleton(140));
    const heat=heatCard(ctx,()=>grid.relayout()),cov=W.coverage.card(ctx,()=>grid.relayout());
    const grid=W.grid.of('guida-routes',ctx,[...kt.entries,['heat','Mappa di calore','map','map',heat.card],['cov','Copertura rete','wifioff','map',cov.card],['routes','I tuoi percorsi','pins','full',list]]);
    function draw(){
      const d=st.data,rs=d.routes,all=d.trips_on_routes+d.other_trips;
      kt.set([['',String(rs.length),rs.length?'viaggi ripetuti almeno due volte':'ancora nessuno'],
        ['',all?`${Math.round(d.trips_on_routes/all*100)} %`:'—',`${d.trips_on_routes} viaggi su ${all}`,null,all?d.trips_on_routes/all*100:null],
        ['',rs[0]?`${rs[0].trips} viaggi`:'—',rs[0]?routeName(rs[0]):'']]);
      const missing=d.digests_missing?B.foot(`Sto ancora analizzando ${d.digests_missing} viaggi: riapri la scheda tra poco per vederli.`):null;
      if(!rs.length){B.fill(list,B.empty('route','Un percorso compare quando fai almeno due viaggi con la stessa partenza e lo stesso arrivo.'),missing);return;}
      B.fill(list,B.list(rs.map(r=>B.row({onclick:()=>openRoute(ctx,r.id),icon:r.loop?'refresh':'route',title:routeName(r),
        sub:[`${r.trips} viaggi`,`${num(r.distance_km,1)} km`,r.l_per_100km!=null?`${num(r.l_per_100km,1)} L/100 km`:null].filter(Boolean).join(', '),
        side:`${num(r.duration_min,0)} min`,sideSub:r.best_time?`meglio alle ${pad(r.best_time.hour)}:00`:'di solito',go:'right'}))),
        missing||B.foot('I nomi vengono dalle tue zone: crea «Casa» in Notifiche → Zone e «Luogo A» prende quel nome.'));
    }
    async function load(){
      if(!store.device&&!store.loaded.summary)return;
      const seq=++st.seq,r=await settle(get(`/api/insights${devPath()}/routes`));if(seq!==st.seq)return;
      if(!r.ok){B.fill(list,B.empty('pins',`Percorsi non disponibili: ${r.error.message}`));return;}
      st.data=r.value;draw();grid.relayout();
    }
    return {el:grid.el,show(){st.on=true;grid.show();load();heat.show();cov.show();},hide(){st.on=false;grid.hide();heat.hide();cov.hide();},
      update(what){if(what==='car'&&st.on){if(!st.data)load();heat.reload();}}};
  }

  // ============================ Punti critici =========================================================================================
  function hotspotsPane(ctx){
    const B=W.b,st={range:'90d',cats:new Set(DEFAULT_CATS),sev:1,seq:0,data:null,on:false,focus:null};
    const tools=segmented([['30d','30 giorni'],['90d','90 giorni'],['365d','Un anno'],['all','Sempre']],st.range,v=>{st.range=v;load();});
    const kt=W.pages.tileSet([['hs-rec','Punti che tornano','pin'],['hs-n','Eventi sulla mappa','pulse'],['hs-top','Il punto più frequente','bolt']]);
    const chips=h('div.row.wrap'),sevs=h('div.row.wrap');
    const filters=B.card({title:'Cosa mostrare',icon:'funnel'},chips,sevs,B.foot('Cerchio pieno: torna in giorni diversi. Vuoto: è successo un giorno solo. Il colore è la gravità più alta.'));
    const mapEl=h('div.map.spots-map'),mapNote=h('span.muted.small');
    const mapCard=B.card({title:'Mappa',icon:'map',action:mapNote,cls:'.map-card'},mapEl);
    const list=B.card({title:'I punti che tornano',icon:'pin'},B.skeleton(140));
    const grid=W.grid.of('guida-spots',ctx,[...kt.entries,['map','Mappa','map','map',mapCard],['spots','I punti che tornano','pin',null,list],['filters','Cosa mostrare','funnel',null,filters]]);
    let M=null,mapP=null,markers=[];
    const color=sev=>tok(SEV_VAR[sev]||'--accent',SEV_FALL[sev]||'#0782a2');
    function drawChips(){
      chips.replaceChildren(...Object.entries(CATS).map(([k,[label,ic]])=>h('button.chip',{type:'button','aria-pressed':String(st.cats.has(k)),title:CAT_NOTE[k],onclick(){
        if(st.cats.has(k)){if(st.cats.size===1)return;st.cats.delete(k);}else st.cats.add(k);drawChips();load();}},icon(ic),label)));
      sevs.replaceChildren(...[[1,'Ogni gravità'],[2,'Medie e forti'],[3,'Solo forti']].map(([v,l])=>h('button.chip',{type:'button','aria-pressed':String(st.sev===v),onclick(){st.sev=v;drawChips();load();}},l)));
    }
    async function openManeuver(id){
      const r=await settle(get(`/driving/devices/${encodeURIComponent(store.device)}/maneuvers/${id}`));
      if(!r.ok){W.toast(`Manovra non disponibile: ${r.error.message}`,true);return;}
      W.pages.maneuverPick(ctx,r.value);
    }
    function popup(c){
      const box=h('div.spot-pop',h('strong',`${spotTitle(c)}: ${spotSub(c)}`),Object.keys(c.by_category||{}).length>1?h('span.muted.small',spotMix(c)):null,
        c.last_ms?h('span.muted.small',`ultima volta il ${new Date(c.last_ms).toLocaleDateString('it-IT',{day:'numeric',month:'long'})}`):null,
        h('div.row.wrap',c.maneuver_ids?.length?h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>openManeuver(c.maneuver_ids[0])},icon('play'),'Vedi la manovra'):null,
          c.trip_ids?.length?h('a.btn.btn--ghost.btn--sm',{href:ctx.href(`trip/${c.trip_ids[c.trip_ids.length-1]}`)},icon('route'),'Apri il viaggio'):null));
      return box;
    }
    async function drawMap(){
      const d=st.data;if(!d||!st.on)return;
      if(!d.cells.length){mapNote.textContent='Nessun evento con questi filtri';if(M)M.layer.clearLayers();return;}
      try{mapP=mapP||W.createMap(mapEl,{zoomControl:wide(ctx)});M=await mapP;}catch{mapP=null;mapNote.textContent='Mappa non disponibile';return;}
      if(!st.on)return;
      M.layer.clearLayers();M.map.invalidateSize();markers=[];
      const faint=tok('--faint','#93a0a8'),max=Math.max(...d.cells.map(c=>c.count));
      for(const [lat,lon] of d.points)M.L.circleMarker([lat,lon],{radius:2.5,stroke:false,fillColor:faint,fillOpacity:.55,interactive:false}).addTo(M.layer);
      // i più grandi sotto: un cerchio piccolo resta cliccabile sopra uno grande
      for(const c of [...d.cells].sort((a,b)=>b.count-a.count)){
        const col=color(c.max_severity);
        const mk=M.L.circleMarker([c.lat,c.lon],{radius:spotRadius(c.count,max),color:col,weight:2,fillColor:col,fillOpacity:c.recurring?.42:0}).addTo(M.layer);
        mk.bindPopup(()=>popup(c),{maxWidth:260});mk.bindTooltip(`${spotTitle(c)}: ${spotSub(c)}`);markers.push([c,mk]);
      }
      mapNote.textContent=`${d.cells_total} ${d.cells_total===1?'punto':'punti'} da ${Math.round(d.cell_m)} m`;
      M.map.fitBounds(M.L.latLngBounds(d.cells.map(c=>[c.lat,c.lon])),{padding:[30,30],maxZoom:16,animate:false});
    }
    function focus(c){
      const hit=markers.find(([x])=>x===c);if(!M||!hit)return;
      M.map.setView([c.lat,c.lon],Math.max(M.map.getZoom(),16),{animate:!W.reduced()});setTimeout(()=>hit[1].openPopup(),W.reduced()?0:320);
      mapEl.scrollIntoView({block:'nearest',behavior:W.reduced()?'auto':'smooth'});
    }
    function draw(){
      const d=st.data,top=d.cells[0];
      kt.set([['',String(d.recurring),d.recurring?'in giorni diversi':'nessuno, per ora'],['',String(d.total),`in ${d.cells_total} ${d.cells_total===1?'punto':'punti'}`],
        ['',top?`${top.count} volte`:'—',top?`${spotTitle(top)}, ${top.days} ${top.days===1?'giorno':'giorni'}`:'']]);
      const shown=(d.recurring?d.cells.filter(c=>c.recurring):d.cells).slice(0,12);
      const missing=d.digests_missing?B.foot(`Le frenate forti di ${d.digests_missing} viaggi sono ancora da analizzare: riapri tra poco.`):null;
      B.fill(list,shown.length?B.list(shown.map(c=>B.row({onclick:()=>focus(c),icon:(CATS[c.main]||[0,'pin'])[1],tone:c.max_severity===3?'bad':c.max_severity===2?'warn':'ok',
        title:spotTitle(c),sub:Object.keys(c.by_category||{}).length>1?spotMix(c):c.last_ms?`ultima volta il ${new Date(c.last_ms).toLocaleDateString('it-IT',{day:'numeric',month:'long'})}`:null,side:String(c.count),sideSub:c.days?`${c.days} ${c.days===1?'giorno':'giorni'}`:null,go:'right'}))):B.empty('check','Nessun punto critico con questi filtri.'),
        missing||(!d.recurring&&shown.length?B.foot('Nessun punto torna ancora in giorni diversi: questi sono i singoli eventi.'):null));
      drawMap();grid.relayout();
    }
    async function load(){
      if(!store.device&&!store.loaded.summary)return;
      const seq=++st.seq,q=new URLSearchParams({range:st.range,categories:[...st.cats].join(','),min_severity:String(st.sev)});
      const r=await settle(get(`/api/insights${devPath()}/hotspots?${q}`));if(seq!==st.seq)return;
      if(!r.ok){B.fill(list,B.empty('pin',`Punti critici non disponibili: ${r.error.message}`));return;}
      st.data=r.value;draw();
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>M?.map.invalidateSize()).observe(mapEl);
    document.addEventListener('wave:theme',()=>{if(st.on&&st.data)drawMap();});
    drawChips();
    return {el:grid.el,tools,show(){st.on=true;grid.show();if(st.data)drawMap();else load();},hide(){st.on=false;grid.hide();},update(what){if(what==='car'&&st.on&&!st.data)load();}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{places:{routesPane,hotspotsPane,openRoute}});
})(globalThis);
