/* DEPRECATED (ADR-0090) for event tiles: Driving v2 summaries. Only viewToggle is still used (trips list). Groups are a presentation, never a data merge. */
(function(root){
  'use strict';
  const TITLES=['Evento','Accelerazione brusca','Accelerazione moderata','Frenata brusca','Frenata moderata',
    'Curva intensa','Accelerazione laterale elevata','Variazione brusca di accelerazione','Variazione brusca della spinta laterale','Applicazione pedale',
    'Rilascio pedale','Sterzo brusco','Frenata in curva','Accelerazione e frenata','Frenata e accelerazione',
    'Stop e ripartenze','Sosta al minimo','Regime elevato','Cambio marcia inferito','Probabile freno motore',
    'Carico elevato','Disaccordo velocità ruote','Possibile intervento stabilità','Sequenza inefficiente'];
  const POLICY={gapUs:3000000n,spanUs:12000000n,distanceM:100};
  const fmt=(v,d=1)=>Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:d}):'—';
  const clock=t=>{const s=BigInt(t)/1000000n;return `${s/60n}:${String(s%60n).padStart(2,'0')}`;};
  const title=p=>p.event?TITLES[p.event.type]||'Evento':'Riepilogo in attesa';
  const validLocation=p=>Number.isFinite(p?.location?.latitude)&&Math.abs(p.location.latitude)<=85.05112878&&
    Number.isFinite(p.location.longitude)&&Math.abs(p.location.longitude)<=180;
  const distance=(a,b)=>{const rad=Math.PI/180,dlat=(b.latitude-a.latitude)*rad,dlon=(b.longitude-a.longitude)*rad;
    const h=Math.sin(dlat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dlon/2)**2;
    return 6371000*2*Math.asin(Math.sqrt(Math.min(1,h)));};
  function scope(p){const i=p.identity;return i?JSON.stringify([i.device_id,i.boot_id,i.acquisition_session,
    (p.trip_associations||[]).map(t=>String(t.trip_id)).sort()]):String(p.id);}
  function bounds(p){try{const start=BigInt(p.event.start_us),end=BigInt(p.event.end_us);
    return start>=0n&&end>=start?{start,end}:null;}catch{return null;}}
  function groupEvents(items,enabled=true){
    const buckets=new Map(),groups=[];
    items.forEach((p,order)=>{const b=bounds(p),key=scope(p);
      if(!b){groups.push({members:[p],order});return;}
      if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push({p,order,...b});});
    for(const rows of buckets.values()){
      rows.sort((a,b)=>a.start<b.start?-1:a.start>b.start?1:a.order-b.order);
      let group;
      for(const r of rows){
        const spatial=group&&(!validLocation(r.p)||group.members.every(p=>!validLocation(p)||distance(p.location,r.p.location)<=POLICY.distanceM));
        if(!enabled||!group||r.start-group.end>POLICY.gapUs||
          (r.end>group.end?r.end:group.end)-group.start>POLICY.spanUs||!spatial){
          group={members:[],start:r.start,end:r.end,order:r.order};groups.push(group);
        }
        group.members.push(r.p);group.end=r.end>group.end?r.end:group.end;group.order=Math.min(group.order,r.order);
      }
    }
    return groups.sort((a,b)=>a.order-b.order).map(g=>({...g,key:scope(g.members[0])+':'+g.members[0].identity?.event_id+':'+g.members[0].id}));
  }
  function validValue(v){return v&&v.quality===1&&Number.isFinite(v.value)&&(!v.validity||v.validity==='valid');}
  function sample(p,side,signal){return (p.boundary_metrics?.[side]||p.event?.[side]?.values||[]).find(v=>v.signal===signal&&validValue(v));}
  function measurements(p){
    if(!p.event)return [];
    const rows=[],before=sample(p,'before',1),after=sample(p,'after',1),m=p.metric;
    if(before&&after)rows.push({label:'Velocità ai campioni',value:`${fmt(before.value)} → ${fmt(after.value)} km/h`});
    else if(before||after)rows.push({label:'Velocità osservata',value:`${fmt((before||after).value)} km/h`});
    const labels={1:'Picco accelerazione',2:'Picco accelerazione',3:'Picco decelerazione',4:'Picco decelerazione',
      5:'Picco laterale',6:'Picco laterale',7:'Picco variazione accelerazione',8:'Picco variazione spinta laterale',9:'Velocità pedale',
      10:'Velocità rilascio',11:'Velocità sterzo',18:'Jerk al cambio',21:'Differenza velocità ruote'};
    if(labels[p.event.type]&&Number.isFinite(m?.value)&&m.unit)rows.push({label:labels[p.event.type],value:`${fmt(m.value,2)} ${m.unit}`});
    else if([16,17,18,19].includes(p.event.type)){
      const rpm=(p.event.peak_values||[]).find(v=>v.signal===2&&validValue(v))||sample(p,'before',2);
      if(rpm)rows.push({label:'Regime osservato',value:`${fmt(rpm.value,0)} rpm`});
    }
    return rows.slice(0,2);
  }
  function quality(members){
    if(members.some(p=>!p.event))return {text:'Riepilogo in attesa',kind:'waiting'};
    if(members.some(p=>!p.analytics_usable))return {text:'Dati da verificare',kind:'warning'};
    if(members.some(p=>p.transport_complete===false))return {text:'Dati in arrivo / incompleti',kind:'warning'};
    if(members.some(p=>!p.context_samples&&!p.source_frames))return {text:'Solo riepilogo',kind:'reduced'};
    if(members.some(p=>!p.capture_complete))return {text:'Evidenza ridotta',kind:'reduced'};
    return {text:'Evidenza completa',kind:'complete'};
  }
  // Fixed Web Mercator crop, same OSM raster provider as the existing map.
  // Images only: no interactive map instance, handlers, controls or canvas context.
  // The mosaic covers 768x256 px (max 8 tiles); the responsive frame shows its centre.
  const MAP_W=768,MAP_H=256;
  function mapTiles(location){
    const z=15,n=2**z,x=(location.longitude+180)/360*n*256;
    const lat=location.latitude*Math.PI/180,y=(1-Math.asinh(Math.tan(lat))/Math.PI)/2*n*256,tiles=[];
    for(let tx=Math.floor((x-MAP_W/2)/256);tx<=Math.floor((x+MAP_W/2)/256);tx++)
      for(let ty=Math.floor((y-MAP_H/2)/256);ty<=Math.floor((y+MAP_H/2)/256);ty++){
        if(ty<0||ty>=n)continue;
        tiles.push({url:`/map/tiles/${z}/${(tx%n+n)%n}/${ty}.png`,left:tx*256-x+MAP_W/2,top:ty*256-y+MAP_H/2});
      }
    return tiles;
  }
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  function viewToggle(container,key,onChange){
    let view='grid';try{if(root.localStorage.getItem(key)==='list')view='list';}catch{}
    container.classList.add('collection-view-toggle');container.setAttribute('role','group');container.setAttribute('aria-label','Visualizzazione');
    const buttons=['grid','list'].map(mode=>{
      const button=node('button',undefined,'btn btn-outline-secondary');button.type='button';button.dataset.view=mode;
      const glyph=node('i',undefined,`fa-solid ${mode==='grid'?'fa-table-cells-large':'fa-list'}`);glyph.setAttribute('aria-hidden','true');
      button.append(glyph,document.createTextNode(mode==='grid'?' Griglia':' Lista'));
      button.addEventListener('click',()=>{if(mode===view)return;view=mode;try{root.localStorage.setItem(key,view);}catch{}update();onChange(view);});
      return button;
    });
    function update(){buttons.forEach(button=>{button.setAttribute('aria-pressed',String(button.dataset.view===view));button.classList.toggle('active',button.dataset.view===view);});}
    container.replaceChildren(...buttons);update();return ()=>view;
  }
  function icon(role){const i=node('i');i.className=root.WaveIcons?.[role]?.classes||root.WaveIcons?.['nav.live']?.classes||'';i.setAttribute('aria-hidden','true');return i;}
  function staticMap(members,primary){
    const figure=node('figure',undefined,'driving-mini-map'),p=validLocation(primary)?primary:members.find(validLocation);
    if(!p){figure.classList.add('is-empty');figure.append(icon('map.title'),node('span','Posizione non disponibile'));return figure;}
    const crop=node('div',undefined,'driving-mini-map__crop');crop.setAttribute('role','img');
    crop.setAttribute('aria-label',`Posizione osservata evento ${p.identity.event_id}: ${p.location.latitude}, ${p.location.longitude}. Mappa statica`);
    const plane=node('div',undefined,'driving-mini-map__plane'),dot=node('span',undefined,'driving-mini-map__dot');dot.setAttribute('aria-hidden','true');
    const unavailable=node('span','Cartografia non disponibile','driving-mini-map__fallback');unavailable.hidden=true;
    const loading=node('span',undefined,'btn-spinner driving-mini-map__loading');loading.setAttribute('aria-hidden','true');
    const tiles=mapTiles(p.location);let remaining=tiles.length;
    for(const tile of tiles){
      const image=node('img');image.alt='';image.loading='lazy';image.decoding='async';image.draggable=false;
      image.width=image.height=256;image.style.left=tile.left+'px';image.style.top=tile.top+'px';
      image.addEventListener('load',()=>{if(--remaining===0)loading.hidden=true;});
      image.addEventListener('error',()=>{figure.classList.add('is-unavailable');unavailable.hidden=false;loading.hidden=true;});
      image.src=tile.url;plane.append(image);
    }
    crop.append(plane,dot,loading,unavailable);figure.append(crop);
    const caption=node('figcaption',members.length>1?`Punto osservato · evento ${p.identity.event_id}`:'Punto evento osservato');
    const credit=node('a','© OpenStreetMap');credit.href='https://www.openstreetmap.org/copyright';credit.target='_blank';credit.rel='noopener noreferrer';
    caption.append(credit);figure.append(caption);return figure;
  }
  function eventTime(p){return p.timeline&&Number.isFinite(p.timeline.start_ms)?clock(BigInt(Math.max(0,Math.round(p.timeline.start_ms)))*1000n):bounds(p)?clock(p.event.start_us):'Tempo non disponibile';}
  function facts(p){const dl=node('dl',undefined,'driving-tile-facts');for(const m of measurements(p)){
    const pair=node('div');pair.append(node('dt',m.label),node('dd',m.value));dl.append(pair);}return dl;}
  function renderGroup(group,options={},existing=null){
    const {members}=group,p=members[0],many=members.length>1,stamp=JSON.stringify([options.view||'grid',!!options.listColumns,members.map(e=>[e.id,e.change_seq,e.location,e.timeline])]);
    const row=existing||node('article');if(row._drivingStamp===stamp)return row;
    const expanded=row.querySelector?.('.driving-tile-members')?.open;
    const rowExpanded=row.querySelector?.('.event-row-disclosure')?.open;
    row._drivingStamp=stamp;row.className='m-card card driving-event-tile';row.dataset.id=p.id;row.dataset.key=group.key;
    row.dataset.change=p.change_seq;row.dataset.members=JSON.stringify(members.map(e=>e.id));row._drivingMembers=members;
    const header=node('div',undefined,'driving-tile-header'),head=node('div'),heading=node('h4');
    heading.append(icon('nav.live'),document.createTextNode(many?'Sequenza ravvicinata':title(p)));head.append(heading);
    const valid=members.map(bounds).filter(Boolean),start=valid.reduce((a,b)=>a===null||b.start<a?b.start:a,null),end=valid.reduce((a,b)=>a===null||b.end>a?b.end:a,null);
    head.append(node('p',`${eventTime(p)} ${p.timeline?'nel viaggio':'dal boot'}${start!==null?` · ${fmt(Number(end-start)/1e6)} s`:''}`,'driving-tile-time'));header.append(head);
    const q=quality(members);header.append(node('span',q.text,`driving-quality-badge is-${q.kind}`));row.replaceChildren(header);
    if(many){const types=node('div',undefined,'driving-tile-types'),counts=new Map();
      for(const e of members)counts.set(title(e),(counts.get(title(e))||0)+1);
      for(const [name,count]of counts)types.append(node('span',`${name}${count>1?` ×${count}`:''}`,'badge bg-light text-dark'));
      row.append(types,node('p',`${members.length} rilevazioni · gruppo visivo`,'driving-tile-note'));
    }
    const body=node('div',undefined,'driving-tile-body'),metrics=node('div');
    // Never combine extrema or speeds from different events into a synthetic maneuver.
    const primary=members.slice().sort((a,b)=>(b.event?.severity||0)-(a.event?.severity||0))[0];
    if(many)metrics.append(node('span',`${title(primary)} · evento ${primary.identity.event_id}`,'driving-tile-note'));
    metrics.append(facts(primary));if(!measurements(primary).length)metrics.append(node('p','Misure non disponibili','driving-tile-note'));
    if(primary.severity_label)metrics.append(node('span',`Intensità ${primary.severity_label.toLowerCase()}`,'driving-tile-note'));
    body.append(metrics,staticMap(members,primary));row.append(body);
    const actions=node('div',undefined,'driving-tile-actions');
    const detail=node('button',many?'Dettagli prima rilevazione':'Dettagli evento','m-btn m-btn--ghost');detail.type='button';
    detail.addEventListener('click',()=>options.onDetail?.(p));actions.append(detail);
    const trips=[...new Set(members.flatMap(e=>(e.trip_associations||[]).map(t=>t.trip_id)))];
    for(const id of trips){const link=node('button',`Viaggio ${id}`,'btn btn-link');link.type='button';link.addEventListener('click',()=>options.onTrip?.(id));actions.append(link);}row.append(actions);
    if(many){const details=node('details',undefined,'driving-tile-members');details.open=!!expanded;details.append(node('summary',`Mostra le ${members.length} rilevazioni`));
      for(const e of members){const item=node('div',undefined,'driving-tile-member'),button=node('button',`${eventTime(e)} · ${title(e)}`,'btn btn-link');
        button.type='button';button.dataset.event=e.id;button.addEventListener('click',()=>options.onDetail?.(e));
        item.dataset.event=e.id;item.append(button,facts(e),node('small',quality([e]).text));details.append(item);}row.append(details);
    }
    const diagnostics=node('details',undefined,'driving-tile-diagnostics');diagnostics.append(node('summary','Qualità e riferimenti'));
    diagnostics.append(node('p',many?'Raggruppamento dei soli eventi caricati: intervallo ≤3 s, durata gruppo ≤12 s, distanza ≤100 m quando osservata. Non certifica una singola manovra.':'Rilevazione sperimentale del firmware.'));
    if(many&&members.some(e=>!validLocation(e)))diagnostics.append(node('p','Vicinanza spaziale non verificabile per tutte le rilevazioni.'));
    for(const e of members)diagnostics.append(node('p',`Evento ${e.identity.event_id} · boot ${e.identity.boot_id} · sessione ${e.identity.acquisition_session} · ${e.received_chunks}/${e.expected_chunks} chunk · analisi descrittiva ${e.analytics_usable?'disponibile':'non disponibile'} · ${(e.reasons||[]).join(', ')||'nessun motivo segnalato'}`));
    diagnostics.append(node('p','Drive Score non disponibile: modello non calibrato e detector non validati fisicamente.'));row.append(diagnostics);
    if(options.view==='list'){
      const disclosure=node('details',undefined,'event-row-disclosure');disclosure.open=!!rowExpanded;
      const summary=node('summary',undefined,'collection-row-summary');
      const chevron=node('i',undefined,'fa-solid fa-chevron-down collection-row-chevron');chevron.setAttribute('aria-hidden','true');
      if(options.listColumns){
        summary.classList.add('driving-list-grid');
        const name=node('span',many?'Eventi ravvicinati':title(p),'driving-list-name');
        if(many)name.append(node('small',`${members.length} rilevazioni`));
        const moment=node('span',`${eventTime(p)} ${p.timeline?'nel viaggio':'dall’avvio'}`);
        const duration=node('span',start!==null?`${fmt(Number(end-start)/1e6)} s`:'Non disponibile');
        const intensity=node('span',`${many?'Massima: ':''}${primary.severity_label||'Non disponibile'}`);
        summary.append(name,moment,duration,intensity,node('span',q.text,`driving-quality-badge is-${q.kind}`),chevron);
        header.remove();
      }else summary.append(header,chevron);
      const content=node('div',undefined,'collection-row-content');content.append(...row.childNodes);
      disclosure.append(summary,content);row.replaceChildren(disclosure);
    }
    return row;
  }

  // Mappa navigabile come nello Storico (trascina, zoom, tastiera). Usa il modello RouteViewport del replay.
  function interactiveMap(members) {
    const M = root.WaveTripReplayModel, located = chronological(members).filter(validLocation);
    if (!M?.RouteViewport || !located.length) return null;
    const paths = located.map(e => [[e.location.longitude, e.location.latitude]]);
    class EventViewport extends M.RouteViewport {
      reset() { const fit = M.routeLayout(this.paths); this.zoom = located.length > 1 ? (fit?.zoom ?? 15) : 16; this.center = fit?.center || [.5, .5]; }
    }
    const viewport = new EventViewport(paths);
    const frame = node('div', undefined, 'trip-route-frame'), canvas = node('div', undefined, 'trip-static-route-canvas');
    canvas.tabIndex = 0; canvas.setAttribute('role', 'region');
    canvas.setAttribute('aria-label', 'Mappa della posizione degli eventi: trascina per spostare, usa più e meno per lo zoom, frecce per spostare e Home per tornare alla vista iniziale');
    const loading = node('span', undefined, 'btn-spinner trip-route-spinner'); loading.setAttribute('aria-hidden', 'true');
    const unavailable = node('span', 'Cartografia non disponibile; punto osservato non mostrabile', 'trip-route-unavailable'); unavailable.hidden = true;
    const controls = node('div', undefined, 'trip-route-controls'); controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', 'Controlli mappa');
    let scheduled = null, stamp = 0;
    const schedule = () => { if (scheduled === null) scheduled = requestAnimationFrame(() => { scheduled = null; if (canvas.isConnected) paint(); }); };
    const buttons = [['Zoom avanti', 'fa-plus', () => viewport.zoomBy(1)], ['Zoom indietro', 'fa-minus', () => viewport.zoomBy(-1)],
      ['Torna alla vista iniziale', 'fa-expand', () => viewport.reset()]].map(([label, glyph, change]) => {
      const button = node('button', undefined, 'trip-icon-action'); button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
      const i = node('i', undefined, `fa-solid ${glyph}`); i.setAttribute('aria-hidden', 'true'); button.append(i);
      button.addEventListener('click', () => { change(); schedule(); }); controls.append(button); return button;
    });
    function paint() {
      const layout = viewport.layout(), generation = ++stamp, scene = []; let pending = layout.tiles.length;
      loading.hidden = false; unavailable.hidden = true;
      for (const tile of layout.tiles) {
        const img = node('img'); img.alt = ''; img.draggable = false; img.decoding = 'async';
        img.style.cssText = `left:${tile.left / layout.width * 100}%;top:${tile.top / layout.height * 100}%;width:${256 / layout.width * 100}%;height:${256 / layout.height * 100}%`;
        img.addEventListener('load', () => { if (generation === stamp && --pending === 0) loading.hidden = true; });
        img.addEventListener('error', () => { if (generation === stamp) { loading.hidden = true; unavailable.hidden = false; } });
        img.src = tile.url; scene.push(img);
      }
      layout.lines.forEach((line, index) => {
        const [x, y] = line[0], marker = node('span', located.length > 1 ? String(index + 1) : undefined, 'trip-route-endpoint is-arrival event-point');
        marker.title = `${title(located[index])} · ${momentText(located[index])}`;
        marker.style.left = `${x / layout.width * 100}%`; marker.style.top = `${y / layout.height * 100}%`;
        if (located.length === 1) { const i = node('i', undefined, 'fa-solid fa-location-dot'); i.setAttribute('aria-hidden', 'true'); marker.append(i); }
        scene.push(marker);
      });
      canvas.replaceChildren(...scene, loading, unavailable); canvas.dataset.zoom = layout.zoom;
      buttons[0].disabled = layout.zoom === 19; buttons[1].disabled = layout.zoom === 0;
    }
    const point = event => { const rect = canvas.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 ? [(event.clientX - rect.left) * 640 / rect.width, (event.clientY - rect.top) * 280 / rect.height] : null; };
    const pointers = new Map(); let pinch = null;
    canvas.addEventListener('pointerdown', event => { const position = point(event); if (event.button !== 0 || !position) return; event.preventDefault(); canvas.focus({preventScroll: true}); pointers.set(event.pointerId, position); pinch = null; canvas.classList.add('is-dragging'); try { canvas.setPointerCapture(event.pointerId); } catch { /* opzionale */ } });
    canvas.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return; event.preventDefault();
      const before = pointers.get(event.pointerId), now = point(event);
      if (!now) { pointers.clear(); pinch = null; canvas.classList.remove('is-dragging'); return; }
      pointers.set(event.pointerId, now);
      if (pointers.size === 1) viewport.pan(now[0] - before[0], now[1] - before[1]);
      else {
        const [a, b] = [...pointers.values()], distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch && distance > 0) { const ratio = distance / pinch; if (ratio > 1.25 || ratio < .8) { viewport.zoomBy(ratio > 1 ? 1 : -1, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); pinch = distance; } } else pinch = distance;
      }
      schedule();
    });
    const release = event => { pointers.delete(event.pointerId); pinch = null; if (!pointers.size) canvas.classList.remove('is-dragging'); };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, release);
    canvas.addEventListener('wheel', event => { const position = point(event); if (!position) return; event.preventDefault(); if (event.deltaY) { viewport.zoomBy(event.deltaY < 0 ? 1 : -1, position); schedule(); } }, {passive: false});
    canvas.addEventListener('keydown', event => {
      const actions = {'+': () => viewport.zoomBy(1), '=': () => viewport.zoomBy(1), '-': () => viewport.zoomBy(-1), Home: () => viewport.reset(),
        ArrowLeft: () => viewport.pan(64, 0), ArrowRight: () => viewport.pan(-64, 0), ArrowUp: () => viewport.pan(0, 64), ArrowDown: () => viewport.pan(0, -64)};
      if (actions[event.key]) { event.preventDefault(); actions[event.key](); schedule(); }
    });
    paint(); frame.append(canvas, controls);
    const figure = node('figure', undefined, 'event-interactive-map'), caption = node('figcaption', `Punto osservato · ${located.length > 1 ? `${located.length} rilevazioni numerate in ordine cronologico` : `evento ${located[0].identity.event_id}`} · `);
    const credit = node('a', '© OpenStreetMap'); credit.href = 'https://www.openstreetmap.org/copyright'; credit.target = '_blank'; credit.rel = 'noopener noreferrer';
    caption.append(credit); figure.append(frame, caption); return figure;
  }
  // ---- Layout «storico»: stesse schede, stessa struttura in griglia e in lista ----
  // Orario reale quando il riferimento UTC del dispositivo è valido; altrimenti tempo dall'avvio.
  function wallClock(p) {
    try {
      if (!p.utc_start_us) return null;
      const date = new Date(Number(BigInt(p.utc_start_us) / 1000n));
      if (Number.isNaN(date.getTime())) return null;
      const time = date.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
      return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString('it-IT', {day: '2-digit', month: '2-digit'})} ${time}`;
    } catch { return null; }
  }
  const momentText = p => wallClock(p) || `${eventTime(p)} ${p.timeline ? 'nel viaggio' : 'dall’avvio'}`;
  // Verso di sterzata/curva: solo il segno del valore misurato. Il lato destra/sinistra di ogni segnale va
  // dichiarato qui ('right' o 'left' per valore positivo); se null il lato non viene affermato.
  const DIRECTION_CONVENTION = {steering_rate: 'right', lateral_acceleration: 'right'}; // positivo = destra (orario), indicato dall'utente
  const DIRECTIONAL = {5: {signal: 4, key: 'lateral_acceleration', label: 'Direzione della curva'},
    6: {signal: 4, key: 'lateral_acceleration', label: 'Direzione della curva'},
    11: {signal: 31, key: 'steering_rate', label: 'Direzione dello sterzo'}};
  function directionOf(p) {
    const spec = DIRECTIONAL[p.event?.type];
    if (!spec) return null;
    const v = (p.event.peak_values || []).find(x => x.signal === spec.signal && validValue(x));
    if (!v || v.value === 0) return {spec, side: null, sign: null};
    const positive = v.value > 0, convention = DIRECTION_CONVENTION[spec.key];
    const side = convention ? (positive ? convention : convention === 'right' ? 'left' : 'right') : null;
    return {spec, side, sign: positive ? '+' : '−'};
  }
  function directionStat(p) {
    const d = directionOf(p);
    if (!d) return null;
    if (d.sign === null) return {label: d.spec.label, value: 'Non disponibile', note: 'Nessun valore con segno valido', icon: 'fa-arrows-left-right'};
    if (d.side) return {label: d.spec.label, value: d.side === 'right' ? 'Destra' : 'Sinistra', note: 'Dal segno del picco misurato', icon: d.side === 'right' ? 'fa-arrow-rotate-right' : 'fa-arrow-rotate-left'};
    return {label: d.spec.label, value: `Verso ${d.sign === '+' ? 'positivo (+)' : 'negativo (−)'}`, note: 'Segno del picco misurato; il lato destra/sinistra di questo segnale non è ancora verificato', icon: 'fa-arrows-left-right'};
  }
  function lateralStat(p) {
    const a = sample(p, 'before', 4), b = sample(p, 'after', 4);
    if (a && b) return {label: 'Accelerazione laterale · prima → dopo', value: `${fmt(a.value, 2)} → ${fmt(b.value, 2)} m/s²`, note: 'Valori con segno dai campioni iniziale e finale'};
    return {label: 'Accelerazione laterale · prima → dopo', value: 'Non disponibile', note: 'Campioni iniziale e finale non entrambi validi'};
  }
  // Fase longitudinale e pedali dai campioni reali all'inizio e alla fine dell'evento (nessuna soglia aggiunta).
  const phaseWord = v => { const r = Math.round(v * 100) / 100; return r > 0 ? 'Accelerazione' : r < 0 ? 'Decelerazione' : 'Velocità costante'; };
  const signed = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v), d)}`;
  function phaseStat(p) {
    const a = sample(p, 'before', 3), b = sample(p, 'after', 3);
    if (!a || !b) return {label: 'Fase longitudinale · prima → dopo', value: 'Non disponibile', note: 'Campioni iniziale e finale non entrambi validi'};
    return {label: 'Fase longitudinale · prima → dopo', value: `${phaseWord(a.value)} → ${phaseWord(b.value)}`,
      note: `Accelerazione ${signed(a.value)} → ${signed(b.value)} m/s² (+ spinge in avanti, − frena)`, icon: 'fa-arrow-right-arrow-left'};
  }
  function pedalsStat(p) {
    const gas = [sample(p, 'before', 7), sample(p, 'after', 7)], brake = [sample(p, 'before', 8), sample(p, 'after', 8)];
    const pair = (pairValues, unit, digits) => pairValues[0] && pairValues[1] ? `${fmt(pairValues[0].value, digits)} → ${fmt(pairValues[1].value, digits)} ${unit}` : 'non disponibile';
    return {label: 'Pedali · prima → dopo', value: `Acceleratore ${pair(gas, '%', 0)}`, note: `Pressione freno ${pair(brake, 'bar', 1)}`};
  }
  function jerkStat(p) {
    if (p.event?.type !== 7) return null;
    const v = (p.event.peak_values || []).find(x => x.signal === 29 && validValue(x));
    if (!v || v.value === 0) return {label: 'Verso della variazione', value: 'Non disponibile', note: 'Nessun picco con segno valido', icon: 'fa-arrows-up-down'};
    return {label: 'Verso della variazione', value: v.value > 0 ? 'Accelerazione in aumento' : 'Accelerazione in diminuzione',
      note: v.value > 0 ? 'Picco positivo: più spinta in avanti (accelerata o rilascio del freno)' : 'Picco negativo: meno spinta in avanti (rilascio dell’acceleratore o frenata)',
      icon: v.value > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'};
  }
  function gearStat(p) {
    const at = code => (p.event.peak_values || []).find(x => x.signal === code && validValue(x));
    const gear = at(9), clutch = at(10);
    return {label: 'Marcia e frizione al picco', value: gear ? `Indice marcia ${fmt(gear.value, 0)}` : 'Marcia non disponibile',
      note: `${clutch ? `Segnale frizione ${fmt(clutch.value, 0)}` : 'Frizione non disponibile'} · codici del segnale 0x348, non tradotti nella marcia innestata`};
  }
  function rpmStat(p) {
    const a = sample(p, 'before', 2), b = sample(p, 'after', 2);
    return a && b ? {label: 'Regime · prima → dopo', value: `${fmt(a.value, 0)} → ${fmt(b.value, 0)} giri/min`, note: 'Campioni all’inizio e alla fine dell’evento'}
      : {label: 'Regime · prima → dopo', value: 'Non disponibile', note: 'Campioni iniziale e finale non entrambi validi'};
  }
  const SPEED_FIRST = new Set([1, 2, 3, 4, 13, 14, 15, 19]);
  const SEVERITY_RANK = {3: 3, 1: 2, 2: 1};
  const PEAK_LABELS = {1: 'Picco accelerazione', 2: 'Picco accelerazione', 3: 'Picco decelerazione', 4: 'Picco decelerazione',
    5: 'Picco accelerazione laterale', 6: 'Picco accelerazione laterale', 7: 'Picco variazione di accelerazione',
    8: 'Picco variazione spinta laterale', 9: 'Velocità di applicazione pedale', 10: 'Velocità di rilascio pedale',
    11: 'Velocità di sterzo', 12: 'Indice frenata in curva', 15: 'Transizioni fermo/movimento', 18: 'Variazione al cambio marcia',
    21: 'Differenza velocità ruote'};
  const UNIT_TEXT = {transitions: 'transizioni', normalized_index: '(indice)', boolean_index: '', weighted_rpm: 'giri/min'};
  function speedStat(p) {
    const a = sample(p, 'before', 1), b = sample(p, 'after', 1);
    if (a && b) return {label: 'Velocità · partenza → arrivo', value: `${fmt(a.value)} → ${fmt(b.value)} km/h`, note: 'Campioni all’inizio e alla fine dell’evento'};
    if (a || b) return {label: `Velocità · ${a ? 'alla partenza' : 'all’arrivo'}`, value: `${fmt((a || b).value)} km/h`, note: 'Un solo campione valido disponibile'};
    return {label: 'Velocità · partenza → arrivo', value: 'Non disponibile', note: 'Nessun campione di velocità valido'};
  }
  function peakStat(p) {
    const type = p.event?.type, m = p.metric;
    if (PEAK_LABELS[type] && Number.isFinite(m?.value) && m.unit) {
      const unit = UNIT_TEXT[m.unit] ?? m.unit;
      return {label: PEAK_LABELS[type], value: `${fmt(m.value, 2)}${unit ? ' ' + unit : ''}`, note: 'Valore massimo nell’evento'};
    }
    if ([16, 17, 19, 23].includes(type)) {
      const rpm = (p.event.peak_values || []).find(v => v.signal === 2 && validValue(v)) || sample(p, 'before', 2);
      if (rpm) return {label: 'Regime osservato', value: `${fmt(rpm.value, 0)} giri/min`, note: 'Campione del motore durante l’evento'};
    }
    return null;
  }
  // Valore principale coerente con la categoria: accelerazioni e frenate partono dalla velocità iniziale → finale.
  function eventStats(p) {
    if (!p.event) return [];
    const speed = speedStat(p), peak = peakStat(p);
    const b = bounds(p), tail = [{label: 'Durata', value: b ? `${fmt(Number(b.end - b.start) / 1e6)} s` : 'Non disponibile', note: `Inizio ${momentText(p)}`},
      {label: 'Intensità', value: p.severity_label || 'Non disponibile', note: 'Livello rispetto alle soglie del detector'}];
    if (DIRECTIONAL[p.event.type])
      return [peak || {label: 'Picco', value: 'Non disponibile', note: 'Nessun valore valido'}, directionStat(p), speed, lateralStat(p), ...tail];
    const peakCard = peak || {label: 'Picco', value: 'Non disponibile', note: 'Nessun valore valido'};
    if (p.event.type === 7) return [peakCard, jerkStat(p), phaseStat(p), pedalsStat(p), ...tail];
    if (p.event.type === 18) return [peakCard, gearStat(p), rpmStat(p), speed, ...tail];
    const ordered = (SPEED_FIRST.has(p.event.type) ? [speed, peak] : [peak, speed]).filter(Boolean);
    return [ordered[0], ordered[1] || {label: 'Misura aggiuntiva', value: 'Non disponibile', note: 'Nessun altro valore valido'}, ...tail];
  }
  const rankOf = e => SEVERITY_RANK[e.event?.severity] || 0;
  const chronological = members => members.slice().sort((a, b) => {
    const x = bounds(a), y = bounds(b);
    if (x && y && x.start !== y.start) return x.start < y.start ? -1 : 1;
    return a.id - b.id;
  });
  function groupStats(members) {
    const valid = members.map(bounds).filter(Boolean);
    const start = valid.reduce((a, b) => a === null || b.start < a ? b.start : a, null);
    const end = valid.reduce((a, b) => a === null || b.end > a ? b.end : a, null);
    const top = members.slice().sort((a, b) => rankOf(b) - rankOf(a))[0], first = chronological(members)[0];
    const kinds = new Set(members.map(title));
    return [{label: 'Rilevazioni', value: String(members.length), note: `${kinds.size} ${kinds.size === 1 ? 'categoria' : 'categorie'} · gruppo visivo`},
      {label: 'Durata del gruppo', value: start === null ? 'Non disponibile' : `${fmt(Number(end - start) / 1e6)} s`, note: 'Dalla prima all’ultima rilevazione'},
      {label: 'Intensità massima', value: top.severity_label || 'Non disponibile', note: 'Tra le rilevazioni del gruppo'},
      {label: 'Prima rilevazione', value: momentText(first), note: title(first)}];
  }
  const QUALITY_HINT = 'Il firmware registra una finestra ridotta (circa 8 campioni di contesto e 40 frame CAN per evento): il riepilogo è completo, ma non l’intera finestra originale.';
  function statCards(cards) {
    const dl = node('dl', undefined, 'trip-overview-metrics event-stats');
    cards.forEach((c, index) => {
      const cell = node('div', undefined, `trip-overview-stat${index === 0 ? ' is-primary' : ''}`);
      const dd = node('dd'); if (c.icon) { const i = node('i', undefined, `fa-solid ${c.icon} event-direction-icon`); i.setAttribute('aria-hidden', 'true'); dd.append(i, document.createTextNode(' ')); }
      dd.append(document.createTextNode(c.value));
      cell.append(node('dt', c.label), dd, node('small', c.note)); dl.append(cell);
    });
    return dl;
  }
  function occurrences(members, options) {
    const list = node('ol', undefined, 'event-occurrences');
    chronological(members).forEach(e => {
      const stat = eventStats(e)[0], item = node('li', undefined, 'event-occurrence');
      item.dataset.event = e.id;
      const main = node('div', undefined, 'event-occurrence-main');
      main.append(node('strong', title(e)), node('small', `${momentText(e)} · evento ${e.identity.event_id}`));
      const value = node('div', undefined, 'event-occurrence-value');
      value.append(node('small', stat?.label || 'Valore'), node('strong', stat?.value || 'Non disponibile'));
      const way = directionStat(e) || jerkStat(e); if (way) value.append(node('small', `${way.value}${way.value.startsWith('Verso') ? '' : ''}`, 'event-occurrence-direction'));
      const button = node('button', 'Dettagli', 'btn btn-link'); button.type = 'button';
      button.addEventListener('click', () => options.onDetail?.(e));
      item.append(main, value, node('span', e.severity_label || 'Intensità n.d.', 'event-occurrence-intensity'), button);
      list.append(item);
    });
    return list;
  }
  function renderHistoryGroup(group, options = {}, existing = null) {
    const {members} = group, view = options.view || 'grid', many = members.length > 1;
    const primary = members.slice().sort((a, b) => rankOf(b) - rankOf(a) || a.id - b.id)[0];
    const first = chronological(members)[0];
    const stamp = JSON.stringify([view, members.map(e => [e.id, e.change_seq, e.location, e.timeline])]);
    const row = existing || node('article'); if (row._drivingStamp === stamp) return row;
    const previous = row.querySelector?.('.event-disclosure');
    const keepOpen = previous && row._drivingView === view ? previous.open : view === 'grid';
    row._drivingStamp = stamp; row._drivingView = view; row._drivingMembers = members;
    row.className = 'm-card card driving-event-tile event-history-row'; row.dataset.id = first.id; row.dataset.key = group.key;
    row.dataset.members = JSON.stringify(members.map(e => e.id));
    const q = quality(members), headline = many ? 'Eventi ravvicinati' : title(first);
    const valid = members.map(bounds).filter(Boolean);
    const start = valid.reduce((a, b) => a === null || b.start < a ? b.start : a, null);
    const end = valid.reduce((a, b) => a === null || b.end > a ? b.end : a, null);
    const moment = momentText(first);
    const duration = start !== null ? `${fmt(Number(end - start) / 1e6)} s` : 'Non disponibile';
    const mainValue = many ? `${members.length} rilevazioni` : eventStats(first)[0]?.value || 'Non disponibile';
    const badge = node('span', q.text, `driving-quality-badge is-${q.kind}`);
    if (q.kind === 'reduced') badge.title = QUALITY_HINT;
    const chevron = node('i', undefined, 'fa-solid fa-chevron-down collection-row-chevron'); chevron.setAttribute('aria-hidden', 'true');
    const disclosure = node('details', undefined, 'event-disclosure'), summary = node('summary', undefined, 'collection-row-summary');
    if (view === 'list') {
      summary.classList.add('event-list-grid');
      const cell = (label, value, extra) => { const c = node('span', undefined, `event-cell ${extra || ''}`); c.dataset.label = label; if (value instanceof Node) c.append(value); else c.textContent = value; return c; };
      const name = node('span', undefined, 'event-cell event-cell-name');
      name.append(node('strong', headline)); if (many) name.append(node('small', `${members.length} rilevazioni`));
      summary.append(name, cell('Momento', moment), cell('Durata', duration),
        cell('Intensità', `${many ? 'Massima: ' : ''}${(many ? groupStats(members)[2].value : primary.severity_label) || 'Non disponibile'}`),
        cell('Valore principale', mainValue, 'event-cell-value'), cell('Dati ricevuti', badge), chevron);
    } else {
      const header = node('div', undefined, 'driving-tile-header'), head = node('div'), heading = node('h4');
      heading.append(icon('nav.live'), document.createTextNode(headline)); head.append(heading);
      head.append(node('p', `${moment} · ${duration}`, 'driving-tile-time'), node('p', mainValue, 'event-summary-value'));
      header.append(head, badge); summary.append(header, chevron);
    }
    const content = node('div', undefined, 'event-content');
    const overview = node('div', undefined, 'trip-overview-grid event-overview-grid');
    const map = node('div', undefined, 'trip-static-route event-map');
    map.append(node('h4', many ? 'Posizione degli eventi' : 'Posizione dell’evento'), interactiveMap(members) || staticMap(members, primary));
    overview.append(statCards(many ? groupStats(members) : eventStats(first)), map); content.append(overview);
    if (many) {
      const section = node('section', undefined, 'event-occurrences-section');
      section.append(node('h4', 'Rilevazioni in ordine cronologico'), occurrences(members, options)); content.append(section);
    }
    const footer = node('div', undefined, 'trip-row-footer'), meta = node('dl', undefined, 'trip-metadata-grid');
    for (const [label, value] of [[many ? 'Prima rilevazione' : 'Evento', `n. ${first.identity.event_id}`], ['Avvio (boot)', String(first.identity.boot_id)],
      ['Ricezione', members.every(e => e.transport_complete !== false) ? 'Completa' : 'In arrivo o incompleta'],
      ['Analisi', members.every(e => e.analytics_usable) ? 'Disponibile' : 'Non disponibile']]) {
      const field = node('div'); field.append(node('dt', label), node('dd', value)); meta.append(field);
    }
    const actions = node('div', undefined, 'event-row-actions');
    const detail = node('button', many ? 'Dettagli prima rilevazione' : 'Dettagli evento', 'btn btn-outline-primary trip-open-link'); detail.type = 'button';
    detail.addEventListener('click', () => options.onDetail?.(first)); actions.append(detail);
    for (const id of new Set(members.flatMap(e => (e.trip_associations || []).map(t => t.trip_id)))) {
      const link = node('button', `Viaggio ${id}`, 'btn btn-link'); link.type = 'button'; link.addEventListener('click', () => options.onTrip?.(id)); actions.append(link);
    }
    footer.append(meta, actions); content.append(footer);
    const diagnostics = node('details', undefined, 'driving-tile-diagnostics'); diagnostics.append(node('summary', 'Qualità e riferimenti'));
    diagnostics.append(node('p', many ? 'Raggruppamento dei soli eventi caricati: intervallo ≤3 s, durata gruppo ≤12 s, distanza ≤100 m quando osservata. Non certifica una singola manovra.' : 'Rilevazione sperimentale del firmware.'));
    if (q.kind === 'reduced') diagnostics.append(node('p', QUALITY_HINT));
    if (many && members.some(e => !validLocation(e))) diagnostics.append(node('p', 'Vicinanza spaziale non verificabile per tutte le rilevazioni.'));
    for (const e of chronological(members)) diagnostics.append(node('p', `Evento ${e.identity.event_id} · boot ${e.identity.boot_id} · sessione ${e.identity.acquisition_session} · ${e.received_chunks}/${e.expected_chunks} chunk · analisi descrittiva ${e.analytics_usable ? 'disponibile' : 'non disponibile'} · ${(e.reasons || []).join(', ') || 'nessun motivo segnalato'}`));
    diagnostics.append(node('p', 'Drive Score non disponibile: modello non calibrato e detector non validati fisicamente.')); content.append(diagnostics);
    disclosure.append(summary, content); disclosure.open = !!keepOpen;
    row.replaceChildren(disclosure); return row;
  }
  // Apre soltanto la scheda che contiene l'evento e chiude le altre.
  function focus(container, eventId) {
    let target = null;
    for (const row of container.children) {
      const hit = (row._drivingMembers || []).some(e => e.id === eventId), d = row.querySelector?.('.event-disclosure');
      if (d) d.open = hit;
      row.classList.toggle('is-selected', hit);
      if (hit) { row.setAttribute('aria-current', 'true'); target = row; } else row.removeAttribute('aria-current');
      for (const item of row.querySelectorAll?.('.event-occurrence') || []) item.classList.toggle('is-selected', hit && Number(item.dataset.event) === eventId);
    }
    return target;
  }
  function render(p,options={},existing=null){return renderGroup({members:[p],key:scope(p)+':'+p.id},options,existing);}
  function renderList(container,items,options={}){
    container.classList.toggle('collection-list',options.view==='list');
    const existing=new Map([...container.children].map(n=>[n.dataset.key,n])),groups=groupEvents(items,options.grouped!==false);
    const draw=options.layout==='history'?renderHistoryGroup:renderGroup;
    container.replaceChildren(...groups.map(g=>draw(g,options,existing.get(g.key))));return groups;
  }
  const api={momentText,directionStat,jerkStat,phaseStat,pedalsStat,gearStat,eventStats,groupStats,chronological,focus,render,renderList,viewToggle,groupEvents,measurements,mapTiles,quality,clock,title,POLICY};
  root.WaveDrivingTiles=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(globalThis);
