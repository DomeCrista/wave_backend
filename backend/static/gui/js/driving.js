/* DEPRECATED (ADR-0089/0090): Driving v2 events section. Not included in any page; kept for the model tests and a possible re-activation. */
/* Driving Analytics shares the Live shell, selection and MapLibre instance. */
(function(root){
  'use strict';
  const fmt=(v,d=1)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:d}):'Non disponibile';
  function evidenceSeries(packets,signal,revision=packets[0]?.revision){
    const samples=[];
    for(const p of packets){
      if(p.revision!==revision)continue;
      const b=p.decoded;
      for(const s of [...(b.context||[]),b.event?.before,b.event?.after,b.event?.peak_values?{values:b.event.peak_values}:null].filter(Boolean)){
        const v=s.values.find(v=>v.signal===Number(signal));
        if(v)samples.push({t:BigInt(v.acquired_us),value:v.value,quality:v.quality,source:v.source_can_id,validity:v.validity});
      }
    }
    samples.sort((a,b)=>a.t<b.t?-1:a.t>b.t?1:0);
    const seen=new Set();return samples.filter(v=>{const k=`${v.t}:${v.source}:${v.value}`;if(seen.has(k))return false;seen.add(k);return true;});
  }
  function mergeTiles(current, incoming, removals=[]){
    const map=new Map(current.map(p=>[p.id,p]));
    for(const id of removals)map.delete(id);
    for(const p of incoming){const old=map.get(p.id);if(!old||(p.change_seq??0)>=(old.change_seq??0))map.set(p.id,p);}
    return [...map.values()].sort((a,b)=>b.first_received_at_ms-a.first_received_at_ms||b.first_receive_sequence-a.first_receive_sequence||b.id-a.id).slice(0,200);
  }
  root.WaveDrivingModel={fmt,evidenceSeries,mergeTiles};
  if(typeof document==='undefined')return;
  const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
  const state={device:'',trip:'',boot:'',offset:0,generation:0,events:[],packets:[],event:null,evidenceOffset:0,history:[],busy:false};
  Object.assign(state,{after:null,pageCursor:null,nextCursor:null,cursorStack:[],groups:{},features:{}});
  const eventView=root.WaveDrivingTiles.viewToggle($('driving-view-toggle'),'wave.driving-view.v1',()=>state.busy&&!state.events.length?loadingEvents():renderEvents(state.events));
  let chart=null,controller=null,timer=null;
  const api=()=>`/driving/devices/${encodeURIComponent(state.device)}`;
  async function request(url,body,signal=controller?.signal){
    const r=await fetch(url,body===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    const data=await r.json();if(!r.ok)throw Error(data.message||data.error||`HTTP ${r.status}`);return data;
  }
  function lines(id,items){$(id).replaceChildren(...items.map(s=>node('p',s)));}
  function fields(id,items){const dl=node('dl');dl.className='live-facts-grid';for(const [label,value] of items){const field=node('div');field.append(node('dt',label),node('dd',value));dl.append(field);}$(id).replaceChildren(dl);}
  function summary(id,label,value,note){const n=$(id);n.replaceChildren(node('p',label),node('strong',value));if(note)n.append(node('small',note));}
  function pending(){
    summary('driving-score','Drive Score','Non valutabile','Analisi non disponibile');
    for(const [id,label] of [['driving-summary-events','Eventi ricevuti'],['driving-summary-maneuvers','Manovre conteggiate'],['driving-summary-distance','Distanza osservata']])summary(id,label,'—');
    for(const id of ['driving-quality','driving-exposure','driving-components','driving-metrics','driving-fuel','driving-rpm'])$(id).replaceChildren();
  }
  function score(r){
    const s=r.score,q=r.data_quality,m=r.metrics;
    const v2=r.score_v2;
    summary('driving-score','Drive Score','Non valutabile','Modello sperimentale, non calibrato');
    summary('driving-summary-events','Eventi ricevuti',fmt(m.received_count,0));
    summary('driving-summary-maneuvers','Manovre conteggiate',fmt(m.credited_count,0));
    summary('driving-summary-distance','Distanza osservata',`${fmt(m.distance_km,3)} km`,'Dati CAN parziali');
    $('driving-analysis-context').textContent='· viaggio in corso';
    lines('driving-components',Object.entries(v2?.dimensions||{}).map(([name,v])=>`${name}: Non valutabile · ${v.reasons.join(', ')}`));
    fields('driving-quality',[['Qualità dei dati',`${fmt(q.quality_score)}/100`],['Copertura telemetria',q.telemetry_coverage_percent==null?'Non disponibile':`${fmt(q.telemetry_coverage_percent)}%`],['Consegna eventi',fmt(q.event_delivery_coverage_percent)],['Interruzioni pacchetti',String(q.sequence_gaps.length)],['Riferimento temporale',q.time_uncertain?'Incerto':'Orologio dispositivo'],['Acquisizione',q.capture_status==='complete'?'Completa':'Parziale o non determinata']]);
    fields('driving-exposure',[['Guida osservata',`${fmt(m.driving_hours,3)} h`],['Sosta osservata',`${fmt(m.efficiency_indicators.idling_s)} s`],['Disaccordi ruote',`${fmt(m.wheel_stress_proxy.episodes,0)} episodi · indicatore, non misura di usura`]]);
    const table=node('table');table.className='m-table live-category-table';const head=node('thead'),header=node('tr');
    for(const label of ['Categoria','Disponibilità','Eventi','Manovre','Per 100 km','Per ora','Durata osservata']){const th=node('th',label);th.scope='col';header.append(th);}head.append(header);table.append(head);
    const body=node('tbody');
    for(const c of m.categories){const row=node('tr');row.dataset.category=c.type;for(const value of [root.WaveDrivingTiles.title({event:{type:c.type}}),c.available?'Rilevatore osservato':'Non dimostrata',fmt(c.received_count,0),fmt(c.normalized_count,0),fmt(c.rate_per_100km),fmt(c.rate_per_driving_hour),`${fmt(c.observed_duration_s)} s`])row.append(node('td',value));body.append(row);}table.append(body);$('driving-metrics').replaceChildren(table);
    const categoryDetails=node('details');categoryDetails.append(node('summary','Dettagli categorie e intensità'),node('pre',JSON.stringify(m.categories,null,2)));$('driving-metrics').append(categoryDetails);
    fields('driving-fuel',[['Carburante',r.fuel.fuel_l==null?'Non disponibile':`${fmt(r.fuel.fuel_l)} L`],['Provenienza',r.fuel.provenance==='unavailable'?'Non disponibile':r.fuel.provenance],['Riferimenti',r.fuel.references.length?`${r.fuel.references.length} riferimenti esterni`:'Nessun riferimento qualificato']]);
    for(const reference of r.fuel.references)$('driving-fuel').append(node('p',`${reference.source} · ${fmt(reference.consumption_l100km)} L/100 km su ${fmt(reference.distance_km)} km · ${reference.covers_capture?'Relativo all’acquisizione':'Percorso completo, escluso dalla calibrazione'}`));
    fields('driving-rpm',Object.entries(r.rpm_distribution_seconds).map(([range,seconds])=>[`${range} rpm`,`${fmt(seconds)} s osservati`]));
    if(v2)$('driving-components').prepend(node('p',`Modello ${v2.version} · ${v2.reasons.join(', ')}`));
    if(document.activeElement!==$('driving-boundaries'))$('driving-boundaries').value=JSON.stringify({state:r.physical_trip.state,segments:state.trips.find(t=>String(t.id)===state.trip)?.segments.map(v=>({boot_id:v.boot_id,start_us:v.start_us,end_us:v.end_us}))||[]},null,2);
  }
  function renderEvents(items){
    state.events=items;
    const list=$('driving-events');
    const anchor=[...list.children].find(n=>n.getBoundingClientRect().bottom>0),anchorTop=anchor?.getBoundingClientRect().top;
    
    $('driving-list-viewport').classList.toggle('is-list',eventView()==='list');$('driving-list-columns').hidden=eventView()!=='list';
    const groups=root.WaveDrivingTiles.renderList(list,items,{layout:'history',grouped:$('driving-group-nearby').checked,view:eventView(),
      onDetail:p=>{detail(p.id).catch(error);showEvidence();},
      onTrip:id=>root.location.assign(`/trip?${new URLSearchParams({device:state.device,trip:id})}`)});
    $('driving-feed-count').textContent=`${items.length} ${items.length===1?'rilevazione caricata':'rilevazioni caricate'}${groups.length<items.length?` · ${groups.length} gruppi visivi`:''}`;
    filterSummary();
    if(anchor?.isConnected&&anchorTop!==undefined)root.scrollBy?.(0,anchor.getBoundingClientRect().top-anchorTop);
    if(!items.length)list.append(node('p',!state.boot?'In attesa del viaggio in corso: gli eventi compariranno dopo il primo publish.':filtersActive()?'Nessun evento del viaggio in corso corrisponde ai filtri selezionati. Puoi reimpostarli.':'Nessun evento rilevato finora nel viaggio in corso.','driving-empty'));
    $('driving-prev').disabled=state.cursorStack.length===0;$('driving-next').disabled=!state.nextCursor;
    root.LiveDashboard?.route?.setEvents?.(items,{onSelect:selectFromMap});
  }
  // «Dettagli» apre il pannello con campioni e frame CAN originali dell'evento e ci porta lo schermo.
  function showEvidence(){
    const panel=$('driving-evidence-panel'),calm=root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panel.open=true;panel.scrollIntoView?.({behavior:calm?'auto':'smooth',block:'start'});
  }
  // Un marker della mappa porta alla scheda dell'evento: aperta, con tutte le altre chiuse.
  function selectFromMap(members){
    const rank={3:3,1:2,2:1},primary=members.slice().sort((a,b)=>(rank[b.event?.severity]||0)-(rank[a.event?.severity]||0))[0];
    if(!primary)return;
    const row=root.WaveDrivingTiles.focus($('driving-events'),primary.id),calm=root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if(!row){$('driving-status').textContent='L’evento non è tra quelli caricati: modifica i filtri o cambia pagina.';return;}
    $('driving-status').textContent=`Evento selezionato dalla mappa · ${root.WaveDrivingTiles.title(primary)}`;
    row.scrollIntoView?.({behavior:calm?'auto':'smooth',block:'start'});
    row.querySelector('summary')?.focus({preventScroll:true});
  }
  function filtersActive(){return ['driving-type','driving-severity','driving-group','driving-transport','driving-analytics-filter'].some(id=>$(id).value)||!!$('driving-search').value.trim();}
  function currentBoot(){
    const live=root.LiveDashboard,snapshot=live?.state.snapshot;
    return snapshot&&live.state.deviceId===state.device&&snapshot.boot_id!==undefined?String(snapshot.boot_id):'';
  }
  // Il feed segue sempre il boot (= viaggio in corso) dell'ultimo publish Live.
  function syncBoot(){
    const boot=currentBoot();
    if(boot===state.boot)return;
    state.boot=boot;state.trip='';reset();
    if(state.busy)state.pending=true;
  }
  function drawEvidence(){
    chart?.destroy();chart=null;
    const series=evidenceSeries(state.packets,$('driving-evidence-signal').value,state.revision);if(!series.length)return;
    const origin=series[0].t;
    // Curva morbida e monotona (nessun overshoot) tra i campioni reali: i cerchi sono le misure, la linea è
    // solo un collegamento visivo. Un campione non valido interrompe la linea.
    const data=[];for(const [i,v] of series.entries()){
      const valid=v.quality===1&&(!v.validity||v.validity==='valid');
      data.push({x:Number(v.t-origin)/1e6,y:valid?v.value:null});
    }
    const color='#4272d7';
    chart=new Chart($('driving-evidence-chart'),{type:'line',data:{datasets:[{label:`${$('driving-evidence-signal').selectedOptions[0]?.text||'Segnale'} · cerchi = campioni Valid misurati; la linea tra due campioni è solo un collegamento visivo`,
      data,spanGaps:false,cubicInterpolationMode:'monotone',tension:.4,borderColor:color,borderWidth:2.5,backgroundColor:'rgba(66,114,215,.12)',fill:true,
      pointRadius:4,pointHoverRadius:6,pointBackgroundColor:'#fff',pointBorderColor:color,pointBorderWidth:2}]},
      options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'nearest',intersect:false},scales:{x:{type:'linear',title:{display:true,text:`Secondi da ${origin} µs`}}}}});
  }
  async function detail(id,more=false){
    if(!more){state.evidenceOffset=0;state.packets=[];state.event=id;chart?.destroy();chart=null;
      $('driving-evidence-panel').open=true;$('driving-selected-event').textContent='· caricamento';
      $('driving-detail').replaceChildren(...Array.from({length:3},()=>{const line=node('span');line.className='skeleton-line skeleton-line--md';return line;}));$('driving-raw').textContent='';}
    const generation=state.generation;
    let p;
    $('driving-detail').setAttribute('aria-busy','true');
    try{p=await request(`${api()}/events/${id}/context?limit=10&offset=${state.evidenceOffset}`);}
    catch(e){if(generation===state.generation&&state.event===id&&e.name!=='AbortError'){
      $('driving-selected-event').textContent='· caricamento non riuscito';$('driving-detail').textContent='Dettagli non disponibili. Seleziona di nuovo la rilevazione per riprovare.';}throw e;}
    finally{if(generation===state.generation&&state.event===id)$('driving-detail').setAttribute('aria-busy','false');}
    if(generation!==state.generation||state.event!==id)return;
    state.revision=p.revision;
    $('driving-selected-event').textContent=`· ${root.WaveDrivingTiles.title(p)}`;
    state.packets.push(...p.packets);state.evidenceOffset+=p.packets.length;
    fields('driving-detail',[['Rilevazione',root.WaveDrivingTiles.title(p)],['Ricezione',p.transport_complete?'Completa':'Dati in arrivo o incompleti'],['Evidenza',p.capture_complete?'Completa':'Ridotta'],['Analisi descrittiva',p.analytics_usable?'Disponibile':'Non disponibile'],['Picco osservato',`${fmt(p.metric?.value)} ${p.metric?.unit||''}`],['Replay',p.replay_possible?'Disponibile':p.replay_limitation||'Non disponibile']]);
    const technical=node('details'),label=node('summary','Identificativi e diagnostica della rilevazione'),raw=node('pre',JSON.stringify({identity:p.identity,revision:p.revision,reasons:p.reasons,metric:p.metric,configuration:p.configuration_hash,before:p.event?.before,after:p.event?.after},null,2));technical.append(label,raw);$('driving-detail').append(technical);
    $('driving-raw').textContent=JSON.stringify(state.packets,null,2);$('driving-evidence-more').disabled=p.packets.length<10;
    drawEvidence();
  }
  function error(e){if(e.name!=='AbortError')$('driving-status').textContent=`Analisi non disponibile: ${e.message}`;}
  function renderGroups(counts){
    $('driving-groups').replaceChildren(...Object.entries(state.groups).map(([key,group])=>{
      const b=node('button',`${group.label} (${group.types.reduce((sum,t)=>sum+(counts[t]||0),0)})`);b.type='button';b.className='btn btn-outline-secondary';b.setAttribute('aria-pressed',String($('driving-group').value===key));
      b.addEventListener('click',()=>{$('driving-group').value=key;reset();refresh();});return b;
    }));
  }
  async function refresh(){
    syncBoot();
    if(state.busy){state.pending=true;return;}
    if(!state.device||document.hidden)return;
    if(!state.boot){
      $('driving-status').textContent='In attesa del viaggio in corso…';$('driving-context').textContent=state.device?`Dispositivo: ${state.device} · in attesa del primo publish`:'In attesa del dispositivo selezionato';
      $('driving-open-trip').hidden=true;$('driving-events').setAttribute('aria-busy','false');
      if(!state.events.length)renderEvents([]);
      return;
    }
    state.busy=true;$('driving-spinner').hidden=false;$('driving-events').setAttribute('aria-busy','true');if(!state.events.length)loadingEvents();controller=new AbortController();const generation=state.generation;
    try{
      if(state.features.events_v2){
        const params=new URLSearchParams({limit:50});
        for(const [key,id] of [['type','driving-type'],['severity','driving-severity'],['group','driving-group'],['q','driving-search'],['transport','driving-transport'],['analytics','driving-analytics-filter']])if($(id).value)params.set(key,$(id).value);
        params.set('boot_id',state.boot);
        if(state.after!==null){
          params.set('after',state.after);
          const update=await request(`${api()}/changes?${params}`);if(generation!==state.generation)return;
          // Ignore new arrivals on older pages; update already displayed identities.
          const incoming=update.items.filter(x=>x.matches&&(!state.pageCursor||state.events.some(p=>p.id===x.id))).map(x=>x.item);
          renderEvents(mergeTiles(state.events,incoming,update.items.filter(x=>!x.matches).map(x=>x.id)));
          renderGroups(update.counts);
          state.after=update.after;
          if($('driving-evidence-panel').open&&update.items.some(x=>x.id===state.event))await detail(state.event);
          $('driving-status').textContent=`Connesso · aggiornato ${new Date().toLocaleTimeString('it-IT')}${update.has_more?' · recupero aggiornamenti in corso':''}`;
        }else{
          if(state.pageCursor)params.set('cursor',state.pageCursor);
          const page=await request(`${api()}/feed?${params}`);if(generation!==state.generation)return;
          state.after=page.watermark;state.nextCursor=page.next_cursor;renderEvents(page.items);
          renderGroups(page.counts);
        }
      }
      const params=new URLSearchParams({limit:50,offset:state.offset});
      for(const [key,id] of [['type','driving-type'],['severity','driving-severity']])if($(id).value)params.set(key,$(id).value);
      const [events,trips,health]=await Promise.all([state.features.events_v2?Promise.resolve(null):request(`${api()}/events?${params}`),request(`${api()}/trips?limit=100`),request(`${api()}/quality`)]);
      if(generation!==state.generation)return;
      state.trips=trips.items;
      const match=trips.items.find(t=>(t.segments||[]).some(v=>String(v.boot_id)===state.boot));state.trip=match?String(match.id):'';
      if(!state.features.events_v2)renderEvents(events.items||[]);
      const result=state.trip&&await request(`${api()}/trips/${state.trip}/analytics`);
      if(generation!==state.generation)return;
      if(result?.score)score(result);else pending();
      if(!state.trip&&!result?.score)fields('driving-quality',[['Pacchetti ricevuti',fmt(health.persisted_packets,0)],['Interruzioni',fmt(health.sequence_gaps.length,0)],['Consegna eventi','Non disponibile']]);
      $('driving-context').textContent=`Viaggio in corso · ${(state.trip&&trips.items.find(t=>String(t.id)===state.trip)?.name)||`avvio ${state.boot}`} · dispositivo ${state.device}`;
      $('driving-open-trip').hidden=!state.trip;$('driving-open-trip').href=`/trip?${new URLSearchParams({device:state.device,trip:state.trip})}`;
      $('driving-status').textContent=`Aggiornato alle ${new Date().toLocaleTimeString('it-IT')} · Eventi del viaggio in corso · consegna parziale possibile`;
    }catch(e){error(e);}finally{state.busy=false;$('driving-spinner').hidden=true;$('driving-events').setAttribute('aria-busy','false');if($('driving-events').querySelector('.driving-loading'))renderEvents(state.events);if(state.pending){state.pending=false;queueMicrotask(refresh);}}
  }
  function filterSummary(){
    const labels=['Viaggio in corso'];
    for(const id of ['driving-type','driving-severity','driving-group','driving-transport','driving-analytics-filter'])if($(id).value)labels.push($(id).selectedOptions[0]?.text);
    if($('driving-search').value.trim())labels.push(`ID: ${$('driving-search').value.trim()}`);
    $('driving-filter-summary').textContent=labels.join(' · ');
  }
  function loadingEvents(){const list=$('driving-events');$('driving-list-viewport').classList.toggle('is-list',eventView()==='list');$('driving-list-columns').hidden=eventView()!=='list';list.classList.toggle('collection-list',eventView()==='list');list.replaceChildren(...Array.from({length:3},()=>{const card=node('div');card.className='card driving-event-tile driving-loading';card.setAttribute('aria-hidden','true');for(let i=0;i<3;i++){const line=node('span');line.className='skeleton-line skeleton-line--md';card.append(line);}return card;}));}
  function resetFeed(){state.generation++;controller?.abort();state.after=null;state.pageCursor=null;state.nextCursor=null;state.cursorStack=[];state.events=[];}
  function reset(){resetFeed();state.offset=0;state.packets=[];state.event=null;chart?.destroy();chart=null;root.LiveDashboard?.route?.setEvents?.([]);
    $('driving-evidence-panel').open=false;$('driving-selected-event').textContent='· seleziona una rilevazione';$('driving-detail').setAttribute('aria-busy','false');$('driving-detail').textContent='Seleziona un evento per consultare le evidenze.';$('driving-raw').textContent='';pending();}
  async function init(){
    const [cap,devices]=await Promise.all([request('/driving/capabilities'),request('/driving/devices')]);state.names=cap.event_types;
    state.features=cap.features||{};state.groups=cap.groups||{};
    $('driving-group').append(...Object.entries(state.groups).map(([key,g])=>new Option(g.label,key)));
    $('driving-type').append(...Object.entries(state.names).map(([i,n])=>new Option(n,i)));
    $('driving-evidence-signal').replaceChildren(...cap.signals.map(s=>new Option(`${s.name} (${s.unit})`,s.signal)));
    $('driving-device').replaceChildren(...devices.items.map(d=>new Option(d,d)));
    state.device=root.LiveDashboard?root.LiveDashboard.state.deviceId:(devices.items[0]||'');$('driving-device').value=state.device;
    await refresh();timer=setInterval(refresh,5000);
  }
  function selectDevice(device){if(state.device===device)return;reset();state.device=device;state.trip='';state.boot='';$('driving-events').replaceChildren();$('driving-context').textContent=device?`Dispositivo: ${device} · in attesa del viaggio in corso`:'In attesa del dispositivo selezionato';if(device&&![...$('driving-device').options].some(o=>o.value===device))$('driving-device').add(new Option(device,device));$('driving-device').value=device;if(state.names)refresh();}
  $('driving-device').addEventListener('change',()=>selectDevice($('driving-device').value));
  $('device-select')?.addEventListener('change',()=>selectDevice($('device-select').value));
  document.addEventListener('wave:devicechange',event=>selectDevice(event.detail.device_id));
  document.addEventListener('wave:bootchange',()=>{if(state.names)refresh();});
  $('driving-search-form').addEventListener('submit',event=>{event.preventDefault();reset();refresh();});
  $('driving-reset-filters').addEventListener('click',()=>{for(const id of ['driving-type','driving-severity','driving-group','driving-search','driving-transport','driving-analytics-filter'])$(id).value='';$('driving-group-nearby').checked=true;reset();refresh();});
  for(const id of ['driving-type','driving-severity','driving-group','driving-search','driving-transport','driving-analytics-filter'])$(id).addEventListener('change',()=>{reset();refresh();});
  $('driving-refresh').addEventListener('click',refresh);
  $('driving-group-nearby').addEventListener('change',()=>renderEvents(state.events));
  $('driving-prev').addEventListener('click',()=>{state.pageCursor=state.cursorStack.pop()||null;state.after=null;refresh();});
  $('driving-next').addEventListener('click',()=>{if(state.nextCursor){state.cursorStack.push(state.pageCursor);state.pageCursor=state.nextCursor;state.after=null;refresh();}});
  $('driving-evidence-signal').addEventListener('change',drawEvidence);
  $('driving-evidence-more').addEventListener('click',()=>{if(state.event&&state.packets.length<200)detail(state.event,true).catch(error);});
  async function post(suffix,data){if(!state.device)throw Error('Selezionare un dispositivo');const r=await request(api()+suffix,data);$('driving-status').textContent=`Richiesta accettata · job ${r.job_id}`;return r;}
  $('driving-rescore').addEventListener('click',()=>post(state.trip?`/trips/${state.trip}/rescore`:'/rescore',{}).catch(error));
  $('driving-fuel-form').addEventListener('submit',e=>{e.preventDefault();if(!state.trip)return error(Error('Riepilogo del viaggio in corso non ancora disponibile'));const f=new FormData(e.target);post(`/trips/${state.trip}/fuel`,{distance_km:Number(f.get('distance_km')),consumption_l100km:Number(f.get('consumption_l100km')),source:f.get('source'),covers_capture:f.has('covers_capture')}).catch(error);});
  const openHistory=()=>{if(!state.trip)return error(Error('Riepilogo del viaggio in corso non ancora disponibile'));location.href=`/trip?device=${encodeURIComponent(state.device)}&trip=${encodeURIComponent(state.trip)}`;};
  $('driving-boundaries-form').addEventListener('submit',e=>{e.preventDefault();openHistory();});
  $('driving-merge').addEventListener('click',openHistory);
  addEventListener('pagehide',()=>{reset();clearInterval(timer);});addEventListener('pageshow',e=>{if(e.persisted){refresh();timer=setInterval(refresh,5000);}});
  root.WaveDriving={state,refresh,detail,score};pending();loadingEvents();init().catch(e=>{$('driving-events').setAttribute('aria-busy','false');renderEvents([]);error(e);});
})(globalThis);
