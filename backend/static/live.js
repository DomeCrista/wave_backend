/* Independent Live frontend. The legacy app.js remains unchanged. */
(() => {
  'use strict';
  const M=LiveModel,$=id=>document.getElementById(id),PAGE=180,HISTORY=600,MIN_L100_SPEED_KMH=5;
  const state={deviceId:'',generation:0,snapshot:null,record:null,catalog:[],history:[],
    at:0,ageBase:0,renderedKey:'',backend:null,backendAt:-Infinity,search:'',showMissing:false,page:0,
    semanticLabels:{},widgetLabels:{}};
  const clocks=new M.ObservationClock(),animations=new Map(),cards=new Map(),openGroups=new Map();
  const retiredContexts=new Set();
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let timer,activeRequest,viewSignature='',chartSelection='semantic:2',animationFrame=null,started=false;
  let suspended=false,stream=null,streamLive=false,streamRetry=null;
  let startupRequest=null,metadataFailed=false,manualRetry=false;
  let route=new LiveMap({container:$('trip-map'),status:$('map-status'),modeButton:$('map-mode'),request:requestJson});
  const text=(id,value)=>{const n=$(id);if(n&&n.textContent!==String(value))n.textContent=String(value);if(n&&id==='error-status')n.hidden=!value;};
  const node=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=value;return n;};
  const keyOf=s=>s?`${s.boot_id}:${s.trip_number}:${s.sequence_number}`:'';
  const age=()=>state.snapshot?state.ageBase+Math.max(0,performance.now()-state.at):Infinity;
  function feedback() {
    const busy=!!startupRequest||(!!activeRequest&&(manualRetry||!state.snapshot));
    const initial=(!!activeRequest||!!startupRequest)&&!state.snapshot;
    $('retry-button').disabled=busy||suspended;
    $('retry-button').setAttribute('aria-busy',String(busy));
    $('retry-spinner').hidden=!busy;
    text('retry-label',busy?(manualRetry?'Riprovo…':'Caricamento…'):'Riprova');
    $('device-select').disabled=!!startupRequest||!state.deviceId;
    for(const id of ['summary-speed','summary-rpm','summary-temp','summary-fuel','summary-range','trip-distance','trip-consumption','trip-consumption-l100','fuel-percent','fuel-liters','summary-battery_soc','summary-battery_voltage','summary-battery_rate']) {
      const loading=initial||!!state.snapshot?.current_trip?.loading&&['trip-distance','trip-consumption'].includes(id);
      $(id)?.classList.toggle('skeleton-line',loading);
      $(id)?.setAttribute('aria-busy',String(loading));
    }
  }
  const online=()=>!!state.snapshot?.online&&age()<=M.LIVE_DEVICE_TIMEOUT_MS;
  const format=(value,digits=1)=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:digits}).format(value);
  // Barra di avanzamento collegata a un valore animato (data-bar / data-bar-max sul nodo del valore).
  function syncBar(n,value) {
    const id=n.dataset?.bar,bar=id&&$(id);if(!bar)return;
    const max=Number(n.dataset.barMax)||100,ratio=Number.isFinite(value)?Math.max(0,Math.min(1,value/max)):0;
    bar.style?.setProperty?.('--fill',`${(ratio*100).toFixed(1)}%`);
    bar.setAttribute('aria-valuenow',Number.isFinite(value)?String(Math.round(Math.min(max,Math.max(0,value)))):'');
    bar.classList?.toggle('is-high',ratio>=.85);
  }
  const lastTargetAt=new WeakMap();
  function animate(n,target,digits=1,smooth=true) {
    if(!n)return;
    if(target===null){animations.delete(n);n.textContent='—';delete n.dataset.value;syncBar(n,NaN);return;}
    const current=animations.get(n);
    if(current?.target===target||(!current&&n.dataset.value!==undefined&&Number(n.dataset.value)===target))return;
    const from=Number(n.dataset.value),now=performance.now(),last=lastTargetAt.get(n);lastTargetAt.set(n,now);
    if(!smooth||reduced.matches||n.dataset.value===undefined||!Number.isFinite(from)){
      animations.delete(n);n.dataset.value=String(target);n.textContent=format(target,digits);syncBar(n,target);return;
    }
    // La durata segue l'intervallo tra due dati: il valore scorre in modo continuo fino al dato successivo.
    animations.set(n,{from,target,digits,at:now,duration:last===undefined?500:Math.min(1500,Math.max(500,now-last))});
    if(animationFrame===null)animationFrame=requestAnimationFrame(frame);
  }
  function frame(now) {
    animationFrame=null;
    for(const [n,a] of animations){const p=Math.min(1,Math.max(0,(now-a.at)/(a.duration||500))),value=a.from+(a.target-a.from)*p;
      n.dataset.value=String(value);n.textContent=format(value,a.digits);syncBar(n,value);if(p===1)animations.delete(n);}
    if(animations.size)animationFrame=requestAnimationFrame(frame);
  }
  async function requestJson(path,signal) {
    const controller=new AbortController();
    const cancel=()=>controller.abort();if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
    const timeout=setTimeout(cancel,5000);
    try{
      const r=await fetch(path,{signal:controller.signal,cache:'no-store',headers:{Accept:'application/json'}});
      if(!r.ok)throw Error(`HTTP ${r.status}`);return await r.json();
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);}
  }
  function receive(snapshot) {
    if(!snapshot?.publish)throw Error('Publish non disponibile');
    if(snapshot.device_id&&snapshot.device_id!==state.deviceId)return false;
    if(snapshot.publish.device_id&&snapshot.publish.device_id!==state.deviceId)return false;
    const context=s=>`${s.boot_id}:${s.trip_number}`,previous=state.snapshot;
    if(retiredContexts.has(context(snapshot)))return false;
    if(previous&&(snapshot.trip_number<previous.trip_number||
      context(snapshot)===context(previous)&&snapshot.sequence_number<previous.sequence_number))return false;
    const now=performance.now(),old=state.snapshot,oldKey=keyOf(old),newKey=keyOf(snapshot),oldAge=age();
    const changedBoot=old&&(old.boot_id!==snapshot.boot_id||old.trip_number!==snapshot.trip_number);
    const discontinuity=changedBoot||old&&(snapshot.sequence_number!==old.sequence_number&&
      (snapshot.sequence_number!==old.sequence_number+1||snapshot.last_seen_ms-old.last_seen_ms>5000));
    if(changedBoot){
      retiredContexts.add(context(old));if(retiredContexts.size>32)retiredContexts.delete(retiredContexts.values().next().value);
      clocks.reset();state.history=[];animations.clear();
    }
    if(discontinuity){animations.clear();for(const c of cards.values())delete c.value.dataset.value;
      for(const name of ['speed','rpm','temp','fuel','range','gear'])if($(`summary-${name}`))delete $(`summary-${name}`).dataset.value;
      for(const id of ['trip-distance','trip-consumption','trip-consumption-l100','fuel-percent','fuel-liters'])if($(id))delete $(id).dataset.value;}
    state.snapshot=snapshot;state.record=snapshot.publish;state.at=now;
    if(String(snapshot.boot_id)!==state.announcedBoot){state.announcedBoot=String(snapshot.boot_id);
      if(typeof CustomEvent==='function')document.dispatchEvent?.(new CustomEvent('wave:bootchange',{detail:{device_id:state.deviceId,boot_id:state.announcedBoot}}));}
    state.ageBase=Math.max(0,snapshot.age_ms||0);
    const key=`${state.deviceId}:${newKey}`;
    route.setContext({deviceId:state.deviceId,bootId:String(snapshot.boot_id),tripNumber:snapshot.trip_number,generation:state.generation});
    if(key!==state.renderedKey){
      state.renderedKey=key;state.history.push({...snapshot.publish,_gap:!!discontinuity});
      if(state.history.length>HISTORY)state.history.shift();render(!!discontinuity);
    }else refreshStatus();
    text('error-status','');
    return true;
  }
  // Serbatoio fisso da 44 L: la percentuale è derivata dai litri del galleggiante.
  const tankLiters=M.DEFAULT_TANK_L;
  const title={ref:null,editing:false,saving:false,timer:0};
  function renderTripTitle(trip) {
    title.ref=trip.titleRef;
    $('trip-title-edit').hidden=!trip.titleRef||title.editing;
  }
  function titleMessage(message,error=false) {
    const n=$('trip-title-message');clearTimeout(title.timer);n.textContent=message;n.hidden=!message;n.classList.toggle('is-error',error);
    if(message&&!error)title.timer=setTimeout(()=>{n.hidden=true;},4000);
  }
  function editTitle(editing) {
    title.editing=editing;$('trip-title-form').hidden=!editing;$('trip-title-edit').hidden=editing||!title.ref;
    $('trip-title').closest('.trip-title-row').hidden=editing;
    if(editing){$('trip-title-input').value=$('trip-title').textContent;titleMessage('');$('trip-title-input').focus();$('trip-title-input').select();}
    else if(title.ref)$('trip-title-edit').focus();
  }
  async function saveTitle(event) {
    event.preventDefault();
    const ref=title.ref,name=$('trip-title-input').value.trim();
    if(!ref||!name||title.saving)return;
    title.saving=true;for(const id of ['trip-title-save','trip-title-cancel','trip-title-input'])$(id).disabled=true;
    try{
      const response=await fetch(`/devices/${encodeURIComponent(ref.deviceId)}/trips/${ref.tripNumber}?${new URLSearchParams({boot_id:ref.bootId})}`,
        {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(data.message||data.error||`HTTP ${response.status}`);
      const current=state.snapshot?.current_trip;
      if(current&&String(current.boot_id)===ref.bootId&&current.trip_number===ref.tripNumber){current.trip_name=data.name;current.title=data.name;}
      editTitle(false);refreshStatus();titleMessage('Titolo salvato');
    }catch(e){titleMessage(`Titolo non salvato · ${e.message}`,true);}
    finally{title.saving=false;for(const id of ['trip-title-save','trip-title-cancel','trip-title-input'])$(id).disabled=false;}
  }
  function refreshStatus() {
    const isOnline=online(),elapsed=age(),trip=M.currentTrip(state.snapshot,elapsed,isOnline);
    text('connection-status',!state.snapshot?'In attesa ESP':isOnline?'ESP online':'ESP offline');
    $('connection-status')?.classList.toggle('online',isOnline);
    text('last-publish',state.snapshot?`${new Date(state.snapshot.last_seen_ms).toLocaleTimeString('it-IT')} · ${M.formatDuration(elapsed)} fa`:'Nessun dato ricevuto');
    text('trip-title',trip.title);text('trip-summary-status',trip.status);
    renderTripTitle(trip);
    const fuelLevel=M.fuelLevel(state.record,elapsed,isOnline,tankLiters);
    animate($('fuel-percent'),fuelLevel.percent,0,fuelLevel.fresh);animate($('fuel-liters'),fuelLevel.liters,1,fuelLevel.fresh);
    $('fuel-percent')?.classList.toggle('is-stale',!fuelLevel.fresh);$('fuel-liters')?.classList.toggle('is-stale',!fuelLevel.fresh);
    text('fuel-level-quality',`${fuelLevel.label}${fuelLevel.age===null?'':` · ${M.formatDuration(fuelLevel.age)}`}`);
    const gauge=$('fuel-gauge');
    if(gauge){gauge.classList.toggle('is-stale',!fuelLevel.fresh);
      if(fuelLevel.percent===null)gauge.removeAttribute('aria-valuenow');else gauge.setAttribute('aria-valuenow',String(fuelLevel.percent));
      gauge.setAttribute('aria-valuetext',fuelLevel.percent===null?'Livello non disponibile':`${fuelLevel.percent}% · ${format(fuelLevel.liters,1)} L`);
      gauge.dataset.level=fuelLevel.percent===null?'':fuelLevel.percent<15?'low':fuelLevel.percent<30?'warn':'ok';
      $('fuel-gauge-bar').style.width=`${fuelLevel.percent??0}%`;}
    animate($('trip-distance'),trip.distance,3,trip.distanceFresh);
    animate($('trip-consumption'),trip.consumption,3,trip.fuelFresh);
    animate($('trip-consumption-l100'),trip.consumptionL100,1,trip.fuelFresh);
    $('trip-consumption-l100')?.classList.toggle('is-stale',!trip.fuelFresh);
    $('trip-distance')?.classList.toggle('is-stale',!trip.distanceFresh);
    $('trip-consumption')?.classList.toggle('is-stale',!trip.fuelFresh);
    // Instantaneous L/100 km = L/h ÷ km/h × 100; undefined near standstill, so shown only above MIN_L100_SPEED_KMH.
    const speedNow=M.quality(M.speed(state.record),elapsed,isOnline),speedOk=speedNow.fresh&&Number.isFinite(speedNow.value)&&speedNow.value>=MIN_L100_SPEED_KMH;
    const l100=trip.fuelRate!==null&&speedOk?trip.fuelRate/speedNow.value*100:null,l100Fresh=trip.fuelFresh&&speedOk;
    animate($('fuel-rate'),l100,1,l100Fresh);
    $('fuel-rate')?.classList.toggle('is-stale',!l100Fresh);$('fuel-rate-bar')?.classList?.toggle('is-stale',!l100Fresh);
    text('fuel-rate-quality',trip.fuelRate!==null&&!speedOk?`L/100 km non calcolabile sotto ${MIN_L100_SPEED_KMH} km/h`:trip.fuelRateLabel);
    text('trip-distance-quality',trip.distanceLabel);text('trip-consumption-quality',trip.consumptionLabel);
    text('trip-duration',trip.duration);text('trip-duration-quality',trip.durationLabel);
    text('trip-mode',trip.mode);text('trip-mode-quality',trip.modeLabel);setDriveMode(trip.mode,trip.modeLabel);
    text('trip-driver-seatbelt',trip.driverBelt);text('trip-passenger-seatbelt',trip.passengerBelt);
    beltView('driver',trip.driverBelt);beltView('passenger',trip.passengerBelt);text('trip-origin',trip.origin);
    for(const [id,key] of [['driver','driver'],['passenger','passenger'],['rear-left','rearLeft'],['rear-right','rearRight'],['trunk','trunk']])doorView(id,trip.doors[key]);
    for(const name of ['low','high','turn','stop'])lightView(name,trip.lights[name]);
    for(const [id,key] of [['left','left'],['right','right']])laneView(id,trip.lanes[key]);
    car3dUpdate(M.carState(trip));
    for(const name of ['speed','rpm','temp','fuel','range','gear']) {
      const measurement=M.metric(state.record,name),q=M.quality(measurement,elapsed,isOnline),n=$(`summary-${name}`);
      if(name==='gear'){animations.delete(n);if(n)n.textContent=q.value===null?'—':`codice ${q.value}`;}
      else animate(n,q.value,['rpm','range'].includes(name)?0:1,q.fresh);
      text(`${name}-quality`,`${q.label}${measurement&&q.age!==null?` · ${M.formatDuration(q.age)}`:''}`);
      n?.classList.toggle('is-stale',!q.fresh);
      if(n?.dataset?.bar)$(n.dataset.bar)?.classList?.toggle('is-stale',!q.fresh);
    }
    for(const c of cards.values())updateCardQuality(c,elapsed,isOnline);
    feedback();
    customizer.update(elapsed,isOnline);
    const gps=M.gps(state.record?.gps,isOnline);text('gps-value',gps.label);text('gps-detail',gps.detail);bars('gps-bars',gps.level,gps.muted,`${gps.label} · ${gps.level} tacche su 5`);
    const network=M.mobile(state.record,clocks,`${state.deviceId}:${state.record?.boot_id}:${state.record?.trip_number}`,Number.isFinite(elapsed)?elapsed:0,performance.now(),isOnline);
    text('network-value',network.label);text('network-detail',network.detail);bars('network-bars',network.level,network.muted,`${network.strength} · ${network.level} tacche su 5 · ${network.power.value}`);
    const battery=M.battery(state.record,Number.isFinite(elapsed)?elapsed:0,isOnline);
    for(const name of ['battery_soc','battery_voltage','battery_rate']) {
      const m=M.batteryMeasurement(state.record,name);
      animate($(`summary-${name}`),m?.value??null,name==='battery_voltage'?3:1,battery.fresh);
      $(`summary-${name}`)?.classList.toggle('is-stale',!battery.fresh);
      text(`${name}-quality`,`${battery.label}${battery.age===null?'':' · '+M.formatDuration(battery.age)}`);
    }
    text('battery-state-value',battery.trend);text('battery-state-detail',battery.detail);
    text('battery-state-quality',battery.label);
    $('widget-battery_state')?.classList.toggle('is-stale',!battery.fresh);
    if(state.snapshot){const s=M.quality(M.speed(state.record));route.update(state.snapshot,{online:isOnline,elapsedMs:elapsed,speedKmh:s.fresh?s.value:null});}
    updateTiles({trip,elapsed,online:isOnline,battery,gps,network,fuelLevel});
    if(window.WaveHome) {
      const names=['speed','rpm','temp','fuel','range'];
      const fresh=state.record?names.filter(n=>M.quality(M.metric(state.record,n),elapsed,isOnline).fresh).length:0;
      window.WaveHome.update({deviceId:state.deviceId,hasSnapshot:!!state.snapshot,online:isOnline,elapsed,
        settled:!startupRequest&&(!!state.snapshot||!$('error-status').hidden),
        tripKey:state.snapshot?`${state.snapshot.boot_id}:${state.snapshot.trip_number}`:'',
        backend:state.backend,gps,network:{level:network.level,muted:network.muted,strength:network.strength,label:network.label},
        quality:{fresh,total:names.length}});
    }
  }
  // Cinture: stato sintetico (Inserita / Non inserita / N/D) con il testo completo nel tooltip e per gli screen reader.
  function beltView(seat,full) {
    const box=$(`seatbelt-${seat}`);if(!box)return;
    const state=/^Inserita/.test(full)?'on':/^Non inserita/.test(full)?'off':'unknown';
    box.dataset.state=state;box.title=full;box.classList?.toggle('is-stale',/offline|scadut|non osservato/i.test(full));
    text(`seatbelt-${seat}-state`,{on:'Inserita',off:'Non inserita',unknown:'N/D'}[state]);
  }
  // Corsia: verde solo se la telecamera dichiara valida la linea; rilevata ma non valida resta neutra.
  function laneView(id,lane) {
    const box=$(`lane-${id}`);if(!box)return;
    box.dataset.state=lane.distance===null?'unknown':lane.valid?'on':'dark';box.title=lane.text;
    text(`lane-${id}-state`,lane.distance===null?'N/D':lane.name);
    text(`lane-${id}-where`,lane.where?` · ${lane.where}`:'');
  }
  // Luci: accese in ambra, spente neutre; non sono né un allarme né una conferma.
  function lightView(name,full) {
    const box=$(`light-${name}`);if(!box)return;
    const value=full.split(' · ')[0],state=value==='Non disponibile'?'unknown':/^(Spenti|Spente)$/.test(value)?'dark':'lit';
    box.dataset.state=state;box.title=full;box.classList?.toggle('is-stale',/offline|scadut|non osservato/i.test(full));
    text(`light-${name}-state`,state==='unknown'?'N/D':value);
  }
  // Modello 3D: caricato dopo il primo disegno, solo se la Live lo mostra; senza WebGL resta l'elenco testuale.
  // Ambiente intorno al modello 3D: mondo costruito dai tile della mappa (WaveWorld.createFeeder) e, come ripiego, scena generata con la zona e la strada lette dalla mappa (WaveCity.createFeeder).
  let car3d=null,car3dState=null,cityFeeder,worldFeeder,groundFeeder;
  function car3dUpdate(next) {car3dState=next;car3d?.update(next);cityFeeder??=window.WaveCity?.createFeeder();cityFeeder?.(car3d,route?.map,next.geo);worldFeeder??=window.WaveWorld?.createFeeder();worldFeeder?.(car3d,route?.map,next.geo);groundFeeder??=window.WaveGroundMap?.createFeeder();groundFeeder?.(car3d,next.geo);}
  function car3dMount() {
    const host=$('car-3d');if(!host||!window.WaveCar208?.control)return;
    car3d=window.WaveCar208.control(host);if(car3dState)car3d.update(car3dState);
  }
  // Sportelli: chiuso = stato normale (verde), aperto = attenzione (rosso); riusa lo stile delle cinture.
  function doorView(id,full) {
    const box=$(`door-${id}`);if(!box)return;
    const state=/^Chiuso/.test(full)?'on':/^Aperto/.test(full)?'off':'unknown';
    box.dataset.state=state;box.title=full;box.classList?.toggle('is-stale',/offline|scadut|non osservato/i.test(full));
    text(`door-${id}-state`,{on:'Chiuso',off:'Aperto',unknown:'N/D'}[state]);
  }
  function setDriveMode(mode,detail) {
    const box=$('drive-mode');if(!box)return;
    const active=['ECO','NORMAL','SPORT'].includes(mode)?mode:'';
    if(box.dataset.active===active&&box.title===detail)return;
    box.dataset.active=active;box.title=detail||'';
    box.setAttribute('aria-label',active?`Modalità di guida: ${active}`:'Modalità di guida non disponibile');
    for(const opt of box.children)opt.classList.toggle('is-active',opt.dataset.mode===active);
  }
  function bars(id,level,muted,label){const n=$(id);if(!n)return;n.classList.toggle('is-muted',muted);n.setAttribute('aria-label',label);[...n.children].forEach((e,i)=>e.classList.toggle('active',i<level));}
  function sourceRows() {
    const measurements=new Map((state.record?.dbc_measurements||[]).map(m=>[`${m.can_id}:${m.signal_name}`,m]));
    const result=state.catalog.map(meta=>({meta,key:`${meta.can_id}:${meta.signal_name}`,measurement:measurements.get(`${meta.can_id}:${meta.signal_name}`)}));
    const known=new Set(result.map(r=>r.key));
    for(const [key,m] of measurements)if(!known.has(key))result.push({key,measurement:m,meta:{...m,label:m.signal_name,category:'Altri segnali',classification:'campo DBC'}});
    for(const m of state.record?.measurements||[]) {
      const base=M.SEMANTIC[m.signal_id]||{label:`ID semantico ${m.signal_id}`,unit:'',category:'Semantici non mappati'};
      const meta={...base,label:state.semanticLabels[m.signal_id]||base.label};
      result.push({key:`semantic:${m.signal_id}`,measurement:m,meta:{...meta,signal_name:`ID semantico ${m.signal_id}`,classification:m.signal_id===4?'enum':'misura semantica',confidence:'mapping backend',semantic:true}});
    }
    return result.filter(({meta,measurement})=>(state.showMissing||measurement)&&
      (!state.search||`${meta.label} ${meta.signal_name} ${meta.message_name||''} ${meta.category} ${meta.can_id?.toString(16)||''}`.toLocaleLowerCase('it').includes(state.search)))
      .sort((a,b)=>a.meta.category.localeCompare(b.meta.category,'it')||a.meta.label.localeCompare(b.meta.label,'it'));
  }
  function updateCardQuality(c,elapsed,isOnline) {
    const q=M.quality(c.measurement,elapsed,isOnline);
    c.badge.textContent=`${q.label} · ${q.age===null?'età non disponibile':M.formatDuration(q.age)}`;
    c.root.classList.toggle('is-stale',!q.fresh);
    c.root.classList.toggle('is-invalid',c.measurement?.quality===3);
  }
  function renderSignals(noSmooth=false) {
    const rows=sourceRows(),pages=Math.max(1,Math.ceil(rows.length/PAGE));state.page=Math.min(state.page,pages-1);
    const visible=rows.slice(state.page*PAGE,(state.page+1)*PAGE),signature=visible.map(r=>r.key).join('|');
    const changed=signature!==viewSignature;
    if(changed){
      for(const d of $('signal-groups').querySelectorAll('details'))openGroups.set(d.dataset.category,d.open);
      const groups=new Map(),keep=new Set(visible.map(r=>r.key));
      for(const [key,c] of cards)if(!keep.has(key)){animations.delete(c.value);cards.delete(key);}
      for(const row of visible) {
        const category=row.meta.category||'Altri segnali';let group=groups.get(category);
        if(!group){const detail=node('details','signal-group');detail.dataset.category=category;detail.open=openGroups.get(category)??true;
          detail.append(node('summary','',category));const grid=node('div','signal-grid');detail.append(grid);group={detail,grid};groups.set(category,group);}
        let c=cards.get(row.key);
        if(!c){const root=node('article','stat-card signal-card'),value=node('strong','stat-card__value metric-value'),badge=node('small','quality-badge');
          const origin=row.meta.semantic?`${row.meta.signal_name} · sorgente ${row.measurement?.source??'—'}`:
            `${row.meta.signal_name} · 0x${row.meta.can_id.toString(16).toUpperCase().padStart(3,'0')} · ${row.meta.confidence||'non verificato'}`;
          const label=node('span','signal-label',row.meta.label);
          root.append(label,value,node('span','signal-unit',row.meta.unit||''),badge,node('small','signal-origin',origin));
          root.title=[row.meta.description,row.meta.dbc_comment,row.meta.vehicle_validation].filter(Boolean).join(' · ');c={root,value,badge,label};cards.set(row.key,c);}
        group.grid.append(c.root);
      }
      $('signal-groups').replaceChildren(...[...groups.values()].map(g=>g.detail));
      if(!visible.length)$('signal-groups').append(node('p','empty-state',state.catalog.length?'Nessun segnale corrispondente.':'Catalogo non disponibile; i dati ricevuti restano consultabili.'));
      viewSignature=signature;
    }
    for(const row of visible){const c=cards.get(row.key);c.measurement=row.measurement;const q=M.quality(c.measurement,age(),online());
      if(c.label.textContent!==row.meta.label)c.label.textContent=row.meta.label;
      const continuous=!!row.meta.unit&&!Object.keys(row.meta.choices||{}).length&&!['enum','flag'].includes(row.meta.classification);
      if(continuous&&c.measurement?.quality!==3)animate(c.value,q.value,2,q.fresh&&!noSmooth);
      else {animations.delete(c.value);c.value.textContent=M.format(c.measurement,row.meta);delete c.value.dataset.value;}
      updateCardQuality(c,age(),online());}
    text('signal-count',`${rows.length} segnali`);text('signal-window',`Pagina ${state.page+1} / ${pages} · massimo ${PAGE} schede`);
    $('signal-previous').disabled=state.page===0;$('signal-next').disabled=state.page>=pages-1;
  }
  const HEALTH_LABELS={frames_received:'Frame ricevuti',read_errors:'Errori lettura',controller_overflows:'Overflow controller',queue_dropped:'Frame scartati',queue_high_watermark:'Picco coda',
    action_attempts:'Tentativi azione',action_failures:'Errori azione',publish_attempts:'Tentativi publish',publish_failures:'Errori publish',last_publish_uptime_ms:'Ultimo publish uptime (ms)',last_publish_latency_ms:'Latenza publish (ms)',
    schema_version:'Schema',sequence_number:'Sequenza',uptime_ms:'Uptime (ms)',firmware_version:'Firmware',boot_id:'Boot ID',trip_number:'Trip interno',utc_timestamp_ms:'UTC (ms)',received_at_ms:'Ricezione (ms)',dbc_sha256:'Hash DBC firmware',decoder_dbc_sha256:'Hash DBC decoder'};
  const NETWORK_STATES=['inizializzazione modem','avvio GNSS','registrazione rete','attivazione PDP','connessione MQTT','pubblicazione','attesa'];
  function diagnostic(id,blocks) {
    const root=$(id);if(!root)return;root.replaceChildren();
    for(const [title,source] of blocks){const block=node('div','m-card health-block');block.append(node('h3','',title));
      for(const [key,value] of Object.entries(source||{})){const row=node('div','health-row');
        const duration=['uptime_ms','last_publish_uptime_ms','last_publish_latency_ms','age_ms','ttl_ms'].includes(key);
        const formatted=duration?M.formatDuration(value):title==='Modem / MQTT'&&key==='state'?(NETWORK_STATES[value]||`codice ${value}`):
          value===null?'—':typeof value==='object'?JSON.stringify(value,(name,item)=>['age_ms','uptime_ms','observed_uptime_ms','ttl_ms'].includes(name)?M.formatDuration(item):item):typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value)?`${value} (oltre precisione JS; valore API)`:String(value);
        const displayed=node('span','',formatted);if(duration)displayed.title=`${value} ms`;else if(value&&typeof value==='object')displayed.title=JSON.stringify(value);
        row.append(node('span','',(HEALTH_LABELS[key]||key.replaceAll('_',' ')).replace(' (ms)','')),displayed);block.append(row);}
      if(!source)block.append(node('p','empty-state','Non disponibile'));root.append(block);}
  }
  function render(noSmooth=false) {
    renderSignals(noSmooth);const r=state.record;
    diagnostic('health-panel',[['CAN',r?.can_health],['Modem / MQTT',r?.network_health],['GNSS',r?.gps],
      ['RSSI / mobile',r?.mobile_network?.power],['Tecnologia / mobile',r?.mobile_network?.connection],['Batteria ESP · MAX17048',r?.battery]]);
    diagnostic('identity-panel',[['Publish',r?Object.fromEntries(Object.entries(r).filter(([,v])=>typeof v!=='object')):null]]);
    diagnostic('backend-health',[['HTTP / MQTT',state.backend]]);
    $('raw-frames').replaceChildren(...(r?.raw_frames||[]).map(f=>{const row=node('tr');for(const value of
      [`0x${f.can_id.toString(16).toUpperCase().padStart(3,'0')}`,f.observed?'ricevuto':'non osservato',f.observed?String(f.dlc):'—',f.observed?f.data_hex:'—',f.observed?M.formatDuration(f.age_ms):'—'])row.append(node('td','',value));if(f.observed)row.children[4].title=`${f.age_ms} ms`;return row;}));
    refreshStatus();drawChart();
  }
  function chartOptions() {
    const select=$('chart-signal');select.replaceChildren(...[[2,'Velocità','km/h'],[1,'Regime motore','giri/min'],[5,'Pedale acceleratore','%']].map(([id,fallback,unit])=>new Option(`${state.semanticLabels[id]||fallback} · ${unit}`,`semantic:${id}`)));
    for(const meta of state.catalog)if(meta.collected!==false&&meta.unit&&!Object.keys(meta.choices||{}).length)select.add(new Option(`${meta.label} · ${meta.unit}`,`${meta.can_id}:${meta.signal_name}`));
    for(const [name,label] of [['battery_soc','Batteria ESP · %'],['battery_voltage','Tensione batteria · V'],['battery_rate','Variazione SOC · %/h']])select.add(new Option(label,name));
    select.value=chartSelection;
  }
  function selected(record) {
    if(chartSelection.startsWith('battery_'))return M.batteryMeasurement(record,chartSelection);
    if(chartSelection==='semantic:2')return M.metric(record,'speed');
    if(chartSelection==='semantic:1')return M.metric(record,'rpm');
    if(chartSelection.startsWith('semantic:'))return M.semantic(record,Number(chartSelection.split(':')[1]));
    const [id,...name]=chartSelection.split(':');return M.dbc(record,Number(id),name.join(':'));
  }
  // Card KPI del viaggio in corso: ognuna è una sezione indipendente della griglia. Le prime cinque sono già nell'HTML e aggiornate per id sopra;
  // le altre sono costruite qui, nascoste finché l'utente non le aggiunge da «Personalizza pagina».
  const LIVE_TILES=[
    {id:'distance',label:'Distanza CAN',glyph:'fa-route',color:'c1',group:'Viaggio'},
    {id:'duration',label:'Dall’accensione ESP',glyph:'fa-clock',color:'c2',group:'Viaggio'},
    {id:'speed',label:'Velocità',glyph:'fa-gauge-high',color:'c3',group:'Guida'},
    {id:'inst_l100',label:'Consumo istantaneo',glyph:'fa-gauge-simple-high',color:'c4',group:'Consumi'},
    {id:'trip_fuel',label:'Carburante consumato · stimato',glyph:'fa-gas-pump',color:'c1',group:'Consumi'},
    {id:'trip_l100',label:'Consumo medio viaggio',glyph:'fa-droplet',color:'c2',group:'Consumi'},
    {id:'rpm',label:'Regime motore',glyph:'fa-gears',color:'c4',group:'Guida'},
    {id:'gear',label:'Marcia',glyph:'fa-gear',color:'c3',group:'Guida'},
    {id:'gear_advice',label:'Marcia e consigliata',glyph:'fa-gears',color:'c4',group:'Guida'},
    {id:'mode',label:'Modalità di guida',glyph:'fa-sliders',color:'c2',group:'Guida'},
    {id:'driver_belt',label:'Cintura conducente',glyph:'fa-user',color:'c1',group:'Veicolo'},
    {id:'passenger_belt',label:'Cintura passeggero',glyph:'fa-user-group',color:'c1',group:'Veicolo'},
    {id:'temp',label:'Temperatura esterna',glyph:'fa-temperature-half',color:'c3',group:'Veicolo'},
    {id:'fuel_l',label:'Carburante nel serbatoio',glyph:'fa-gas-pump',color:'c2',group:'Veicolo'},
    {id:'fuel_pct',label:'Livello carburante',glyph:'fa-fill-drip',color:'c4',group:'Veicolo'},
    {id:'range',label:'Autonomia',glyph:'fa-road',color:'c3',group:'Veicolo'},
    {id:'battery_soc',label:'Batteria ESP',glyph:'fa-battery-half',color:'c2',group:'Dispositivo'},
    {id:'battery_voltage',label:'Tensione batteria',glyph:'fa-bolt',color:'c4',group:'Dispositivo'},
    {id:'battery_rate',label:'Variazione carica',glyph:'fa-arrow-trend-up',color:'c3',group:'Dispositivo'},
    {id:'gps',label:'GNSS Fix',glyph:'fa-location-dot',color:'c1',group:'Dispositivo'},
    {id:'network',label:'Rete mobile',glyph:'fa-signal',color:'c2',group:'Dispositivo'},
    {id:'fw_version',label:'Versione firmware',glyph:'fa-code-branch',color:'c1',group:'Dispositivo',show:true},
    {id:'esp_temp',label:'Temperatura ESP32',glyph:'fa-temperature-half',color:'c3',group:'Dispositivo',show:true},
    {id:'cpu0',label:'CPU ESP32 · core 0',glyph:'fa-microchip',color:'c2',group:'Dispositivo',show:true},
    {id:'cpu1',label:'CPU ESP32 · core 1',glyph:'fa-microchip',color:'c4',group:'Dispositivo',show:true},
    {id:'esp_heap',label:'RAM ESP32 libera',glyph:'fa-memory',color:'c1',group:'Dispositivo',show:true},
    {id:'esp_psram',label:'PSRAM libera',glyph:'fa-memory',color:'c2',group:'Dispositivo',show:true},
    {id:'esp_flash',label:'Flash · firmware',glyph:'fa-hard-drive',color:'c3',group:'Dispositivo',show:true},
    {id:'esp_reset',label:'Ultimo riavvio ESP32',glyph:'fa-power-off',color:'c4',group:'Dispositivo',show:true},
    {id:'sim_supply',label:'Tensione modulo SIM',glyph:'fa-bolt',color:'c1',group:'Dispositivo',show:true},
    {id:'sim_temp',label:'Temperatura modulo SIM',glyph:'fa-temperature-high',color:'c3',group:'Dispositivo',show:true}];
  const liveCards=new Map();
  for(const t of LIVE_TILES){
    if($('live-kpi-'+t.id))continue;
    const n=WaveTileBoard.makeCard({color:t.color,glyph:t.glyph,label:t.label,subClass:'stat-card__delta'});
    n.card.id='live-kpi-'+t.id;n.card.classList.add('live-kpi');$('live-layout').append(n.card);liveCards.set(t.id,n);
  }
  // Card a indicatore (gauges.js, GUI-047): stile scelto dalla card stessa, salvato nel browser.
  const liveGauges=window.WaveGauges?[['speed','Tachimetro','fa-gauge-high','c3'],['rpm','Contagiri','fa-gauge-simple-high','c4']].map(([kind,label,glyph,color])=>{
    const g=new WaveGauges.Gauge({kind,id:'live-gauge-'+kind,label,glyph,color});$('live-layout').append(g.card);return g;}):[];
  const liveBoard={set(id,{text,unit='',sub,stale=false}){
    const n=liveCards.get(id);if(!n)return;
    n.value.textContent=text??'—';n.unit.textContent=unit;if(sub!==undefined)n.sub.textContent=sub;n.card.classList.toggle('is-stale',!!stale);}};
  // Griglia di pagina personalizzabile (WaveLayoutGrid). «Stato del sistema» è condivisa con Ultimo viaggio: live-home la sposta tra le viste.
  const LIVE_LAYOUT=[
    {id:'gauge_speed',el:'live-gauge-speed',label:'Tachimetro',glyph:'fa-gauge-high',group:'Card · Indicatori',x:0,y:3,w:6,h:6,minW:3,minH:4,off:true},
    {id:'gauge_rpm',el:'live-gauge-rpm',label:'Contagiri',glyph:'fa-gauge-simple-high',group:'Card · Indicatori',x:6,y:3,w:6,h:6,minW:3,minH:4,off:true},
    ...LIVE_TILES.map((t,n)=>({id:'kpi-'+t.id,el:'live-kpi-'+t.id,label:t.label,glyph:t.glyph,group:'Card · '+t.group,x:(n%4)*3,y:3+2*Math.floor(n/4),w:3,h:2,minW:2,minH:2,off:n>=5&&!t.show})),
    {id:'trip_head',el:'live-trip-head',label:'Titolo del viaggio',glyph:'fa-flag-checkered',group:'Viaggio',x:0,y:0,w:12,h:3,minW:3,minH:2},
    {id:'map',el:'map-panel',label:'Mappa',glyph:'fa-map',group:'Viaggio',x:0,y:7,w:8,h:11,minW:3,minH:4},
    {id:'fuel',el:'vehicle-fuel',label:'Livello carburante',glyph:'fa-gas-pump',group:'Veicolo',x:8,y:7,w:4,h:4},
    {id:'drive_mode',el:'vehicle-drive-mode',label:'Modalità di guida',glyph:'fa-sliders',group:'Veicolo',x:8,y:11,w:4,h:2},
    {id:'car3d',el:'vehicle-car3d',label:'Modello 3D',glyph:'fa-car-side',group:'Veicolo',x:8,y:13,w:4,h:5,minH:3},
    {id:'belts',el:'vehicle-belts',label:'Cinture',glyph:'fa-shield-halved',group:'Veicolo',x:0,y:18,w:3,h:4},
    {id:'doors',el:'vehicle-doors',label:'Sportelli e bagagliaio',glyph:'fa-door-open',group:'Veicolo',x:3,y:18,w:3,h:4},
    {id:'lights',el:'vehicle-lights',label:'Luci',glyph:'fa-lightbulb',group:'Veicolo',x:6,y:18,w:3,h:4},
    {id:'lanes',el:'vehicle-lanes',label:'Linee di corsia',glyph:'fa-road',group:'Veicolo',x:9,y:18,w:3,h:4},
    {id:'provenance',el:'vehicle-provenance',label:'Origine e qualità dei dati',glyph:'fa-circle-info',group:'Veicolo',x:0,y:22,w:12,h:2,minH:1},
    {id:'health',el:'system-health',label:'Stato del sistema',glyph:'fa-heart-pulse',group:'Sistema',x:0,y:24,w:12,h:4,minH:2,movable:()=>!$('last-trip-view').contains($('system-health'))},
    {id:'telemetry',el:'live-telemetry',label:'Misure in tempo reale',glyph:'fa-gauge-high',group:'Misure',x:0,y:28,w:12,h:30,minW:3,minH:4},
    {id:'maneuvers',el:'maneuver-panel',label:'Manovre di guida',glyph:'fa-triangle-exclamation',group:'Misure',x:0,y:58,w:12,h:13,minW:3,minH:4},
    {id:'chart',el:'live-data-panel',label:'Andamento',glyph:'fa-chart-line',group:'Dati',x:0,y:71,w:6,h:12,minW:3,minH:3},
    {id:'signals',el:'live-signals',label:'Tutti i segnali',glyph:'fa-table-list',group:'Dati',x:6,y:71,w:6,h:12,minW:3,minH:3},
    {id:'diagnostics',el:'diagnostics',label:'Diagnostica',glyph:'fa-stethoscope',group:'Dati',x:0,y:83,w:12,h:5,minW:3,minH:1}];
  const layout=new WaveLayoutGrid.LayoutGrid({key:'live',container:$('live-layout'),catalog:LIVE_LAYOUT,links:'.live-section-nav a[href^="#"]'});
  const chart=new WaveCharts.LiveChart($('trend-chart'));
  // Valori delle card aggiunte dall'utente; le misure usano la stessa qualità/freschezza del resto della pagina.
  function updateTiles(ctx){
    const {trip,elapsed,online,battery,gps,network,fuelLevel}=ctx;
    const num=(v,d)=>Number.isFinite(v)?format(v,d):'—';
    const metric=(id,name,unit,digits)=>{const m=M.metric(state.record,name),q=M.quality(m,elapsed,online);
      liveBoard.set(id,{text:num(q.value,digits),unit,stale:!q.fresh,sub:`${q.label}${m&&q.age!==null?' · '+M.formatDuration(q.age):''}`});};
    const batt=(id,name,unit,digits)=>{const m=M.batteryMeasurement(state.record,name);
      liveBoard.set(id,{text:num(m?.value,digits),unit,stale:!battery.fresh,sub:`${battery.label}${battery.age===null?'':' · '+M.formatDuration(battery.age)}`});};
    for(const g of liveGauges){const q=M.quality(M.metric(state.record,g.kind),elapsed,online);
      g.set({value:q.value,stale:!q.fresh});}
    metric('rpm','rpm','giri/min',0);metric('temp','temp','°C',1);metric('fuel_l','fuel','L',1);metric('range','range','km',0);
    {const m=M.metric(state.record,'gear'),q=M.quality(m,elapsed,online);
      liveBoard.set('gear',{text:q.value===null?'—':`codice ${q.value}`,stale:!q.fresh,sub:q.label});}
    {const g=M.quality(M.metric(state.record,'gear'),elapsed,online),r=M.quality(M.metric(state.record,'rpm'),elapsed,online),s=M.quality(M.metric(state.record,'speed'),elapsed,online);
      const fresh=g.fresh&&r.fresh&&s.fresh,a=M.gearAdvice(g.value,fresh?r.value:null,fresh?s.value:null);
      liveBoard.set('gear_advice',{text:a.gear===null?'—':a.arrow?`${a.gear} → ${a.advised} ${a.arrow==='up'?'▲':'▼'}`:String(a.gear),stale:!g.fresh,
        sub:a.gear===null?g.label:a.arrow?`Consigliata ${a.advised} · dedotta da giri/velocità`:fresh?'Nessun consiglio · dedotto da giri/velocità':'Consiglio non disponibile · giri o velocità non aggiornati'});}
    batt('battery_soc','battery_soc','%',1);batt('battery_voltage','battery_voltage','V',3);batt('battery_rate','battery_rate','%/h',1);
    liveBoard.set('trip_l100',{text:num(trip.consumptionL100,1),unit:'L/100 km',stale:!trip.fuelFresh,sub:trip.consumptionL100===null?'Distanza e carburante non confrontabili':'Media del viaggio · modello non validato'});
    liveBoard.set('fuel_pct',{text:num(fuelLevel.percent,0),unit:'%',stale:!fuelLevel.fresh,sub:`${fuelLevel.label}${fuelLevel.age===null?'':' · '+M.formatDuration(fuelLevel.age)}`});
    liveBoard.set('mode',{text:trip.mode,sub:trip.modeLabel,stale:!online});
    liveBoard.set('driver_belt',{text:trip.driverBelt.split(' · ')[0],sub:trip.driverBelt,stale:/offline|scadut|non osservato/i.test(trip.driverBelt)});
    liveBoard.set('passenger_belt',{text:trip.passengerBelt.split(' · ')[0],sub:trip.passengerBelt,stale:/offline|scadut|non osservato/i.test(trip.passengerBelt)});
    liveBoard.set('gps',{text:gps.label,sub:gps.detail,stale:!!gps.muted});
    liveBoard.set('network',{text:network.label,sub:network.detail,stale:!!network.muted});
    {const hd=M.deviceHealth(state.record,elapsed,online),e=hd.esp,sub=(f)=>`${f.label}${f.age===null?'':' · '+M.formatDuration(f.age)}`;
      const kb=v=>num(v/1024,0),mb=v=>num(v/1048576,1),pct=v=>Number.isFinite(v)?`${format(v,1)} %`:'—';
      const espSet=(id,text,unit,subText)=>liveBoard.set(id,{text,unit,stale:!hd.present||!online,sub:subText??hd.espLabel});
      liveBoard.set('fw_version',{text:hd.firmware??'—',stale:!hd.firmware||!online,sub:hd.firmware?'Build del firmware in esecuzione':'Non comunicata dal firmware'});
      espSet('esp_temp',num(e?.temperature_c,1),'°C',e?.temperature_c===null||e?.temperature_c===undefined?'Sensore non disponibile':`Sensore interno del chip · ${hd.espLabel}`);
      espSet('cpu0',num(e?.cpu_load_core0_pct,1),'%',e?.cpu_load_core0_pct===null||e?.cpu_load_core0_pct===undefined?'In attesa del primo campione':`Frequenza ${e.cpu_freq_mhz??'—'} MHz · ${hd.espLabel}`);
      espSet('cpu1',num(e?.cpu_load_core1_pct,1),'%',e?.cpu_load_core1_pct===null||e?.cpu_load_core1_pct===undefined?'In attesa del primo campione':`Frequenza ${e.cpu_freq_mhz??'—'} MHz · ${hd.espLabel}`);
      espSet('esp_heap',e?kb(e.heap_free):'—','KB',e?`Usata ${pct(e.heap_used_pct)} · minimo ${kb(e.heap_min_free)} KB · blocco max ${kb(e.heap_largest_block)} KB`:undefined);
      espSet('esp_psram',e&&e.psram_total?mb(e.psram_free):'—','MB',e?(e.psram_total?`Usata ${pct(e.psram_used_pct)} · totale ${mb(e.psram_total)} MB`:'PSRAM assente'):undefined);
      espSet('esp_flash',e?pct(e.flash_app_used_pct).replace(' %',''):'—','%',e?`Immagine ${kb(e.app_image_size)} KB di ${kb(e.app_partition_size)} KB · chip ${mb(e.flash_size)} MB`:undefined);
      espSet('esp_reset',hd.resetReason??'—','',hd.present?`Causa dell’ultimo avvio · ${hd.espLabel}`:undefined);
      liveBoard.set('sim_supply',{text:num(hd.supply.value,3),unit:'V',stale:!hd.supply.fresh,sub:sub(hd.supply)});
      liveBoard.set('sim_temp',{text:num(hd.temperature.value,0),unit:'°C',stale:!hd.temperature.fresh,sub:sub(hd.temperature)});}
  }
  const customizer=new WaveDashboard.Customizer({getState:()=>state,onChange:()=>{refreshStatus();drawChart();}});
  const windowSize=()=>customizer.preferences.window;
  const sparkDefinitions=[['rpm','Regime · giri/min','#4272d7'],['temp','Temperatura · °C','#f97316'],
    ['fuel','Carburante · L','#11998e'],['range','Autonomia · km','#ec4899'],
    ['mobile','RSSI · dBm (misure e limiti ≥/≤)','#11998e'],['gps','Satelliti usati con fix valido','#4272d7'],
    ['battery_soc','Batteria ESP · %','#11998e'],['battery_voltage','Tensione batteria · V','#4272d7'],['battery_rate','Variazione SOC · %/h','#f97316']];
  const sparks=new Map(sparkDefinitions.map(([name,label,color])=>[name,new WaveCharts.Sparkline($(`spark-${name}`),color,name==='gps')]));
  function drawSparks(){
    for(const [name,fallback] of sparkDefinitions){
      const unit={rpm:'giri/min',temp:'°C',fuel:'L',range:'km',mobile:'dBm'}[name];
      const label=state.widgetLabels[name]?state.widgetLabels[name]+(unit?' · '+unit:''):fallback;
      if(!customizer.preferences.widgets.includes('builtin:'+name)){sparks.get(name).destroy();continue;}
      let records=state.history.slice(-windowSize());
      if(name==='mobile')records=records.map((r,i)=>({...r,_gap:r._gap||i>0&&r.mobile_network?.connection?.technology!==records[i-1].mobile_network?.connection?.technology}));
      const data=WaveCharts.series(records,r=>M.widgetMeasurement(r,name),windowSize());
      const available=sparks.get(name).update(data,label);
      text(`spark-${name}-status`,`${label} · ${data.count} campioni / ${records.length}${sparks.get(name).chart?.data.datasets[0].data.some(p=>p.reconstructed)&&data.count?' · rosso: tratto ricostruito':''}${data.count?'':' · serie non disponibile'}${available?'':' · grafico non disponibile'}`);
      const rows=$(`spark-${name}-rows`);
      if($(`spark-${name}-samples`).open)rows.replaceChildren(...data.rows.map(p=>{
        const row=node('tr');row.append(node('td','',new Date(p.time).toLocaleTimeString('it-IT')),node('td','',`${p.value===null?'—':(p.relation==='AT_LEAST'?'≥ ':p.relation==='AT_MOST'?'≤ ':'')+format(p.value,2)}${p.gap?' · gap':''}`));return row;
      }));else if(rows.children.length)rows.replaceChildren();
    }
  }
  for(const [name] of sparkDefinitions)$(`spark-${name}-samples`).addEventListener('toggle',()=>{if(!suspended)drawSparks();});
  function drawChart() {
    drawSparks();
    customizer.update(age(),online(),true);
    const data=WaveCharts.series(state.history,selected,windowSize());
    const label=$('chart-signal').selectedOptions?.[0]?.textContent||'';
    const available=chart.update(data,label);
    text('chart-status',`${data.count} campioni validi / ${data.rows.length} ricevuti; ultimi ${windowSize()} publish; ${label}; tempo di ricezione${available?'':' ; grafico non disponibile'}`);
    $('chart-samples')?.replaceChildren(...data.rows.map(p=>{
      const row=node('tr');
      for(const value of [new Date(p.time).toLocaleTimeString('it-IT'),p.value===null?'\u2014':format(p.value,2),`${M.QUALITY[p.quality]||'qualita sconosciuta'}${p.gap?' ; gap':''}`])row.append(node('td','',value));
      return row;
    }));
  }
  function reset(deviceId=state.deviceId) {
    $('retry-toast').hidden=true;
    clearTimeout(timer);closeStream();activeRequest?.abort();activeRequest=null;state.generation++;state.deviceId=deviceId;
    state.snapshot=null;state.record=null;state.announcedBoot='';state.history=[];state.ageBase=0;state.at=performance.now();state.renderedKey='';state.page=0;
    clocks.reset();retiredContexts.clear();animations.clear();for(const c of cards.values())delete c.value.dataset.value;
    for(const name of ['speed','rpm','temp','fuel','range','gear'])if($(`summary-${name}`))delete $(`summary-${name}`).dataset.value;
    for(const id of ['trip-distance','trip-consumption','trip-consumption-l100','fuel-percent','fuel-liters'])if($(id))delete $(id).dataset.value;
    route.reset();render(true);
    if(typeof CustomEvent==='function')document.dispatchEvent?.(new CustomEvent('wave:devicechange',{detail:{device_id:deviceId}}));
  }
  function applyHealth(h,generation) {
    if(generation!==state.generation)return;
    state.backend=h;state.backendAt=performance.now();text('backend-status',M.backendStatus(h));diagnostic('backend-health',[['HTTP / MQTT',h]]);
  }
  // Un solo EventSource per browser e dispositivo: la scheda che ottiene il lock lo apre e ritrasmette alle altre (BroadcastChannel);
  // le altre aspettano in coda e subentrano se quella si chiude. Un browser concede 6 connessioni per sito e ogni Live ne teneva una.
  // Senza Web Locks (pagina non sicura, browser vecchio) ogni scheda apre il suo stream come prima.
  const SHARE_PREFIX='wave-live-stream:',SHARE_SILENCE_MS=7000;
  let shared=null;
  function closeStream() {
    clearTimeout(streamRetry);streamRetry=null;streamLive=false;
    if(stream){stream.onmessage=stream.onerror=null;stream.close();stream=null;}
    if(shared){const join=shared;shared=null;clearInterval(join.watch);join.cancelled=true;join.abort.abort();join.release?.();join.channel.close();}
  }
  function onStreamSnapshot(data,generation) {
    if(generation!==state.generation)return;
    try{receive(JSON.parse(data));streamLive=true;clearTimeout(timer);text('error-status','');}
    catch(e){text('error-status',`Dati Live non disponibili · ${e.message}`);}
  }
  function onStreamHealth(data,generation) {try{applyHealth(JSON.parse(data),generation);}catch(e){}}
  function openOwnStream(channel) {
    const generation=state.generation;
    const source=stream=new EventSource(`/devices/${encodeURIComponent(state.deviceId)}/live/stream`);
    source.addEventListener('snapshot',event=>{channel?.postMessage({kind:'snapshot',data:event.data});onStreamSnapshot(event.data,generation);});
    source.addEventListener('health',event=>{channel?.postMessage({kind:'health',data:event.data});onStreamHealth(event.data,generation);});
    source.onerror=()=>{
      // Stream non disponibile (503, rete, riavvio): chiudi e torna al polling, poi riprova.
      if(stream!==source)return;
      closeStream();poll();
      streamRetry=setTimeout(()=>{streamRetry=null;openStream();},5000);
    };
  }
  function openStream() {
    if(typeof EventSource!=='function'||stream||shared||suspended||document.hidden||!state.deviceId)return;
    if(!globalThis.navigator?.locks||typeof BroadcastChannel!=='function'){openOwnStream(null);return;}
    const generation=state.generation,name=SHARE_PREFIX+state.deviceId,channel=new BroadcastChannel(name);
    const join=shared={channel,abort:new AbortController(),release:null,cancelled:false,lastHeard:performance.now(),watch:0};
    channel.onmessage=event=>{
      if(generation!==state.generation||shared!==join)return;
      join.lastHeard=performance.now();
      if(event.data?.kind==='snapshot')onStreamSnapshot(event.data.data,generation);
      else if(event.data?.kind==='health')onStreamHealth(event.data.data,generation);
    };
    // A follower that hears nothing for too long (leader stuck, stream failing) goes back to polling until the stream is back.
    join.watch=setInterval(()=>{if(!stream&&streamLive&&performance.now()-join.lastHeard>SHARE_SILENCE_MS){streamLive=false;poll();}},1000);
    navigator.locks.request(name,{signal:join.abort.signal},()=>{
      if(join.cancelled||shared!==join)return undefined;
      return new Promise(resolve=>{join.release=resolve;openOwnStream(channel);});
    }).catch(()=>{});
  }
  function connect() {poll();openStream();}
  async function poll() {
    if(suspended||!state.deviceId||activeRequest)return;
    clearTimeout(timer);const controller=new AbortController(),generation=state.generation,userRequested=manualRetry;activeRequest=controller;feedback();
    try{const snapshot=await requestJson(`/devices/${encodeURIComponent(state.deviceId)}/live`,controller.signal);
      if(generation!==state.generation)return;const accepted=receive(snapshot);
      if(userRequested&&accepted){text('retry-message','Risposta Live ricevuta. Qualità ed età dei dati restano indicate nelle schede.');$('retry-toast').hidden=false;}
      if(performance.now()-state.backendAt>=10000){state.backendAt=performance.now();
        requestJson('/health',controller.signal).then(h=>applyHealth(h,generation)).catch(()=>{if(generation===state.generation)text('backend-status','Health non disponibile');});}
    }catch(e){if(generation===state.generation){text('error-status',`Dati Live non disponibili · ${e.name==='AbortError'?'timeout':e.message} · riprova`);refreshStatus();}}
    finally{if(activeRequest===controller){activeRequest=null;manualRetry=false;feedback();}if(generation===state.generation&&!document.hidden&&!suspended&&!streamLive)timer=setTimeout(poll,500);}
  }
  async function start() {
    (window.requestIdleCallback||(cb=>setTimeout(cb,200)))(car3dMount);
    if(started||suspended)return;started=true;const generation=state.generation,controller=new AbortController();startupRequest=controller;feedback();
    try{const results=await Promise.allSettled([requestJson('/devices?limit=100',controller.signal),requestJson('/dbc-catalog',controller.signal),requestJson('/health',controller.signal)]);
      if(generation!==state.generation)return;
      const devices=results[0].status==='fulfilled'?results[0].value.items:state.deviceId?[{device_id:state.deviceId}]:[];
      state.catalog=results[1].status==='fulfilled'?results[1].value.items:[];
      const labels=results[1].status==='fulfilled'?results[1].value:{};
      state.semanticLabels=labels.semantic_labels||{};state.widgetLabels=labels.widget_labels||{};
      for(const [name,label] of Object.entries(state.widgetLabels)){
        if(typeof label!=='string')continue;
        const title=$('widget-'+name)?.querySelector('h2');if(title)title.textContent=label;
        if(name==='speed')document.querySelector('.trip-speed-metric .trip-metric-label').textContent=label;
      }
      metadataFailed=results.some(r=>r.status==='rejected');
      state.backend=results[2].status==='fulfilled'?results[2].value:null;state.backendAt=performance.now();chartOptions();
      text('backend-status',M.backendStatus(state.backend));
      text('catalog-status',results[1].status==='rejected'?'Catalogo non disponibile; i segnali ricevuti restano visibili.':'');
      $('device-select').replaceChildren(...devices.map(d=>new Option(d.device_id,d.device_id)));
      const device=devices.find(d=>d.device_id===state.deviceId)||devices[0];
      if(!device){$('device-select').append(new Option('Nessun dispositivo',''));text('error-status',results[0].status==='rejected'?'Elenco dispositivi non disponibile. Riprova.':'Nessun dispositivo disponibile. Riprova dopo il primo publish.');render(true);return;}
      if(device.device_id!==state.deviceId)reset(device.device_id);$('device-select').value=state.deviceId;renderSignals();drawChart();connect();
    }finally{if(startupRequest===controller){startupRequest=null;started=false;manualRetry=false;feedback();}}
  }
  $('trip-title-edit').addEventListener('click',()=>editTitle(true));
  $('trip-title-cancel').addEventListener('click',()=>editTitle(false));
  $('trip-title-form').addEventListener('submit',saveTitle);
  $('trip-title-form').addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();editTitle(false);}});
  $('device-select').addEventListener('change',()=>{reset($('device-select').value);activeRequest=null;connect();});
  $('retry-button').addEventListener('click',()=>{if(activeRequest||startupRequest||suspended)return;$('retry-toast').hidden=true;text('retry-message','');manualRetry=true;if(!state.deviceId||metadataFailed)start();else connect();});
  $('retry-toast-close').addEventListener('click',()=>{$('retry-toast').hidden=true;($('retry-button').disabled?$('signal-search'):$('retry-button')).focus();});
  $('signal-search').addEventListener('input',()=>{state.search=$('signal-search').value.trim().toLocaleLowerCase('it');state.page=0;renderSignals();});
  $('show-missing').addEventListener('change',()=>{state.showMissing=$('show-missing').checked;state.page=0;renderSignals();});
  $('signal-previous').addEventListener('click',()=>{state.page=Math.max(0,state.page-1);renderSignals();});
  $('signal-next').addEventListener('click',()=>{state.page++;renderSignals();});
  $('chart-signal').addEventListener('change',()=>{chartSelection=$('chart-signal').value;drawChart();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(timer);closeStream();animations.clear();}else{refreshStatus();connect();}});
  window.addEventListener('pagehide',()=>{
    suspended=true;state.generation++;clearTimeout(timer);closeStream();activeRequest?.abort();activeRequest=null;
    $('retry-toast').hidden=true;
    startupRequest?.abort();startupRequest=null;started=false;manualRetry=false;feedback();
    animations.clear();if(animationFrame!==null)cancelAnimationFrame(animationFrame);animationFrame=null;
    chart.destroy();route.destroy();
    for(const spark of sparks.values())spark.destroy();
    customizer.destroy();
  });
  reduced.addEventListener?.('change',()=>{
    if(!reduced.matches)return;
    for(const [n,a] of animations){n.dataset.value=String(a.target);n.textContent=format(a.target,a.digits);}
    animations.clear();if(animationFrame!==null)cancelAnimationFrame(animationFrame);animationFrame=null;
  });
  window.addEventListener('pageshow',()=>{
    if(!suspended)return;suspended=false;
    customizer.resume();
    route=new LiveMap({container:$('trip-map'),status:$('map-status'),modeButton:$('map-mode'),request:requestJson});
    if(state.snapshot)route.setContext({deviceId:state.deviceId,bootId:String(state.snapshot.boot_id),tripNumber:state.snapshot.trip_number,generation:state.generation});
    refreshStatus();drawChart();if(state.deviceId)connect();else start().catch(e=>text('error-status',e.message));
  });
  window.LiveDashboard={state,poll,receive,render,refreshStatus,reset,start,get route(){return route;},chart,sparks,customizer,layout,cards,animations,sourceRows,drawChart};
  setInterval(()=>{if(!suspended&&!document.hidden)refreshStatus();},250);
  render(true);start().catch(e=>text('error-status',e.message));
})();
