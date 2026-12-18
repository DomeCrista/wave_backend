/* Webapp per il telefono (WI-145, ADR-0130): schermate Auto, Viaggi (+ dettaglio), Costi, Assistente, Altro (+ Notifiche).
   Legge le stesse API del sito; il service worker (/sw.js) la rende installabile, la apre offline con gli ultimi dati e mostra le push. */
(function(root){
  'use strict';
  const M=root.WaveAppModel,C=root.WaveCostsModel,Push=root.WavePushClient,Pet=root.WavePet,LM=root.LiveModel;
  const $=id=>document.getElementById(id);
  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
  const icon=name=>{const i=node('i',`fa-solid ${name}`);i.setAttribute('aria-hidden','true');return i;};
  const HISTORY_DAYS=[60,180,365];
  const state={device:null,route:M.route(location.hash),from:'auto',history:0,data:{},offline:false,trip:{},
    chat:{entries:[],busy:false},events:null,rules:null,push:null,car3d:null,car3dLoading:false,
    live:{snapshot:null,at:0,stream:null,poll:null,tick:null,track:{key:null,points:[],at:0,loading:false},mapSig:null},maps:{}};

  // ---- rete: ogni lettura sa se arriva dalla cache offline del service worker -------------------------------------
  function setOffline(offline){
    if(state.offline===offline)return;
    state.offline=offline;$('wapp-offline').hidden=!offline;document.body.classList.toggle('is-offline',offline);
    $('wapp-offline-text').textContent=navigator.onLine===false?'Sei offline: questi sono gli ultimi dati salvati':'Connessione lenta: questi sono gli ultimi dati salvati';
  }
  async function get(url){
    const response=await fetch(url,{cache:'no-store'});
    setOffline(response.headers.get('X-Wave-Offline')==='1');
    if(!response.ok){let body=null;try{body=await response.json();}catch{body=null;}throw Error(body?.error||`errore ${response.status}`);}
    return response.json();
  }
  async function send(method,url,body){
    const response=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
    let data=null;try{data=await response.json();}catch{data=null;}
    if(!response.ok)throw Error(data?.message||data?.error||`errore ${response.status}`);
    return data;
  }
  const settle=promise=>promise.then(value=>({ok:true,value}),error=>({ok:false,error}));
  const withDevice=url=>state.device?`${url}${url.includes('?')?'&':'?'}device=${encodeURIComponent(state.device)}`:url;
  function toast(text,error){
    const t=node('div',`wapp-toast${error?' is-error':''}`,text);t.setAttribute('role',error?'alert':'status');
    document.body.append(t);requestAnimationFrame(()=>t.classList.add('is-in'));
    setTimeout(()=>{t.classList.remove('is-in');setTimeout(()=>t.remove(),300);},2800);
  }

  // ---- caricamento ------------------------------------------------------------------------------------------------
  // Everything loads in parallel and each answer paints its own part at once: a slow request holds back only what depends on it.
  // The URLs are the same on every start (no device id, a day-aligned start date) so the service worker's saved copies match offline.
  function paintAll(){
    renderBadges();renderAuto();renderViaggi();renderCosti();renderAltroData();
    if(state.route.screen==='live'&&!state.live.stream&&!state.live.poll)startLive();
    if(state.route.screen==='notifiche')renderNotifiche();
  }
  async function loadAll(){
    const day=new Date();day.setHours(0,0,0,0);
    const from=day.getTime()-HISTORY_DAYS[state.history]*86400000;
    const jobs=[['car','/api/app/car'],['system','/api/system/status'],['forecast','/api/costs/forecast'],['summary',`/api/costs/summary?from=${from}&group=month`],
      ['maint','/api/maintenance/status'],['notes','/api/notifications?limit=40']];
    let ok=0;
    await Promise.all(jobs.map(([key,url])=>settle(get(url)).then(result=>{
      if(!result.ok)return;
      ok++;state.data[key]=result.value;
      if(key==='car')state.device=result.value.device_id;
      paintAll();
    })));
    if(!ok)setOffline(true);
  }
  let refreshing=null;
  const refresh=()=>refreshing||(refreshing=loadAll().finally(()=>{refreshing=null;}));

  // ---- Auto -------------------------------------------------------------------------------------------------------
  function renderAuto(){
    const {car,system,forecast,maint,summary}=state.data,now=Date.now();
    const status=M.carStatus(car,system,now);
    $('auto-hero').dataset.level=status.level;$('auto-hero').classList.toggle('is-driving',status.driving);
    $('auto-word').textContent=status.driving?'IN VIAGGIO':status.word;$('auto-line').textContent=status.line;
    renderTiles();
    const last=(summary?.trips||[])[0];
    $('auto-last').replaceChildren(last?tripItem(last):node('p','wapp-empty','Nessun viaggio recente.'));
    if(state.route.screen==='auto'){mountCar();syncDaylight();}
  }
  // ---- card della home: l'utente sceglie quali tenere (salvate su questo telefono) ----------------------------------
  const TILES_KEY='wave-home-tiles';
  function savedTiles(){try{const raw=localStorage.getItem(TILES_KEY);return raw===null?null:JSON.parse(raw);}catch{return null;}}
  const chosenTiles=()=>M.cleanTiles(savedTiles());
  function saveTiles(ids){try{localStorage.setItem(TILES_KEY,JSON.stringify(ids));}catch{/* senza storage resta la scelta di questa sessione */}state.tiles=ids;}
  function renderTiles(){
    const ids=state.tiles||(state.tiles=chosenTiles()),box=$('auto-tiles');
    const data={car:state.data.car,forecast:state.data.forecast,maint:state.data.maint,summary:state.data.summary,notes:state.data.notes};
    box.replaceChildren(...ids.map(id=>{
      const meta=M.TILES[id],c=M.tileContent(id,data,Date.now(),navigator.userAgent,{forecastView:C.forecastView});
      const tile=node(c.href&&!c.disabled?'a':'div',`wapp-tile${c.low?' is-low':''}`);tile.id=`tile-${id}`;
      if(c.href&&!c.disabled){tile.href=c.href;if(c.external){tile.target='_blank';tile.rel='noopener';}}
      if(c.disabled)tile.setAttribute('aria-disabled','true');
      if(c.level)tile.dataset.level=c.level;
      const label=node('span','wapp-tile__label');label.append(icon(meta.glyph),document.createTextNode(` ${meta.label}`));
      const value=node('strong','wapp-tile__value',c.value);value.id=`tile-${id}-value`;
      const sub=node('span','wapp-tile__sub',c.sub);sub.id=`tile-${id}-sub`;
      tile.append(label,value,sub);
      if(c.percent!==undefined){const meter=node('span','wapp-meter'),bar=node('span','wapp-meter__bar');meter.setAttribute('aria-hidden','true');
        bar.style.width=c.percent==null?'0':`${Math.max(0,Math.min(100,c.percent))}%`;bar.id=`tile-${id}-bar`;meter.append(bar);tile.append(meter);}
      return tile;
    }));
  }
  let sheetOpener=null;
  function renderSheet(){
    const chosen=new Set(state.tiles||chosenTiles());
    $('sheet-list').replaceChildren(...Object.entries(M.TILES).map(([id,meta])=>{
      const li=node('li','wapp-switch-row'),text=node('span','wapp-switch-row__text');
      const title=node('strong');title.append(icon(meta.glyph),document.createTextNode(` ${meta.label}`));
      text.append(title,node('span','wapp-item__sub',meta.about));
      const input=node('input','wapp-switch');input.type='checkbox';input.checked=chosen.has(id);input.setAttribute('role','switch');input.setAttribute('aria-label',meta.label);input.dataset.tile=id;
      input.addEventListener('change',()=>{
        const now=state.tiles||chosenTiles();
        saveTiles(input.checked?[...now.filter(x=>x!==id),id]:now.filter(x=>x!==id));renderTiles();
      });
      li.append(text,input);return li;
    }));
  }
  function openSheet(open){
    $('wapp-sheet').hidden=!open;$('wapp-sheet-backdrop').hidden=!open;document.body.classList.toggle('has-sheet',open);
    if(open){sheetOpener=document.activeElement;renderSheet();$('sheet-close').focus();}else if(sheetOpener){sheetOpener.focus();sheetOpener=null;}
  }

  // The grey 208 GT of the hero, mounted once and only when the home screen is visible (three.js is heavy on a phone).
  function mountCar(){
    if(state.car3d||state.car3dLoading||!root.WaveCar208)return;
    state.car3dLoading=true;
    // The car reflects the real context: sun from the current time and the car's last position (sky, light, reflections, shadow),
    // high-quality reflections of the sky and the soft boxes, and the sun's shadow on the ground.
    root.WaveCar208.mount($('auto-car'),{quality:{render:'alta',lights:'media',shadows:'media',textures:'bassa',reflections:'alta',scenery:'off',wheelSpin:'limitata'}})
      .then(car=>{
        car.stage(true,true);car.setTime(carTime(),true);car.pose(.62,.2);state.car3d=car;$('auto-car').classList.add('is-ready');
        syncDaylight();
      })
      .catch(()=>{$('auto-car').dataset.state='unavailable';})
      .finally(()=>{state.car3dLoading=false;});
  }
  // Car light: with the dark theme the car is lit as in the evening, otherwise it follows the real sun.
  const carTime=()=>document.documentElement.dataset.theme==='dark'?'sera':'auto';
  // Place and time of the context: the car's last known position, else central Italy; the background gradient follows the daylight.
  function syncDaylight(){
    const car=state.data.car,pos=car?.parking||state.live.snapshot?.publish?.gps;
    const lat=Number(pos?.latitude),lon=Number(pos?.longitude),known=Number.isFinite(lat)&&Number.isFinite(lon);
    if(state.car3d&&known)state.car3d.update({position:{lat,lon}});
    const sun=root.WaveCar208?.solarPosition?root.WaveCar208.solarPosition(Date.now(),known?lat:42,known?lon:12):null;
    const phase=sun?M.daylight(sun.elevation):'day';
    document.body.dataset.daylight=phase;
    $('auto-hero').dataset.daylight=phase;
  }

  // ---- mappe (Leaflet, caricato solo quando serve; tile OSM dalla cache del backend) ----------------------------------
  let leafletLoading=null;
  function leaflet(){
    if(root.L)return Promise.resolve(root.L);
    return leafletLoading||(leafletLoading=new Promise((resolve,reject)=>{
      const css=document.createElement('link');css.rel='stylesheet';css.href='/gui/vendor/leaflet/leaflet.css';document.head.append(css);
      const script=document.createElement('script');script.src='/gui/vendor/leaflet/leaflet.js';
      script.onload=()=>resolve(root.L);script.onerror=()=>{leafletLoading=null;reject(Error('mappa non disponibile'));};document.head.append(script);
    }));
  }
  async function mapIn(id){
    if(state.maps[id])return state.maps[id];
    const L=await leaflet(),box=$(id);box.hidden=false;
    const map=L.map(box,{zoomControl:false,attributionControl:true,scrollWheelZoom:false,tap:true});
    L.tileLayer('/map/tiles/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);
    L.control.zoom({position:'bottomright'}).addTo(map);
    const layer=L.layerGroup().addTo(map);
    return (state.maps[id]={map,layer,L});
  }

  // ---- Live -------------------------------------------------------------------------------------------------------
  const LIVE_POLL_MS=2000;
  function liveStats(v){
    const items=[['Carburante',v.fuel?`${M.num(v.fuel.percent,0)} %`:'—',v.fuel?.liters!=null?`${M.num(v.fuel.liters,1)} L`:''],
      ['Autonomia',v.range!=null?`${M.num(v.range,0)} km`:'—',''],
      ['Consumo ora',v.trip?.rate!=null?`${M.num(v.trip.rate,1)} L/h`:'—','stima'],
      ['Temperatura',v.temp!=null?`${M.num(v.temp,1)} °C`:'—','esterna']];
    $('live-stats').replaceChildren(...items.map(([k,val,note])=>{const d=node('div');d.append(node('dt',undefined,k),node('dd',undefined,val));if(note)d.append(node('small',undefined,note));return d;}));
  }
  async function renderLive(){
    const snap=state.live.snapshot;
    $('live-empty').hidden=!!snap||!state.device;
    const v=M.liveView(snap,LM,Date.now(),snap?Date.now()-state.live.at:0);
    $('live-status').classList.toggle('is-online',v.online);$('live-status-text').textContent=snap?v.status:state.device?'In collegamento…':"Nessuna auto collegata";
    $('live-speed').textContent=v.speed==null?'—':String(v.speed);$('live-speed').classList.toggle('is-stale',!v.speedFresh);
    $('live-gear').textContent=v.gear==null?'—':String(v.gear);
    const advice=$('live-advice');advice.hidden=!v.advice;
    if(v.advice){advice.replaceChildren(icon(v.advice==='up'?'fa-arrow-up':'fa-arrow-down'),document.createTextNode(` ${v.advised}`));advice.dataset.dir=v.advice;}
    $('live-rpm-bar').style.width=`${v.rpmPercent}%`;$('live-rpm-bar').classList.toggle('is-high',v.rpm!=null&&v.rpm>=4500);
    $('live-rpm').textContent=v.rpm==null?'— giri/min':`${M.num(v.rpm,0)} giri/min`;
    liveStats(v);
    const t=v.trip;
    $('live-trip-title').textContent=t?.title||'—';
    const tripItems=[['Durata',t?.duration||'—'],['Distanza',t?.distanceKm!=null?`${M.num(t.distanceKm,1)} km`:'—'],
      ['Carburante',t?.liters!=null?`${M.num(t.liters,2)} L`:'—'],['Consumo',t?.l100!=null?`${M.num(t.l100,1)} L/100 km`:'—']];
    $('live-trip').replaceChildren(...tripItems.map(([k,val])=>{const d=node('div');d.append(node('dt',undefined,k),node('dd',undefined,val));return d;}));
    $('live-cabin').textContent=[t?.mode&&t.mode!=='Non disponibile'?`Modalità ${t.mode}`:null,v.doors,v.belts].filter(Boolean).join(' · ');
    await drawLiveMap(v,snap);
  }
  // Mappa Live come sul desktop: in viaggio il percorso fatto + la posizione attuale, da fermi l'ultima posizione (parcheggio).
  const TRACK_REFRESH_MS=15000,TRACK_PAGE=1000,TRACK_MAX=4000;
  async function loadTrack(key,boot,trip){
    const tr=state.live.track;
    if(tr.loading||tr.key===key&&Date.now()-tr.at<TRACK_REFRESH_MS)return false;
    tr.loading=true;
    try{
      const pts=[];
      for(let offset=0;offset<TRACK_MAX;offset+=TRACK_PAGE){
        const q=new URLSearchParams({boot_id:boot,trip_number:trip,limit:TRACK_PAGE,offset});
        const data=await get(`/devices/${encodeURIComponent(state.device)}/track?${q}`);
        const items=Array.isArray(data?.items)?data.items:[];
        for(const p of items){const lat=Number(p.latitude),lon=Number(p.longitude);
          if(p.fix_valid!==false&&p.latitude!=null&&p.longitude!=null&&Number.isFinite(lat)&&Number.isFinite(lon)&&(lat||lon))pts.push([lat,lon]);}
        if(items.length<TRACK_PAGE)break;
      }
      tr.key=key;tr.points=pts;tr.at=Date.now();return true;
    }catch{tr.key=key;tr.at=Date.now();return false;}finally{tr.loading=false;}
  }
  async function drawLiveMap(v,snap){
    const parking=state.data.car?.parking,boot=snap?.boot_id,trip=snap?.trip_number;
    const driving=!!(v.online&&v.position&&boot!=null&&trip!=null);
    const key=driving?`${boot}/${trip}`:'park';
    if(driving){
      const tr=state.live.track;
      if(tr.key!==key){tr.key=null;tr.points=[];}
      loadTrack(key,boot,trip).then(ok=>{if(ok&&state.route.screen==='live')drawLiveMap(v,snap);});
    }
    const here=v.position?[v.position.lat,v.position.lon]:null,park=parking&&Number.isFinite(Number(parking.latitude))&&Number.isFinite(Number(parking.longitude))?[Number(parking.latitude),Number(parking.longitude)]:null;
    const track=driving?state.live.track.points:[];
    const last=driving?here:(park||here);
    if(!last)return;
    const sig=`${key}|${track.length}|${last.join(',')}`;
    if(state.live.mapSig===sig)return;
    try{
      const m=await mapIn('live-map');
      if(state.route.screen!=='live')return;
      state.live.mapSig=sig;
      m.layer.clearLayers();
      const line=[...track];
      if(driving&&(!line.length||line[line.length-1][0]!==last[0]||line[line.length-1][1]!==last[1]))line.push(last);
      if(line.length>1)m.L.polyline(line,{color:'#4272d7',weight:5,opacity:.9,lineJoin:'round'}).addTo(m.layer);
      if(driving&&line.length>1)m.L.circleMarker(line[0],{radius:6,color:'#fff',weight:2,fillColor:'#11998e',fillOpacity:1}).addTo(m.layer);
      m.L.circleMarker(last,{radius:9,color:'#fff',weight:3,fillColor:driving?'#4272d7':'#dc2626',fillOpacity:1}).addTo(m.layer).bindTooltip(driving?'Posizione attuale':'Ultima posizione');
      m.map.invalidateSize();
      if(m.viewKey!==key||(line.length>1&&!m.fitted&&driving)){
        if(driving&&line.length>1){m.map.fitBounds(m.L.latLngBounds(line),{padding:[24,24],maxZoom:17});m.fitted=true;}
        else{m.map.setView(last,16);m.fitted=false;}
        m.viewKey=key;
      }else if(!m.map.getBounds().contains(last))m.map.panTo(last);
    }catch{$('live-map').hidden=true;}
  }
  function onSnapshot(snapshot){state.live.snapshot=snapshot;state.live.at=Date.now();if(state.route.screen==='live')renderLive();}
  async function pollLive(){
    if(!state.device)return;
    try{onSnapshot(await get(`/devices/${encodeURIComponent(state.device)}/live`));}catch{/* nessun dato: resta l'ultimo */}
  }
  function startLive(){
    stopLive();
    if(!state.device){renderLive();return;}
    renderLive();
    // Same stream as the desktop Live (SSE); if it cannot open, a light poll every 2 s.
    if(typeof EventSource==='function'){
      const source=new EventSource(`/devices/${encodeURIComponent(state.device)}/live/stream`);
      source.addEventListener('snapshot',e=>{try{onSnapshot(JSON.parse(e.data));}catch{/* evento malformato */}});
      source.onerror=()=>{source.close();if(state.live.stream===source){state.live.stream=null;if(!state.live.poll){pollLive();state.live.poll=setInterval(pollLive,LIVE_POLL_MS);}}};
      state.live.stream=source;
    }else{pollLive();state.live.poll=setInterval(pollLive,LIVE_POLL_MS);}
    pollLive();
    state.live.tick=setInterval(()=>{if(state.route.screen==='live')renderLive();},1000);
  }
  function stopLive(){
    state.live.stream?.close();state.live.stream=null;
    clearInterval(state.live.poll);state.live.poll=null;clearInterval(state.live.tick);state.live.tick=null;
  }

  // ---- Viaggi -----------------------------------------------------------------------------------------------------
  function tripItem(t){
    const row=M.tripRow(t),a=node('a','wapp-item');a.href=`#viaggio/${row.id}`;
    const main=node('span','wapp-item__main');main.append(node('strong',undefined,row.title),node('span','wapp-item__sub',`${row.time} · ${row.duration}${row.consumption?` · ${row.consumption}`:''}`));
    const side=node('span','wapp-item__side');side.append(node('strong',undefined,row.km),node('span','wapp-item__sub',row.cost||''));
    a.append(main,side,icon('fa-chevron-right wapp-item__go'));return a;
  }
  function renderViaggi(){
    const trips=state.data.summary?.trips;if(!trips)return;
    const groups=M.groupTrips(trips,Date.now()),list=$('viaggi-list');
    list.replaceChildren(...groups.map(g=>{const box=node('div','wapp-day');box.append(node('h2','wapp-section-title',g.label));
      const items=node('div','wapp-list');items.append(...g.items.map(tripItem));box.append(items);return box;}));
    $('viaggi-empty').hidden=trips.length>0;$('viaggi-more').hidden=state.history>=HISTORY_DAYS.length-1;
  }
  const STYLES=[['calm','Calma','fa-leaf'],['normal','Normale','fa-face-smile'],['sporty','Sportiva','fa-bolt']];
  async function renderViaggio(id){
    const t=(state.data.summary?.trips||[]).find(x=>x.trip_id===id);
    $('viaggio-title').textContent=t?.title||`Viaggio ${id}`;
    $('viaggio-when').textContent=t?new Date(t.start_ms).toLocaleString('it-IT',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}):'';
    $('viaggio-full').href=`/trip?${new URLSearchParams({...(state.device?{device:state.device}:{}),trip:id})}`;
    $('viaggio-route').replaceChildren(node('div','wapp-skel wapp-skel--route'));$('viaggio-route').hidden=false;
    if(state.maps['viaggio-map'])state.maps['viaggio-map'].layer.clearLayers();
    $('viaggio-ai').hidden=true;
    const stats=(o)=>{
      const items=[['Distanza',t?M.tripRow(t).km:'—'],['Durata',t?M.duration(t.duration_min):'—'],
        ['Velocità media',o?.speed_mean_kmh!=null?`${M.num(o.speed_mean_kmh,0)} km/h`:'—'],['Velocità max',o?.speed_max_kmh!=null?`${M.num(o.speed_max_kmh,0)} km/h`:'—'],
        ['Consumo',o?.fuel?.l_per_100km!=null?`${M.num(o.fuel.l_per_100km,1)} L/100 km`:t?.l_per_100km!=null?`${M.num(t.l_per_100km,1)} L/100 km`:'—'],['Costo',t?.cost!=null?M.eur(t.cost):'—']];
      $('viaggio-stats').replaceChildren(...items.flatMap(([k,v])=>{const d=node('div');d.append(node('dt',undefined,k),node('dd',undefined,v));return [d];}));
    };
    stats(null);renderStyle(id,null);
    if(!state.device)return;
    const base=`/driving/devices/${encodeURIComponent(state.device)}/trips/${id}`;
    const [overview,ai,style]=await Promise.all([settle(get(`${base}/overview`)),
      settle(get(`/api/insights/devices/${encodeURIComponent(state.device)}/trips/${id}/ai`)),settle(get(`${base}/style`))]);
    if(state.route.screen!=='viaggio'||state.route.id!==id)return;
    stats(overview.ok?overview.value:null);
    const paths=overview.ok?(overview.value.route?.paths||[]).filter(p=>p&&p.length>1):[];
    if(!overview.ok)$('viaggio-route').replaceChildren(node('p','wapp-empty',`Percorso non disponibile: ${overview.error.message}`));
    else if(!paths.length)$('viaggio-route').replaceChildren(node('p','wapp-empty','Nessuna posizione GPS registrata in questo viaggio.'));
    if(paths.length&&await drawTripMap(paths))return finishViaggio(id,ai,style);
    const shape=overview.ok?M.routePath(overview.value.route?.paths,320,200):null;
    if(shape){
      const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 320 200');svg.setAttribute('role','img');svg.setAttribute('aria-label','Percorso del viaggio');
      const path=document.createElementNS(ns,'path');path.setAttribute('d',shape.d);path.setAttribute('class','wapp-route__line');
      const dot=(p,cls)=>{const c=document.createElementNS(ns,'circle');c.setAttribute('cx',p[0]);c.setAttribute('cy',p[1]);c.setAttribute('r','6');c.setAttribute('class',cls);return c;};
      svg.append(path,dot(shape.start,'wapp-route__start'),dot(shape.end,'wapp-route__end'));$('viaggio-route').replaceChildren(svg);
    }else if(overview.ok&&paths.length)$('viaggio-route').replaceChildren(node('p','wapp-empty','Percorso GPS non disponibile.'));
    finishViaggio(id,ai,style);
  }
  async function drawTripMap(paths){
    try{
      const m=await mapIn('viaggio-map');
      if(state.route.screen!=='viaggio')return true;
      m.layer.clearLayers();
      const lines=paths.map(p=>p.map(([lon,lat])=>[lat,lon]));
      const line=m.L.polyline(lines,{color:'#4272d7',weight:5,opacity:.9,lineJoin:'round'}).addTo(m.layer);
      const first=lines[0][0],last=lines[lines.length-1][lines[lines.length-1].length-1];
      m.L.circleMarker(first,{radius:7,color:'#fff',weight:2,fillColor:'#11998e',fillOpacity:1}).addTo(m.layer).bindTooltip('Partenza');
      m.L.circleMarker(last,{radius:7,color:'#fff',weight:2,fillColor:'#dc2626',fillOpacity:1}).addTo(m.layer).bindTooltip('Arrivo');
      m.map.invalidateSize();m.map.fitBounds(line.getBounds(),{padding:[24,24]});
      $('viaggio-route').hidden=true;$('viaggio-map').hidden=false;
      return true;
    }catch{$('viaggio-map').hidden=true;return false;}
  }
  function finishViaggio(id,ai,style){
    if(state.route.screen!=='viaggio'||state.route.id!==id)return;
    if(ai.ok&&ai.value.insight?.output){
      const out=ai.value.insight.output,box=$('viaggio-ai');
      const head=node('h2','wapp-card__title');head.append(icon('fa-robot'),document.createTextNode(' Assistente'));
      box.replaceChildren(head,node('p','wapp-ai__summary',out.summary));
      if(out.driving?.comment)box.append(node('p','wapp-note',out.driving.comment));
      if(out.coaching?.focus)box.append(node('p','wapp-ai__coach',`Su cosa lavorare: ${out.coaching.focus}`));
      if(out.tip)box.append(node('p','wapp-ai__tip',out.tip));
      const by=ai.value.insight.model;if(by)box.append(node('p','wapp-note',`Scritto da ${window.WaveModelLabel?.label(by)||by}`));
      box.hidden=false;
    }
    renderStyle(id,style.ok?style.value:null);
  }
  function renderStyle(id,current){
    const box=$('viaggio-style');
    box.replaceChildren(...STYLES.map(([value,label,glyph])=>{
      const b=node('button');b.type='button';b.append(icon(glyph),document.createTextNode(` ${label}`));
      b.setAttribute('aria-pressed',String(current?.style===value));
      b.addEventListener('click',async()=>{
        const next=current?.style===value?null:value;
        try{current=await send('POST',`/driving/devices/${encodeURIComponent(state.device)}/trips/${id}/style`,{style:next,note:current?.note||''});renderStyle(id,current);toast(next?'Giudizio salvato':'Giudizio tolto');}
        catch(e){toast(`Non salvato: ${e.message}`,true);}
      });return b;}));
    $('viaggio-style-note').textContent='Il tuo giudizio aiuta a tarare il punteggio di guida.';
  }

  // ---- Costi ------------------------------------------------------------------------------------------------------
  function renderCosti(){
    const f=state.data.forecast;
    if(f){
      const v=C.forecastView(f);
      $('costi-sub').textContent=v.title.replace('Previsione di ','');$('costi-value').textContent=v.headline;$('costi-range').textContent=v.range;
      const spent=f.actual?.cost,total=f.forecast?.cost,hasChart=!!v.chart;
      $('costi-eyebrow').textContent=f.forecast?'Previsione a fine mese':'Speso finora questo mese';
      // Progress bar and chart only when there is a forecast to show: without them the card must not keep empty space.
      $('costi-progress-box').hidden=!hasChart;$('costi-chart').hidden=!hasChart;$('costi-legend').hidden=!hasChart;
      $('costi-progress').style.width=spent!=null&&total?`${Math.min(100,spent/total*100)}%`:'0';
      $('costi-kpis').replaceChildren(...v.kpis.map(k=>{const d=node('div');d.append(node('dt',undefined,k.label),node('dd',undefined,k.value),node('small',undefined,k.note));return d;}));
      $('costi-note').textContent=v.note;
      drawSpark(v.chart);
    }
    const refuels=[...(state.data.summary?.refuels||[])].reverse().slice(0,8);
    $('costi-refuels').replaceChildren(...refuels.map(refuelItem));$('costi-refuels-empty').hidden=refuels.length>0||!state.data.summary;
  }
  function drawSpark(chart){
    const svg=$('costi-chart'),ns='http://www.w3.org/2000/svg';svg.replaceChildren();
    if(!chart)return;
    const values=[...chart.actual,...chart.projected].filter(v=>v!=null),max=Math.max(...values,1)*1.08;
    const line=(points,cls)=>{const p=document.createElementNS(ns,'polyline');p.setAttribute('points',points);p.setAttribute('class',cls);return p;};
    for(const pts of M.linePoints(chart.projected,320,110,max))svg.append(line(pts,'wapp-spark__projected'));
    for(const pts of M.linePoints(chart.actual,320,110,max))svg.append(line(pts,'wapp-spark__actual'));
  }
  function refuelItem(r){
    const box=node('div','wapp-item wapp-item--static');
    const main=node('span','wapp-item__main');
    main.append(node('strong',undefined,[r.brand,r.station_name].filter(Boolean).join(' · ')||'Rifornimento'),
      node('span','wapp-item__sub',`${new Date(r.occurred_ms).toLocaleDateString('it-IT',{day:'numeric',month:'short'})} · ${M.num(r.litres,1)} L${r.price_eur_l!=null?` a ${M.num(r.price_eur_l,3)} €/L`:''}`));
    const side=node('span','wapp-item__side');side.append(node('strong',undefined,M.eur(r.cost)));
    if(r.status==='auto'){
      const ok=node('button','wapp-chip-btn','Conferma');ok.type='button';
      ok.addEventListener('click',async()=>{ok.disabled=true;try{await send('PATCH',`/api/costs/refuels/${r.id}`,{status:'confirmed'});toast('Rifornimento confermato');refresh();}catch(e){ok.disabled=false;toast(e.message,true);}});
      side.append(ok);
    }
    box.append(main,side);return box;
  }

  // ---- Assistente ---------------------------------------------------------------------------------------------------
  const CHIPS={costs:['Quanto spenderò questo mese?','Quanto ho speso di benzina?',"Quando è stato l'ultimo rifornimento?"],
    trips:['Quanti km ho fatto questa settimana?','Qual è stato il viaggio più lungo?'],trip:['Su cosa devo lavorare?','Sto migliorando?'],
    live:['Quanto spenderò questo mese?','Cosa devo fare sull\'auto?','Quanti km ho fatto questa settimana?']};
  const PAGE_NAME={live:'Auto o Live',trips:'Viaggi',trip:'un viaggio',costs:'Costi',settings:'Altro',notifications:'Notifiche'};
  function renderChat(){
    const page=M.contextPage(state.from);
    $('chat-context').textContent=`Risponde con i tuoi dati · da ${PAGE_NAME[page]||'Auto'}`;
    $('chat-back').href=`#${state.from==='viaggio'&&state.lastTrip?`viaggio/${state.lastTrip}`:state.from}`;
    if(!state.chat.entries.length)state.chat.entries.push({from:'coach',text:'Ciao! Chiedimi di viaggi, consumi, spese o manutenzione: rispondo con i tuoi dati.'});
    $('chat-log').replaceChildren(...state.chat.entries.map(e=>{const li=node('li',`wapp-msg wapp-msg--${e.from}${e.kind==='error'?' is-error':''}`);
      li.append(node('p',undefined,e.pending?'Sto leggendo i tuoi dati…':e.text));return li;}));
    $('chat-chips').replaceChildren(...(CHIPS[page]||CHIPS.live).map(text=>{const b=node('button','wapp-chip',text);b.type='button';b.addEventListener('click',()=>ask(text));return b;}));
    const log=$('chat-log');log.scrollTop=log.scrollHeight;
  }
  async function ask(text){
    text=(text||'').trim();if(!text||state.chat.busy)return;
    const pending={from:'coach',pending:true};state.chat.busy=true;$('chat-send').disabled=true;
    state.chat.entries.push({from:'you',text},pending);renderChat();
    try{
      const response=await fetch('/api/insights/ask',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({question:text,context:Pet.buildContext(M.contextPage(state.from),null)})});
      let body=null;try{body=await response.json();}catch{body=null;}
      Object.assign(pending,Pet.outcome(response.status,body));
    }catch{Object.assign(pending,Pet.outcome(0,null));}
    pending.pending=false;state.chat.busy=false;$('chat-send').disabled=false;renderChat();
  }

  // ---- Altro ------------------------------------------------------------------------------------------------------
  function renderAltroData(){
    const maint=(state.data.maint?.items||[]).filter(i=>['overdue','soon'].includes(i.level));
    $('altro-maint').replaceChildren(...(maint.length?maint.slice(0,6).map(i=>{const li=node('li',`wapp-item wapp-item--static is-${i.level}`);
      const main=node('span','wapp-item__main');main.append(node('strong',undefined,i.name),node('span','wapp-item__sub',M.maintenanceTile({items:[i]}).sub));
      li.append(main);return li;}):[node('li','wapp-empty','Nessuna scadenza vicina.')]));
  }
  async function renderPush(){
    let s;
    try{s=await Push.state();}catch(e){s={support:{ok:false,text:`Notifiche non disponibili: ${e.message}`},subscribed:false};}
    state.push=s;
    const toggle=$('push-toggle');
    $('push-status').textContent=!s.support.ok?s.support.text:s.subscribed?'Attive su questo telefono. Scegli qui sotto cosa ricevere.':'Spente su questo telefono.';
    toggle.hidden=!s.support.ok;toggle.textContent=s.subscribed?'Disattiva su questo telefono':'Attiva le notifiche';
    toggle.classList.toggle('wapp-btn--ghost',s.subscribed);$('push-test').hidden=!s.subscribed;
    $('push-events').hidden=!s.subscribed;
    if(s.subscribed)renderEvents();
  }
  async function renderEvents(){
    const [events,rules]=await Promise.all([settle(get('/api/notifications/system')),settle(get('/api/notifications/rules'))]);
    const list=$('push-event-list'),rows=[];
    const sw=(label,sub,checked,onChange)=>{
      const li=node('li','wapp-switch-row'),text=node('span','wapp-switch-row__text');text.append(node('strong',undefined,label));if(sub)text.append(node('span','wapp-item__sub',sub));
      const input=node('input','wapp-switch');input.type='checkbox';input.checked=checked;input.setAttribute('role','switch');input.setAttribute('aria-label',label);
      input.addEventListener('change',async()=>{input.disabled=true;try{await onChange(input.checked);}catch(e){input.checked=!input.checked;toast(e.message,true);}finally{input.disabled=false;}});
      li.append(text,input);return li;
    };
    if(events.ok)for(const e of events.value.items.filter(x=>(x.switches||[]).includes('push')))
      rows.push(sw(e.label,e.enabled?null:'evento spento nel sito',e.push,checked=>send('PATCH',`/api/notifications/system/${e.kind}`,{push:checked})));
    if(rules.ok)for(const r of rules.value.items)rows.push(sw(r.name,'regola personale',!!r.push,checked=>send('PATCH',`/api/notifications/rules/${r.id}`,{push:checked})));
    list.replaceChildren(...rows);
  }
  async function togglePush(){
    const button=$('push-toggle');button.disabled=true;
    try{
      if(state.push?.subscribed){await Push.disable();toast('Notifiche spente su questo telefono');}
      else{await Push.enable();toast('Notifiche attive');}
    }catch(e){toast(e.message,true);}
    finally{button.disabled=false;renderPush();}
  }
  function renderTheme(){
    const mode=root.WaveTheme?.mode()||'auto';
    for(const b of $('theme-choice').children)b.setAttribute('aria-pressed',String(b.dataset.themeMode===mode));
  }
  async function renderVersion(){
    const h=await settle(get('/health'));
    $('altro-version').textContent=h.ok&&h.value.version?`WAVE ${h.value.version}${h.value.build?` · build ${h.value.build}`:''}`:'WAVE';
  }

  // ---- Notifiche ----------------------------------------------------------------------------------------------------
  function renderNotifiche(){
    const notes=state.data.notes;if(!notes)return;
    $('notifiche-list').replaceChildren(...notes.items.map(n=>{const li=node('li',`wapp-item wapp-item--static wapp-note-item is-${n.severity}${n.read_at_ms?' is-read':''}`);
      const main=node('span','wapp-item__main');main.append(node('strong',undefined,n.rule_name),node('span','wapp-item__text',n.message),node('span','wapp-item__sub',M.ago(n.created_at_ms,Date.now())));
      li.append(main);return li;}));
    $('notifiche-empty').hidden=notes.items.length>0;$('notifiche-read').hidden=!notes.unread_count;
  }
  function renderBadges(){
    const n=state.data.notes?.unread_count||0,text=n>99?'99+':String(n);
    for(const id of ['auto-bell-badge','altro-unread']){$(id).hidden=!n;$(id).textContent=text;}
    $('tab-badge').hidden=!n;
    if(navigator.setAppBadge){try{n?navigator.setAppBadge(n):navigator.clearAppBadge();}catch{/* badge facoltativo */}}
  }

  // ---- router ---------------------------------------------------------------------------------------------------------
  function show(){
    const next=M.route(location.hash);
    if(next.screen==='assistente'&&state.route.screen!=='assistente')state.from=state.route.screen;
    state.route=next;
    for(const s of document.querySelectorAll('.wapp-screen'))s.hidden=s.dataset.screen!==next.screen;
    for(const t of document.querySelectorAll('.wapp-tab')){const on=t.dataset.tab===next.tab;t.classList.toggle('is-active',on);on?t.setAttribute('aria-current','page'):t.removeAttribute('aria-current');}
    document.body.dataset.screen=next.screen;
    $('wapp-main').scrollTop=0;window.scrollTo(0,0);
    $('wapp-pet').hidden=next.screen==='assistente';
    if(!$('wapp-sheet').hidden)openSheet(false);
    if(next.screen==='viaggio')state.lastTrip=next.id;
    if(next.screen==='live')startLive();else stopLive();
    for(const m of Object.values(state.maps))setTimeout(()=>m.map.invalidateSize(),50);
    if(next.screen==='auto')mountCar();
    if(next.screen==='viaggio')renderViaggio(next.id);
    if(next.screen==='assistente')renderChat();
    if(next.screen==='altro'){renderPush();renderTheme();renderVersion();}
    if(next.screen==='notifiche')renderNotifiche();
  }

  // ---- pull to refresh -----------------------------------------------------------------------------------------------
  function pullToRefresh(){
    const indicator=$('wapp-pull');let startY=null,distance=0;
    document.addEventListener('touchstart',e=>{startY=window.scrollY<=0&&state.route.screen!=='assistente'&&!e.target.closest?.('canvas')?e.touches[0].clientY:null;distance=0;},{passive:true});
    document.addEventListener('touchmove',e=>{
      if(startY==null)return;distance=Math.max(0,e.touches[0].clientY-startY);
      indicator.classList.toggle('is-pulling',distance>12);
      indicator.style.transform=`translate(-50%, ${Math.min(distance,90)-50}px) rotate(${distance*3}deg)`;indicator.classList.toggle('is-ready',distance>70);
    },{passive:true});
    document.addEventListener('touchend',()=>{
      if(startY!=null&&distance>70){indicator.classList.remove('is-pulling');indicator.classList.add('is-spinning');refresh().finally(()=>{indicator.classList.remove('is-spinning','is-ready');indicator.style.transform='';});}
      else{indicator.classList.remove('is-ready','is-pulling');indicator.style.transform='';}
      startY=null;
    });
  }

  // ---- tastiera dell'iPhone: la chat segue l'area visibile (niente barra che resta indietro) e la barra a tab si nasconde mentre si scrive ----
  function keyboardAware(){
    const vv=root.visualViewport,input=$('chat-input'),html=document.documentElement,body=document.body;
    const typing=()=>body.classList.contains('is-typing');
    // The visible height is applied only while the keyboard is up. At rest the layout uses plain 100dvh: iOS can leave a stale
    // (shorter) visual viewport after the keyboard closes, and a saved value would then keep the screen cut short.
    const sync=()=>{
      if(typing()&&vv){
        html.style.setProperty('--vvh',`${Math.round(vv.height)}px`);html.style.setProperty('--vvtop',`${Math.round(vv.offsetTop)}px`);
        if(state.route.screen==='assistente')$('chat-log').scrollTop=$('chat-log').scrollHeight;
      }else{html.style.removeProperty('--vvh');html.style.removeProperty('--vvtop');}
    };
    const reset=()=>{
      body.classList.remove('is-typing');sync();window.scrollTo(0,0);
      // Nudge the layout so Safari recomputes the viewport it kept shrunk after the keyboard.
      html.style.minHeight='100.01%';requestAnimationFrame(()=>{html.style.minHeight='';window.scrollTo(0,0);});
    };
    root.keyboardReset=reset;
    if(vv){vv.addEventListener('resize',()=>{sync();if(!typing())window.scrollTo(0,0);});vv.addEventListener('scroll',()=>{if(typing())sync();});}
    input.addEventListener('focus',()=>{body.classList.add('is-typing');sync();setTimeout(()=>{window.scrollTo(0,0);sync();},300);});
    input.addEventListener('blur',()=>{reset();for(const ms of [120,350,800])setTimeout(()=>{if(!typing()){sync();window.scrollTo(0,0);}},ms);});
    // Coming back to the app, rotating, or changing screen: never stay in the «typing» state or with an old height.
    for(const [target,name] of [[root,'pageshow'],[root,'orientationchange'],[root,'focus'],[document,'visibilitychange']])target.addEventListener(name,()=>{if(document.activeElement!==input)reset();});
    window.addEventListener('hashchange',()=>{if(document.activeElement===input)input.blur();else reset();});
  }

  // ---- avvio ----------------------------------------------------------------------------------------------------------
  try{localStorage.removeItem('wave-desktop');}catch{/* preferenza solo locale */}
  window.addEventListener('hashchange',show);
  $('viaggi-more').addEventListener('click',()=>{state.history=Math.min(state.history+1,HISTORY_DAYS.length-1);refresh();});
  $('chat-form').addEventListener('submit',e=>{e.preventDefault();const input=$('chat-input'),text=input.value;if(text.trim()){input.value='';input.blur();ask(text);}});
  $('push-toggle').addEventListener('click',togglePush);
  $('push-test').addEventListener('click',async()=>{try{await Push.test();toast('Prova inviata: arriva tra qualche secondo');}catch(e){toast(e.message,true);}});
  $('home-add').addEventListener('click',()=>openSheet(true));
  $('sheet-close').addEventListener('click',()=>openSheet(false));$('wapp-sheet-backdrop').addEventListener('click',()=>openSheet(false));
  $('sheet-reset').addEventListener('click',()=>{saveTiles([...M.DEFAULT_TILES]);renderTiles();renderSheet();toast('Card predefinite ripristinate');});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('wapp-sheet').hidden)openSheet(false);});
  $('theme-choice').addEventListener('click',e=>{const b=e.target.closest('[data-theme-mode]');if(b&&root.WaveTheme){root.WaveTheme.set(b.dataset.themeMode);renderTheme();}});
  $('notifiche-read').addEventListener('click',async()=>{try{await send('POST','/api/notifications/read',{all:true});await refresh();renderNotifiche();}catch(e){toast(e.message,true);}});
  document.addEventListener('wave:theme',()=>{state.car3d?.setTime?.(carTime(),true);});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopLive();else{refresh();if(state.route.screen==='live')startLive();}});
  window.addEventListener('online',()=>refresh());
  window.addEventListener('offline',()=>setOffline(true));
  if('serviceWorker' in navigator){
    navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(()=>{/* senza service worker l'app funziona lo stesso, solo online */});
    navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='wave-open'){const url=new URL(e.data.url,location.origin);if(url.hash)location.hash=url.hash;refresh();}});
  }
  pullToRefresh();keyboardAware();show();paintAll();refresh();
  setInterval(()=>{if(!document.hidden)refresh();},60000);
})(globalThis);
