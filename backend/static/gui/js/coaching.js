/* Pagina Coaching: le abitudini di guida di ogni viaggio contro il solito dell'utente (mediana dei 10 viaggi precedenti), con KPI, grafici,
   cosa migliorare e un coach (mascotte con popup) a cui fare domande. Dati da /api/insights/coaching e /api/insights/ask (WI-141, ADR-0128). */
(function(root){
  'use strict';
  const RANGES=[['7d','7 giorni'],['30d','30 giorni'],['90d','90 giorni'],['all','Tutto']];
  const SUGGESTIONS=['Su cosa devo lavorare?','Sto migliorando?','Qual è il mio obiettivo?','Quanti km ho fatto questa settimana?','Quanto ho speso di benzina questo mese?'];
  const MOOD_ICON={contento:'fa-face-smile',neutro:'fa-face-meh',preoccupato:'fa-face-frown'};
  const MOOD_TEXT={contento:'Il coach è contento',neutro:'Il coach è tranquillo',preoccupato:'Il coach è preoccupato'};
  const TREND_CLASS={'in miglioramento':'status--approved','in peggioramento':'status--denied',stabile:'status--process'};
  const pad=n=>String(n).padStart(2,'0');
  const dayLabel=ms=>{const d=new Date(ms);return `${pad(d.getDate())}/${pad(d.getMonth()+1)}`;};
  const joinWords=items=>items.length<2?items.join(''):`${items.slice(0,-1).join(', ')} e ${items[items.length-1]}`;
  const lower=text=>text.charAt(0).toLowerCase()+text.slice(1);
  const habitLabels=(ov,areas)=>areas.map(a=>{const h=ov.habits.find(x=>x.area===a);return h?lower(h.label):a;});

  /** The six cards: value and note, as words. */
  function kpiCards(ov){
    const k=ov.kpis,names=trend=>{const list=ov.habits.filter(h=>h.trend===trend).map(h=>lower(h.label));return list.length?joinWords(list):'nessuna';};
    const focus=k.focus_area?ov.habits.find(h=>h.area===k.focus_area):null;
    return {
      trips:{value:String(k.trips),note:k.judged?`${k.judged} confrontati col tuo solito`:'servono più viaggi per il confronto'},
      line:{value:k.in_line_percent==null?'—':`${k.in_line_percent} %`,note:k.judged?'viaggi senza nulla da correggere':'nessun viaggio confrontabile'},
      streak:{value:String(k.streak),note:k.streak===1?'viaggio senza correzioni':'viaggi di fila senza correzioni'},
      improving:{value:String(k.improving),note:names('in miglioramento')},
      worsening:{value:String(k.worsening),note:names('in peggioramento')},
      focus:{value:focus?focus.label:'—',note:ov.goal?ov.goal.text:'nessuna abitudine da correggere'}};
  }
  /** What the coach says on the page: the mood and one honest sentence. */
  function petMessage(ov){
    const k=ov.kpis;
    if(!k.judged)return {mood:'neutro',text:'Ciao! Mi servono ancora qualche viaggio (almeno 4, da 3 km in su) per conoscere il tuo solito e dirti cosa migliorare.'};
    const work=habitLabels(ov,ov.to_work_on.slice(0,2));
    if(ov.mood==='contento')return {mood:'contento',text:k.streak>=2?`Ottimo lavoro! Gli ultimi ${k.streak} viaggi sono in linea col tuo solito.`:`Ottimo lavoro: il ${k.in_line_percent} % dei viaggi è in linea col tuo solito.`};
    if(ov.mood==='preoccupato')return {mood:'preoccupato',text:`Ultimamente qualcosa è scappato: lavoriamo su ${joinWords(work)}.`};
    return {mood:'neutro',text:work.length?`Sei quasi in linea col tuo solito: occhio a ${joinWords(work)}.`:'Tutto nella norma: nessuna abitudine fuori dal tuo solito.'};
  }
  /** One habit as a line of the "su cosa lavorare" / "punti di forza" lists. */
  function habitCard(h,kind){
    const count=kind==='work'?h.worse_trips:h.better_trips;
    return {label:h.label,line:`${count} ${count===1?'viaggio':'viaggi'} su ${h.trips} ${kind==='work'?'peggiori':'migliori'} del solito · tuo solito ${String(h.usual).replace('.',',')} ${h.unit}`,
      tip:kind==='work'?h.tip:'',trend:h.trend||'',trendClass:TREND_CLASS[h.trend]||'status--process'};
  }
  /** Per habit: trips better than usual, in line, to correct (the stacked bars). */
  function habitsChart(ov){
    return {labels:ov.habits.map(h=>h.label),better:ov.habits.map(h=>h.better_trips),worse:ov.habits.map(h=>h.worse_trips),
      ok:ov.habits.map(h=>h.trips-h.better_trips-h.worse_trips)};
  }
  /** One habit trip by trip, with the usual of the moment and a colour per outcome. */
  function trendChart(habit){
    const color={worse:'#dc2626',better:'#11998e',ok:'#4272d7'};
    return {labels:habit.series.map(p=>dayLabel(p.start_ms)),values:habit.series.map(p=>p.value),usual:habit.series.map(p=>p.usual),
      colors:habit.series.map(p=>color[p.status]||color.ok),unit:habit.unit,label:habit.label};
  }
  /** Calendar weeks (Monday) with the trips in line and the trips to correct; trips not yet comparable are left out. */
  function weeklyBuckets(timeline){
    const weeks=new Map();
    for(const [ms,worse,,judged] of timeline){
      if(!judged)continue;
      const d=new Date(ms);d.setHours(0,0,0,0);d.setDate(d.getDate()-(d.getDay()+6)%7);
      const key=d.getTime(),week=weeks.get(key)||{label:dayLabel(key),inLine:0,toFix:0};
      if(worse>0)week.toFix++;else week.inLine++;
      weeks.set(key,week);
    }
    const list=[...weeks.entries()].sort((a,b)=>a[0]-b[0]).map(e=>e[1]);
    return {labels:list.map(w=>w.label),inLine:list.map(w=>w.inLine),toFix:list.map(w=>w.toFix)};
  }
  /** [in line, to correct, not comparable yet]. */
  function outcomeBuckets(timeline){
    return [timeline.filter(t=>t[3]&&!t[1]).length,timeline.filter(t=>t[3]&&t[1]).length,timeline.filter(t=>!t[3]).length];
  }
  /** What the chat shows for the answer of POST /api/insights/ask. */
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
  const api={RANGES,SUGGESTIONS,MOOD_ICON,MOOD_TEXT,kpiCards,petMessage,habitCard,habitsChart,trendChart,weeklyBuckets,outcomeBuckets,askOutcome};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const $=id=>document.getElementById(id);
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const glyph=(name,color)=>{const s=node('span',undefined,`stat-card__icon stat-card__icon--${color}`),i=node('i',undefined,`fa-solid ${name}`);i.setAttribute('aria-hidden','true');s.setAttribute('aria-hidden','true');s.append(i);return s;};
  const state={range:'30d',ov:null,habit:null,seq:0,charts:{},kpi:{},chat:{entries:[],busy:false,greeted:false}};
  const GREEN='#11998e',RED='#dc2626',BLUE='#4272d7',GREY='#9ca3af';

  // ---- il coach (mascotte) -------------------------------------------------------------------------------
  function paintPet(host,mood){
    host.className=host.className.replace(/\bco-pet--(contento|neutro|preoccupato)\b/g,'').trim()+` co-pet--${mood}`;
    const face=node('span',undefined,'co-pet__mood'),i=node('i',undefined,`fa-solid ${MOOD_ICON[mood]}`),body=node('i',undefined,'fa-solid fa-robot co-pet__body');
    i.setAttribute('aria-hidden','true');body.setAttribute('aria-hidden','true');face.append(i);host.replaceChildren(body,face);
  }
  function paintPets(mood){
    for(const id of ['co-hero-pet','co-pet-fab','co-chat-pet'])paintPet($(id),mood);
    $('co-hero-pet').setAttribute('aria-label',MOOD_TEXT[mood]);$('co-pet-fab').setAttribute('aria-label',`${MOOD_TEXT[mood]}: apri la chat`);
  }

  // ---- card KPI ---------------------------------------------------------------------------------------------
  const KPIS=[['trips','Viaggi analizzati','fa-road','c1'],['line','In linea col solito','fa-circle-check','c2'],['streak','Di fila senza correzioni','fa-flag-checkered','c4'],
    ['improving','Abitudini in miglioramento','fa-arrow-trend-up','c2'],['worsening','Abitudini in peggioramento','fa-arrow-trend-down','c3'],['focus','Su cosa lavorare','fa-bullseye','c1']];
  function buildKpis(){
    for(const [key,text,icon,color] of KPIS){
      const body=$(`co-kpi-${key}`).querySelector('.trip-kpi__body'),head=node('div',undefined,'stat-card__head');
      head.append(node('p',text,'stat-card__label'),glyph(icon,color));
      const value=node('p',undefined,'stat-card__value'),note=node('span',undefined,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      delta.append(note);if(root.WaveLoading)root.WaveLoading.kpi(value,note);body.replaceChildren(head,value,delta);state.kpi[key]={value,note};
    }
  }
  function renderKpis(){
    const cards=kpiCards(state.ov);
    for(const key of Object.keys(cards)){state.kpi[key].value.textContent=cards[key].value;state.kpi[key].note.textContent=cards[key].note;}
  }

  // ---- grafici ----------------------------------------------------------------------------------------------
  const baseOptions=()=>({responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}}});
  function draw(id,config,hasData){
    const canvas=$(id),panel=canvas.closest('section'),empty=panel.querySelector('.co-empty');
    if(root.WaveLoading)root.WaveLoading.chartDone(canvas);
    empty.hidden=hasData;canvas.parentElement.hidden=!hasData;
    if(!root.Chart)return;
    if(!hasData){state.charts[id]?.destroy();delete state.charts[id];return;}
    const chart=state.charts[id];
    if(chart){chart.data=config.data;chart.options=config.options;chart.update();}else state.charts[id]=new root.Chart(canvas,config);
  }
  function renderCharts(){
    const ov=state.ov,enough=ov.habits.length>0,h=habitsChart(ov);
    draw('co-habits-canvas',{type:'bar',data:{labels:h.labels,datasets:[
      {label:'Migliori del solito',data:h.better,backgroundColor:GREEN,stack:'a'},{label:'In linea',data:h.ok,backgroundColor:GREY,stack:'a'},{label:'Da correggere',data:h.worse,backgroundColor:RED,stack:'a'}]},
      options:{...baseOptions(),indexAxis:'y',scales:{x:{stacked:true,beginAtZero:true,ticks:{precision:0}},y:{stacked:true,ticks:{autoSkip:false}}}}},enough);
    const habit=ov.habits.find(x=>x.area===state.habit),t=habit?trendChart(habit):null;
    draw('co-trend-canvas',{type:'line',data:{labels:t?t.labels:[],datasets:t?[
      {label:t.label,data:t.values,borderColor:BLUE,backgroundColor:BLUE,pointBackgroundColor:t.colors,pointBorderColor:t.colors,pointRadius:5,tension:.25},
      {label:'Il tuo solito',data:t.usual,borderColor:GREY,borderDash:[6,4],pointRadius:0,tension:0}]:[]},
      options:{...baseOptions(),scales:{y:{beginAtZero:true,title:{display:!!t,text:t?t.unit:''}},x:{ticks:{maxTicksLimit:8,maxRotation:0}}}}},!!t);
    const w=weeklyBuckets(ov.timeline);
    draw('co-timeline-canvas',{type:'bar',data:{labels:w.labels,datasets:[{label:'In linea',data:w.inLine,backgroundColor:GREEN,stack:'w'},{label:'Da correggere',data:w.toFix,backgroundColor:RED,stack:'w'}]},
      options:{...baseOptions(),scales:{x:{stacked:true},y:{stacked:true,beginAtZero:true,ticks:{precision:0}}}}},w.labels.length>0);
    const o=outcomeBuckets(ov.timeline);
    draw('co-outcome-canvas',{type:'doughnut',data:{labels:['In linea','Da correggere','Non confrontabili'],datasets:[{data:o,backgroundColor:[GREEN,RED,GREY]}]},
      options:{...baseOptions(),cutout:'60%'}},o.some(n=>n>0));
  }
  function syncHabits(){
    const select=$('co-habit-select'),habits=state.ov.habits;
    select.replaceChildren(...habits.map(h=>new Option(h.label,h.area)));
    if(!habits.some(h=>h.area===state.habit))state.habit=(state.ov.to_work_on[0])||(habits[0]&&habits[0].area)||null;
    select.value=state.habit||'';select.disabled=!habits.length;
  }

  // ---- elenchi ----------------------------------------------------------------------------------------------
  function renderHabitList(listId,emptyId,areas,kind){
    const list=$(listId),items=areas.map(a=>state.ov.habits.find(h=>h.area===a)).filter(Boolean).map(h=>habitCard(h,kind));
    list.replaceChildren();list.removeAttribute('aria-busy');$(emptyId).hidden=items.length>0;
    for(const item of items){
      const li=node('li',undefined,'ai-recent__item'),head=node('div',undefined,'ai-recent__head');
      head.append(node('strong',item.label),...(item.trend?[node('span',item.trend,`m-badge tag ${item.trendClass}`)]:[]));
      li.append(head,node('p',item.line,'ai-recent__summary'));if(item.tip)li.append(node('p',item.tip,'ai-tip-text'));list.append(li);
    }
  }
  function renderTrips(){
    const list=$('co-trips-list'),trips=state.ov.trips;list.replaceChildren();list.removeAttribute('aria-busy');$('co-trips-empty').hidden=trips.length>0;
    const names=area=>(state.ov.habits.find(h=>h.area===area)||{label:area}).label;
    for(const t of trips){
      const li=node('li',undefined,'ai-recent__item'),head=node('div',undefined,'ai-recent__head'),link=node('a',`Viaggio del ${when(t.start_ms)}`);
      link.href=`/trip?${new URLSearchParams({device:state.ov.device_id,trip:t.trip_id})}`;
      head.append(link,node('small',`${String(t.km).replace('.',',')} km`,'subtle'));
      if(!t.judged)head.append(node('span','Non confrontabile','m-badge tag status--process'));
      else if(!t.worse.length)head.append(node('span','In linea','m-badge tag status--approved'));
      li.append(head);
      if(t.worse.length)li.append(node('p',`Da correggere: ${t.worse.map(names).join(', ')}`,'ai-recent__summary'));
      if(t.better.length)li.append(node('p',`Meglio del solito: ${t.better.map(names).join(', ')}`,'ai-recent__summary subtle'));
      list.append(li);
    }
  }
  function renderHero(){
    const message=petMessage(state.ov);paintPets(message.mood);
    $('co-hero-bubble').replaceChildren(document.createTextNode(message.text));
    const goal=$('co-hero-goal');goal.hidden=!state.ov.goal;
    if(state.ov.goal){goal.replaceChildren();const i=node('i',undefined,'fa-solid fa-bullseye');i.setAttribute('aria-hidden','true');goal.append(i,document.createTextNode(` Obiettivo: ${state.ov.goal.text}`));}
    return message;
  }

  // ---- chat con il coach ----------------------------------------------------------------------------------
  function renderChat(){
    const list=$('co-chat-log');list.replaceChildren();
    for(const e of state.chat.entries){
      const li=node('li',undefined,`co-chat__msg co-chat__msg--${e.from}${e.kind==='error'?' is-error':''}`);
      li.append(node('p',e.pending?'Sto leggendo i tuoi dati…':e.text));list.append(li);
    }
    list.scrollTop=list.scrollHeight;
  }
  function openChat(open){
    const panel=$('co-chat'),fab=$('co-pet-fab');
    panel.hidden=!open;fab.setAttribute('aria-expanded',String(open));
    if(open){
      if(!state.chat.greeted&&state.ov){state.chat.greeted=true;state.chat.entries.push({from:'coach',text:`${petMessage(state.ov).text} Chiedimi quello che vuoi sui tuoi dati.`});}
      renderChat();$('co-chat-input').focus();
    }else fab.focus();
  }
  async function ask(text){
    text=(text||'').trim();if(state.chat.busy||!text)return;
    const pending={from:'coach',pending:true};
    state.chat.busy=true;$('co-chat-send').disabled=true;state.chat.entries.push({from:'you',text},pending);renderChat();
    try{
      const response=await fetch('/api/insights/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:text})});
      let body=null;try{body=await response.json();}catch{body=null;}
      Object.assign(pending,askOutcome(response.status,body));
    }catch{Object.assign(pending,askOutcome(0,null));}
    pending.pending=false;state.chat.busy=false;$('co-chat-send').disabled=false;renderChat();
  }
  function buildChat(){
    const chips=$('co-chat-chips');
    for(const text of SUGGESTIONS){const chip=node('button',text,'btn btn-sm btn-outline-secondary co-chip');chip.type='button';chip.addEventListener('click',()=>ask(text));chips.append(chip);}
    $('co-chat-form').addEventListener('submit',event=>{event.preventDefault();const input=$('co-chat-input'),text=input.value;if(text.trim()){input.value='';ask(text);}});
    $('co-pet-fab').addEventListener('click',()=>openChat($('co-chat').hidden));
    $('co-hero-ask').addEventListener('click',()=>openChat(true));
    $('co-chat-close').addEventListener('click',()=>openChat(false));
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('co-chat').hidden)openChat(false);});
  }

  // ---- filtri e caricamento -----------------------------------------------------------------------------
  function buildFilters(){
    const presets=$('co-presets');presets.replaceChildren();
    for(const [value,text] of RANGES){
      const button=node('button',text,'btn btn-sm btn-outline-secondary');button.type='button';button.dataset.range=value;
      button.addEventListener('click',()=>{state.range=value;syncFilters();load();});presets.append(button);
    }
    $('co-habit-select').addEventListener('change',event=>{state.habit=event.target.value;if(state.ov)renderCharts();});
  }
  const syncFilters=()=>{for(const b of $('co-presets').children)b.setAttribute('aria-pressed',String(b.dataset.range===state.range));};
  async function load(){
    const seq=++state.seq,message=$('co-message');
    try{
      const response=await fetch(`/api/insights/coaching?${new URLSearchParams({range:state.range})}`,{cache:'no-store'});
      if(!response.ok)throw Error(response.status===404?'nessun dispositivo ha ancora inviato dati':`errore ${response.status}`);
      const ov=await response.json();
      if(seq!==state.seq)return;
      state.ov=ov;message.hidden=true;syncHabits();renderKpis();renderCharts();renderHero();
      renderHabitList('co-work-list','co-work-empty',ov.to_work_on,'work');renderHabitList('co-strengths-list','co-strengths-empty',ov.strengths,'strength');renderTrips();
      $('co-updated').textContent=`Aggiornato alle ${new Date().toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'})}`;
    }catch(error){
      if(seq!==state.seq)return;
      message.hidden=false;message.textContent=`Impossibile leggere i dati del coach (${error.message})`;
      for(const id of ['co-work-list','co-strengths-list','co-trips-list'])$(id).replaceChildren();
      document.querySelectorAll('.coach-chart canvas').forEach(c=>root.WaveLoading&&root.WaveLoading.chartDone(c));      // an error must not shimmer forever
      for(const key of Object.keys(state.kpi)){state.kpi[key].value.textContent='—';state.kpi[key].note.textContent='dati non disponibili';}
      $('co-hero-bubble').textContent='Non riesco a leggere i tuoi dati adesso.';paintPets('neutro');
    }
  }

  // ---- griglia personalizzabile ------------------------------------------------------------------------
  /* Layout standard (12 colonne, righe da 3 rem): il coach e il periodo sulla stessa riga, sei KPI su due righe da tre, i quattro grafici a coppie,
     gli elenchi affiancati e gli ultimi viaggi a tutta larghezza. Sotto i 992 px le sezioni vanno in colonna nello stesso ordine. */
  const LAYOUT=[
    {id:'hero',el:'co-hero',label:'Il tuo coach',glyph:'fa-robot',group:'Coach',x:0,y:0,w:8,h:5,minW:4,minH:4},
    {id:'filters',el:'co-filters',label:'Periodo',glyph:'fa-sliders',group:'Filtri',x:8,y:0,w:4,h:5,minW:3,minH:4},
    {id:'kpi-trips',el:'co-kpi-trips',label:'Viaggi analizzati',glyph:'fa-road',group:'Riepilogo',x:0,y:5,w:4,h:2,minW:2,minH:2},
    {id:'kpi-line',el:'co-kpi-line',label:'In linea col solito',glyph:'fa-circle-check',group:'Riepilogo',x:4,y:5,w:4,h:2,minW:2,minH:2},
    {id:'kpi-streak',el:'co-kpi-streak',label:'Di fila senza correzioni',glyph:'fa-flag-checkered',group:'Riepilogo',x:8,y:5,w:4,h:2,minW:2,minH:2},
    {id:'kpi-improving',el:'co-kpi-improving',label:'Abitudini in miglioramento',glyph:'fa-arrow-trend-up',group:'Riepilogo',x:0,y:7,w:4,h:2,minW:2,minH:2},
    {id:'kpi-worsening',el:'co-kpi-worsening',label:'Abitudini in peggioramento',glyph:'fa-arrow-trend-down',group:'Riepilogo',x:4,y:7,w:4,h:2,minW:2,minH:2},
    {id:'kpi-focus',el:'co-kpi-focus',label:'Su cosa lavorare',glyph:'fa-bullseye',group:'Riepilogo',x:8,y:7,w:4,h:2,minW:2,minH:2},
    {id:'chart-habits',el:'co-chart-habits',label:'Abitudini, viaggio per viaggio',glyph:'fa-chart-column',group:'Grafici',x:0,y:9,w:6,h:8,minW:3,minH:5},
    {id:'chart-trend',el:'co-chart-trend',label:"Andamento di un'abitudine",glyph:'fa-chart-line',group:'Grafici',x:6,y:9,w:6,h:8,minW:3,minH:5},
    {id:'chart-timeline',el:'co-chart-timeline',label:'Settimana per settimana',glyph:'fa-chart-column',group:'Grafici',x:0,y:17,w:6,h:8,minW:3,minH:5},
    {id:'chart-outcome',el:'co-chart-outcome',label:'Come sono andati i viaggi',glyph:'fa-chart-pie',group:'Grafici',x:6,y:17,w:6,h:8,minW:3,minH:5},
    {id:'work',el:'co-work',label:'Su cosa lavorare',glyph:'fa-bullseye',group:'Elenchi',x:0,y:25,w:6,h:10,minW:3,minH:4},
    {id:'strengths',el:'co-strengths',label:'I tuoi punti di forza',glyph:'fa-flag-checkered',group:'Elenchi',x:6,y:25,w:6,h:10,minW:3,minH:4},
    {id:'trips',el:'co-trips',label:'Ultimi viaggi',glyph:'fa-road',group:'Elenchi',x:0,y:35,w:12,h:10,minW:4,minH:4}];

  buildKpis();buildFilters();syncFilters();buildChat();paintPets('neutro');
  $('co-refresh').addEventListener('click',load);
  if(root.WaveLayoutGrid)new root.WaveLayoutGrid.LayoutGrid({key:'coaching',container:$('co-layout'),catalog:LAYOUT,barHost:$('co-page-bar')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  setInterval(()=>{if(!document.hidden)load();},60000);
  load();
})(globalThis);
