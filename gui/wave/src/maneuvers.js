/* Driving v3 maneuvers: list, detail and trace of the current device. Data: GET /driving/devices/<id>/maneuvers. */
(function(root){
  'use strict';
  const TYPES={1:'Frenata',2:'Accelerazione',3:'Sterzata',4:'Strattone'};
  const SEVERITIES={1:'Lieve',2:'Media',3:'Forte'};
  const TYPE_ICON={1:'fa-circle-stop',2:'fa-gauge-high',3:'fa-arrows-left-right',4:'fa-bolt'};
  const MAX_CHIPS=4;
  const SEVERITY_CLASS={1:'text-bg-info',2:'text-bg-warning',3:'text-bg-danger'};
  const FLAGS={1:'Segnale perso durante la manovra',2:'Pacchetti persi a bordo',4:'Manovra lunga, divisa in due',
    8:'Traccia incompleta all’inizio',16:'Traccia non inviata (rete occupata)',32:'Posizione non disponibile',
    64:'Orario UTC non disponibile',128:'Più di 8 componenti: elenco troncato'};
  const TRACE_STATUS={complete:'Traccia completa',pending:'Traccia in arrivo',incomplete:'Traccia incompleta',
    inconsistent:'Traccia incoerente',absent:'Traccia non disponibile'};
  const CHANNELS={speed:'Velocità',long_accel:'Accelerazione longitudinale',lat_accel:'Accelerazione laterale',yaw:'Imbardata',
    steering:'Angolo sterzo',brake_pressure:'Pressione freno',pedal:'Pedale acceleratore',rpm:'Giri motore',gear:'Marcia'};
  const fmt=(v,d=1)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:d}):'Non disponibile';
  const typeName=t=>TYPES[t]||'Manovra';
  const severityName=s=>SEVERITIES[s]||'Non disponibile';
  const duration=ms=>typeof ms!=='number'?'Non disponibile':ms<1000?`${ms} ms`:`${fmt(ms/1000,2)} s`;
  function flagNames(bits){return Object.keys(FLAGS).map(Number).filter(b=>bits&b).map(b=>FLAGS[b]);}
  function moment(item){
    if(item.utc_start_ms==null)return 'Orario non disponibile (solo orologio del dispositivo)';
    const d=new Date(Number(item.utc_start_ms));
    return Number.isNaN(d.getTime())?'Orario non disponibile':d.toLocaleString('it-IT');
  }
  function position(item){
    const p=item.start_position;
    if(!p||p.lat_e7==null)return 'Posizione non disponibile';
    return `${fmt(Number(p.lat_e7)/1e7,5)}, ${fmt(Number(p.lon_e7)/1e7,5)} · fix di ${fmt((p.fix_age_ms||0)/1000,1)} s`;
  }
  // A lost signal the maneuver used, or packets lost on board, make the measure less reliable.
  function qualityLines(item){
    const q=item.quality||{},lines=[];
    lines.push(q.data_incomplete?'Dati incompleti: alcuni segnali usati dalla manovra sono mancati':'Dati completi sui segnali usati');
    if(q.missed_samples)lines.push(`${q.missed_samples} campioni persi sui segnali usati`);
    for(const name of flagNames(q.flags||0))lines.push(name);
    lines.push(TRACE_STATUS[item.trace?.status]||'Traccia non disponibile');
    return lines;
  }
  function components(item){
    return (item.components||[]).map(c=>({type:c.type,severity:c.severity,startMs:c.start_offset_ms,durMs:c.duration_ms,
      label:`${typeName(c.type)} · ${severityName(c.severity)}`,
      start:duration(c.start_offset_ms),duration:duration(c.duration_ms),
      peak:`${fmt(c.peak,2)} ${c.type<=2?'m/s²':'m/s³'}`,gap:!!c.signal_gap}));
  }
  function summaryText(summary){
    if(!summary)return 'Nessuna manovra registrata';
    const NAMES={BRAKING:'Frenate',ACCELERATION:'Accelerazioni',STEERING:'Sterzate',JERK:'Strattoni'};
    const parts=Object.entries(summary.by_type||{}).map(([name,levels])=>{
      const n=Object.values(levels).reduce((a,b)=>a+b,0);return n?`${NAMES[name]||name}: ${n}`:null;}).filter(Boolean);
    return `${summary.total} ${summary.total===1?'manovra':'manovre'}${parts.length?' · '+parts.join(' · '):''}`;
  }
  // Chart.js data: null stays a visible gap (spanGaps false); time axis in seconds from the maneuver start.
  function traceData(trace,channels){
    const names=channels.filter(c=>CHANNELS[c]&&trace.channels[c]);
    return {labels:trace.t_ms.map(t=>t/1000),
      datasets:names.map(n=>({label:`${CHANNELS[n]} (${trace.channels[n].unit})`,data:trace.channels[n].values,spanGaps:false,
        pointRadius:0,borderWidth:2,tension:0}))};
  }
  // The shared Live/trip map ranks markers on its own scale (3 severa, 1 elevata, 2 moderata); the visible label stays the maneuver one.
  const MAP_SEVERITY={1:2,2:1,3:3};
  const hasFix=p=>!!p&&p.lat_e7!=null&&p.lon_e7!=null;
  // Midpoint of start and end; with a single known position that one is used.
  function mapPoint(item){
    const pts=[item.start_position,item.end_position].filter(hasFix);
    if(!pts.length)return null;
    const avg=k=>pts.reduce((s,p)=>s+Number(p[k]),0)/pts.length/1e7;
    return {latitude:avg('lat_e7'),longitude:avg('lon_e7')};
  }
  function mapItem(item){
    const location=mapPoint(item);
    if(!location)return null;
    return {id:item.id,title:`${typeName(item.type)} · ${severityName(item.severity)}`,severity_label:severityName(item.severity),
      event:{severity:MAP_SEVERITY[item.severity]||2},location,maneuver:item};
  }
  root.WaveManeuverModel={liveBoot,TYPES,SEVERITIES,CHANNELS,fmt,typeName,severityName,duration,flagNames,moment,position,qualityLines,
    components,summaryText,traceData,mapItem};
  if(typeof document==='undefined')return;

  const $=id=>document.getElementById(id);
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const state={device:'',items:[],selected:null,chart:null,timer:null,busy:false,trace:null,map:null,mapFor:null,fType:'',fSeverity:''};
  async function get(url){
    const r=await fetch(url),data=await r.json();
    if(!r.ok)throw Error(data.message||data.error||`HTTP ${r.status}`);return data;
  }
  // On /trip the same section lists the maneuvers of that physical trip (device and trip come from the URL).
  function tripScope(){
    if(root.location?.pathname!=='/trip')return null;
    const q=new URLSearchParams(root.location.search),device=q.get('device'),trip=q.get('trip');
    return device&&trip?{device,trip}:null;
  }
  async function deviceId(){
    // Live keeps one device context for every section; fall back to the first known device.
    const chosen=root.LiveDashboard?.state?.deviceId;
    if(chosen)return chosen;
    const list=await get('/driving/devices');return list.items?.[0]||'';
  }
  function status(text){$('maneuver-status').textContent=text;}
  const valid=p=>!!p&&p.lat_e7!=null&&p.lon_e7!=null;
  const coords=p=>valid(p)?`${fmt(Number(p.lat_e7)/1e7,5)}, ${fmt(Number(p.lon_e7)/1e7,5)}`:'Non disponibile';
  // Mini map with the start and end of the maneuver; reuses the shared MapLibre loader and OSM style of live-map.js.
  async function drawMap(el,item){
    state.map?.remove();state.map=null;
    const pts=[['start',item.start_position],['end',item.end_position]].filter(([,p])=>valid(p))
      .map(([k,p])=>({k,lngLat:[Number(p.lon_e7)/1e7,Number(p.lat_e7)/1e7]}));
    const note=text=>{el.replaceChildren(node('p',text,'maneuver-map-note subtle'));};
    if(!pts.length)return note('Posizione non disponibile');
    if(!root.loadWaveMapLibrary)return note('Mappa non disponibile');
    const token=item.id;state.mapFor=token;
    try{
      const lib=await root.loadWaveMapLibrary();
      if(state.mapFor!==token||!el.isConnected)return;
      el.replaceChildren();
      const map=new lib.Map({container:el,center:pts[0].lngLat,zoom:15,style:root.waveMapStyle(),attributionControl:{compact:true},interactive:true});
      state.map=map;map.addControl(new lib.NavigationControl({showCompass:false}),'top-right');
      for(const {k,lngLat} of pts){const m=node('span',k==='start'?'A':'B',`maneuver-marker ${k}`);
        new lib.Marker({element:m}).setLngLat(lngLat).addTo(map);}
      if(pts.length>1){const b=new lib.LngLatBounds(pts[0].lngLat,pts[0].lngLat);b.extend(pts[1].lngLat);map.fitBounds(b,{padding:48,maxZoom:17,animate:false});}
    }catch(e){if(state.mapFor===token)note('Mappa non disponibile');}
  }
  function icon(cls){const i=node('i');i.className=cls;i.setAttribute('aria-hidden','true');return i;}
  // Type matches the main type or any component; both filters are applied client-side on the loaded page.
  function visible(){
    return state.items.filter(i=>(!state.fType||i.type===Number(state.fType)||(i.components||[]).some(c=>c.type===Number(state.fType)))
      &&(!state.fSeverity||i.severity===Number(state.fSeverity)));
  }
  function applyFilters(){
    $('maneuver-filter-reset').hidden=!state.fType&&!state.fSeverity;
    renderList();showOnMap();listener?.(visible());
  }
  function renderList(){
    const list=$('maneuver-list');list.replaceChildren();
    const shown=visible();
    for(const item of shown){
      const sev=item.severity||0;
      const row=node('button',undefined,`maneuver-row sev-${sev}`);row.type='button';
      row.dataset.id=item.id;row.setAttribute('aria-pressed',String(state.selected===item.id));
      const comps=components(item),multi=comps.length>1;
      // A maneuver made of several components gets its own "stack" icon with the count; a single one shows its type icon.
      const badge=node('span',undefined,'maneuver-icon'+(multi?' multi':''));
      badge.append(icon(`fa-solid ${multi?'fa-layer-group':TYPE_ICON[item.type]||'fa-gauge-high'}`));
      if(multi){badge.append(node('b',`×${comps.length}`,'maneuver-count'));badge.title=`${comps.length} componenti: ${comps.map(c=>c.label).join(', ')}`;}
      const body=node('span',undefined,'maneuver-row-body');
      body.append(node('strong',typeName(item.type)),node('small',item.utc_start_ms==null?'Orario non disponibile':moment(item),'subtle'));
      // One icon per component, in time order, so the shape of the maneuver reads at a glance (brake → steer → jerk …).
      const parts=node('span',undefined,'maneuver-parts');
      for(const c of comps.slice(0,MAX_CHIPS)){
        const chip=node('span',undefined,`maneuver-part sev-${c.severity||0}`);chip.title=`${c.label} · inizio ${c.start} · ${c.duration}`;
        chip.append(icon(`fa-solid ${TYPE_ICON[c.type]||'fa-gauge-high'}`));parts.append(chip);}
      if(comps.length>MAX_CHIPS)parts.append(node('span',`+${comps.length-MAX_CHIPS}`,'maneuver-more'));
      const side=node('span',undefined,'maneuver-row-side');
      side.append(node('span',severityName(item.severity),`badge rounded-pill ${SEVERITY_CLASS[item.severity]||'text-bg-secondary'}`),
        node('small',duration(item.duration_ms),'subtle'));
      body.append(parts);row.append(badge,body,side);
      if(!mapItem(item)){const w=icon('fa-solid fa-location-crosshairs maneuver-warn');w.title='Posizione non disponibile: manovra assente dalla mappa';badge.append(w);}
      if(item.quality?.data_incomplete){const w=icon('fa-solid fa-triangle-exclamation maneuver-warn');w.title='Dati incompleti';badge.append(w);}
      row.addEventListener('click',()=>select(item.id).catch(e=>status(e.message)));
      list.append(row);
    }
    if(!shown.length&&state.items.length){const e=node('div',undefined,'maneuver-empty');
      e.append(icon('fa-solid fa-filter'),node('p','Nessuna manovra corrisponde ai filtri.','subtle'));list.append(e);}
    else if(!state.items.length){const e=node('div',undefined,'maneuver-empty');
      e.append(icon('fa-solid fa-road'),node('p',tripScope()?'Nessuna manovra registrata in questo viaggio.':liveBoot()?'Nessuna manovra nel viaggio in corso.':'In attesa di dati in diretta.','subtle'));list.append(e);}
  }
  function renderDetail(item){
    const box=$('maneuver-detail');box.replaceChildren();
    const p=item.peaks||{};
    const tiles=node('div',undefined,'maneuver-kpis');
    for(const [ico,label,value] of [['fa-gauge-high','Velocità',`${fmt(p.speed_start_kmh,0)} → ${fmt(p.speed_end_kmh,0)} km/h`],
      ['fa-arrow-down-long','Decel. max',`${fmt(p.max_decel,2)} m/s²`],['fa-arrows-left-right','Acc. laterale max',`${fmt(p.max_lat_accel,2)} m/s²`],
      ['fa-clock','Durata',duration(item.duration_ms)]]){
      const t=node('div',undefined,'maneuver-kpi');t.append(icon(`fa-solid ${ico}`));
      const txt=node('div');txt.append(node('strong',value),node('small',label,'subtle'));t.append(txt);tiles.append(t);}
    box.append(tiles);
    const split=node('div',undefined,'maneuver-split');
    const facts=node('dl',undefined,'maneuver-facts');
    for(const [label,value] of [['Tipo principale',typeName(item.type)],['Intensità',severityName(item.severity)],['Momento',moment(item)],
      ['Velocità massima di sterzo',`${fmt(p.max_steering_rate_dps,0)} °/s`],['Cambi di marcia',fmt(p.gear_changes,0)]]){
      const field=node('div');field.append(node('dt',label),node('dd',value));facts.append(field);}
    const mapBox=node('div',undefined,'maneuver-mapbox');
    const mapEl=node('div',undefined,'maneuver-map');mapEl.id='maneuver-map';
    const legend=node('dl',undefined,'maneuver-route');
    for(const [cls,label,pos] of [['start','Inizio',item.start_position],['end','Fine',item.end_position]]){
      const f=node('div');f.append(node('dt',label,`maneuver-pin ${cls}`),node('dd',coords(pos)));legend.append(f);}
    mapBox.append(mapEl,legend);split.append(facts,mapBox);box.append(split);
    drawMap(mapEl,item);
    const table=node('table',undefined,'table table-sm m-table maneuver-table');
    const head=node('tr');for(const h of ['Componente','Quando nella manovra','Inizio','Durata','Picco']){const th=node('th',h);th.scope='col';head.append(th);}
    const body=node('tbody');
    const total=Math.max(Number(item.duration_ms)||0,1);
    for(const c of components(item)){
      const tr=node('tr'),first=node('td',undefined,'maneuver-comp');
      first.append(node('span',undefined,`maneuver-part sev-${c.severity||0}`),node('span',c.label+(c.gap?' · segnale perso':'')));
      first.firstChild.append(icon(`fa-solid ${TYPE_ICON[c.type]||'fa-gauge-high'}`));tr.append(first);
      // Position and width of the component inside the whole maneuver (0–100 %), at least 3 % so short ones stay visible.
      const left=Math.min(97,Math.max(0,(Number(c.startMs)||0)/total*100)),width=Math.min(100-left,Math.max(3,(Number(c.durMs)||0)/total*100));
      const when=node('td',undefined,'maneuver-when'),track=node('span',undefined,'maneuver-bar'),fill=node('span',undefined,`maneuver-bar-fill sev-${c.severity||0}`);
      fill.style.left=`${left}%`;fill.style.width=`${width}%`;track.append(fill);when.append(track);tr.append(when);
      [['Inizio',c.start],['Durata',c.duration],['Picco',c.peak]].forEach(([l,v])=>{const td=node('td',v);td.dataset.label=l;tr.append(td);});
      when.dataset.label='Quando';body.append(tr);}
    const thead=node('thead');thead.append(head);table.append(thead,body);box.append(table);
    const lines=qualityLines(item),ok=!item.quality?.data_incomplete;
    const quality=node('div',undefined,'maneuver-quality');
    quality.append(node('span',lines[0],`badge rounded-pill ${ok?'text-bg-success':'text-bg-warning'}`));
    for(const line of lines.slice(1))quality.append(node('span',line,'badge rounded-pill maneuver-chip'));
    box.append(quality);
  }
  function renderTabs(){
    const tabs=$('maneuver-tabs'),current=$('maneuver-channel').value;tabs.replaceChildren();
    for(const [name,label] of Object.entries(CHANNELS)){
      const b=node('button',label,'maneuver-tab');b.type='button';b.setAttribute('aria-pressed',String(name===current));
      b.addEventListener('click',()=>{const s=$('maneuver-channel');s.value=name;s.dispatchEvent(new Event('change'));});
      tabs.append(b);}
  }
  function renderTrace(trace){
    const channel=$('maneuver-channel');
    const canvas=$('maneuver-chart');
    state.chart?.destroy();state.chart=null;
    if(!trace||!trace.samples||!root.Chart){canvas.hidden=true;return;}
    canvas.hidden=false;
    const data=traceData(trace,[channel.value]);
    for(const d of data.datasets){d.borderColor='#4272d7';d.backgroundColor='rgba(66,114,215,.12)';d.fill=true;}
    state.chart=new root.Chart(canvas,{type:'line',data,options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      scales:{x:{title:{display:true,text:'Secondi dall’inizio della manovra'},grid:{display:false},ticks:{autoSkip:true,maxTicksLimit:8,maxRotation:0}},y:{grid:{color:'rgba(128,128,128,.15)'}}},plugins:{legend:{display:true}}}});
  }
  function showOnMap(){
    const items=visible().map(mapItem).filter(Boolean);
    const opts={onSelect:members=>{
      const first=members[0];if(first)select(first.id).catch(e=>status(e.message));
      $('maneuver-evidence').scrollIntoView?.({block:'nearest'});}};
    root.LiveDashboard?.route?.setEvents?.(items,opts);
    root.WaveStaticRoute?.setMarkers?.(items,opts);
  }
  async function select(id){
    state.selected=id;renderList();
    const base=`/driving/devices/${encodeURIComponent(state.device)}/maneuvers/${id}`;
    const [item,trace]=await Promise.all([get(base),get(base+'/trace')]);
    state.trace=trace;renderDetail(item);renderTrace(trace);
  }
  // Live shows only the running boot: with no snapshot, an offline ESP or a stale one there is nothing live to show, and maneuvers of earlier trips stay out.
  function liveBoot(){
    const d=root.LiveDashboard?.state,s=d?.snapshot;if(!s||s.boot_id==null||!s.online)return null;
    const age=(d.ageBase||0)+Math.max(0,performance.now()-(d.at||0));
    return age<=(root.LiveModel?.LIVE_DEVICE_TIMEOUT_MS??15000)?String(s.boot_id):null;
  }
  function clearItems(text){
    state.items=[];if(state.selected!==null){state.selected=null;state.trace=null;state.map?.remove();state.map=null;if(state.placeholder!==undefined)$('maneuver-detail').innerHTML=state.placeholder;}
    renderList();showOnMap();listener?.(visible());status(text);
  }
  async function refresh(){
    if(state.busy){state.again=true;return;}state.busy=true;$('maneuver-spinner').hidden=false;
    try{
      const scope=tripScope();
      state.device=scope?scope.device:await deviceId();
      if(!state.device){status('In attesa del dispositivo');return;}
      const device=encodeURIComponent(state.device),boot=scope?null:liveBoot();
      state.liveKey=boot;state.lastAt=Date.now();
      if(!scope&&!boot){clearItems('In attesa di dati in diretta · nessuna manovra da mostrare');return;}
      const page=await get(scope?`/driving/devices/${device}/trips/${encodeURIComponent(scope.trip)}/maneuvers?limit=200`:`/driving/devices/${device}/maneuvers?limit=50&boot_id=${encodeURIComponent(boot)}`);
      state.items=page.items;renderList();showOnMap();listener?.(visible());
      const n=visible().length,tot=state.items.length;
      const noPos=visible().filter(i=>!mapItem(i)).length;
      status(`${n===tot?n:`${n} di ${tot}`} ${tot===1?'manovra caricata':'manovre caricate'}${noPos?` · ${noPos} senza posizione (non sulla mappa)`:''}`);
      // A completed trace never changes: re-select (and redraw map and chart) only while it is still arriving.
      const current=state.items.find(i=>i.id===state.selected);
      if(current&&(current.trace?.status!=='complete'||!state.trace))await select(state.selected);
    }catch(e){status(`Manovre non disponibili: ${e.message}`);}
    finally{state.busy=false;$('maneuver-spinner').hidden=true;if(state.again){state.again=false;refresh();}}
  }
  function start(){
    // /trips (list) shares the trip markup but has no trip selected: nothing to load there.
    if(!$('maneuver-panel')||(root.location?.pathname||'').startsWith('/trips'))return;
    for(const [name,label] of Object.entries(CHANNELS)){const o=node('option',label);o.value=name;$('maneuver-channel').append(o);}
    $('maneuver-channel').addEventListener('change',()=>{renderTabs();renderTrace(state.trace);});
    renderTabs();
    for(const [id,map,key] of [['maneuver-filter-type',TYPES,'fType'],['maneuver-filter-severity',SEVERITIES,'fSeverity']]){
      const sel=$(id);for(const [v,label] of Object.entries(map)){const o=node('option',label);o.value=v;sel.append(o);}
      sel.addEventListener('change',()=>{state[key]=sel.value;applyFilters();});}
    $('maneuver-filter-reset').addEventListener('click',()=>{state.fType=state.fSeverity='';
      $('maneuver-filter-type').value=$('maneuver-filter-severity').value='';applyFilters();});
    $('maneuver-refresh').addEventListener('click',refresh);
    state.placeholder=$('maneuver-detail')?.innerHTML;
    if(!tripScope())document.addEventListener('wave:bootchange',()=>refresh());
    refresh();
    // Every 3 s look at whether the live boot appeared, changed or went away; the list itself is reloaded every 15 s.
    if(!tripScope())state.timer=setInterval(()=>{if(!document.hidden&&(liveBoot()!==state.liveKey||Date.now()-state.lastAt>=15000))refresh();},3000);
  }
  // Trip page: trips.js draws the markers on its own map and asks this section to open a maneuver.
  let listener=null;
  root.WaveManeuvers={select:id=>select(id),onItems(fn){listener=fn;fn(visible());}};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})(typeof globalThis!=='undefined'?globalThis:window);
