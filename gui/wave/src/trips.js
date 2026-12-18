/* Physical-trip history, logical operations and recorded-data replay. */
(function(root){
  'use strict';
  if(typeof document==='undefined')return;
  const $=id=>document.getElementById(id),M=root.WaveTripReplayModel;
  // Escape the shell's stacking/overflow contexts: backdrop and dialog are peers.
  document.body.append($('trip-preview-modal'));
  let previewShown=Promise.resolve();
  $('trip-preview-modal').addEventListener('show.bs.modal',()=>{
    document.body.classList.add('trip-preview-open');
    previewShown=new Promise(resolve=>$('trip-preview-modal').addEventListener('shown.bs.modal',resolve,{once:true}));
  });
  $('trip-preview-modal').addEventListener('hidden.bs.modal',()=>document.body.classList.remove('trip-preview-open'));
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  const fmt=(v,d=2)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:d}):'Non disponibile';
  // Favourites live in the database (F6). The old browser list is sent once, then dropped.
  const favoritesKey='wave.trip-favorites.v1';
  let favorites=new Set();
  const tripTime=value=>value?new Date(Number(BigInt(value)/1000n)).toLocaleString('it-IT'):'Non disponibile';
  const tripDuration=value=>{
    if(typeof value!=='number'||!Number.isFinite(value))return 'Non disponibile';
    const seconds=Math.floor(value/1000);return `${Math.floor(seconds/3600)} h ${Math.floor(seconds%3600/60)} min ${seconds%60} s`;
  };
  const state={devices:[],items:[],pageCursor:null,stack:[],nextCursor:null,detail:null,generation:0,
    player:new M.Player(),events:[],samples:[],evidence:[],route:[],markers:[],pendingSegments:[],preview:null,
    window:null,eventCursor:null,selected:null,evidenceOffset:0,exportCursor:null,exportPage:0,listGeneration:0,windowGeneration:0,listLoading:true};
  let cityFeeder,worldFeeder,groundFeeder,car3dGeo=null,controller=null,windowController=null,listController=null,map=null,currentMarker=null,frame=null,lastFrame=0;
  const charts=[],COLORS=['#4272d7','#11998e','#f97316','#ec4899'],MAX_SIGNALS=4;
  const GROUPS={accelerations:['Accelerazioni','fa-arrow-up'],braking:['Frenate','fa-arrow-down'],lateral:['Laterali','fa-arrows-left-right'],jerk:['Jerk','fa-bolt'],combined:['Combinati','fa-arrows-rotate'],engine:['Motore','fa-gears'],wheels:['Ruote','fa-car']};
  const GROUP_COLORS={accelerations:'#4272d7',braking:'#ef4444',lateral:'#f97316',jerk:'#ec4899',combined:'#8b5cf6',engine:'#11998e',wheels:'#f59e0b'};
  let donut=null,canLoaded=false,kpi={},readoutNodes=new Map(),chartRange=0,chartMode='overlay';
  const SIGNAL_IT={speed:'Velocità',rpm:'Regime motore',longitudinal_acceleration:'Accelerazione longitudinale',lateral_acceleration:'Accelerazione laterale',yaw:'Imbardata',
    steering:'Angolo sterzo',accelerator:'Acceleratore',brake_pressure:'Pressione freni',gear:'Marcia',clutch:'Frizione',torque:'Coppia',driver_demand:'Richiesta conducente',
    engine_state:'Stato motore',braking_state:'Stato frenata',wheel_distance:'Distanza ruota',movement:'Movimento',direction:'Direzione',wheel_fl:'Ruota ant. sinistra',
    wheel_fr:'Ruota ant. destra',wheel_rl:'Ruota post. sinistra',wheel_rr:'Ruota post. destra',ambient_temperature:'Temperatura esterna',fuel_level:'Livello carburante',
    stability_candidate:'Stabilità (candidato)',coolant_candidate:'Temp. liquido (candidato)',engine_load_unavailable:'Carico motore (non disponibile)',boost_candidate:'Pressione turbo (candidato)',
    fuel_volume_candidate:'Volume carburante (candidato)',longitudinal_jerk:'Jerk longitudinale',lateral_jerk:'Jerk laterale',steering_rate:'Velocità sterzo',
    accelerator_rate:'Variazione acceleratore',brake_pressure_rate:'Variazione pressione freni',brake_switch:'Interruttore freno',warmup_candidate:'Riscaldamento (candidato)'};
  const UNIT_IT={bool:'sì/no',enum:'stato',index:'indice'};
  const sigName=s=>SIGNAL_IT[s.name]||String(s.name).replaceAll('_',' '),unitLabel=u=>UNIT_IT[u]||u;
  const clockLabel=c=>c.basis==='utc'?'UTC':'monotono';
  const skeletonLine=size=>node('span',undefined,'skeleton-line skeleton-line--'+size);
  function emptyState(icon,title,text){
    const box=node('div',undefined,'empty-state'),mark=node('span',undefined,'empty-state__icon'),glyph=node('i',undefined,'fa-solid '+icon);
    glyph.setAttribute('aria-hidden','true');mark.append(glyph);box.append(mark,node('h3',title,'empty-state__title'),node('p',text,'empty-state__text'));return box;
  }
  const setDetailLoading=on=>{const sk=document.getElementById('trip-detail-skeleton');if(sk)sk.hidden=!on;document.getElementById('replay-map')?.classList.toggle('is-loading',on);};
  const mmss=ms=>{const s=Math.max(0,Math.floor(ms/1000));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
  let car3d=null,car3dSeen=null,car3dSamples=null,mapResize=null;
  function destroyCharts(){for(const c of charts.splice(0))c.chart.destroy();document.getElementById('replay-charts')?.replaceChildren();}
  const tripView=root.WaveDrivingTiles.viewToggle($('trip-view-toggle'),'wave.trip-view.v1',renderTrips);
  const eventView=root.WaveDrivingTiles.viewToggle($('replay-view-toggle'),'wave.driving-view.v1',()=>{renderEvents();tickView();});
  const searchDropdowns=[];
  const overviews=new Map(),overviewRequests=new Map();
  function searchDropdown(select){
    // Bootstrap dropdowns allow selected labels to wrap, unlike native selects.
    // Keep the original select as the single source for query values/options.
    const label=select.closest('label'),caption=label.firstChild.textContent.trim();
    const field=node('div',undefined,'trip-search-dropdown dropdown'),button=node('button',undefined,'btn btn-outline-secondary dropdown-toggle trip-filter-choice');
    const selected=node('span'),menu=node('div',undefined,'dropdown-menu');
    field.id=select.id+'-field';button.id=select.id+'-choice';button.type='button';button.dataset.bsToggle='dropdown';
    button.setAttribute('aria-expanded','false');button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-labelledby',select.id+'-label '+select.id+'-selected');
    selected.id=select.id+'-selected';button.append(selected);menu.setAttribute('role','menu');menu.setAttribute('aria-labelledby',button.id);
    label.replaceWith(field);label.replaceChildren(document.createTextNode(caption));label.id=select.id+'-label';label.htmlFor=button.id;
    select.hidden=true;field.append(label,select,button,menu);
    const choices=[...select.options].map(option=>{
      const choice=node('button',option.textContent,'dropdown-item');choice.type='button';choice.setAttribute('role','menuitemradio');
      choice.addEventListener('click',()=>{select.value=option.value;select.dispatchEvent(new Event('change'));button.focus();});
      menu.append(choice);return {option,choice};
    });
    function sync(){selected.textContent=select.selectedOptions[0]?.textContent||'Scegli';for(const {option,choice} of choices){choice.classList.toggle('active',option.selected);choice.setAttribute('aria-checked',String(option.selected));}}
    select.addEventListener('change',sync);sync();return sync;
  }
  const base=(device=state.detail?.device_id)=>`/driving/devices/${encodeURIComponent(device)}`;
  const tripBase=()=>`${base()}/trips/${state.detail.id}`;
  const maneuverText=m=>m?root.WaveManeuverModel.summaryText(m):'Non disponibile';
  const MANEUVER_GROUP={1:'braking',2:'accelerations',3:'lateral',4:'jerk'}; // before onItems: it may fire synchronously
  // The maneuvers section (maneuvers.js) loads the trip's maneuvers; markers and the tab counter follow it.
  root.WaveManeuvers?.onItems(items=>{state.maneuvers=items;adaptManeuvers();const count=$('tab-events-count');if(count)count.textContent=String(items.length);
    if(state.player)renderEventSummary();renderEventMarkers();charts.forEach(({chart})=>chart.draw());});
  // The player, chart bands, ticks and prev/next work on {id,timeline,category}: maneuvers with a place on the replay clock.
  function adaptManeuvers(){
    state.events=(state.maneuvers||[]).filter(m=>m.timeline).map(m=>({...m,category:{group:MANEUVER_GROUP[m.type]},timeline:{...m.timeline,peak_ms:null}}))
      .sort((a,b)=>a.timeline.start_ms-b.timeline.start_ms||a.id-b.id);
  }
  const STYLES={calm:'Calmo',normal:'Normale',sporty:'Sportivo'};
  function scoreText(s){const d=s.drive_score;return d?.score==null?(d?.label||'Non valutabile'):`${fmt(d.score,0)} · ${d.label}`;}
  async function request(url,body,signal){
    const response=await fetch(url,body===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    const data=await response.json();if(!response.ok){const e=Error(data.message||data.error||`HTTP ${response.status}`);e.status=response.status;throw e;}return data;
  }
  function error(e){if(e.name==='AbortError')return;setDetailLoading(false);$(document.body.classList.contains('trip-detail-page')?'trip-screen-status':'trips-status').textContent=e.message;state.player.playing=false;}
  const act=fn=>(...args)=>{if(args[0]?.type==='submit')args[0].preventDefault();return Promise.resolve().then(()=>fn(...args)).catch(error);};
  const filters=()=>{
    const value={status:$('trip-status').value,order:$('trip-order').value,data_category:$('trip-data-category').value};
    if($('trip-favorites-only').checked)value.favorites='true';
    for(const [name,id] of [['device_id','trip-device'],['name','trip-search']])if($(id).value)value[name]=$(id).value;
    for(const [name,id] of [['from_utc_ms','trip-from'],['to_utc_ms','trip-to']])if($(id).value)value[name]=String(new Date(`${$(id).value}T${id==='trip-to'?'23:59:59.999':'00:00:00'}`).getTime());
    if($('trip-has-events').checked)value.with_events='true';return value;
  };
  async function loadList(){
    searchDropdowns.forEach(sync=>sync());
    listController?.abort();listController=new AbortController();const generation=++state.listGeneration;
    $('trips-loading').hidden=false;state.listLoading=true;renderTrips();$('trip-prev').disabled=$('trip-next').disabled=true;
    try{
      const params=new URLSearchParams({...filters(),limit:25});if(state.pageCursor)params.set('cursor',state.pageCursor);
      const page=await request('/driving/trips?'+params,undefined,listController.signal);if(generation!==state.listGeneration)return;
      state.items=page.items;state.nextCursor=page.next_cursor;
      $('trip-filter-summary').textContent=`${$('trip-data-category').selectedOptions[0].textContent} · ${$('trip-status').selectedOptions[0].textContent} · ${$('trip-order').selectedOptions[0].textContent}${$('trip-device').value?' · '+$('trip-device').value:''}${$('trip-has-events').checked?' · Solo con eventi':''}`;
      $('trip-prev').disabled=!state.stack.length;$('trip-next').disabled=!state.nextCursor;
      $('trips-status').textContent=`${page.total} viaggi corrispondenti · dati acquisiti preservati`;$('trip-page-info').textContent=`${page.total} viaggi · pagina ${state.stack.length+1}`;
    }finally{if(generation===state.listGeneration){$('trips-loading').hidden=true;state.listLoading=false;renderTrips();$('trip-prev').disabled=!state.stack.length;$('trip-next').disabled=!state.nextCursor;}}
  }
  function renderTrips(){
    const container=$('trip-list'),list=tripView()==='list',viewport=$('trip-list-viewport');container.classList.toggle('collection-list',list);
    viewport.classList.toggle('is-list',list);$('trip-list-columns').hidden=!list;
    if(list){viewport.tabIndex=0;viewport.setAttribute('role','region');viewport.setAttribute('aria-label','Elenco viaggi con colonne; scorrimento orizzontale disponibile');}
    else{viewport.removeAttribute('tabindex');viewport.removeAttribute('role');viewport.removeAttribute('aria-label');}
    container.setAttribute('aria-busy',String(state.listLoading));
    if(state.listLoading){
      container.replaceChildren(...Array.from({length:4},()=>{
        const row=node('div',undefined,list?'trip-list-skeleton trip-list-grid':'card driving-event-tile trip-grid-skeleton');row.setAttribute('aria-hidden','true');
        for(let i=0;i<(list?7:6);i++)row.append(node('span',undefined,'skeleton-line skeleton-line--md'));return row;
      }));return;
    }
    container.replaceChildren(...state.items.map(renderTrip));
    if(!state.items.length)container.append(emptyState('fa-route','Nessun viaggio','Nessun viaggio corrisponde ai filtri: modifica la ricerca o amplia le date.'));
  }
  function renderTrip(p){
    const card=node('article',undefined,'card driving-event-tile trip-history-tile'),s=p.statistics;
    const link=node('a',undefined,'trip-history-link');link.href=`/trip?${new URLSearchParams({device:p.device_id,trip:p.id})}`;
    link.append(node('h3',p.display_name));
    const metrics=node('dl',undefined,'trip-history-metrics');
    const distance=s.distance_km===null?'Non disponibile':`${fmt(s.distance_km,3)} km`;
    for(const [label,value] of [['Distanza percorsa',distance],['Inizio',tripTime(s.clock.utc_start_us)],['Fine',tripTime(s.clock.utc_end_us)],
      ['Durata complessiva',tripDuration(s.duration_ms)],['Manovre',maneuverText(s.maneuvers)],['Drive Score',scoreText(s)]]){
      const metric=node('div');metric.append(node('dt',label),node('dd',value));metrics.append(metric);
    }
    const metadata=node('dl',undefined,'trip-metadata-grid');
    for(const [label,value] of [['Dispositivo',p.device_id],['Stato',{active:'Attivo',archived:'Archiviato',removed:'Rimosso'}[p.management.status]||'Non disponibile'],
      ['Dati acquisiti',s.has_can?'CAN osservati':'Evento incompleto'],['Copertura distanza',s.distance_km===null?'Non disponibile':s.distance_status==='partial_observed_CAN'?'Misura parziale':'Misura osservata']]){
      const field=node('div');field.append(node('dt',label),node('dd',value));metadata.append(field);
    }
    link.append(metrics,metadata);
    const actions=node('span',undefined,'trip-history-actions');
    const action=fn=>e=>{e.preventDefault();e.stopPropagation();act(fn)();};
    const star=node('button',undefined,'trip-icon-action trip-favorite');star.type='button';
    const updateStar=()=>{const selected=favorites.has(p.id);star.setAttribute('aria-pressed',String(selected));star.setAttribute('aria-label',`${selected?'Rimuovi dai':'Aggiungi ai'} preferiti: ${p.display_name}`);star.title=star.getAttribute('aria-label');star.classList.toggle('text-warning',selected);star.replaceChildren(node('i',undefined,`${selected?'fa-solid':'fa-regular'} fa-star`));star.firstChild.setAttribute('aria-hidden','true');};
    updateStar();star.addEventListener('click',action(async()=>{
      const done=await request('/driving/trip-favorites',favorites.has(p.id)?{add:[],remove:[p.id]}:{add:[p.id],remove:[]});
      favorites=new Set(done.ids);updateStar();if($('trip-favorites-only').checked){state.pageCursor=null;state.stack=[];await loadList();}
    }));
    const remove=node('button',undefined,'trip-icon-action trip-delete');remove.type='button';remove.disabled=p.management.status==='removed';
    remove.setAttribute('aria-label',`Elimina viaggio: ${p.display_name}`);remove.title=remove.getAttribute('aria-label');
    const trash=node('i',undefined,'fa-solid fa-trash text-danger');trash.setAttribute('aria-hidden','true');remove.append(trash);
    remove.addEventListener('click',action(()=>preview('remove',{},p)));
    actions.append(star,remove);
    if(tripView()==='list'){
      card.classList.add('trip-list-row');
      const disclosure=node('details',undefined,'trip-row-disclosure'),summary=node('summary',undefined,'collection-row-summary trip-list-grid');
      const values=[p.display_name,distance,tripTime(s.clock.utc_start_us),tripTime(s.clock.utc_end_us),tripDuration(s.duration_ms),scoreText(s)];
      const columns=['name','distance','start','end','duration','score'];
      values.forEach((value,index)=>{const cell=node(index===0?'h3':'span',value,'trip-list-cell');cell.setAttribute('aria-describedby','trip-column-'+columns[index]);summary.append(cell);});
      const chevron=node('i',undefined,'fa-solid fa-chevron-down collection-row-chevron');chevron.setAttribute('aria-hidden','true');
      const expand=node('span',undefined,'trip-icon-action trip-expand');expand.title='Espandi dettagli';expand.append(chevron);actions.prepend(expand);summary.append(actions);
      disclosure.addEventListener('toggle',()=>{expand.title=disclosure.open?'Riduci dettagli':'Espandi dettagli';if(disclosure.open){loadOverview(p,overviewPanel);root.WaveAiInsight?.mount(aiPanel,{device:p.device_id,trip:p.id});}});
      const content=node('div',undefined,'collection-row-content trip-row-extra');
      const overviewPanel=node('div',undefined,'trip-overview');overviewPanel.setAttribute('aria-live','polite');
      const aiPanel=node('div',undefined,'trip-ai');
      const footer=node('div',undefined,'trip-row-footer');footer.append(metadata);
      link.className='btn btn-outline-primary trip-open-link';link.textContent='Apri viaggio';footer.append(link);content.append(overviewPanel,aiPanel,footer);
      disclosure.append(summary,content);card.append(disclosure);
    }else card.append(link,actions);
    return card;
  }
  async function loadOverview(trip,panel){
    if(panel.dataset.loaded==='true'||panel.getAttribute('aria-busy')==='true')return;
    panel.setAttribute('aria-busy','true');
    const skeleton=node('div',undefined,'trip-overview-grid');
    const metrics=node('div',undefined,'trip-overview-metrics');
    for(let i=0;i<4;i++){const cell=node('div',undefined,'trip-overview-stat');cell.append(node('span',undefined,'skeleton-line skeleton-line--sm'),node('span',undefined,'skeleton-line skeleton-line--md'));metrics.append(cell);}
    const waiting=node('div',undefined,'trip-route-loading');waiting.append(node('span',undefined,'btn-spinner'),node('span','Caricamento percorso…'));
    skeleton.setAttribute('aria-hidden','true');skeleton.append(metrics,waiting);panel.replaceChildren(skeleton);
    const key=JSON.stringify([trip.device_id,trip.id,trip.version,trip.statistics.observations,trip.statistics.maneuvers?.total,trip.statistics.duration_ms]);
    try{
      let data=overviews.get(key);
      if(!data){
        if(!overviewRequests.has(key))overviewRequests.set(key,request(`${base(trip.device_id)}/trips/${trip.id}/overview`));
        try{data=await overviewRequests.get(key);}finally{overviewRequests.delete(key);}
        if(data.version!==trip.version)throw Error('Il viaggio è cambiato: aggiorna lo storico.');
        overviews.set(key,data);if(overviews.size>50)overviews.delete(overviews.keys().next().value);
      }
      if(!panel.isConnected)return;
      const grid=node('div',undefined,'trip-overview-grid'),facts=node('dl',undefined,'trip-overview-metrics');
      const seconds=v=>`${fmt(v,0)} s osservati su ${fmt(data.duration_seconds,0)} s`;
      const fuel=data.fuel,consumption=fuel.liters===null?'Non disponibile':`${fmt(fuel.liters,3)} L · ${fuel.l_per_100km===null?'L/100 km non disponibile':fmt(fuel.l_per_100km,2)+' L/100 km'}`;
      for(const [label,value,note] of [['Manovre totali',maneuverText(data.maneuvers_total),'Frenate, accelerazioni, sterzate e strattoni associati al viaggio'],
        ['Velocità media',data.speed_mean_kmh===null?'Non disponibile':`${fmt(data.speed_mean_kmh,1)} km/h`,seconds(data.speed_observed_seconds)],
        ['Regime medio',data.rpm_mean===null?'Non disponibile':`${fmt(data.rpm_mean,0)} rpm`,seconds(data.rpm_observed_seconds)],
        ['Carburante stimato',consumption,`${fuel.liters===null?'Dati insufficienti per la stima · ':''}Modello fornito, senza correzione temperatura · ${seconds(fuel.observed_seconds)}`]]){
        const cell=node('div',undefined,'trip-overview-stat');cell.append(node('dt',label),node('dd',value),node('small',note));facts.append(cell);
      }
      grid.append(facts,renderRoute(data.route));panel.replaceChildren(grid,node('p','Medie e carburante riferiti agli intervalli osservati, senza colmare i dati mancanti. Stima carburante non validata fisicamente.','trip-overview-note subtle'));
      panel.dataset.loaded='true';
    }catch(e){
      if(!panel.isConnected)return;
      const retry=node('button','Riprova','btn btn-outline-secondary');retry.type='button';retry.addEventListener('click',()=>loadOverview(trip,panel));panel.replaceChildren(node('p',`Riepilogo non disponibile: ${e.message}`),retry);
    }finally{panel.setAttribute('aria-busy','false');}
  }
  const renderRoute=route=>globalThis.WaveStaticRoute.render(route);
  async function captures(device,{forCreate=true,forMerge=false}={}){
    if(!device)return;
    const data=await request(`${base(device)}/captures`);
    if(forCreate){state.captures=data;
      $('trip-create-boot').replaceChildren(...data.items.map(b=>new Option(`${b.boot_id} · ${b.start_us}–${b.end_us} µs`,b.boot_id)));
      $('trip-transfer').replaceChildren(...data.trips.filter(t=>t.status!=='removed').map(t=>new Option(t.name||`Viaggio ${t.id}`,t.id)));fillCreateBounds();}
    if(forMerge&&state.detail){state.mergeCandidates=data.trips;$('trip-merge-target').replaceChildren(...data.trips.filter(t=>t.id!==state.detail.id&&t.status==='active').map(t=>new Option(t.name||`Viaggio ${t.id}`,t.id)));}
  }
  function fillCreateBounds(){const b=state.captures?.items.find(b=>b.boot_id===$('trip-create-boot').value);if(b){$('trip-create-start').value=b.start_us;$('trip-create-end').value=b.end_us;}}
  /** The saved comment of the open trip (or the way to write one); the host is emptied first because a page shows one trip after another. */
  function mountAssistant(device,id){
    const host=$('trip-ai-host');if(!host)return;
    host.replaceChildren();delete host.dataset.aiMounted;
    root.WaveAiInsight?.mount(host,{device,trip:id});
  }
  async function openTrip(device,id){
    state.player.playing=false;controller?.abort();windowController?.abort();controller=new AbortController();const generation=++state.generation;
    if(frame)cancelAnimationFrame(frame);state.events=[];state.selected=null;state.samples=[];state.evidence=[];state.window=null;state.route=[];state.track=null;state.roads=null;car3d?.setTrack?.(null);car3d?.setRoads?.(null);
    clearMarkers();map?.remove();map=null;currentMarker=null;nav.pointer=null;destroyCharts();donut?.destroy();donut=null;setDetailLoading(true);$('trip-detail-panel').hidden=true;state.allEvidence=[];state.available=new Set();
    state.chartSignals=state.chartSignals||[1,2];canLoaded=false;readoutNodes.clear();$('replay-readout').replaceChildren();state.can={cursor:null,count:0};$('can-rows').replaceChildren();$('can-more').disabled=true;$('can-status').textContent='Apri la scheda per caricare i frame.';
    const [detail,events,diagnostics]=await Promise.all([request(`${base(device)}/trips/${id}/detail`,undefined,controller.signal),
      request(`${base(device)}/trips/${id}/replay-events?limit=100`,undefined,controller.signal),request(`${base(device)}/trips/${id}/replay-diagnostics?limit=100`,undefined,controller.signal)]);
    if(generation!==state.generation)return;
    document.body.classList.add('trip-detail-page');$('trip-history-panel').hidden=true;$('trip-create-panel').hidden=true;$('trip-boot-panel').hidden=true;$('trip-back-navigation').hidden=false;
    $('trip-screen-status').textContent='';document.querySelector('.wave-topbar-title').textContent='WAVE · Dettaglio viaggio';
    document.title=`${detail.display_name} · WAVE`;document.querySelector('.main-content h1')?.replaceChildren(document.createTextNode('Dettaglio viaggio'));
    mountAssistant(device,id);
    state.detail=detail;state.player=new M.Player(detail.statistics.duration_ms);adaptManeuvers();state.eventCursor=null;
    state.exportCursor=null;state.exportPage=0;state.evidenceOffset=0;
    setDetailLoading(false);$('replay-map').classList.add('is-loading');$('replay-charts').replaceChildren(node('div',undefined,'skeleton-block trip-chart-skeleton'));
    $('trip-detail-panel').hidden=false;$('trip-detail-title').textContent=detail.display_name;
    $('trip-name').value=detail.name||'';$('trip-notes').value=detail.management.notes;$('replay-slider').max=state.player.duration;
    renderHero(detail,device,id);renderKpis(detail);loadKpiOverview(detail,generation);loadCost(detail,generation);renderChips();
    renderSegments(detail.segments);renderEvents();renderOperations();
    $('replay-diagnostics').replaceChildren(...diagnostics.items.map(e=>root.WaveDrivingTiles.render(e,{onDetail:act(()=>loadEvidence(e.id))})));
    state.diagnosticsOffset=diagnostics.items.length;state.diagnosticsTotal=diagnostics.total;
    $('replay-diagnostics-more').disabled=state.diagnosticsOffset>=state.diagnosticsTotal;
    if(!diagnostics.items.length)$('replay-diagnostics').append(emptyState('fa-circle-check','Nessun evento senza summary','Tutti gli eventi dello stesso boot sono associati al viaggio.'));
    $('replay-evidence').textContent='Seleziona un evento per le evidenze originali.';
    await captures(device,{forCreate:false,forMerge:true});if(generation!==state.generation)return;
    await loadWindow(0);if(generation!==state.generation)return;
    (root.requestIdleCallback||(cb=>setTimeout(cb,200)))(car3dMount);
    tickView();loadRoute(generation).catch(error);lastFrame=performance.now();frame=requestAnimationFrame(animate);
    const url=new URL(location.href);url.pathname='/trip';url.searchParams.set('device',device);url.searchParams.set('trip',id);history.replaceState(null,'',url);
  }
  function renderSegments(segments){
    $('trip-segments').replaceChildren(...segments.map(s=>{
      const row=node('div',undefined,'driving-controls');row.dataset.boot=s.boot_id;
      row.append(node('span',`Boot ${s.boot_id}`));
      for(const field of ['start_us','end_us']){const label=node('label',field==='start_us'?'Inizio (µs)':'Fine (µs)'),input=node('input');input.name=field;input.value=s[field];input.inputMode='numeric';input.className='form-control';label.append(input);row.append(label);}return row;
    }));
  }
  function renderEvents(){
    // Driving v2 tiles are set aside (ADR-0089): the list is the maneuvers section (maneuvers.js); here only timeline widgets.
    adaptManeuvers();
    $('replay-event-timeline').replaceChildren(...state.events.map(e=>{const button=node('button',`${mmss(e.timeline.start_ms)} · ${e.type_name==='BRAKING'?'Frenata':e.type_name==='ACCELERATION'?'Accelerazione':e.type_name==='STEERING'?'Sterzata':'Strattone'}`,'btn btn-outline-primary');button.dataset.event=e.id;button.addEventListener('click',act(()=>selectEvent(e)));return button;}));
    renderEventMarkers();renderEventSummary();
  }
  async function loadWindow(ms){
    if(state.window&&ms>=state.window[0]&&ms<=state.window[1]&&(ms<state.window[1]-3000||state.window[1]>=state.player.duration))return;
    windowController?.abort();windowController=new AbortController();const generation=++state.windowGeneration,tripGeneration=state.generation;
    const from=Math.max(0,ms-15000),to=Math.min(state.player.duration,ms+45000),signal=windowController.signal;
    const fetchAll=async(kind,limit,extra={})=>{const rows=[];let cursor=null;do{const q=new URLSearchParams({from_ms:from,to_ms:to,limit,...extra});if(cursor)q.set('cursor',cursor);const page=await request(`${tripBase()}/${kind}?${q}`,undefined,signal);if(page.version!==state.detail.version)throw Error('Il viaggio è cambiato: riaprilo per aggiornare il replay');rows.push(...page.items);cursor=page.next_cursor;}while(cursor);return rows;};
    const [samples,evidence]=await Promise.all([fetchAll('replay',500,{vehicle:1}),fetchAll('replay-signals',1000)]);
    if(generation!==state.windowGeneration||tripGeneration!==state.generation)return;
    state.samples=samples;state.evidence=evidence;state.window=[from,to];tickView();
  }
  async function loadRoute(generation){
    let cursor=null;const rows=[];
    do{const q=new URLSearchParams({from_ms:0,to_ms:state.player.duration,limit:1000});if(cursor)q.set('cursor',cursor);
      const page=await request(`${tripBase()}/replay?${q}`,undefined,controller.signal);if(generation!==state.generation)return;
      if(page.version!==state.detail.version)throw Error('Il viaggio è cambiato: riaprilo per aggiornare il percorso');
      rows.push(...page.items);cursor=page.next_cursor;
    }while(cursor&&rows.length<10000);
    state.route=rows;
    // The path of the whole trip for the 3D model (GUI-055): its place is a function of the replay time, not guessed from each fix.
    state.track=root.WaveDrivePath?.build(rows)??null;car3d?.setTrack?.(state.track);
    // The OpenStreetMap roads along the trip (kept in the browser): the 3D world draws them and puts the car on the route it drove.
    if(state.track&&root.WaveOsmRoads)root.WaveOsmRoads.load(rows.filter(r=>r.gps).map(r=>[r.gps.longitude,r.gps.latitude]),{signal:controller.signal})
      .then(r=>{if(generation!==state.generation||!r.ways.length)return;state.roads=r;car3d?.setRoads?.(r);}).catch(()=>{});
    afterRouteData(generation);$('replay-map-status').textContent=cursor?'Percorso parziale: limite10000 osservazioni visualizzate':'Percorso GPS osservato; gap non ricostruiti';
    const first=rows.find(s=>s.gps);if(!first){$('replay-map-status').textContent='GPS non disponibile in questa cattura';$('replay-map').classList.remove('is-loading');return;}
    try{
      const lib=await root.loadWaveMapLibrary();if(generation!==state.generation)return;
      map=new lib.Map({container:$('replay-map'),center:[first.gps.longitude,first.gps.latitude],zoom:14,style:root.waveMapStyle(),attributionControl:{compact:true}});
      // The card can be resized from the page grid: the map follows it.
      mapResize?.disconnect();if(typeof ResizeObserver==='function'){mapResize=new ResizeObserver(()=>map?.resize());mapResize.observe($('replay-map'));}
      map.addControl(new lib.NavigationControl(),'top-right');
      map.on('load',()=>{
        if(generation!==state.generation)return;$('replay-map').classList.remove('is-loading');
        const lines=M.trackSegments(rows),features=lines.filter(p=>p.length>1).map(coordinates=>({type:'Feature',properties:{},geometry:{type:'LineString',coordinates}}));
        map.addSource('trip-observed-route',{type:'geojson',data:{type:'FeatureCollection',features}});
        map.addLayer({id:'trip-observed-line',type:'line',source:'trip-observed-route',paint:{'line-color':'#4272d7','line-width':4}});
        const endpoints=[[rows.find(s=>s.gps),'Primo fix osservato'],[rows.slice().reverse().find(s=>s.gps),'Ultimo fix osservato']];
        for(const [point,label] of endpoints){
          if(point)state.markers.push(new lib.Marker({color:'#32756c'}).setLngLat([point.gps.longitude,point.gps.latitude]).setPopup(new lib.Popup().setText(label)).addTo(map));
        }
        const points=rows.filter(s=>s.gps);if(points.length>1)map.fitBounds(points.reduce((bounds,s)=>bounds.extend([s.gps.longitude,s.gps.latitude]),new lib.LngLatBounds()),{padding:35,maxZoom:16,duration:0});
        map.on('zoomend',renderEventMarkers);map.on('idle',feedSurroundings);renderEventMarkers();navInit();tickView();
      });
      map.on('error',()=>{$('replay-map-status').textContent='Cartografia parzialmente non disponibile; replay e grafici restano utilizzabili';});
    }catch(e){$('replay-map').classList.remove('is-loading');$('replay-map-status').textContent=`Mappa non disponibile: ${e.message}`;}
  }
  // Navigator view of the replay: the map follows the cursor, the pointer is an arrow turned in the direction of travel. 2D = from above, north up;
  // 3D = tilted, facing the direction of travel, with the buildings of the map style. Dragging the map stops the following until «Segui» is pressed.
  const NAV_KEY='wave.trip.map',NAV_PITCH=62,NAV_ZOOM=16.6,NAV_HEADING_EASE=.12;
  const nav={follow:true,mode:'2d',heading:null,shown:null,pointer:null,settleUntil:0};
  try{const saved=JSON.parse(root.localStorage?.getItem(NAV_KEY)||'null');if(saved&&['2d','3d'].includes(saved.mode)){nav.mode=saved.mode;nav.follow=saved.follow!==false;}}catch(e){}
  const navSave=()=>{try{root.localStorage?.setItem(NAV_KEY,JSON.stringify({mode:nav.mode,follow:nav.follow}));}catch(e){}};
  const navButtons=()=>{
    const follow=document.querySelector('[data-map-follow]');if(follow){follow.classList.toggle('active',nav.follow);follow.setAttribute('aria-pressed',String(nav.follow));}
    for(const b of document.querySelectorAll('[data-map-mode]')){const on=b.dataset.mapMode===nav.mode;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));}
  };
  const turnToward=(from,to,k)=>{const d=((to-from+540)%360)-180;return (from+d*k+360)%360;};
  function navPointer(){
    if(nav.pointer)return nav.pointer;
    const el=document.createElement('div');el.className='trip-map-pointer';el.setAttribute('aria-label','Posizione del replay');
    el.innerHTML='<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="rgba(66,114,215,.18)"/><path d="M20 4 L32 33 L20 26 L8 33 Z" fill="#4272d7" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg>';
    nav.pointer=new root.maplibregl.Marker({element:el,rotationAlignment:'map',pitchAlignment:'map'});return nav.pointer;
  }
  function navApply(instant){
    if(!map)return;
    const flat=nav.mode==='2d',target={pitch:flat?0:NAV_PITCH,bearing:flat||nav.shown===null?0:nav.shown};
    if(instant){map.jumpTo(target);return;}
    nav.settleUntil=performance.now()+600;map.easeTo({...target,duration:500});
  }
  function navSetMode(mode){nav.mode=mode;navSave();navButtons();navApply(false);if(map&&nav.follow&&nav.lastCentre)map.easeTo({center:nav.lastCentre,zoom:Math.max(map.getZoom(),NAV_ZOOM),duration:500});}
  // One-shot recentre on the vehicle: keeps the follow mode, zoom never below the navigator zoom.
  function navRecentre(){
    if(!map||!nav.lastCentre)return;
    const view={center:nav.lastCentre,zoom:Math.max(map.getZoom(),NAV_ZOOM),duration:500};if(nav.mode==='3d'&&nav.shown!==null)view.bearing=nav.shown;
    nav.settleUntil=performance.now()+600;map.easeTo(view);
  }
  function navSetFollow(on){nav.follow=on;navSave();navButtons();if(on&&map&&nav.lastCentre)map.easeTo({center:nav.lastCentre,zoom:Math.max(map.getZoom(),NAV_ZOOM),duration:500});}
  // Fixes of the whole trip (the route is loaded once); before it arrives, those of the samples in memory.
  let navFixes=null,navFixesFor=null;
  function tripFixes(){
    const source=state.route&&state.route.length?state.route:state.samples;
    if(navFixesFor!==source||!navFixes){navFixes=M.gpsFixes(source);navFixesFor=source;}
    return navFixes;
  }
  function navTick(position){
    if(!map||!root.maplibregl)return;
    const fixes=tripFixes(),at=M.gpsAt(fixes,position);
    if(!at){nav.pointer?.remove();return;}
    const centre=[at.longitude,at.latitude],heading=M.headingFromFixes(fixes,position);
    if(heading!==null)nav.heading=heading;
    if(nav.heading!==null)nav.shown=nav.shown===null?nav.heading:turnToward(nav.shown,nav.heading,NAV_HEADING_EASE);
    nav.lastCentre=centre;
    const pointer=navPointer();pointer.setLngLat(centre);if(!pointer._map)pointer.addTo(map);
    pointer.setRotation(nav.shown??0);
    if(nav.follow&&performance.now()>nav.settleUntil){
      const view={center:centre};if(nav.mode==='3d'&&nav.shown!==null)view.bearing=nav.shown;
      if(!nav.zoomed){view.zoom=NAV_ZOOM;nav.zoomed=true;}
      map.jumpTo(view);
    }
  }
  function navInit(){
    nav.zoomed=false;nav.pointer?.remove();nav.pointer=null;nav.heading=null;nav.shown=null;
    map.on('dragstart',e=>{if(e.originalEvent&&nav.follow){nav.follow=false;navSave();navButtons();}});
    navButtons();navApply(true);
  }
  function clearMarkers(){for(const marker of state.markers)marker.remove();state.markers=[];for(const marker of state.eventMarkers||[])marker.remove();state.eventMarkers=[];currentMarker?.remove();currentMarker=null;}
  // Driving v2 is set aside (ADR-0089): the trip map shows the v3 maneuvers (adapter in maneuvers.js).
  const MANEUVER_COLORS={1:GROUP_COLORS.braking,2:GROUP_COLORS.accelerations,3:GROUP_COLORS.lateral,4:GROUP_COLORS.jerk};
  const MANEUVER_ICONS={1:'fa-arrow-down',2:'fa-arrow-up',3:'fa-arrows-left-right',4:'fa-bolt'};
  // Click on a maneuver marker: the replay cursor goes a little before the maneuver starts, so it can be watched as it happens.
  const MANEUVER_LEAD_MS=3000;
  async function openManeuver(id){
    root.bootstrap?.Tab?.getOrCreateInstance?.($('tab-events-btn'))?.show();
    const e=state.events.find(x=>x.id===id);
    if(e){state.player.playing=false;state.player.selected=e.id;state.selected=e;await seek(Math.max(0,e.timeline.start_ms-MANEUVER_LEAD_MS));}
    return root.WaveManeuvers?.select(id);
  }
  function renderEventMarkers(){
    for(const marker of state.eventMarkers||[])marker.remove();state.eventMarkers=[];if(!map||!root.maplibregl)return;
    const lib=root.maplibregl,lngLat=e=>[e.location.longitude,e.location.latitude];
    const points=(state.maneuvers||[]).map(root.WaveManeuverModel.mapItem).filter(Boolean);
    // Group markers closer than one marker diameter, so a straight road does not hide maneuvers under each other.
    const clusters=[],project=typeof map.project==='function';
    for(const e of points){
      const point=project?map.project(lngLat(e)):null,near=point&&clusters.find(c=>c.point&&Math.hypot(c.point.x-point.x,c.point.y-point.y)<28);
      if(near)near.items.push(e);else clusters.push({point,items:[e]});
    }
    for(const {items} of clusters){
      const first=items[0],button=node('button',undefined,'trip-map-event');button.type='button';
      let popup;
      if(items.length===1){
        button.setAttribute('aria-label',first.title);button.title=first.title;
        button.style.setProperty('--event-color',MANEUVER_COLORS[first.maneuver.type]||'#667287');
        const icon=node('i',undefined,'fa-solid '+(MANEUVER_ICONS[first.maneuver.type]||'fa-circle-question'));icon.setAttribute('aria-hidden','true');button.append(icon);
        button.addEventListener('click',act(()=>openManeuver(first.id)));
        popup=new lib.Popup({offset:16}).setText(first.title);
      }else{
        button.classList.add('is-cluster');button.setAttribute('aria-label',`${items.length} manovre ravvicinate: ingrandisci`);button.title=`${items.length} manovre ravvicinate`;
        button.append(node('span',String(items.length)));
        button.addEventListener('click',act(()=>{
          if(map.getZoom()>=17){return openManeuver(first.id);}
          const box=items.reduce((bounds,e)=>bounds.extend(lngLat(e)),new lib.LngLatBounds());
          map.fitBounds(box,{padding:80,maxZoom:18,duration:400});
        }));
      }
      const marker=new lib.Marker({element:button}).setLngLat(lngLat(first));if(popup)marker.setPopup(popup);
      state.eventMarkers.push(marker.addTo(map));
    }
  }
  let shownSelected=null;
  function renderHero(detail,device,id){
    const s=detail.statistics,clock=s.clock;
    const status={active:['Attivo','status--approved'],archived:['Archiviato','status--process'],removed:['Rimosso','status--denied']}[detail.management.status]||['Stato non disponibile','status--process'];
    $('trip-hero-meta').textContent=`Viaggio ${id} · dispositivo ${device} · versione ${detail.version}`;
    $('trip-hero-period').textContent=`${tripTime(clock.utc_start_us)} → ${tripTime(clock.utc_end_us)}`;
    $('trip-hero-clock').textContent=clock.basis==='utc'?'Base tempi: UTC osservato (scarto tra boot ≤ 5 s)':'Base tempi: orologio monotono di un solo boot · data assoluta non disponibile';
    const score=scoreText(s);
    const badges=[status,[s.has_can?'CAN osservati':'Evento incompleto',s.has_can?'status--approved':'status--denied'],[`Drive Score: ${score}`,'status--process']];
    if(detail.management.notes)badges.push(['Con note','status--process']);
    renderStyle(detail,device,id);
    $('trip-badges').replaceChildren(...badges.map(([text,cls])=>node('span',text,cls)));
  }
  function renderStyle(detail,device,id){
    const box=$('trip-style');if(!box)return;const current=detail.driving_style?.style||null;
    const buttons=Object.entries(STYLES).map(([key,label])=>{
      const b=node('button',label,`btn btn-sm ${key===current?'btn-primary':'btn-outline-secondary'}`);b.type='button';b.setAttribute('aria-pressed',String(key===current));
      b.addEventListener('click',act(async()=>{const r=await request(`${base(device)}/trips/${id}/style`,{style:key===current?null:key});detail.driving_style=r;renderStyle(detail,device,id);}));
      return b;});
    box.replaceChildren(node('span','Il tuo giudizio sullo stile di guida','subtle'),...buttons);
  }
  function renderKpis(detail){
    const s=detail.statistics;kpi={};
    const score=scoreText(s);
    const defs=[
      ['distance','Distanza','fa-route','c1',s.distance_km===null?'Non disponibile':`${fmt(s.distance_km,2)} km`,s.distance_status==='partial_observed_CAN'?'Misura parziale da CAN':'Misura osservata da CAN'],
      ['duration','Durata','fa-clock','c2',tripDuration(s.duration_ms),`${fmt(s.observations,0)} osservazioni`],
      ['speed','Velocità media','fa-gauge-high','c3','…','Caricamento…'],
      ['rpm','Regime medio','fa-gears','c4','…','Caricamento…'],
      ['fuel','Carburante stimato','fa-gas-pump','c1','…','Caricamento…'],
      ['cost','Costo del viaggio','fa-euro-sign','c2','…','Caricamento…'],
      ['events','Manovre','fa-bolt','c2',String(s.maneuvers?.total??0),`${s.maneuvers?.data_incomplete??0} con dati incompleti`],
      ['coverage','Copertura dati','fa-satellite-dish','c3',`${fmt(s.coverage_percent,0)}%`,'Quota di durata osservata'],
      ['score','Drive Score','fa-trophy','c4',score,s.drive_score?.score==null?(s.drive_score?.reason==='trip_too_short'?'Viaggio troppo breve':s.drive_score?.reason==='no_maneuver_stream'?'Nessun dato manovre v3':'Non disponibile'):`Su 100 · provvisorio · ${fmt(s.drive_score.maneuvers_counted,0)} manovre valutate`]];
    for(const [key,label,glyph,color,value,note] of defs){
      const card=$(`trip-kpi-${key}`).querySelector('.trip-kpi__body');
      const head=node('div',undefined,'stat-card__head'),icon=node('span',undefined,`stat-card__icon stat-card__icon--${color}`);
      icon.append(node('i',undefined,`fa-solid ${glyph}`));icon.firstChild.setAttribute('aria-hidden','true');head.append(node('p',label,'stat-card__label'),icon);
      const loading=value==='…',valueNode=node('p',loading?undefined:value,'stat-card__value'),noteNode=node('span',loading?undefined:note,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      if(loading){valueNode.append(skeletonLine('lg'));noteNode.append(skeletonLine('md'));}
      delta.append(noteNode);
      card.replaceChildren(head,valueNode,delta);
      if(key==='coverage'){const bar=node('div',undefined,'progress trip-kpi__bar'),fill=node('div',undefined,'progress-bar');fill.style.width=`${Math.max(0,Math.min(100,s.coverage_percent||0))}%`;bar.setAttribute('role','progressbar');bar.setAttribute('aria-label','Copertura dati');bar.setAttribute('aria-valuenow',String(Math.round(s.coverage_percent||0)));bar.append(fill);card.append(bar);}
      kpi[key]={value:valueNode,note:noteNode};
    }
  }
  function setSpeedNote(){
    if(!kpi.speed||!state.overview)return;const o=state.overview;
    kpi.speed.note.textContent=`${fmt(o.speed_observed_seconds,0)} s osservati${state.speedMax!=null?` · max ${fmt(state.speedMax,0)} km/h`:''}`;
  }
  async function loadKpiOverview(detail,generation){
    state.overview=null;
    try{
      const data=await request(`${base(detail.device_id)}/trips/${detail.id}/overview`,undefined,controller.signal);
      if(generation!==state.generation)return;state.overview=data;
      const seconds=v=>`${fmt(v,0)} s osservati su ${fmt(data.duration_seconds,0)} s`,fuel=data.fuel;
      kpi.speed.value.textContent=data.speed_mean_kmh===null?'Non disponibile':`${fmt(data.speed_mean_kmh,1)} km/h`;setSpeedNote();
      kpi.rpm.value.textContent=data.rpm_mean===null?'Non disponibile':`${fmt(data.rpm_mean,0)} rpm`;kpi.rpm.note.textContent=seconds(data.rpm_observed_seconds);
      kpi.fuel.value.textContent=fuel.liters===null?'Non disponibile':`${fmt(fuel.liters,2)} L`;
      kpi.fuel.note.textContent=fuel.liters===null?'Dati insufficienti per la stima':`${fuel.l_per_100km===null?'L/100 km non disponibile':fmt(fuel.l_per_100km,1)+' L/100 km'} · modello non validato`;
    }catch(e){
      if(e.name==='AbortError'||generation!==state.generation)return;
      for(const key of ['speed','rpm','fuel']){kpi[key].value.textContent='Non disponibile';kpi[key].note.textContent=e.message;}
    }
  }
  // Costo reale del viaggio (WI-135): litri stimati dal modello × prezzo dei rifornimenti, il più vecchio per primo (FIFO).
  const COST_REASON={no_refuel:'Nessun rifornimento rilevato prima di questo viaggio',price_missing:'Prezzo del rifornimento mancante',tank_model_empty:'Consumo oltre il carburante noto in serbatoio',no_fuel_estimate:'Consumo non stimabile'};
  async function loadCost(detail,generation){
    const box=kpi.cost;if(!box)return;
    try{
      const data=await request(`/api/costs/devices/${encodeURIComponent(detail.device_id)}/trips/${detail.id}`,undefined,controller.signal);
      if(generation!==state.generation)return;
      if(data.cost===null){box.value.textContent='Non disponibile';box.note.textContent=COST_REASON[data.reason]||'Prezzo non disponibile';return;}
      box.value.textContent=`${fmt(data.cost,2)} €`;
      const lots=data.lots.filter(l=>l.price!==null).map(l=>`${fmt(l.litres,1)} L a ${fmt(l.price,3)} €`).join(' + ');
      box.note.textContent=`${data.complete?'':'Parziale · '}${lots||''}${lots?' · ':''}stima`;
    }catch(e){
      if(e.name==='AbortError'||generation!==state.generation)return;
      box.value.textContent='Non disponibile';box.note.textContent=e.message;
    }
  }
  function afterRouteData(generation){
    const available=new Set();let max=null;
    for(const row of state.route)for(const v of row.signals||[]){
      if(v.value===null)continue;available.add(v.signal);if(v.signal===1&&(max===null||v.value>max))max=v.value;
    }
    state.available=available;state.speedMax=max;setSpeedNote();
    state.chartSignals=state.chartSignals.filter(id=>available.has(id));
    if(!state.chartSignals.length)state.chartSignals=[...available].sort((a,b)=>a-b).slice(0,2);
    renderChips();rebuildCharts();
    loadAllEvidence(generation).catch(error);
  }
  async function loadAllEvidence(generation){
    let cursor=null;const rows=[];
    do{
      const q=new URLSearchParams({from_ms:0,to_ms:state.player.duration,limit:2000});if(cursor)q.set('cursor',cursor);
      const page=await request(`${tripBase()}/replay-signals?${q}`,undefined,controller.signal);if(generation!==state.generation)return;
      if(page.version!==state.detail.version)throw Error('Il viaggio è cambiato: riaprilo per aggiornare i grafici');
      rows.push(...page.items);cursor=page.next_cursor;
    }while(cursor&&rows.length<20000);
    state.allEvidence=rows;for(const v of rows)if(v.valid_for_plot)state.available.add(v.signal);
    if(!rows.length)return;
    if(!state.chartSignals.length)state.chartSignals=[...state.available].sort((a,b)=>a-b).slice(0,2);
    renderChips();rebuildCharts();
  }
  function renderChips(){
    const box=$('chart-signal-chips'),list=(state.signals||[]).filter(s=>state.available?.has(s.signal));
    if(!list.length){box.replaceChildren(...(state.route.length?[node('span','Nessun segnale con campioni validi in questo viaggio.','subtle')]:Array.from({length:4},()=>node('span',undefined,'skeleton-block trip-chip-skeleton'))));return;}
    box.replaceChildren(...list.map(sig=>{
      const index=state.chartSignals.indexOf(sig.signal),on=index>=0,chip=node('button',undefined,'trip-chip');
      chip.type='button';chip.setAttribute('aria-pressed',String(on));chip.disabled=!on&&state.chartSignals.length>=MAX_SIGNALS;
      if(on)chip.style.setProperty('--chip-color',COLORS[index]);
      chip.append(node('span',undefined,'trip-chip__dot'),document.createTextNode(`${sigName(sig)} (${unitLabel(sig.unit)})`));
      chip.addEventListener('click',()=>{
        state.chartSignals=on?state.chartSignals.filter(id=>id!==sig.signal):[...state.chartSignals,sig.signal];
        renderChips();rebuildCharts();
      });
      return chip;
    }));
  }
  function rebuildCharts(){
    destroyCharts();const box=$('replay-charts'),status=$('replay-signal-status');
    const sigs=state.chartSignals.map(id=>state.signals.find(s=>s.signal===id)).filter(Boolean);
    if(!state.detail)return;
    if(!root.Chart){status.textContent='Libreria grafici non disponibile.';return;}
    if(!sigs.length){status.textContent=state.route.length?'Seleziona uno o più segnali per tracciarne l’andamento.':'';return;}
    for(const group of chartMode==='overlay'?[sigs]:sigs.map(s=>[s]))charts.push(makeChart(box,group));
    status.textContent=`${sigs.length} segnali · ${state.route.length} osservazioni${state.allEvidence.length?` + ${state.allEvidence.length} campioni di evidenza`:''}; fonti rappresentate con curve distinte`;
    shownSelected=null;updateCharts();
  }
  function makeChart(box,group){
    const wrap=node('div',undefined,'trip-chart-wrap'+(chartMode==='split'?' is-compact':'')),canvas=node('canvas'),cursor=node('div',undefined,'trip-chart-cursor');
    canvas.setAttribute('role','img');canvas.setAttribute('aria-label',`Andamento nel tempo: ${group.map(sigName).join(', ')}`);
    wrap.append(canvas,cursor);box.append(wrap);
    const scales={x:{type:'linear',min:0,max:state.player.duration/1000,title:{display:true,text:'Secondi dall’inizio del viaggio'}}},units=[],datasets=[];
    for(const sig of group){
      const color=COLORS[state.chartSignals.indexOf(sig.signal)%COLORS.length],axis='y_'+sig.unit;
      if(!units.includes(sig.unit)){units.push(sig.unit);scales[axis]={type:'linear',position:units.length%2?'left':'right',grid:{drawOnChartArea:units.length===1},title:{display:true,text:group.length===1?`${sigName(sig)} (${unitLabel(sig.unit)})`:unitLabel(sig.unit),color},ticks:{color}};}
      const origins=[...new Set([...state.route.flatMap(s=>s.signals||[]),...state.allEvidence].filter(v=>v.signal===sig.signal).map(v=>`${v.source}:${v.source_can_id??'unknown'}`))];
      const stepped=['bool','enum','index'].includes(sig.unit);
      origins.forEach((origin,i)=>datasets.push({label:`${sigName(sig)} (${unitLabel(sig.unit)})${origins.length>1?' · '+origin:''}`,data:M.series(state.route,state.allEvidence,sig.signal,origin),
        yAxisID:axis,borderColor:color,backgroundColor:color,borderWidth:1.75,borderDash:i?[6,4]:[],pointRadius:0,pointHoverRadius:4,tension:0,spanGaps:false,stepped:stepped?'before':false,parsing:false,normalized:true}));
    }
    const eventsPlugin={id:'tripEvents',afterDatasetsDraw(chart){
      const {ctx,chartArea,scales:s}=chart;if(!chartArea||!s.x)return;ctx.save();
      const selected=state.events.find(e=>e.id===state.player.selected);
      if(selected){
        const a=Math.max(chartArea.left,s.x.getPixelForValue(selected.timeline.start_ms/1000)),b=Math.min(chartArea.right,s.x.getPixelForValue(selected.timeline.end_ms/1000));
        if(b>a){ctx.fillStyle='rgba(249,115,22,.14)';ctx.fillRect(a,chartArea.top,b-a,chartArea.bottom-chartArea.top);}
      }
      for(const e of state.events){
        const x=s.x.getPixelForValue(e.timeline.start_ms/1000);if(x<chartArea.left||x>chartArea.right)continue;
        ctx.fillStyle=GROUP_COLORS[e.category.group]||'#667287';ctx.fillRect(x-1,chartArea.top,2,e.id===state.player.selected?chartArea.bottom-chartArea.top:8);
      }
      ctx.restore();}};
    const chart=new Chart(canvas,{type:'line',plugins:[eventsPlugin],data:{datasets},options:{responsive:true,maintainAspectRatio:false,
      interaction:{mode:'nearest',axis:'x',intersect:false},scales,
      plugins:{legend:{position:'bottom',labels:{usePointStyle:true,boxWidth:8}},tooltip:{callbacks:{afterLabel:context=>{const m=context.raw.meta;return m?`${m.boot_id} · ${m.acquired_us} µs · qualità ${m.quality} · ${m.source}`:'';}}}},
      onClick:(event,_elements,instance)=>{const seconds=instance.scales.x.getValueForPixel(event.x);if(Number.isFinite(seconds))act(()=>{state.player.playing=false;state.player.selected=null;return seek(seconds*1000);})();}}});
    return {chart,cursor};
  }
  function applyRange(){
    const duration=state.player.duration/1000,length=chartRange/1000;let min=0,max=duration;
    if(chartRange){min=Math.max(0,Math.min(state.player.position/1000-length/2,duration-length));max=Math.min(duration,min+length);}
    for(const {chart} of charts){
      const x=chart.options.scales.x;
      if(Math.abs((x.min??0)-min)>(chartRange?length*.05:0)||(!chartRange&&x.max!==max)){x.min=min;x.max=max;chart.update('none');}
    }
  }
  function updateCharts(){
    if(!charts.length)return;applyRange();
    if(state.player.selected!==shownSelected){shownSelected=state.player.selected;for(const {chart} of charts)chart.draw();}
    for(const {chart,cursor} of charts){
      const area=chart.chartArea;if(!area)continue;
      const x=chart.scales.x.getPixelForValue(state.player.position/1000);
      if(!(x>=area.left&&x<=area.right)){cursor.style.display='none';continue;}
      cursor.style.display='block';cursor.style.top=area.top+'px';cursor.style.height=(area.bottom-area.top)+'px';cursor.style.transform=`translateX(${x}px)`;
    }
  }
  function renderEventSummary(){
    const counts=new Map();for(const e of state.events)counts.set(e.category.group,(counts.get(e.category.group)||0)+1);
    const entries=[...counts].sort((a,b)=>b[1]-a[1]),label=g=>GROUPS[g]?.[0]||String(g),color=g=>GROUP_COLORS[g]||'#667287';
    $('events-donut-note').textContent=state.events.length?`${state.events.length} ${state.events.length===1?'manovra':'manovre'} sul percorso`:'Nessuna manovra con tempi associabili';
    $('events-donut-legend').replaceChildren(...entries.map(([g,n])=>{const li=node('li'),dot=node('span',undefined,'legend-dot');dot.style.background=color(g);li.append(dot,node('span',label(g)),node('strong',String(n)));return li;}));
    const duration=state.player.duration||1;
    $('replay-ticks').replaceChildren(...state.events.map(e=>{const tick=node('span',undefined,'trip-player__tick');tick.style.left=Math.min(100,e.timeline.start_ms/duration*100)+'%';tick.style.background=color(e.category.group);return tick;}));
    if(!root.Chart)return;
    if(!entries.length){donut?.destroy();donut=null;return;}
    const data={labels:entries.map(([g])=>label(g)),datasets:[{data:entries.map(([,n])=>n),backgroundColor:entries.map(([g])=>color(g)),borderWidth:2}]};
    if(donut){donut.data=data;donut.update();}
    else donut=new Chart($('events-donut'),{type:'doughnut',data,options:{responsive:true,maintainAspectRatio:false,cutout:'62%',plugins:{legend:{display:false}}}});
  }
  async function loadCan(more=false){
    if(!state.detail)return;
    const source=$('can-source').value,id=$('can-id').value.trim();
    if(!more){state.can={cursor:null,count:0};$('can-rows').replaceChildren(...Array.from({length:5},()=>{const row=node('tr',undefined,'is-skeleton');for(let i=0;i<6;i++){const cell=node('td');cell.append(skeletonLine('md'));row.append(cell);}return row;}));}
    const q=new URLSearchParams({source,limit:200});if(id)q.set('can_id',id);if(more&&state.can.cursor)q.set('cursor',state.can.cursor);
    $('can-status').textContent='Caricamento frame…';$('can-more').disabled=true;
    const page=await request(`${tripBase()}/can-frames?${q}`,undefined,controller.signal);
    if(page.version!==state.detail.version)throw Error('Il viaggio è cambiato: riaprilo per aggiornare i frame');
    $('can-rows').querySelectorAll('.is-skeleton').forEach(row=>row.remove());
    $('can-rows').append(...page.items.map(frame=>{
      const row=node('tr',undefined,'is-clickable');row.tabIndex=0;row.title='Sposta il replay a questo istante';
      const hex=frame.data_hex.toUpperCase().match(/../g)?.join(' ')||'';
      row.append(node('td',fmt(frame.t_ms/1000,3)),node('td',frame.boot_id,'trip-can-boot'),node('td',frame.can_id_hex+(frame.extended?' (ext)':''),'trip-can-mono'),node('td',frame.message||'—'),node('td',String(frame.dlc)),node('td',hex,'trip-can-mono'));
      const go=act(()=>{state.player.playing=false;state.player.selected=null;return seek(Math.max(0,Math.min(state.player.duration,frame.t_ms)));});
      row.addEventListener('click',go);row.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go();}});
      return row;
    }));
    state.can.cursor=page.next_cursor;state.can.count+=page.items.length;$('can-more').disabled=!page.next_cursor;
    if(!state.can.count)$('can-rows').append((()=>{const row=node('tr'),cell=node('td');cell.colSpan=6;cell.append(emptyState('fa-table','Nessun frame CAN','Nessun frame registrato per questi filtri: prova l’altra sorgente o rimuovi il filtro ID.'));row.append(cell);return row;})());
    $('can-status').textContent=`${state.can.count} di ${page.total_matching} frame · ${page.scope}${page.skipped_unrepresentable?` · ${page.skipped_unrepresentable} non rappresentabili`:''} · non è un log completo del bus`;
  }
  // 3D model: same card and same reading of the signals as the Live, fed by the recorded values at the replay cursor.
  function car3dMount(){
    const host=$('car-3d');if(car3d||!host||!root.WaveCar208?.control||!root.LiveModel)return;
    car3d=root.WaveCar208.control(host);car3dSeen=null;if(state.track)car3d.setTrack?.(state.track);if(state.roads)car3d.setRoads?.(state.roads);car3dTick();
  }
  function car3dTick(){
    if(!car3d||!state.detail)return;
    const p=state.player,seen=`${Math.floor(p.position/100)}:${p.playing}`;
    if(seen===car3dSeen&&state.samples===car3dSamples)return;
    car3dSeen=seen;car3dSamples=state.samples;
    const next=root.LiveModel.carState(root.LiveModel.vehicleSignals(M.vehicleRecord(state.samples,p.position),0,true));
    // Paused replay: the recorded state stays, the road stops. The sun follows the trip's own clock when it is known.
    // The recorded track gives the heading at any speed, so after a seek the ground map turns at once.
    if(next.geo){const h=M.headingAt(state.samples,p.position);next.geo.heading=h;next.geo.trusted=h!==null;}
    car3dGeo=next.geo;
    if(!p.playing){next.speedKmh=0;next.wheels=null;next.assist={esp:null,tcs:null,abs:null};}
    const clock=state.detail.statistics.clock;
    next.atMs=clock.basis==='utc'?Math.round((Number(BigInt(clock.origin_us)/1000n)+p.position)/60000)*60000:null;
    // The replay knows what comes next: the lines the camera did not give follow the path really driven, not the steering of this instant.
    const plan=root.WaveCar208.planPath(M.futureTrack(state.samples,p.position));
    const dynamics=M.dynamics(state.samples,p.position,record=>{const v=root.LiveModel.vehicleSignals(record,0,true);return {speedKmh:v.speedKmh,accel:v.accelMs2};});
    next.accel=p.playing?dynamics.accel:null;next.jerk=p.playing?dynamics.jerk:null;
    next.replay={ms:p.position,playing:p.playing,rate:p.rate};
    next.pathAhead=plan?{curvature:Math.round(plan.curvature*1e4)/1e4,rate:Math.round(plan.rate*1e6)/1e6,length:Math.round(plan.length)}:null;
    car3d.update(next);
    feedSurroundings();
  }
  // Also when the map finishes loading tiles: a paused replay would otherwise never ask again.
  function feedSurroundings(){groundFeeder??=root.WaveGroundMap?.createFeeder();groundFeeder?.(car3d,car3dGeo);cityFeeder??=root.WaveCity?.createFeeder();cityFeeder?.(car3d,map,car3dGeo);worldFeeder??=root.WaveWorld?.createFeeder();worldFeeder?.(car3d,map,car3dGeo);}
  // Replay controls stay reachable: when their card leaves the screen they float at the bottom, as long as the page is not being edited.
  function playerFloat(){
    const card=$('trip-player-card'),bar=$('trip-player');let visible=true;
    const place=()=>{
      const float=!visible&&!$('trip-layout').classList.contains('layout-grid--editing')&&!card.classList.contains('is-layout-hidden')&&!$('trip-detail-panel').hidden;
      bar.classList.toggle('is-floating',float);
      if(float){const box=$('trip-layout').getBoundingClientRect();bar.style.left=`${box.left}px`;bar.style.width=`${box.width}px`;}
      else{bar.style.left='';bar.style.width='';}
    };
    new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;place();}).observe(card);
    root.addEventListener('resize',place);
    new MutationObserver(place).observe($('trip-layout'),{attributes:true,attributeFilter:['class']});
  }
  function renderReadout(point){
    const box=$('replay-readout'),seen=new Set();
    for(const v of point?.signals||[]){
      seen.add(v.signal);let item=readoutNodes.get(v.signal);
      if(!item){
        const meta=state.signals.find(s=>s.signal===v.signal),cell=node('div',undefined,'trip-readout__cell'),value=node('strong');
        cell.append(node('span',meta?sigName(meta):`segnale ${v.signal}`,'trip-readout__label'),value,node('small',unitLabel(v.unit)));box.append(cell);
        item={cell,value};readoutNodes.set(v.signal,item);
      }
      item.value.textContent=v.value===null?'—':fmt(v.value,1);item.cell.classList.toggle('is-missing',v.value===null);
    }
    for(const [id,item] of readoutNodes)if(!seen.has(id)){item.value.textContent='—';item.cell.classList.add('is-missing');}
  }
  function tickView(){
    if(!state.detail)return;
    const p=state.player;const point=M.smoothPoint(state.samples,p.position);
    const play=$('replay-play');play.querySelector('span').textContent=p.playing?'Pausa':'Play';
    play.querySelector('i').className=`fa-solid ${p.playing?'fa-pause':'fa-play'}`;play.setAttribute('aria-label',p.playing?'Metti in pausa il replay':'Avvia replay');
    $('replay-slider').value=p.position;$('replay-clock').textContent=`${mmss(p.position)} / ${mmss(p.duration)}`;
    const clock=state.detail.statistics.clock;
    const absolute=clock.basis==='utc'?` · ${new Date(Number((BigInt(clock.origin_us)+BigInt(Math.round(p.position*1000)))/1000n)).toLocaleString('it-IT')}`:'';
    $('replay-time').textContent=`${fmt(p.position/1000,3)} / ${fmt(p.duration/1000,3)} s · ${clockLabel(clock)}${absolute}`;
    $('replay-observation').textContent=point?`Campione ${point.acquired_us} µs · boot ${point.boot_id}`:'Gap: nessuna osservazione recente; posizione e valori non ricostruiti';
    renderReadout(point);
    for(const tile of $('replay-tiles').children){
      const selected=(tile._drivingMembers||[]).some(e=>e.id===p.selected);
      tile.setAttribute('aria-current',String(selected));
      for(const member of tile.querySelectorAll('.driving-tile-member'))member.setAttribute('aria-current',String(Number(member.dataset.event)===p.selected));
    }
    navTick(p.position);
    updateCharts();car3dTick();
  }
  function animate(now){
    const elapsed=Math.min(1000,now-lastFrame);lastFrame=now;state.player.tick(elapsed);
    if(state.detail&&state.player.playing&&(!state.window||state.player.position>state.window[1]-3000)&&!state.windowPending){state.windowPending=true;loadWindow(state.player.position).catch(error).finally(()=>state.windowPending=false);}
    tickView();frame=requestAnimationFrame(animate);
  }
  async function seek(ms){clearTimeout(scrubTimer);state.player.seek(ms);await loadWindow(state.player.position);tickView();}
  // Dragging the bar: the cursor, the readout and the model follow at once from what is already loaded; the data around the new
  // position is requested only when the hand stops (a drag used to send one set of requests per pixel).
  const SCRUB_IDLE_MS=250;let scrubTimer=null;
  function scrub(ms){
    state.player.playing=false;state.player.selected=null;state.player.seek(ms);tickView();
    clearTimeout(scrubTimer);scrubTimer=setTimeout(()=>{loadWindow(state.player.position).then(tickView).catch(error);},SCRUB_IDLE_MS);
  }
  async function selectEvent(e){state.player.select(e);state.selected=e;await seek(state.player.position);await root.WaveManeuvers?.select(e.id);}
  async function loadEvidence(id,more=false){
    const generation=state.generation;if(!more){state.evidenceOffset=0;state.evidenceId=id;$('replay-evidence').textContent='';}
    const result=await request(`${base()}/events/${id}/context?limit=20&offset=${state.evidenceOffset}`,undefined,controller.signal);
    if(generation!==state.generation||state.evidenceId!==id)return;
    $('replay-evidence').textContent+=(more?'\n':'')+JSON.stringify(result,null,2);state.evidenceOffset+=result.packets.length;$('replay-evidence-more').disabled=result.packets.length<20;
  }
  function currentPoint(){const point=M.nearest(state.samples,state.player.position);if(!point)throw Error('Seleziona un campione registrato, non un gap');return point;}
  async function preview(operation,data={},target=null){
    state.player.playing=false;state.preview=null;$('trip-preview-apply').disabled=true;
    const selected=target||state.detail;
    const device=operation==='create'?$('trip-create-device').value:selected?.device_id;if(!device)throw Error('Seleziona un dispositivo');
    const payload={operation,...(selected&&operation!=='create'?{trip_id:selected.id,expected_version:selected.version}:{}),...data};
    const result=await request(`${base(device)}/trip-operations/preview`,payload);state.preview={...result,device,operation,targetId:selected?.id,fromTile:!!target};
    $('trip-preview-title').textContent=operation==='remove'?`Eliminare ${selected.display_name}?`:'Anteprima modifica viaggio';
    $('trip-preview-apply').textContent=operation==='remove'?'Elimina viaggio':'Conferma questa modifica';
    $('trip-preview-apply').classList.toggle('btn-danger',operation==='remove');
    $('trip-preview-apply').classList.toggle('btn-primary',operation!=='remove');
    $('trip-preview-impact').replaceChildren(node('p',operation==='remove'?'Il viaggio verrà rimosso dallo storico attivo. Potrai ripristinarlo dalla ricerca avanzata, scegliendo lo stato “Rimossi”. I dati acquisiti saranno conservati.':`Operazione: ${operation}. Payload, GPS, CAN, eventi e risultati storici restano conservati.`),
      ...result.impact.map(v=>node('p',`Viaggio ${v.trip_id} · nome ${v.name_after||'automatico'} · stato ${v.status_after}\nPrima: ${v.before?impactText(v.before):'nuovo viaggio'}\nDopo: ${impactText(v.after)}`)));
    $('trip-preview-apply').disabled=false;root.bootstrap.Modal.getOrCreateInstance($('trip-preview-modal')).show();
  }
  const impactText=s=>`durata ${fmt(s.duration_ms/1000)} s; distanza ${fmt(s.distance_km,3)} km; manovre ${s.maneuvers?.total??0}; copertura ${fmt(s.coverage_percent)}%`;
  async function applyPreview(){
    const p=state.preview;if(!p)return;$('trip-preview-apply').disabled=true;
    try{const result=await request(`${base(p.device)}/trip-operations/apply`,{preview_token:p.preview_token});state.preview=null;await previewShown;root.bootstrap.Modal.getInstance($('trip-preview-modal')).hide();
      await loadList();
      if(p.fromTile){
        if(state.detail?.id===p.targetId){
          controller?.abort();windowController?.abort();++state.generation;++state.windowGeneration;
          state.player.playing=false;cancelAnimationFrame(frame);clearMarkers();map?.remove();map=null;destroyCharts();donut?.destroy();donut=null;state.detail=null;
          $('trip-detail-panel').hidden=true;const url=new URL(location.href);url.searchParams.delete('device');url.searchParams.delete('trip');history.replaceState(null,'',url);
        }
        return;
      }
      const id=result.new_trip_ids?.[0]||result.trip_ids?.[0]||state.detail?.id;if(id)await openTrip(p.device,id);
    }catch(e){state.preview=null;$('trip-preview-impact').append(node('p',e.message,'text-danger'));throw e;}
  }
  function renderOperations(){
    $('trip-operations').replaceChildren(...state.detail.operations.map(op=>{const row=node('p',`${op.id} · ${op.kind} · ${new Date(op.created_at_ms).toLocaleString('it-IT')} `),button=node('button','Anteprima annullamento','btn btn-sm btn-outline-secondary');button.addEventListener('click',act(()=>preview('undo',{operation_id:op.id})));row.append(button);return row;}));
    if(!state.detail.operations.length)$('trip-operations').append(node('p','Nessuna modifica manuale registrata.'));
    $('trip-operations-more').disabled=state.detail.operations.length>=state.detail.operations_total;
  }
  async function exportPage(){
    const format=$('trip-export-format').value,q=new URLSearchParams({format,limit:1000});if(state.exportCursor)q.set('cursor',state.exportCursor);
    const result=await request(`${tripBase()}/export?${q}`);const blob=new Blob([result.content],{type:result.content_type}),url=URL.createObjectURL(blob),a=node('a');
    a.href=url;a.download=result.filename.replace(/(\.[^.]+)$/,(s)=>`-page${++state.exportPage}${s}`);a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    state.exportCursor=result.next_cursor;$('trip-export').textContent=result.next_cursor?'Scarica pagina successiva':'Scarica prima pagina';
    $('trip-export-status').textContent=`${result.scope} · ${result.next_cursor?'altre pagine disponibili':'ultima pagina'}${result.complete_bus_capture===false?' · non è un log completo del bus':''}`;
    if(!result.next_cursor)state.exportPage=0;
  }
  $('trip-filters').addEventListener('submit',act(e=>{e.preventDefault();state.pageCursor=null;state.stack=[];return loadList();}));
  // Unione dei viaggi che condividono il boot (WI-136): anteprima dei gruppi, poi conferma; ogni unione è un'operazione annullabile.
  const bootGap=()=>{const v=$('trip-boot-gap').value.trim();if(v==='')return null;const n=Number(v);if(!Number.isFinite(n)||n<0)throw Error('La sosta massima è un numero di minuti');return n;};
  const bootSay=text=>{$('trip-boot-status').textContent=text;};
  const clock=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const gapText=s=>s===null||s===undefined?'—':s<90?`${fmt(s,0)} s`:`${fmt(s/60,0)} min`;
  async function findBootGroups(){
    const device=$('trip-boot-device').value;if(!device)throw Error('Seleziona un dispositivo');
    const gap=bootGap(),plan=await request(`${base(device)}/boot-merge${gap===null?'':`?max_gap_minutes=${gap}`}`);
    const box=$('trip-boot-groups');box.replaceChildren();$('trip-boot-apply').hidden=plan.groups.length===0;
    bootSay(plan.groups.length?`${plan.groups.length} gruppi da unire${plan.truncated?' (elenco troncato: ripeti dopo averli uniti)':''}`:'Nessun viaggio da unire con questi criteri.');
    for(const g of plan.groups){
      const label=node('label',undefined,'trip-boot-group'),check=node('input');check.type='checkbox';check.checked=true;check.value=g.target_id;
      const names=g.trips.map(t=>`${t.name||`Viaggio ${t.trip_id}`} (${clock(t.start_ms)})`).join(' + ');
      label.append(check,' ',node('span',`${names} · sosta più lunga ${gapText(g.longest_gap_s)}`));box.append(label);
    }
    state.bootDevice=device;state.bootGap=gap;
  }
  async function applyBootMerge(){
    const targets=[...$('trip-boot-groups').querySelectorAll('input:checked')].map(i=>Number(i.value));
    if(!targets.length)throw Error('Seleziona almeno un gruppo');
    if(!confirm(`Unire ${targets.length} gruppi di viaggi? Puoi annullare ogni unione dalla cronologia delle modifiche.`))return;
    const body={target_ids:targets};if(state.bootGap!==null&&state.bootGap!==undefined)body.max_gap_minutes=state.bootGap;
    const result=await request(`${base(state.bootDevice)}/boot-merge`,body);
    bootSay(`Uniti ${result.trips_merged} viaggi in ${result.groups_merged} gruppi${result.errors.length?` · ${result.errors.length} gruppi non uniti: ${result.errors.map(e=>e.message).join('; ')}`:''}`);
    $('trip-boot-groups').replaceChildren();$('trip-boot-apply').hidden=true;await loadList();
  }
  $('trip-boot-find').addEventListener('click',act(findBootGroups));$('trip-boot-apply').addEventListener('click',act(applyBootMerge));
  $('trip-create-device').addEventListener('change',act(()=>{state.pendingSegments=[];$('trip-create-segments').replaceChildren();return captures($('trip-create-device').value);}));
  $('trip-prev').addEventListener('click',act(()=>{state.pageCursor=state.stack.pop()||null;return loadList();}));
  $('trip-next').addEventListener('click',act(()=>{if(!state.nextCursor)return;state.stack.push(state.pageCursor);state.pageCursor=state.nextCursor;return loadList();}));
  $('trip-create-boot').addEventListener('change',fillCreateBounds);
  function renderPendingSegments(){
    $('trip-create-segments').replaceChildren(...state.pendingSegments.map((s,index)=>{const row=node('p',`${s.boot_id}: ${s.start_us}–${s.end_us} µs `),remove=node('button','Rimuovi segmento','btn btn-sm btn-outline-secondary');remove.type='button';remove.addEventListener('click',()=>{state.pendingSegments.splice(index,1);renderPendingSegments();});row.append(remove);return row;}));
  }
  $('trip-add-segment').addEventListener('click',()=>{state.pendingSegments.push({boot_id:$('trip-create-boot').value,start_us:$('trip-create-start').value,end_us:$('trip-create-end').value});renderPendingSegments();});
  $('trip-create').addEventListener('submit',act(e=>{e.preventDefault();return preview('create',{name:$('trip-create-name').value,segments:state.pendingSegments.length?state.pendingSegments:[{boot_id:$('trip-create-boot').value,start_us:$('trip-create-start').value,end_us:$('trip-create-end').value}],transfer_from_trip_ids:[...$('trip-transfer').selectedOptions].map(o=>Number(o.value))});}));
  $('trip-rename').addEventListener('submit',act(e=>{e.preventDefault();return preview('metadata',{name:$('trip-name').value,notes:$('trip-notes').value});}));
  for(const operation of ['archive','restore','remove'])$('trip-'+operation).addEventListener('click',act(()=>preview(operation)));
  $('trip-preview-apply').addEventListener('click',act(applyPreview));
  $('trip-preview-modal').addEventListener('hidden.bs.modal',()=>{state.preview=null;$('trip-preview-apply').disabled=true;});
  $('trip-boundaries').addEventListener('submit',act(e=>{e.preventDefault();return preview('boundaries',{segments:[...$('trip-segments').children].map(row=>({boot_id:row.dataset.boot,start_us:row.querySelector('[name=start_us]').value,end_us:row.querySelector('[name=end_us]').value}))});}));
  for(const [id,field] of [['trip-start-cursor','start_us'],['trip-end-cursor','end_us']])$(id).addEventListener('click',act(()=>{const point=currentPoint(),row=[...$('trip-segments').children].find(row=>row.dataset.boot===point.boot_id);if(row)row.querySelector(`[name=${field}]`).value=point.acquired_us;}));
  $('trip-split').addEventListener('click',act(()=>{const point=currentPoint();return preview('split',{boot_id:point.boot_id,at_us:point.acquired_us});}));
  $('trip-merge').addEventListener('click',act(()=>{const id=Number($('trip-merge-target').value),source=state.mergeCandidates?.find(t=>t.id===id);if(!source)throw Error('Seleziona un viaggio compatibile');return preview('merge',{source_trip_id:id,source_expected_version:source.version});}));
  document.querySelector('[data-map-follow]')?.addEventListener('click',()=>navSetFollow(!nav.follow));
  document.querySelector('[data-map-recentre]')?.addEventListener('click',navRecentre);
  for(const b of document.querySelectorAll('[data-map-mode]'))b.addEventListener('click',()=>navSetMode(b.dataset.mapMode));
  navButtons();
  $('replay-play').addEventListener('click',()=>{if(state.player.position>=state.player.duration)state.player.seek(0);state.player.playing=!state.player.playing;tickView();});
  $('replay-restart').addEventListener('click',act(()=>{state.player.playing=false;state.player.selected=null;return seek(0);}));
  $('replay-speed').addEventListener('change',()=>state.player.speed(Number($('replay-speed').value)));
  $('replay-slider').addEventListener('input',()=>scrub(Number($('replay-slider').value)));
  $('replay-slider').addEventListener('change',act(()=>{state.player.playing=false;return seek(Number($('replay-slider').value));}));
  for(const [id,direction] of [['replay-prev',-1],['replay-next',1]])$(id).addEventListener('click',act(()=>{const selected=state.events.findIndex(e=>e.id===state.player.selected);
    const candidates=state.events.filter(e=>direction<0?e.timeline.start_ms<state.player.position-1:e.timeline.start_ms>state.player.position+1);
    const e=selected>=0?state.events[selected+direction]:direction<0?candidates.at(-1):candidates[0];if(e)return selectEvent(e);}));
  $('replay-events-more').addEventListener('click',act(async()=>{if(!state.eventCursor)return;const page=await request(`${tripBase()}/replay-events?limit=100&cursor=${encodeURIComponent(state.eventCursor)}`);state.events.push(...page.items);state.eventCursor=page.next_cursor;renderEvents();}));
  $('replay-group-nearby').addEventListener('change',()=>{renderEvents();tickView();});
  $('replay-evidence-more').addEventListener('click',act(()=>state.evidenceId&&loadEvidence(state.evidenceId,true)));
  $('replay-diagnostics-more').addEventListener('click',act(async()=>{const page=await request(`${tripBase()}/replay-diagnostics?limit=100&offset=${state.diagnosticsOffset}`);state.diagnosticsOffset+=page.items.length;for(const event of page.items)$('replay-diagnostics').append(root.WaveDrivingTiles.render(event,{onDetail:act(()=>loadEvidence(event.id))}));$('replay-diagnostics-more').disabled=state.diagnosticsOffset>=page.total;}));
  $('trip-operations-more').addEventListener('click',act(async()=>{const page=await request(`${base()}/trip-operations?trip_id=${state.detail.id}&limit=50&offset=${state.detail.operations.length}`);state.detail.operations.push(...page.items);renderOperations();}));
  $('trip-export-format').addEventListener('change',()=>{state.exportCursor=null;state.exportPage=0;$('trip-export').textContent='Scarica prima pagina';});
  $('trip-export').addEventListener('click',act(exportPage));
  $('can-filters').addEventListener('submit',act(e=>{e.preventDefault();canLoaded=true;return loadCan();}));
  $('can-more').addEventListener('click',act(()=>loadCan(true)));
  $('tab-can-btn').addEventListener('shown.bs.tab',act(()=>{if(!canLoaded){canLoaded=true;return loadCan();}}));
  for(const [id,mode] of [['chart-mode-overlay','overlay'],['chart-mode-split','split']])$(id).addEventListener('click',()=>{
    chartMode=mode;$('chart-mode-overlay').setAttribute('aria-pressed',String(mode==='overlay'));$('chart-mode-split').setAttribute('aria-pressed',String(mode==='split'));rebuildCharts();
  });
  $('chart-range').addEventListener('click',event=>{
    const button=event.target.closest('button[data-range]');if(!button)return;chartRange=Number(button.dataset.range);
    for(const other of $('chart-range').children)other.setAttribute('aria-pressed',String(other===button));rebuildCharts();
  });
  addEventListener('pagehide',()=>{controller?.abort();windowController?.abort();listController?.abort();state.player.playing=false;cancelAnimationFrame(frame);map?.remove();destroyCharts();donut?.destroy();});
  async function loadFavorites(){
    try{
      favorites=new Set((await request('/driving/trip-favorites')).ids);
      const stored=JSON.parse(root.localStorage.getItem(favoritesKey)||'[]');
      const missing=(Array.isArray(stored)?stored:[]).filter(v=>Number.isSafeInteger(v)&&v>0&&!favorites.has(v));
      for(let i=0;i<missing.length;i+=500)favorites=new Set((await request('/driving/trip-favorites',{add:missing.slice(i,i+500),remove:[]})).ids);
      root.localStorage.removeItem(favoritesKey);   // only once the server has them: a failure above keeps the browser copy for the next visit
    }catch{}
  }
  async function init(){
    if(location.pathname==='/trip')document.getElementById('trip-detail-skeleton').hidden=false;
    const [devices,capabilities]=await Promise.all([request('/driving/devices'),request('/driving/capabilities')]);state.devices=devices.items;state.signals=capabilities.signals;
    $('trip-device').append(...devices.items.map(d=>new Option(d,d)));
    $('trip-create-device').replaceChildren(...devices.items.map(d=>new Option(d,d)));
    $('trip-boot-device').replaceChildren(...devices.items.map(d=>new Option(d,d)));
    for(const id of ['trip-device','trip-status','trip-order','trip-data-category'])searchDropdowns.push(searchDropdown($(id)));
    await loadFavorites();
    await Promise.all([loadList(),captures(devices.items[0])]);const params=new URLSearchParams(location.search);
    if(params.get('device')&&params.get('trip'))await openTrip(params.get('device'),Number(params.get('trip')));
    else if(location.pathname==='/trip')throw Error('Seleziona un viaggio dallo storico per aprirne i dettagli.');
  }
  // Customizable page, as in the Live: positions saved per browser. Below 992 px the cards stay in a column.
  const TRIP_LAYOUT=[
    {id:'hero',el:'trip-hero-card',label:'Titolo del viaggio',glyph:'fa-flag-checkered',group:'Viaggio',x:0,y:0,w:12,h:3,minW:3,minH:2},
    {id:'kpi-distance',el:'trip-kpi-distance',label:'Distanza',glyph:'fa-route',group:'Riepilogo',x:0,y:3,w:3,h:2,minW:2,minH:2},
    {id:'kpi-duration',el:'trip-kpi-duration',label:'Durata',glyph:'fa-clock',group:'Riepilogo',x:3,y:3,w:3,h:2,minW:2,minH:2},
    {id:'kpi-speed',el:'trip-kpi-speed',label:'Velocità media',glyph:'fa-gauge-high',group:'Riepilogo',x:6,y:3,w:3,h:2,minW:2,minH:2},
    {id:'kpi-rpm',el:'trip-kpi-rpm',label:'Regime medio',glyph:'fa-gears',group:'Riepilogo',x:9,y:3,w:3,h:2,minW:2,minH:2},
    {id:'kpi-fuel',el:'trip-kpi-fuel',label:'Carburante stimato',glyph:'fa-gas-pump',group:'Riepilogo',x:0,y:5,w:3,h:2,minW:2,minH:2},
    {id:'kpi-events',el:'trip-kpi-events',label:'Manovre',glyph:'fa-bolt',group:'Riepilogo',x:3,y:5,w:3,h:2,minW:2,minH:2},
    {id:'kpi-coverage',el:'trip-kpi-coverage',label:'Copertura dati',glyph:'fa-satellite-dish',group:'Riepilogo',x:6,y:5,w:3,h:2,minW:2,minH:2},
    {id:'kpi-score',el:'trip-kpi-score',label:'Drive Score',glyph:'fa-trophy',group:'Riepilogo',x:9,y:5,w:3,h:2,minW:2,minH:2},
    {id:'kpi-cost',el:'trip-kpi-cost',label:'Costo del viaggio',glyph:'fa-euro-sign',group:'Riepilogo',x:0,y:7,w:3,h:2,minW:2,minH:2},
    {id:'ai',el:'trip-ai-card',label:"Commento dell'assistente",glyph:'fa-robot',group:'Viaggio',x:3,y:7,w:9,h:4,minW:3,minH:3},
    {id:'player',el:'trip-player-card',label:'Controlli del replay',glyph:'fa-play',group:'Replay',x:0,y:11,w:12,h:3,minW:4,minH:2},
    {id:'map',el:'trip-map-card',label:'Percorso e manovre',glyph:'fa-location-dot',group:'Replay',x:0,y:12,w:7,h:11,minW:3,minH:4},
    {id:'car3d',el:'vehicle-car3d',label:'Modello 3D',glyph:'fa-car-side',group:'Replay',x:7,y:12,w:5,h:11,minW:3,minH:3},
    {id:'readout',el:'trip-readout-card',label:'Valori al cursore',glyph:'fa-gauge-high',group:'Replay',x:0,y:23,w:7,h:6,minW:3,minH:3},
    {id:'donut',el:'trip-donut-card',label:'Manovre per tipo',glyph:'fa-chart-pie',group:'Replay',x:7,y:23,w:5,h:6,minW:3,minH:3},
    {id:'charts',el:'trip-charts-card',label:'Andamenti',glyph:'fa-chart-line',group:'Dati',x:0,y:29,w:12,h:9,minW:4,minH:4},
    {id:'tabs',el:'trip-tabs-card',label:'Manovre, CAN e gestione',glyph:'fa-table-list',group:'Dati',x:0,y:38,w:12,h:14,minW:4,minH:4}];
  if(root.WaveLayoutGrid&&$('trip-layout')){new root.WaveLayoutGrid.LayoutGrid({key:'trip',container:$('trip-layout'),catalog:TRIP_LAYOUT,barHost:$('trip-page-bar')});playerFloat();}
  root.WaveTripHistory={state,car3d:()=>car3d,scrub,openTrip,loadList,seek,selectEvent,openManeuver,preview,applyPreview,tickView,nav:{state:nav,tick:navTick,setMode:navSetMode,setFollow:navSetFollow,attach:m=>{map=m;if(m)navInit();}}};renderTrips();init().catch(e=>{state.listLoading=false;renderTrips();error(e);});
})(globalThis);
