/* Pagina Sistema: salute del backend a colpo d'occhio (database, disco, memoria, MQTT, code) con storico a grafici.
   Dati da /api/system/status e /api/system/history (ADR-0123). La griglia è personalizzabile come nel resto del sito. */
(function(root){
  'use strict';
  const RANGES=[['1h','Ultima ora'],['24h','24 ore'],['7d','7 giorni'],['14d','14 giorni']];
  const LEVEL_TEXT={ok:'In regola',info:'Info',warning:'Attenzione',critical:'Problema'};
  const LEVEL_CLASS={ok:'status--approved',info:'status--process',warning:'status--process',critical:'status--denied'};
  const pad=n=>String(n).padStart(2,'0');
  const decimal=(value,digits)=>value.toFixed(digits).replace('.',',');
  const bytes=n=>{
    if(!Number.isFinite(n))return '—';
    const units=['B','KB','MB','GB','TB'];let value=Math.abs(n),i=0;
    while(value>=1024&&i<units.length-1){value/=1024;i++;}
    return `${n<0?'-':''}${i===0?Math.round(value):decimal(value,value>=100?0:1)} ${units[i]}`;
  };
  /** "12 s", "5 min", "3 h", "4 giorni": how long ago, or for how long. */
  function span(ms){
    if(!Number.isFinite(ms))return '—';
    const s=Math.max(0,Math.round(ms/1000));
    if(s<60)return `${s} s`;
    const m=Math.round(s/60);if(m<60)return `${m} min`;
    const h=Math.round(m/60);if(h<48)return `${h} h`;
    return `${Math.round(h/24)} giorni`;
  }
  const duration=ms=>!Number.isFinite(ms)?'—':ms<1000?`${Math.round(ms)} ms`:`${decimal(ms/1000,1)} s`;
  const levelText=level=>LEVEL_TEXT[level]||level;
  function bucketLabel(ms,range){
    const d=new Date(ms),day=`${pad(d.getDate())}/${pad(d.getMonth()+1)}`;
    return range==='14d'||range==='7d'?`${day} ${pad(d.getHours())}:00`:`${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // ---- card ---------------------------------------------------------------------------------------
  function kpis(status){
    const d=status.data||{},o=status.overall||{level:'ok',warnings:0,critical:0},newest=(status.devices||[])[0];
    const overall=o.critical?{value:o.critical===1?'1 problema':`${o.critical} problemi`,note:o.warnings?`e ${o.warnings} ${o.warnings===1?'avviso':'avvisi'}`:'Guarda i controlli di salute'}
      :o.warnings?{value:o.warnings===1?'1 avviso':`${o.warnings} avvisi`,note:'Guarda i controlli di salute'}:{value:'Tutto a posto',note:'Nessun avviso né problema'};
    const free=d.disk_total_bytes?d.disk_free_bytes/d.disk_total_bytes:null;
    const dbTotal=(d.db_bytes||0)+(d.wal_bytes||0);
    return {
      overall,
      data:newest?{value:newest.age_ms<2000?'adesso':`${span(newest.age_ms)} fa`,note:newest.age_ms>120000?"L'auto è ferma: normale":newest.device_id}:{value:'—',note:'Nessun dispositivo ha ancora inviato dati'},
      ingest:{value:d.messages_24h==null?'—':String(d.messages_24h),note:d.messages_24h==null?'Serve almeno un giorno di storico':'messaggi salvati nelle ultime 24 ore'},
      db:{value:d.db_bytes==null?'—':bytes(dbTotal),note:d.growth_bytes_per_day==null?'Crescita non ancora misurabile':`${d.growth_bytes_per_day>=0?'+':''}${bytes(d.growth_bytes_per_day)} al giorno`},
      disk:{value:free==null?'—':`${Math.round(free*100)} % libero`,note:free==null?'Non misurabile':`${bytes(d.disk_free_bytes)} liberi${d.days_to_full!=null&&d.days_to_full<365?` · pieno tra circa ${Math.round(d.days_to_full)} giorni`:''}`},
      queue:d.queue_capacity?{value:`${d.queue_depth??0}/${d.queue_capacity}`,note:`ritardo ${duration(d.lag_ms||0)}`}:{value:'—',note:'MQTT non attivo'},
      memory:{value:d.rss_bytes==null?'—':bytes(d.rss_bytes),note:d.load1==null?'Carico del processore non disponibile':`carico del processore ${decimal(d.load1,2)}`},
      uptime:{value:span(status.uptime_ms),note:'dall\'ultimo avvio del backend'}};
  }

  // ---- dati dei grafici (da /api/system/history) ---------------------------------------------------
  const labels=h=>h.series.map(p=>bucketLabel(p.t,h.range));
  const column=(h,key)=>h.series.map(p=>p[key]);
  const has=values=>values.some(v=>v!==null&&v!==undefined);
  const ingestChart=h=>({labels:labels(h),data:column(h,'messages_per_min')});
  const dbChart=h=>({labels:labels(h),db:column(h,'db_bytes'),wal:column(h,'wal_bytes')});
  const diskChart=h=>({labels:labels(h),data:column(h,'disk_free_bytes')});
  const queueChart=h=>({labels:labels(h),queue:column(h,'queue_max'),lag:column(h,'lag_max_ms')});
  const memoryChart=h=>({labels:labels(h),data:column(h,'rss_bytes')});
  const mqttChart=h=>({labels:labels(h),up:column(h,'connected_pct'),dropped:column(h,'dropped'),rejected:column(h,'rejected'),errors:column(h,'storage_errors')});
  function note(h){
    if(!h.first_sample_ms)return 'Il campionamento è appena iniziato: i grafici si riempiono col tempo (un punto al minuto).';
    return `Un campione ogni minuto, conservati 14 giorni. Il primo del periodo è di ${span(Date.now()-h.first_sample_ms)} fa.`;
  }
  const api={bytes,span,duration,levelText,bucketLabel,kpis,ingestChart,dbChart,diskChart,queueChart,memoryChart,mqttChart,note,has,RANGES,LEVEL_CLASS};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const $=id=>document.getElementById(id);
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const clock=ms=>new Date(ms).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'});
  const icon=(glyph,color)=>{const s=node('span',undefined,`stat-card__icon stat-card__icon--${color}`),i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');s.setAttribute('aria-hidden','true');s.append(i);return s;};
  const state={range:'24h',status:null,history:null,seq:0,charts:{},kpi:{}};
  const BLUE='#4272d7',GREEN='#11998e',ORANGE='#f97316',RED='#dc2626',PINK='#ec4899';

  const KPIS=[['overall','Stato complessivo','fa-heart-pulse','c1'],['data',"Ultimo dato dall'auto",'fa-satellite-dish','c2'],['ingest','Messaggi salvati','fa-inbox','c3'],
    ['db','Database','fa-database','c4'],['disk','Spazio libero','fa-hard-drive','c1'],['queue','Coda di elaborazione','fa-layer-group','c2'],
    ['memory','Memoria del backend','fa-memory','c3'],['uptime','Backend acceso da','fa-power-off','c4']];
  function buildKpis(){
    for(const [key,text,glyph,color] of KPIS){
      const body=$(`sys-kpi-${key}`).querySelector('.trip-kpi__body'),head=node('div',undefined,'stat-card__head');
      head.append(node('p',text,'stat-card__label'),icon(glyph,color));
      const value=node('p',undefined,'stat-card__value'),noteNode=node('span',undefined,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      delta.append(noteNode);if(root.WaveLoading)root.WaveLoading.kpi(value,noteNode);body.replaceChildren(head,value,delta);state.kpi[key]={value,note:noteNode};
    }
  }
  // ---- scheda «tutto a posto» con la 208 GT grigia (come l'app di una casa auto) ------------------------------
  const HERO_WORD={ok:'TUTTO OK',info:'TUTTO OK',warning:'ATTENZIONE',critical:'PROBLEMA'};
  const HERO_BADGE={ok:'fa-shield-halved',info:'fa-shield-halved',warning:'fa-triangle-exclamation',critical:'fa-circle-exclamation'};
  const hero={car:null,loading:false};
  function renderHero(){
    const s=state.status,card=$('sys-hero');if(!s||!card)return;
    const level=(s.overall&&s.overall.level)||'ok',newest=(s.devices||[])[0];
    card.dataset.level=level;
    $('sys-hero-word').textContent=HERO_WORD[level]||'TUTTO OK';
    $('sys-hero-badge').className=`fa-solid ${HERO_BADGE[level]||HERO_BADGE.ok}`;
    $('sys-hero-updated').textContent=newest?`Aggiornato dall'auto ${when(newest.last_seen_ms)}`:'Nessun dato dall\'auto ricevuto';
    if(!hero.car&&!hero.loading&&root.WaveCar208){
      hero.loading=true;
      root.WaveCar208.mount($('sys-hero-car'),{quality:{render:'media',lights:'bassa',shadows:'off',textures:'bassa',reflections:'bassa',scenery:'off',wheelSpin:'limitata'}}).then(car=>{
        car.stage(true);car.setTime('giorno',true);car.pose(.62,.2);hero.car=car;
      }).catch(()=>{$('sys-hero-car').dataset.state='unavailable';}).finally(()=>{hero.loading=false;});
    }
  }
  function renderKpis(){
    if(!state.status)return;
    const cards=kpis(state.status);
    for(const key of Object.keys(cards)){state.kpi[key].value.textContent=cards[key].value;state.kpi[key].note.textContent=cards[key].note;}
    const o=state.status.overall.level,value=state.kpi.overall.value;value.classList.toggle('sys-level--warning',o==='warning');value.classList.toggle('sys-level--critical',o==='critical');
  }

  const baseOptions=()=>({responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}}});
  const xAxis={ticks:{maxTicksLimit:8,maxRotation:0}};
  function draw(id,config,hasData){
    const canvas=$(id),panel=canvas.closest('section'),empty=panel.querySelector('.sys-empty');
    if(root.WaveLoading)root.WaveLoading.chartDone(canvas);
    empty.hidden=hasData;canvas.parentElement.hidden=!hasData;
    if(!root.Chart)return;
    if(!hasData){state.charts[id]?.destroy();delete state.charts[id];return;}
    const chart=state.charts[id];
    if(chart){chart.data=config.data;chart.options=config.options;chart.update();}else state.charts[id]=new root.Chart(canvas,config);
  }
  const line=(label,data,color,extra={})=>({label,data,borderColor:color,backgroundColor:color,pointRadius:2,tension:0,spanGaps:true,...extra});
  function renderCharts(){
    const h=state.history;if(!h)return;
    const ingest=ingestChart(h);
    draw('sys-ingest-canvas',{type:'bar',data:{labels:ingest.labels,datasets:[{label:'Messaggi al minuto',data:ingest.data,backgroundColor:BLUE}]},
      options:{...baseOptions(),plugins:{legend:{display:false}},scales:{x:xAxis,y:{beginAtZero:true,ticks:{precision:0}}}}},has(ingest.data));
    const db=dbChart(h);
    draw('sys-db-canvas',{type:'line',data:{labels:db.labels,datasets:[line('Database',db.db,BLUE),line('WAL',db.wal,ORANGE)]},
      options:{...baseOptions(),plugins:{legend:{position:'bottom'},tooltip:{callbacks:{label:i=>`${i.dataset.label}: ${bytes(i.raw)}`}}},scales:{x:xAxis,y:{beginAtZero:false,ticks:{callback:bytes}}}}},has(db.db));
    const disk=diskChart(h);
    draw('sys-disk-canvas',{type:'line',data:{labels:disk.labels,datasets:[line('Spazio libero',disk.data,GREEN)]},
      options:{...baseOptions(),plugins:{legend:{display:false},tooltip:{callbacks:{label:i=>bytes(i.raw)}}},scales:{x:xAxis,y:{beginAtZero:false,ticks:{callback:bytes}}}}},has(disk.data));
    const queue=queueChart(h);
    draw('sys-queue-canvas',{type:'line',data:{labels:queue.labels,datasets:[line('Messaggi in coda',queue.queue,BLUE),line('Ritardo massimo',queue.lag,ORANGE,{yAxisID:'lag'})]},
      options:{...baseOptions(),scales:{x:xAxis,y:{beginAtZero:true,ticks:{precision:0}},lag:{position:'right',beginAtZero:true,grid:{drawOnChartArea:false},ticks:{callback:duration}}}}},has(queue.queue)||has(queue.lag));
    const memory=memoryChart(h);
    draw('sys-memory-canvas',{type:'line',data:{labels:memory.labels,datasets:[line('Memoria',memory.data,PINK)]},
      options:{...baseOptions(),plugins:{legend:{display:false},tooltip:{callbacks:{label:i=>bytes(i.raw)}}},scales:{x:xAxis,y:{beginAtZero:false,ticks:{callback:bytes}}}}},has(memory.data));
    const mqtt=mqttChart(h);
    draw('sys-mqtt-canvas',{type:'bar',data:{labels:mqtt.labels,datasets:[
      {type:'line',label:'Tempo collegato',data:mqtt.up,borderColor:GREEN,backgroundColor:GREEN,pointRadius:2,tension:0,spanGaps:true,yAxisID:'up',order:1},
      {label:'Scartati (coda piena o troppo lunghi)',data:mqtt.dropped,backgroundColor:ORANGE,stack:'bad',order:2},{label:'Rifiutati',data:mqtt.rejected,backgroundColor:PINK,stack:'bad',order:2},
      {label:'Errori di salvataggio',data:mqtt.errors,backgroundColor:RED,stack:'bad',order:2}]},
      options:{...baseOptions(),scales:{x:{...xAxis,stacked:true},y:{stacked:true,beginAtZero:true,ticks:{precision:0}},up:{position:'right',min:0,max:100,grid:{drawOnChartArea:false},ticks:{callback:v=>`${v} %`}}}}},has(mqtt.up));
  }

  function row(title,level,detail){
    const li=node('li',undefined,'ai-recent__item'),head=node('div',undefined,'ai-recent__head');
    head.append(node('strong',title),node('span',levelText(level),`m-badge tag ${LEVEL_CLASS[level]||'status--process'}`));
    li.append(head);if(detail)li.append(node('p',detail,'ai-recent__summary'));return li;
  }
  function renderLists(){
    const s=state.status;if(!s)return;
    $('sys-checks').replaceChildren(...s.checks.map(c=>row(c.label,c.level,c.detail)));
    $('sys-components').replaceChildren(...s.components.map(c=>row(c.name,c.state,c.detail)));$('sys-components-empty').hidden=s.components.length>0;
    const devices=$('sys-devices-body');devices.replaceChildren();
    for(const d of s.devices){const tr=node('tr');tr.append(node('td',d.device_id),node('td',when(d.last_seen_ms)),node('td',`${span(d.age_ms)} fa`));devices.append(tr);}
    $('sys-devices-table').hidden=s.devices.length===0;$('sys-devices-empty').hidden=s.devices.length>0;
    const caches=$('sys-caches-body');caches.replaceChildren();
    for(const c of s.caches){const tr=node('tr');tr.append(node('td',c.name),node('td',c.bytes==null?'non leggibile':bytes(c.bytes)));caches.append(tr);}
    $('sys-caches-table').hidden=s.caches.length===0;$('sys-caches-empty').hidden=s.caches.length>0;
  }

  function buildFilters(){
    const presets=$('sys-presets');presets.replaceChildren();
    for(const [value,text] of RANGES){
      const button=node('button',text,'btn btn-sm btn-outline-secondary');button.type='button';button.dataset.range=value;
      button.addEventListener('click',()=>{state.range=value;syncFilters();load();});presets.append(button);
    }
  }
  const syncFilters=()=>{for(const b of $('sys-presets').children)b.setAttribute('aria-pressed',String(b.dataset.range===state.range));};
  async function getJson(url){
    const response=await fetch(url,{cache:'no-store'});
    if(!response.ok)throw Error(`Errore ${response.status}`);
    return response.json();
  }
  async function load(){
    const seq=++state.seq,message=$('sys-message');
    const [status,history]=await Promise.allSettled([getJson('/api/system/status'),getJson(`/api/system/history?range=${state.range}`)]);
    if(seq!==state.seq)return;
    const problems=[];
    if(status.status==='fulfilled'){state.status=status.value;renderHero();renderKpis();renderLists();}else problems.push(`stato: ${status.reason.message}`);
    if(history.status==='fulfilled'){state.history=history.value;renderCharts();$('sys-history-note').textContent=note(state.history);}else problems.push(`storico: ${history.reason.message}`);
    message.hidden=problems.length===0;message.textContent=problems.length?`Impossibile leggere lo stato del sistema (${problems.join('; ')})`:'';
    if(problems.length<2)$('sys-updated').textContent=`Aggiornato alle ${clock(Date.now())}`;
  }

  const LAYOUT=[
    {id:'hero',el:'sys-hero',label:'Stato del veicolo',glyph:'fa-car-on',group:'Riepilogo',x:0,y:0,w:12,h:10,minW:4,minH:7},
    {id:'filters',el:'sys-filters',label:'Periodo',glyph:'fa-sliders',group:'Filtri',x:0,y:10,w:12,h:4,minW:3,minH:3},
    {id:'kpi-overall',el:'sys-kpi-overall',label:'Stato complessivo',glyph:'fa-heart-pulse',group:'Riepilogo',x:0,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-data',el:'sys-kpi-data',label:"Ultimo dato dall'auto",glyph:'fa-satellite-dish',group:'Riepilogo',x:3,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-ingest',el:'sys-kpi-ingest',label:'Messaggi salvati',glyph:'fa-inbox',group:'Riepilogo',x:6,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-db',el:'sys-kpi-db',label:'Database',glyph:'fa-database',group:'Riepilogo',x:9,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-disk',el:'sys-kpi-disk',label:'Spazio libero',glyph:'fa-hard-drive',group:'Riepilogo',x:0,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-queue',el:'sys-kpi-queue',label:'Coda di elaborazione',glyph:'fa-layer-group',group:'Riepilogo',x:3,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-memory',el:'sys-kpi-memory',label:'Memoria del backend',glyph:'fa-memory',group:'Riepilogo',x:6,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-uptime',el:'sys-kpi-uptime',label:'Backend acceso da',glyph:'fa-power-off',group:'Riepilogo',x:9,y:16,w:3,h:2,minW:2,minH:2},
    {id:'chart-ingest',el:'sys-chart-ingest',label:'Messaggi al minuto',glyph:'fa-chart-column',group:'Grafici',x:0,y:18,w:6,h:8,minW:3,minH:5},
    {id:'chart-db',el:'sys-chart-db',label:'Dimensione del database',glyph:'fa-database',group:'Grafici',x:6,y:18,w:6,h:8,minW:3,minH:5},
    {id:'chart-disk',el:'sys-chart-disk',label:'Spazio libero su disco',glyph:'fa-hard-drive',group:'Grafici',x:0,y:26,w:6,h:8,minW:3,minH:5},
    {id:'chart-queue',el:'sys-chart-queue',label:'Coda e ritardo',glyph:'fa-layer-group',group:'Grafici',x:6,y:26,w:6,h:8,minW:3,minH:5},
    {id:'chart-memory',el:'sys-chart-memory',label:'Memoria del backend',glyph:'fa-memory',group:'Grafici',x:0,y:34,w:6,h:8,minW:3,minH:5},
    {id:'chart-mqtt',el:'sys-chart-mqtt',label:'Collegamento MQTT e scarti',glyph:'fa-plug',group:'Grafici',x:6,y:34,w:6,h:8,minW:3,minH:5},
    {id:'checks',el:'sys-checks-panel',label:'Controlli di salute',glyph:'fa-heart-pulse',group:'Elenchi',x:0,y:42,w:6,h:10,minW:3,minH:4},
    {id:'components',el:'sys-components-panel',label:'Componenti',glyph:'fa-gears',group:'Elenchi',x:6,y:42,w:6,h:10,minW:3,minH:4},
    {id:'devices',el:'sys-devices-panel',label:'Dispositivi',glyph:'fa-microchip',group:'Elenchi',x:0,y:52,w:6,h:7,minW:3,minH:4},
    {id:'caches',el:'sys-caches-panel',label:'Cache e allegati',glyph:'fa-box-archive',group:'Elenchi',x:6,y:52,w:6,h:7,minW:3,minH:4}];

  buildKpis();buildFilters();syncFilters();
  $('sys-refresh').addEventListener('click',load);
  if(root.WaveLayoutGrid)new root.WaveLayoutGrid.LayoutGrid({key:'system',container:$('sys-layout'),catalog:LAYOUT,barHost:$('sys-page-bar')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  setInterval(()=>{if(!document.hidden)load();},30000);
  load();
})(globalThis);
