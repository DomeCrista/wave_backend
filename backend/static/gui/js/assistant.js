/* Pagina Assistente: cruscotto in stile AI Studio (richieste, successi ed errori, token, latenza per modello), quota di oggi, ultimi
   commenti. Dati da /api/insights/ai/status e /api/insights/ai/stats (ADR-0107, ADR-0117). La griglia è personalizzabile come nel resto del sito. */
(function(root){
  'use strict';
  const L=root.WaveModelLabel||(typeof require==='function'?require('./model-label.js'):null);
  const label=id=>(L&&L.label(id))||id||'';
  const RANGES=[['1h','Ultima ora'],['24h','24 ore'],['7d','7 giorni'],['30d','30 giorni']];
  const TONE={calma:'Guida calma',normale:'Guida normale',sportiva:'Guida sportiva',non_valutabile:'Stile non valutabile'};
  const TONE_CLASS={calma:'status--approved',normale:'status--process',sportiva:'status--denied',non_valutabile:'status--process'};
  const THINKING={low:'basso',medium:'medio',high:'alto'};
  const OUTCOME={ok:'Riuscita',rejected:'Risposta scartata',retry:'Servizio non disponibile',timeout:'Nessuna risposta in tempo',quota:'Quota giornaliera esaurita',
    minute:'Limite al minuto',gone:'Modello non trovato',auth:'Chiave rifiutata',thinking:'Ragionamento non supportato',invalid:'Risposta non valida',
    disabled:'Modello disattivato',exhausted:'Quota esaurita per oggi',budget:'Tetto giornaliero raggiunto',busy:'Troppe richieste ravvicinate'};
  const outcomeLabel=kind=>OUTCOME[kind]||kind;
  const thinkingLabel=level=>THINKING[level]||'spento';
  const LEVELS=[['off','Spento'],['low','Basso'],['medium','Medio'],['high','Alto']];
  /** Riga di un test: tipo (ok, error) e testo per la tabella. */
  function testOutcome(result){
    if(!result)return {kind:'error',text:'Nessuna risposta dal backend'};
    if(result.ok)return {kind:'ok',text:`Funziona · ${duration(result.latency_ms)}${Number.isFinite(result.output_tokens)?` · ${tokens(result.output_tokens)} token scritti`:''}`};
    return {kind:'error',text:[outcomeLabel(result.outcome),result.detail].filter(Boolean).join(' · ')};
  }
  /** Ruolo di un modello nella catena: il primo scrive, l'ultimo è il ripiego con più richieste. */
  const roleOf=(index,total)=>total>1&&index===total-1?'Ripiego':index===0?'Principale':'Alternativo';
  const ROLE_NOTE={Principale:'prima scelta: testi di qualità, poche richieste al giorno',Alternativo:'se il precedente non risponde o ha finito la quota',
    Ripiego:'più leggero, molte richieste: ultima rete'};
  const pct=(value,total)=>total>0?Math.max(0,Math.min(100,Math.round(value/total*100))):0;
  const decimal=(value,digits)=>value.toFixed(digits).replace('.',',');
  const tokens=n=>!Number.isFinite(n)?'—':n>=1e6?`${decimal(n/1e6,1)} M`:n>=1e3?`${decimal(n/1e3,1)} K`:String(Math.round(n));
  const duration=ms=>!Number.isFinite(ms)?'—':ms<1000?`${Math.round(ms)} ms`:`${decimal(ms/1000,1)} s`;
  const percent=rate=>Number.isFinite(rate)?`${Math.round(rate*100)} %`:'—';
  /** Numbers behind one model's meter: the bar is the daily limit, the marker is the cap the backend never exceeds. */
  function meter(model){
    const unusable=model.exhausted||!!model.disabled;
    return {usedPct:pct(model.calls_today,model.daily_limit),capPct:pct(model.daily_cap,model.daily_limit),
      remaining:unusable?0:model.remaining_today,state:model.disabled?'disabled':model.exhausted?'exhausted':model.remaining_today<1?'capped':'ok'};
  }
  const STATE_TEXT={ok:'Disponibile',capped:"Tetto giornaliero raggiunto",exhausted:'Quota esaurita per oggi',disabled:'Disattivato'};
  /** "tra 5 h 12 min" until the quota resets. */
  function resetIn(ms,now){
    const minutes=Math.max(0,Math.round((ms-now)/60000));
    return minutes<60?`tra ${minutes} min`:`tra ${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;
  }
  function historyRows(history,models){
    return (history||[]).map(day=>({day:day.day,total:day.calls,byModel:models.map(name=>(day.models.find(m=>m.model===name)||{calls:0}).calls)}));
  }

  // ---- dati dei grafici (da /api/insights/ai/stats) -------------------------------------------------------
  const pad=n=>String(n).padStart(2,'0');
  const clock=ms=>{const d=new Date(ms);return `${pad(d.getHours())}:${pad(d.getMinutes())}`;};
  function bucketLabel(ms,range){
    const d=new Date(ms),day=`${pad(d.getDate())}/${pad(d.getMonth()+1)}`;
    return range==='30d'?day:range==='7d'?`${day} ${pad(d.getHours())}:00`:`${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const labels=stats=>stats.series.map(p=>bucketLabel(p.t,stats.range));
  const requestsChart=stats=>({labels:labels(stats),ok:stats.series.map(p=>p.ok),errors:stats.series.map(p=>p.errors),
    rate:stats.series.map(p=>p.requests?Math.round(p.ok/p.requests*100):null)});
  function errorsChart(stats){
    const kinds=Object.keys(stats.errors_by_kind).sort((a,b)=>stats.errors_by_kind[b]-stats.errors_by_kind[a]||(a<b?-1:1));
    return {labels:labels(stats),kinds:kinds.map(kind=>({kind,label:outcomeLabel(kind),data:stats.series.map(p=>p.by_error[kind]||0)}))};
  }
  /** One stacked series per model that appears in the range; `key` is requests, input_tokens or output_tokens. */
  function modelChart(stats,key){
    const names=stats.models.filter(m=>stats.series.some(p=>p.by_model[m]));
    return {labels:labels(stats),sets:names.map(model=>({model,label:label(model),index:stats.models.indexOf(model),
      data:stats.series.map(p=>(p.by_model[model]||{})[key]||0)}))};
  }
  const latencyChart=stats=>({labels:labels(stats),data:stats.series.map(p=>p.latency_ms)});
  /** The eight cards: totals of the range, plus today's quota and the reset from /ai/status. */
  function kpis(stats,status,now){
    const t=stats.totals,top=Object.entries(stats.errors_by_kind).sort((a,b)=>b[1]-a[1])[0];
    const models=status?status.models:[],left=models.reduce((sum,m)=>sum+(m.remaining_today||0),0),allowed=models.reduce((sum,m)=>sum+(m.daily_cap||0),0);
    return {
      requests:{value:String(t.requests),note:`${t.ok} riuscite · ${t.errors} con errore`},
      success:{value:percent(t.success_rate),note:t.requests?`${t.ok} su ${t.requests} richieste`:'Nessuna richiesta nel periodo'},
      errors:{value:String(t.errors),note:top?`${outcomeLabel(top[0])}: ${top[1]}`:'Nessun errore nel periodo'},
      input:{value:tokens(t.input_tokens),note:'token inviati nel periodo'},
      output:{value:tokens(t.output_tokens),note:'token scritti, ragionamento incluso'},
      latency:{value:duration(t.avg_latency_ms),note:'tempo medio delle richieste riuscite'},
      quota:{value:status?String(left):'—',note:status?`su ${allowed} consentite oggi`:'Stato non disponibile'},
      reset:{value:status?resetIn(status.resets_at_ms,now):'—',note:status?`alle ${clock(status.resets_at_ms)}, mezzanotte californiana`:'Stato non disponibile'}};
  }
  // ---- «Chiedi ai tuoi dati» (WI-139) -------------------------------------------------------------------
  const ASK_EXAMPLES=['Quanto ho speso di benzina a ottobre?','Quanti km ho fatto questa settimana?','Qual è il mio consumo medio negli ultimi 30 giorni?',
    "Quando è stato l'ultimo rifornimento?","Cosa devo fare sull'auto?",'Quanti viaggi ho fatto il mese scorso rispetto a questo?'];
  const ASK_KEEP=12;
  /** What the page shows for the answer of POST /api/insights/ask: text and kind (ok, soft = no data or unsupported, error). */
  function askOutcome(httpStatus,body){
    const text=body&&typeof body.answer==='string'?body.answer:'';
    if(httpStatus===200&&body&&body.status==='ok')return {kind:'ok',text};
    if(httpStatus===200)return {kind:'soft',text:text||'Non ho trovato una risposta.'};
    if(httpStatus===409)return {kind:'error',text:"L'assistente è spento: manca la chiave di Gemini."};
    if(httpStatus===503)return {kind:'error',text:text||"L'assistente non risponde adesso: riprova tra poco."};
    if(httpStatus===400)return {kind:'error',text:'La domanda deve essere tra 3 e 300 caratteri.'};
    if(httpStatus===404)return {kind:'error',text:'Nessun dispositivo ha ancora inviato dati.'};
    return {kind:'error',text:'Non sono riuscito a rispondere: riprova tra poco.'};
  }
  /** The log of the page: newest first, at most ASK_KEEP; an answer replaces the pending line of its own question. */
  function askLog(entries,entry){return [entry,...entries.filter(e=>e.id!==entry.id)].slice(0,ASK_KEEP);}
  const api={ASK_EXAMPLES,askOutcome,askLog,meter,resetIn,historyRows,pct,thinkingLabel,STATE_TEXT,TONE,TONE_CLASS,label,roleOf,outcomeLabel,testOutcome,LEVELS,tokens,duration,percent,bucketLabel,
    requestsChart,errorsChart,modelChart,latencyChart,kpis,RANGES};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const $=id=>document.getElementById(id);
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  
  const icon=(glyph,color)=>{const s=node('span',undefined,`stat-card__icon stat-card__icon--${color}`),i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');s.setAttribute('aria-hidden','true');s.append(i);return s;};
  const state={range:'24h',model:'',status:null,stats:null,seq:0,charts:{},kpi:{}};
  const PALETTE=['#4272d7','#11998e','#f97316','#ec4899','#8b5cf6','#0891b2'],GREEN='#11998e',RED='#dc2626';
  const modelColor=index=>PALETTE[(index<0?0:index)%PALETTE.length];

  // ---- card KPI ---------------------------------------------------------------------------------
  const KPIS=[['requests','Richieste','fa-paper-plane','c1'],['success','Tasso di successo','fa-circle-check','c2'],['errors','Errori','fa-triangle-exclamation','c3'],
    ['input','Token di input','fa-arrow-right-to-bracket','c4'],['output','Token di output','fa-arrow-right-from-bracket','c1'],['latency','Latenza media','fa-stopwatch','c2'],
    ['quota','Richieste rimaste oggi','fa-gauge-high','c3'],['reset','Azzeramento quota','fa-clock','c4']];
  function buildKpis(){
    for(const [key,text,glyph,color] of KPIS){
      const body=$(`ai-kpi-${key}`).querySelector('.trip-kpi__body'),head=node('div',undefined,'stat-card__head');
      head.append(node('p',text,'stat-card__label'),icon(glyph,color));
      const value=node('p',undefined,'stat-card__value'),note=node('span',undefined,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      delta.append(note);if(root.WaveLoading)root.WaveLoading.kpi(value,note);body.replaceChildren(head,value,delta);state.kpi[key]={value,note};
    }
  }
  function renderKpis(){
    if(!state.stats)return;
    const cards=kpis(state.stats,state.status,Date.now());
    for(const key of Object.keys(cards)){state.kpi[key].value.textContent=cards[key].value;state.kpi[key].note.textContent=cards[key].note;}
  }

  // ---- grafici ----------------------------------------------------------------------------------
  const baseOptions=()=>({responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}}});
  const stacked=(tick)=>({x:{stacked:true,ticks:{maxTicksLimit:8,maxRotation:0}},y:{stacked:true,beginAtZero:true,ticks:{precision:0,callback:tick}}});
  function draw(id,config,hasData){
    const canvas=$(id),panel=canvas.closest('section'),empty=panel.querySelector('.ai-empty');
    if(root.WaveLoading)root.WaveLoading.chartDone(canvas);
    empty.hidden=hasData;canvas.parentElement.hidden=!hasData;
    if(!root.Chart)return;
    if(!hasData){state.charts[id]?.destroy();delete state.charts[id];return;}
    const chart=state.charts[id];
    if(chart){chart.data=config.data;chart.options=config.options;chart.update();}else state.charts[id]=new root.Chart(canvas,config);
  }
  function renderCharts(){
    const stats=state.stats;if(!stats)return;
    const any=stats.totals.requests>0,req=requestsChart(stats);
    draw('ai-requests-canvas',{type:'bar',data:{labels:req.labels,datasets:[
      {label:'Riuscite',data:req.ok,backgroundColor:GREEN,stack:'calls',order:2},{label:'Con errore',data:req.errors,backgroundColor:RED,stack:'calls',order:2},
      {type:'line',label:'Tasso di successo',data:req.rate,yAxisID:'rate',borderColor:PALETTE[0],backgroundColor:PALETTE[0],pointRadius:3,tension:0,spanGaps:false,order:1}]},
      options:{...baseOptions(),scales:{...stacked(),rate:{position:'right',min:0,max:100,grid:{drawOnChartArea:false},ticks:{callback:v=>`${v} %`}}}}},any);
    const err=errorsChart(stats),errColors=[RED,'#f97316','#eab308','#8b5cf6','#0891b2','#6b7280'];
    draw('ai-errors-canvas',{type:'bar',data:{labels:err.labels,datasets:err.kinds.map((k,i)=>({label:k.label,data:k.data,backgroundColor:errColors[i%errColors.length],stack:'errors'}))},
      options:{...baseOptions(),scales:stacked()}},err.kinds.length>0);
    const perModel=(canvas,key,tick)=>{const chart=modelChart(stats,key);
      draw(canvas,{type:'bar',data:{labels:chart.labels,datasets:chart.sets.map(s=>({label:s.label,data:s.data,backgroundColor:modelColor(s.index),stack:key}))},
        options:{...baseOptions(),scales:stacked(tick),plugins:{legend:{position:'bottom'},tooltip:{callbacks:{label:i=>`${i.dataset.label}: ${tick?tick(i.raw):i.raw}`}}}}},any&&chart.sets.length>0);};
    perModel('ai-models-canvas','requests');perModel('ai-input-canvas','input_tokens',tokens);perModel('ai-output-canvas','output_tokens',tokens);
    const lat=latencyChart(stats);
    draw('ai-latency-canvas',{type:'line',data:{labels:lat.labels,datasets:[{label:'Latenza media',data:lat.data,borderColor:PALETTE[2],backgroundColor:PALETTE[2],pointRadius:4,tension:0,spanGaps:true}]},
      options:{...baseOptions(),plugins:{legend:{display:false},tooltip:{callbacks:{label:i=>duration(i.raw)}}},scales:{y:{beginAtZero:true,ticks:{callback:duration}},x:{ticks:{maxTicksLimit:8,maxRotation:0}}}}},lat.data.some(v=>v!==null));
  }

  // ---- pannelli ---------------------------------------------------------------------------------
  function renderStatus(s){
    const badge=$('ai-state');badge.textContent=s.enabled?'Attivo':'Non configurato';badge.className=`m-badge tag ${s.enabled?'status--approved':'status--denied'}`;
    const facts=[['Modelli, in ordine',s.models.map(m=>label(m.model)).join(' → ')||'—'],['Livello di ragionamento',thinkingLabel(s.thinking)],['Commenti salvati',String(s.stored_insights)],
      ['Commento dopo ogni viaggio',s.auto_report?(s.auto_report.enabled?'sì':'no'):'—'],['Aggiunto al messaggio Telegram',s.auto_report?(s.auto_report.telegram?'sì':'no'):'—']];
    const list=$('ai-facts');list.replaceChildren();
    for(const [text,value] of facts){const cell=node('div',undefined,'ai-fact');cell.append(node('dt',text),node('dd',value));list.append(cell);}
    $('ai-disabled-note').hidden=s.enabled;
    const err=$('ai-last-error');err.hidden=!s.last_error;err.textContent=s.last_error?`Ultimo errore: ${s.last_error}`:'';
  }
  function renderModels(s){
    const grid=$('ai-models');grid.replaceChildren();
    s.models.forEach((model,index)=>{
      const m=meter(model),role=roleOf(index,s.models.length),card=node('article',undefined,`ai-model ai-model--${m.state}`);
      const head=node('div',undefined,'ai-model__head'),title=node('h3',label(model.model));title.title=model.model;
      head.append(title,node('span',STATE_TEXT[m.state],`m-badge tag ${m.state==='ok'?'status--approved':'status--denied'}`));
      const bar=node('div',undefined,'ai-meter');bar.setAttribute('role','img');
      bar.setAttribute('aria-label',`${model.calls_today} richieste su ${model.daily_limit} al giorno, tetto ${model.daily_cap}`);
      const fill=node('span',undefined,'ai-meter__fill');fill.style.width=m.usedPct+'%';const cap=node('span',undefined,'ai-meter__cap');cap.style.left=m.capPct+'%';bar.append(fill,cap);
      const numbers=node('p',undefined,'ai-model__numbers');
      numbers.append(node('strong',String(model.calls_today)),document.createTextNode(` fatte oggi · `),node('strong',String(m.remaining)),document.createTextNode(` ancora disponibili`));
      card.append(head,node('p',`${role} · ${ROLE_NOTE[role]}`,'subtle'),bar,numbers,
        node('p',`Limite del servizio gratuito: ${model.daily_limit} al giorno, ${model.per_minute} al minuto. Il backend si ferma a ${model.daily_cap} (80 %).`,'subtle ai-model__limits'));
      if(model.disabled)card.append(node('p',`Motivo: ${model.disabled}`,'ai-error'));
      grid.append(card);
    });
    $('ai-reset').textContent=`La quota si azzera alle ${clock(s.resets_at_ms)} (mezzanotte in California), ${resetIn(s.resets_at_ms,Date.now())}.`;
  }
  function renderHistory(s){
    const names=s.models.map(m=>m.model),rows=historyRows(s.history,names),body=$('ai-history-body');body.replaceChildren();
    $('ai-history-empty').hidden=rows.length>0;$('ai-history-table').hidden=rows.length===0;
    const head=$('ai-history-head');head.replaceChildren();for(const text of ['Giorno (California)','Richieste',...names.map(n=>label(n).replace(/^Gemini /,''))])head.append(node('th',text));
    for(const row of rows){const tr=node('tr');tr.append(node('td',row.day),node('td',String(row.total)),...row.byModel.map(n=>node('td',String(n))));body.append(tr);}
  }
  function renderErrors(){
    const list=$('ai-error-list'),items=state.stats?state.stats.recent_errors:[];list.replaceChildren();$('ai-errors-empty').hidden=items.length>0;
    for(const item of items){
      const li=node('li',undefined,'ai-recent__item'),head=node('div',undefined,'ai-recent__head');
      head.append(node('strong',outcomeLabel(item.outcome)),node('span',label(item.model),'m-badge tag status--process'),node('small',when(item.at_ms),'subtle'));
      li.append(head);if(item.detail)li.append(node('p',item.detail,'ai-recent__summary'));list.append(li);
    }
  }
  function renderRecent(s){
    const list=$('ai-recent');list.replaceChildren();$('ai-recent-empty').hidden=s.recent.length>0;
    for(const item of s.recent){
      const li=node('li',undefined,'ai-recent__item'),head=node('div',undefined,'ai-recent__head');
      const text=item.title||(item.trip_id?`Viaggio ${item.trip_id}`:'Viaggio'),title=item.device_id&&item.trip_id?node('a',text):node('strong',text);
      if(title.tagName==='A')title.href=`/trip?${new URLSearchParams({device:item.device_id,trip:item.trip_id})}`;
      head.append(title,node('span',TONE[item.tone]||item.tone,`m-badge tag ${TONE_CLASS[item.tone]||'status--process'}`),node('small',`${when(item.created_at_ms)} · ${label(item.model)}`,'subtle'));
      li.append(head,node('p',item.summary,'ai-recent__summary'));list.append(li);
    }
  }

  // ---- Chiedi ai tuoi dati ------------------------------------------------------------------------------
  const ask={entries:[],seq:0,busy:false};
  function renderAsk(){
    const list=$('ai-ask-log');list.replaceChildren();$('ai-ask-empty').hidden=ask.entries.length>0;
    for(const e of ask.entries){
      const li=node('li',undefined,`ai-ask__item ai-ask__item--${e.kind}`);
      li.append(node('p',e.question,'ai-ask__question'),node('p',e.pending?'Sto leggendo i tuoi dati…':e.text,'ai-ask__answer'));
      list.append(li);
    }
  }
  async function sendQuestion(text){
    text=(text||'').trim();if(ask.busy||!text)return;
    const entry={id:++ask.seq,question:text,kind:'soft',text:'',pending:true};
    ask.busy=true;$('ai-ask-send').disabled=true;ask.entries=askLog(ask.entries,entry);renderAsk();
    try{
      const response=await fetch('/api/insights/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:text})});
      let body=null;try{body=await response.json();}catch{body=null;}
      Object.assign(entry,askOutcome(response.status,body));
    }catch{Object.assign(entry,askOutcome(0,null));}
    entry.pending=false;ask.busy=false;$('ai-ask-send').disabled=false;ask.entries=askLog(ask.entries,entry);renderAsk();
  }
  function buildAsk(){
    const chips=$('ai-ask-chips');
    for(const text of ASK_EXAMPLES){
      const chip=node('button',text,'btn btn-sm btn-outline-secondary ai-ask__chip');chip.type='button';
      chip.addEventListener('click',()=>sendQuestion(text));chips.append(chip);
    }
    $('ai-ask-form').addEventListener('submit',event=>{event.preventDefault();const input=$('ai-ask-input'),text=input.value;if(text.trim()){input.value='';sendQuestion(text);}});
    renderAsk();
  }

  // ---- modello e ragionamento, test dei modelli -----------------------------------------------------------
  const post=async(url,body)=>{const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    let data=null;try{data=await response.json();}catch{data=null;}return {status:response.status,data};};
  const modelNames=()=>state.status?state.status.models.map(m=>m.model):[];
  function renderSettings(){
    const status=state.status;if(!status)return;
    const model=$('ai-set-model'),thinking=$('ai-set-thinking'),probe=$('ai-test-thinking');
    const prefs=status.preferences||{model:'',thinking:''};
    const fill=(select,first,value)=>{select.replaceChildren(new Option(first,''),...LEVELS.map(([v,t])=>new Option(t,v)));select.value=value;};
    model.replaceChildren(new Option('Automatico (catena, in ordine)',''),...modelNames().map(name=>new Option(label(name),name)));model.value=prefs.model;
    fill(thinking,`Predefinito (${thinkingLabel(status.default_thinking)})`,prefs.thinking);
    if(!probe.options.length)fill(probe,'Come impostato qui sopra','');
    $('ai-set-note').textContent=prefs.model?`I testi li scrive ${label(prefs.model)}; se non risponde, passano agli altri modelli.`:'I testi li scrive il primo modello che risponde, in ordine.';
  }
  async function saveSettings(){
    const note=$('ai-set-message');note.textContent='Salvo…';
    try{
      const r=await post('/api/insights/ai/settings',{model:$('ai-set-model').value,thinking:$('ai-set-thinking').value});
      if(r.status!==200)throw Error(String(r.status));
      state.status=r.data;renderStatus(state.status);renderSettings();note.textContent='Salvato.';
    }catch{note.textContent='Non sono riuscito a salvare: riprova.';}
  }
  const testRows={},test={busy:false};
  function renderTestRows(){
    const names=modelNames();
    if(names.join()===Object.keys(testRows).join())return;
    $('ai-test-body').replaceChildren();for(const key of Object.keys(testRows))delete testRows[key];
    $('ai-test-empty').hidden=names.length>0;
    for(const name of names){
      const tr=node('tr'),result=node('td','Non ancora provato'),button=node('button','Prova','btn btn-sm btn-outline-secondary'),action=node('td');
      button.type='button';button.addEventListener('click',()=>runTest(name));
      action.append(button);tr.append(node('td',label(name)),result,action);$('ai-test-body').append(tr);testRows[name]={result,button};
    }
  }
  function setBusy(busy){test.busy=busy;$('ai-test-all').disabled=busy;for(const r of Object.values(testRows))r.button.disabled=busy;}
  async function runTest(name){
    const row=testRows[name];if(!row||test.busy)return;
    setBusy(true);row.result.textContent='Provo… (può volerci fino a un minuto)';row.result.className='';
    let outcome;
    try{
      const r=await post('/api/insights/ai/test',{model:name,thinking:$('ai-test-thinking').value});
      outcome=r.status===200?testOutcome(r.data.result):{kind:'error',text:r.status===409?"L'assistente è spento: manca la chiave di Gemini.":`Errore ${r.status}`};
    }catch{outcome={kind:'error',text:'Il backend non ha risposto'};}
    row.result.textContent=outcome.text;row.result.className=outcome.kind==='ok'?'ai-test--ok':'ai-error';
    setBusy(false);
  }
  function buildTest(){
    $('ai-set-model').addEventListener('change',saveSettings);$('ai-set-thinking').addEventListener('change',saveSettings);
    $('ai-test-all').addEventListener('click',async()=>{for(const name of modelNames())await runTest(name);load();});
  }

  // ---- filtri e caricamento -----------------------------------------------------------------------
  function buildFilters(){
    const presets=$('ai-presets');presets.replaceChildren();
    for(const [value,text] of RANGES){
      const button=node('button',text,'btn btn-sm btn-outline-secondary');button.type='button';button.dataset.range=value;
      button.addEventListener('click',()=>{state.range=value;syncFilters();load();});presets.append(button);
    }
    $('ai-model-filter').addEventListener('change',event=>{state.model=event.target.value;load();});
  }
  function syncFilters(){
    for(const button of $('ai-presets').children)button.setAttribute('aria-pressed',String(button.dataset.range===state.range));
  }
  function syncModels(){
    const select=$('ai-model-filter'),names=state.status?state.status.models.map(m=>m.model):[];
    select.replaceChildren(new Option('Tutti i modelli',''),...names.map(name=>new Option(label(name),name)));select.value=names.includes(state.model)?state.model:'';
  }
  async function getJson(url){
    const response=await fetch(url,{cache:'no-store'});
    if(!response.ok)throw Error(`Errore ${response.status}`);
    return response.json();
  }
  async function load(){
    const seq=++state.seq,message=$('ai-message');
    const query=new URLSearchParams({range:state.range});if(state.model)query.set('model',state.model);
    const [status,stats]=await Promise.allSettled([getJson('/api/insights/ai/status'),getJson(`/api/insights/ai/stats?${query}`)]);
    if(seq!==state.seq)return;
    const problems=[];
    if(status.status==='fulfilled'){state.status=status.value;syncModels();renderStatus(state.status);renderModels(state.status);renderHistory(state.status);renderRecent(state.status);renderSettings();renderTestRows();}
    else problems.push(`stato: ${status.reason.message}`);
    if(stats.status==='fulfilled'){state.stats=stats.value;renderCharts();renderErrors();}else problems.push(`statistiche: ${stats.reason.message}`);
    renderKpis();
    message.hidden=problems.length===0;message.textContent=problems.length?`Impossibile leggere i dati dell'assistente (${problems.join('; ')})`:'';
    if(problems.length<2)$('ai-updated').textContent=`Aggiornato alle ${clock(Date.now())}`;
  }

  // ---- griglia personalizzabile ------------------------------------------------------------------
  const LAYOUT=[
    {id:'ask',el:'ai-ask',label:'Chiedi ai tuoi dati',glyph:'fa-robot',group:'Domande',x:0,y:0,w:12,h:10,minW:3,minH:6},
    {id:'settings',el:'ai-settings',label:'Modello e ragionamento',glyph:'fa-sliders',group:'Impostazioni',x:0,y:10,w:12,h:6,minW:3,minH:5},
    {id:'test',el:'ai-test',label:'Test dei modelli',glyph:'fa-vial',group:'Impostazioni',x:0,y:16,w:12,h:10,minW:4,minH:6},
    {id:'filters',el:'ai-filters',label:'Periodo e modello',glyph:'fa-sliders',group:'Filtri',x:0,y:26,w:12,h:4,minW:3,minH:3},
    {id:'kpi-requests',el:'ai-kpi-requests',label:'Richieste',glyph:'fa-paper-plane',group:'Riepilogo',x:0,y:30,w:3,h:2,minW:2,minH:2},
    {id:'kpi-success',el:'ai-kpi-success',label:'Tasso di successo',glyph:'fa-circle-check',group:'Riepilogo',x:3,y:30,w:3,h:2,minW:2,minH:2},
    {id:'kpi-errors',el:'ai-kpi-errors',label:'Errori',glyph:'fa-triangle-exclamation',group:'Riepilogo',x:6,y:30,w:3,h:2,minW:2,minH:2},
    {id:'kpi-latency',el:'ai-kpi-latency',label:'Latenza media',glyph:'fa-stopwatch',group:'Riepilogo',x:9,y:30,w:3,h:2,minW:2,minH:2},
    {id:'kpi-input',el:'ai-kpi-input',label:'Token di input',glyph:'fa-arrow-right-to-bracket',group:'Riepilogo',x:0,y:32,w:3,h:2,minW:2,minH:2},
    {id:'kpi-output',el:'ai-kpi-output',label:'Token di output',glyph:'fa-arrow-right-from-bracket',group:'Riepilogo',x:3,y:32,w:3,h:2,minW:2,minH:2},
    {id:'kpi-quota',el:'ai-kpi-quota',label:'Richieste rimaste oggi',glyph:'fa-gauge-high',group:'Riepilogo',x:6,y:32,w:3,h:2,minW:2,minH:2},
    {id:'kpi-reset',el:'ai-kpi-reset',label:'Azzeramento quota',glyph:'fa-clock',group:'Riepilogo',x:9,y:32,w:3,h:2,minW:2,minH:2},
    {id:'chart-requests',el:'ai-chart-requests',label:'Richieste e successo',glyph:'fa-chart-column',group:'Grafici',x:0,y:34,w:6,h:8,minW:3,minH:5},
    {id:'chart-errors',el:'ai-chart-errors',label:'Errori per tipo',glyph:'fa-triangle-exclamation',group:'Grafici',x:6,y:34,w:6,h:8,minW:3,minH:5},
    {id:'chart-models',el:'ai-chart-models',label:'Richieste per modello',glyph:'fa-layer-group',group:'Grafici',x:0,y:42,w:6,h:8,minW:3,minH:5},
    {id:'chart-latency',el:'ai-chart-latency',label:'Latenza media',glyph:'fa-stopwatch',group:'Grafici',x:6,y:42,w:6,h:8,minW:3,minH:5},
    {id:'chart-input',el:'ai-chart-input',label:'Token di input per modello',glyph:'fa-arrow-right-to-bracket',group:'Grafici',x:0,y:50,w:6,h:8,minW:3,minH:5},
    {id:'chart-output',el:'ai-chart-output',label:'Token di output per modello',glyph:'fa-arrow-right-from-bracket',group:'Grafici',x:6,y:50,w:6,h:8,minW:3,minH:5},
    {id:'models',el:'ai-models-panel',label:'Quota di oggi per modello',glyph:'fa-gauge-high',group:'Quota',x:0,y:58,w:12,h:12,minW:4,minH:4},
    {id:'status',el:'ai-status-panel',label:"Stato dell'assistente",glyph:'fa-robot',group:'Elenchi',x:0,y:70,w:6,h:9,minW:3,minH:4},
    {id:'history',el:'ai-history-panel',label:'Ultimi giorni',glyph:'fa-clock',group:'Elenchi',x:6,y:70,w:6,h:9,minW:3,minH:4},
    {id:'errors',el:'ai-errors-panel',label:'Ultimi errori',glyph:'fa-triangle-exclamation',group:'Elenchi',x:0,y:79,w:6,h:9,minW:3,minH:4},
    {id:'recent',el:'ai-recent-panel',label:'Ultimi commenti',glyph:'fa-bell',group:'Elenchi',x:6,y:79,w:6,h:9,minW:3,minH:4}];

  buildKpis();buildFilters();syncFilters();buildAsk();buildTest();
  $('ai-refresh').addEventListener('click',load);
  if(root.WaveLayoutGrid)new root.WaveLayoutGrid.LayoutGrid({key:'assistant',container:$('ai-layout'),catalog:LAYOUT,barHost:$('ai-page-bar')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  setInterval(()=>{if(!document.hidden)load();},30000);
  load();
})(globalThis);
