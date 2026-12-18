/* WAVE Next — testi, etichette e formati delle pagine Guida, Notifiche, Sistema, Assistente e Manutenzione (funzioni pure, provate in Node).
   Stesse parole e stesse regole delle pagine classiche; il backend resta la fonte dei numeri. */
(function(root){
  'use strict';
  const pad=n=>String(n).padStart(2,'0');
  const dec=(v,d)=>v.toFixed(d).replace('.',',');
  const clock=ms=>{const d=new Date(ms);return `${pad(d.getHours())}:${pad(d.getMinutes())}`;};
  const stamp=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const dayMonth=ms=>{const d=new Date(ms);return `${pad(d.getDate())}/${pad(d.getMonth()+1)}`;};
  /** Etichetta di un secchiello del grafico: ora per periodi brevi, giorno per quelli lunghi. */
  function bucketLabel(ms,range){
    const d=new Date(ms),day=dayMonth(ms);
    return range==='30d'||range==='90d'?day:range==='14d'||range==='7d'?`${day} ${pad(d.getHours())}:00`:`${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // ---- Sistema -----------------------------------------------------------------------------------------------------------
  const bytes=n=>{
    if(!Number.isFinite(n))return '—';
    const units=['B','KB','MB','GB','TB'];let v=Math.abs(n),i=0;
    while(v>=1024&&i<units.length-1){v/=1024;i++;}
    return `${n<0?'-':''}${i===0?Math.round(v):dec(v,v>=100?0:1)} ${units[i]}`;
  };
  /** «12 s», «5 min», «3 h», «4 giorni»: da quanto tempo o per quanto. */
  function span(ms){
    if(!Number.isFinite(ms))return '—';
    const s=Math.max(0,Math.round(ms/1000));if(s<60)return `${s} s`;
    const m=Math.round(s/60);if(m<60)return `${m} min`;
    const h=Math.round(m/60);return h<48?`${h} h`:`${Math.round(h/24)} giorni`;
  }
  const duration=ms=>!Number.isFinite(ms)?'—':ms<1000?`${Math.round(ms)} ms`:`${dec(ms/1000,1)} s`;
  const LEVEL_TEXT={ok:'In regola',info:'Info',warning:'Attenzione',critical:'Problema'};
  const levelText=l=>LEVEL_TEXT[l]||l;
  const levelPill=l=>l==='critical'?'bad':l==='warning'?'warn':l==='info'?'accent':'ok';
  const SYS_RANGES=[['1h','Ultima ora'],['24h','24 ore'],['7d','7 giorni'],['14d','14 giorni']];
  /** Le otto card di Sistema: valore e nota, come parole. */
  function systemKpis(status){
    const d=status.data||{},o=status.overall||{level:'ok',warnings:0,critical:0},newest=(status.devices||[])[0];
    const overall=o.critical?{value:o.critical===1?'1 problema':`${o.critical} problemi`,note:o.warnings?`e ${o.warnings} ${o.warnings===1?'avviso':'avvisi'}`:'Guarda i controlli di salute'}
      :o.warnings?{value:o.warnings===1?'1 avviso':`${o.warnings} avvisi`,note:'Guarda i controlli di salute'}:{value:'Tutto a posto',note:'Nessun avviso né problema'};
    const free=d.disk_total_bytes?d.disk_free_bytes/d.disk_total_bytes:null,dbTotal=(d.db_bytes||0)+(d.wal_bytes||0);
    return [
      ['Stato complessivo',overall.value,overall.note,o.level],
      ["Ultimo dato dall'auto",newest?(newest.age_ms<2000?'adesso':`${span(newest.age_ms)} fa`):'—',newest?(newest.age_ms>120000?"L'auto è ferma: normale":newest.device_id):'Nessun dispositivo ha ancora inviato dati'],
      ['Messaggi salvati',d.messages_24h==null?'—':String(d.messages_24h),d.messages_24h==null?'Serve almeno un giorno di storico':'nelle ultime 24 ore'],
      ['Database',d.db_bytes==null?'—':bytes(dbTotal),d.growth_bytes_per_day==null?'Crescita non ancora misurabile':`${d.growth_bytes_per_day>=0?'+':''}${bytes(d.growth_bytes_per_day)} al giorno`],
      ['Spazio libero',free==null?'—':`${Math.round(free*100)} %`,free==null?'Non misurabile':`${bytes(d.disk_free_bytes)} liberi${d.days_to_full!=null&&d.days_to_full<365?` · pieno tra circa ${Math.round(d.days_to_full)} giorni`:''}`],
      ['Coda di elaborazione',d.queue_capacity?`${d.queue_depth??0}/${d.queue_capacity}`:'—',d.queue_capacity?`ritardo ${duration(d.lag_ms||0)}`:'MQTT non attivo'],
      ['Memoria del backend',d.rss_bytes==null?'—':bytes(d.rss_bytes),d.load1==null?'Carico non disponibile':`carico del processore ${dec(d.load1,2)}`],
      ['Acceso da',span(status.uptime_ms),"dall'ultimo avvio del backend"]];
  }

  // ---- Assistente ----------------------------------------------------------------------------------------------------------
  const OUTCOME={ok:'Riuscita',rejected:'Risposta scartata',retry:'Servizio non disponibile',timeout:'Nessuna risposta in tempo',quota:'Quota giornaliera esaurita',
    minute:'Limite al minuto',gone:'Modello non trovato',auth:'Chiave rifiutata',thinking:'Ragionamento non supportato',invalid:'Risposta non valida',
    disabled:'Modello disattivato',exhausted:'Quota esaurita per oggi',budget:'Tetto giornaliero raggiunto',busy:'Troppe richieste ravvicinate'};
  const outcomeLabel=k=>OUTCOME[k]||k;
  const THINKING={low:'basso',medium:'medio',high:'alto'};
  const thinkingLabel=l=>THINKING[l]||'spento';
  const LEVELS=[['off','Spento'],['low','Basso'],['medium','Medio'],['high','Alto']];
  const AI_RANGES=[['1h','Ultima ora'],['24h','24 ore'],['7d','7 giorni'],['30d','30 giorni']];
  const TONE={calma:'Guida calma',normale:'Guida normale',sportiva:'Guida sportiva',non_valutabile:'Stile non valutabile'};
  const tokens=n=>!Number.isFinite(n)?'—':n>=1e6?`${dec(n/1e6,1)} M`:n>=1e3?`${dec(n/1e3,1)} K`:String(Math.round(n));
  const percent=r=>Number.isFinite(r)?`${Math.round(r*100)} %`:'—';
  const pct=(v,t)=>t>0?Math.max(0,Math.min(100,Math.round(v/t*100))):0;
  const roleOf=(i,n)=>n>1&&i===n-1?'Ripiego':i===0?'Principale':'Alternativo';
  const ROLE_NOTE={Principale:'prima scelta: testi di qualità, poche richieste al giorno',Alternativo:'se il precedente non risponde o ha finito la quota',Ripiego:'più leggero, molte richieste: ultima rete'};
  function meter(model){
    const unusable=model.exhausted||!!model.disabled;
    return {usedPct:pct(model.calls_today,model.daily_limit),capPct:pct(model.daily_cap,model.daily_limit),remaining:unusable?0:model.remaining_today,
      state:model.disabled?'disabled':model.exhausted?'exhausted':model.remaining_today<1?'capped':'ok'};
  }
  const STATE_TEXT={ok:'Disponibile',capped:'Tetto giornaliero raggiunto',exhausted:'Quota esaurita per oggi',disabled:'Disattivato'};
  function resetIn(ms,now){const m=Math.max(0,Math.round((ms-now)/60000));return m<60?`tra ${m} min`:`tra ${Math.floor(m/60)} h ${pad(m%60)} min`;}
  function testOutcome(result){
    if(!result)return {kind:'error',text:'Nessuna risposta dal backend'};
    if(result.ok)return {kind:'ok',text:`Funziona · ${duration(result.latency_ms)}${Number.isFinite(result.output_tokens)?` · ${tokens(result.output_tokens)} token scritti`:''}`};
    return {kind:'error',text:[outcomeLabel(result.outcome),result.detail].filter(Boolean).join(' · ')};
  }
  function aiKpis(stats,status,now){
    const t=stats.totals,top=Object.entries(stats.errors_by_kind).sort((a,b)=>b[1]-a[1])[0];
    const models=status?status.models:[],left=models.reduce((s,m)=>s+(m.remaining_today||0),0),allowed=models.reduce((s,m)=>s+(m.daily_cap||0),0);
    return [['Richieste',String(t.requests),`${t.ok} riuscite · ${t.errors} con errore`],
      ['Tasso di successo',percent(t.success_rate),t.requests?`${t.ok} su ${t.requests} richieste`:'Nessuna richiesta nel periodo'],
      ['Errori',String(t.errors),top?`${outcomeLabel(top[0])}: ${top[1]}`:'Nessun errore nel periodo'],
      ['Token inviati',tokens(t.input_tokens),'nel periodo'],['Token scritti',tokens(t.output_tokens),'ragionamento incluso'],
      ['Latenza media',duration(t.avg_latency_ms),'delle richieste riuscite'],
      ['Rimaste oggi',status?String(left):'—',status?`su ${allowed} consentite`:'Stato non disponibile'],
      ['Quota azzerata',status?resetIn(status.resets_at_ms,now):'—',status?`alle ${clock(status.resets_at_ms)}, mezzanotte californiana`:'Stato non disponibile']];
  }

  // ---- Notifiche ----------------------------------------------------------------------------------------------------------
  const OPERATOR_TEXT={'>':'maggiore di','>=':'almeno','<':'minore di','<=':'al massimo'};
  const SEVERITY_LABEL={info:'Informazione',warning:'Attenzione',critical:'Critica'};
  const COOLDOWN=[[0,'una sola volta per superamento'],[60,'ogni minuto finché persiste'],[300,'ogni 5 minuti finché persiste'],[900,'ogni 15 minuti finché persiste'],[3600,'ogni ora finché persiste']];
  const cooldownLabel=s=>(COOLDOWN.find(c=>c[0]===s)||[0,`ogni ${Math.round(s/60)} minuti finché persiste`])[1];
  const numText=v=>Number.isInteger(v)?String(v):String(Math.round(v*100)/100).replace('.',',');
  const describeRule=r=>`${r.metric_label} ${OPERATOR_TEXT[r.operator]||r.operator} ${numText(r.threshold)}${r.unit?` ${r.unit}`:''}`;
  const SWITCH_LABEL={enabled:'Attivo',in_app:'Sul sito',telegram:'Telegram',push:'Telefono'};
  const SWITCH_OVERRIDE={trip_ai:{enabled:'Scrivi dopo ogni viaggio',telegram:'Aggiungi a Telegram'},week_ai:{enabled:'Scrivi dopo ogni riepilogo',telegram:'Aggiungi a Telegram'}};
  const switchLabel=(kind,f)=>(SWITCH_OVERRIDE[kind]||{})[f]||SWITCH_LABEL[f];
  const PARAM_LABEL={silence_s:"Silenzio prima dell'allarme (secondi)",grace_s:"Tolleranza prima dell'allarme (secondi)",free_percent:'Allarme sotto questo spazio libero (%)',hour:'Ora di invio il lunedì (ora italiana)',lamp_s:'Secondi con la spia accesa a motore avviato prima dell’avviso'};
  const PARAM_RANGE={silence_s:[30,3600],grace_s:[10,3600],free_percent:[1,50],hour:[0,23],lamp_s:[10,300]};
  function channelText(s){
    if(!s||!s.enabled)return "Canale non configurato: imposta WAVECAR_TELEGRAM_TOKEN e WAVECAR_TELEGRAM_CHAT_ID nell'ambiente del backend. Finché manca, le notifiche restano solo sul sito.";
    const parts=['Canale attivo',`${s.pending} in coda`,`${s.failed} non consegnati`];
    if(s.dropped)parts.push(`${s.dropped} scartati (coda piena)`);
    parts.push(s.public_link?'link fuori casa impostato':'link fuori casa mancante',s.lan_link?'link a casa impostato':'link a casa mancante');
    return parts.join(' · ')+(s.last_error?`. Ultimo errore: ${s.last_error}`:'');
  }

  // ---- Coaching ----------------------------------------------------------------------------------------------------------
  const COACH_RANGES=[['7d','7 giorni'],['30d','30 giorni'],['90d','90 giorni'],['all','Tutto']];
  const MOOD_TEXT={contento:'Il coach è contento',neutro:'Il coach è tranquillo',preoccupato:'Il coach è preoccupato'};
  const lower=t=>t.charAt(0).toLowerCase()+t.slice(1);
  const joinWords=a=>a.length<2?a.join(''):`${a.slice(0,-1).join(', ')} e ${a[a.length-1]}`;
  function coachKpis(ov){
    const k=ov.kpis,names=t=>{const l=ov.habits.filter(h=>h.trend===t).map(h=>lower(h.label));return l.length?joinWords(l):'nessuna';};
    const focus=k.focus_area?ov.habits.find(h=>h.area===k.focus_area):null;
    return [['Viaggi analizzati',String(k.trips),k.judged?`${k.judged} confrontati col tuo solito`:'servono più viaggi per il confronto'],
      ['In linea col solito',k.in_line_percent==null?'—':`${k.in_line_percent} %`,k.judged?'viaggi senza nulla da correggere':'nessun viaggio confrontabile'],
      ['Di fila senza correzioni',String(k.streak),k.streak===1?'viaggio senza correzioni':'viaggi di fila senza correzioni'],
      ['Abitudini in miglioramento',String(k.improving),names('in miglioramento')],['Abitudini in peggioramento',String(k.worsening),names('in peggioramento')],
      ['Su cosa lavorare',focus?focus.label:'—',ov.goal?ov.goal.text:'nessuna abitudine da correggere']];
  }
  function coachMessage(ov){
    const k=ov.kpis,work=ov.to_work_on.slice(0,2).map(a=>{const h=ov.habits.find(x=>x.area===a);return h?lower(h.label):a;});
    if(!k.judged)return {mood:'neutro',text:'Ciao! Mi servono ancora qualche viaggio (almeno 4, da 3 km in su) per conoscere il tuo solito e dirti cosa migliorare.'};
    if(ov.mood==='contento')return {mood:'contento',text:k.streak>=2?`Ottimo lavoro! Gli ultimi ${k.streak} viaggi sono in linea col tuo solito.`:`Ottimo lavoro: il ${k.in_line_percent} % dei viaggi è in linea col tuo solito.`};
    if(ov.mood==='preoccupato')return {mood:'preoccupato',text:`Ultimamente qualcosa è scappato: lavoriamo su ${joinWords(work)}.`};
    return {mood:'neutro',text:work.length?`Sei quasi in linea col tuo solito: occhio a ${joinWords(work)}.`:'Tutto nella norma: nessuna abitudine fuori dal tuo solito.'};
  }
  function weeklyBuckets(timeline){
    const weeks=new Map();
    for(const [ms,worse,,judged] of timeline){
      if(!judged)continue;
      const d=new Date(ms);d.setHours(0,0,0,0);d.setDate(d.getDate()-(d.getDay()+6)%7);
      const key=d.getTime(),w=weeks.get(key)||{label:dayMonth(key),inLine:0,toFix:0};
      if(worse>0)w.toFix++;else w.inLine++;weeks.set(key,w);
    }
    const list=[...weeks.entries()].sort((a,b)=>a[0]-b[0]).map(e=>e[1]);
    return {labels:list.map(w=>w.label),inLine:list.map(w=>w.inLine),toFix:list.map(w=>w.toFix)};
  }
  const outcomeBuckets=t=>[t.filter(x=>x[3]&&!x[1]).length,t.filter(x=>x[3]&&x[1]).length,t.filter(x=>!x[3]).length];

  // ---- Manovre (Driving v3) -------------------------------------------------------------------------------------------------
  const MAN_TYPES={1:'Frenata',2:'Accelerazione',3:'Sterzata',4:'Strattone'};
  const MAN_SEVERITIES={1:'Lieve',2:'Media',3:'Forte'};
  const MAN_ICON={1:'down',2:'up',3:'leftright',4:'bolt'};
  const FLAGS={1:'Segnale perso durante la manovra',2:'Pacchetti persi a bordo',4:'Manovra lunga, divisa in due',8:'Traccia incompleta all’inizio',16:'Traccia non inviata (rete occupata)',
    32:'Posizione non disponibile',64:'Orario UTC non disponibile',128:'Più di 8 componenti: elenco troncato'};
  const TRACE_STATUS={complete:'Traccia completa',pending:'Traccia in arrivo',incomplete:'Traccia incompleta',inconsistent:'Traccia incoerente',absent:'Traccia non disponibile'};
  const CHANNELS={speed:'Velocità',long_accel:'Accelerazione longitudinale',lat_accel:'Accelerazione laterale',yaw:'Imbardata',steering:'Angolo sterzo',brake_pressure:'Pressione freno',pedal:'Pedale acceleratore',rpm:'Giri motore',gear:'Marcia'};
  const fmt=(v,d=1)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:d}):'Non disponibile';
  const manDuration=ms=>typeof ms!=='number'?'Non disponibile':ms<1000?`${ms} ms`:`${fmt(ms/1000,2)} s`;
  const flagNames=bits=>Object.keys(FLAGS).map(Number).filter(b=>bits&b).map(b=>FLAGS[b]);
  function manMoment(item){
    if(item.utc_start_ms==null)return 'Orario non disponibile';
    const d=new Date(Number(item.utc_start_ms));return Number.isNaN(d.getTime())?'Orario non disponibile':d.toLocaleString('it-IT');
  }
  function manPosition(item){
    const p=item.start_position;if(!p||p.lat_e7==null)return 'Posizione non disponibile';
    return `${fmt(Number(p.lat_e7)/1e7,5)}, ${fmt(Number(p.lon_e7)/1e7,5)}`;
  }
  function qualityLines(item){
    const q=item.quality||{},lines=[q.data_incomplete?'Dati incompleti: alcuni segnali usati dalla manovra sono mancati':'Dati completi sui segnali usati'];
    if(q.missed_samples)lines.push(`${q.missed_samples} campioni persi sui segnali usati`);
    lines.push(...flagNames(q.flags||0),TRACE_STATUS[item.trace?.status]||'Traccia non disponibile');return lines;
  }
  const manComponents=item=>(item.components||[]).map(c=>({label:`${MAN_TYPES[c.type]||'Manovra'} · ${MAN_SEVERITIES[c.severity]||'—'}`,start:manDuration(c.start_offset_ms),duration:manDuration(c.duration_ms),
    peak:`${fmt(c.peak,2)} ${c.type<=2?'m/s²':'m/s³'}`,gap:!!c.signal_gap}));
  function manSummary(summary){
    if(!summary)return 'Nessuna manovra registrata';
    const NAMES={BRAKING:'Frenate',ACCELERATION:'Accelerazioni',STEERING:'Sterzate',JERK:'Strattoni'};
    const parts=Object.entries(summary.by_type||{}).map(([n,lv])=>{const c=Object.values(lv).reduce((a,b)=>a+b,0);return c?`${NAMES[n]||n}: ${c}`:null;}).filter(Boolean);
    return `${summary.total} ${summary.total===1?'manovra':'manovre'}${parts.length?' · '+parts.join(' · '):''}`;
  }

  const api={pad,dec,clock,stamp,dayMonth,bucketLabel,bytes,span,duration,levelText,levelPill,SYS_RANGES,systemKpis,OUTCOME,outcomeLabel,thinkingLabel,LEVELS,AI_RANGES,TONE,tokens,percent,pct,roleOf,ROLE_NOTE,
    meter,STATE_TEXT,resetIn,testOutcome,aiKpis,OPERATOR_TEXT,SEVERITY_LABEL,COOLDOWN,cooldownLabel,describeRule,switchLabel,PARAM_LABEL,PARAM_RANGE,channelText,COACH_RANGES,MOOD_TEXT,coachKpis,coachMessage,
    weeklyBuckets,outcomeBuckets,MAN_TYPES,MAN_SEVERITIES,MAN_ICON,CHANNELS,manDuration,manMoment,manPosition,qualityLines,manComponents,manSummary,fmt};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveNext=Object.assign(root.WaveNext||{},{m:api});
})(globalThis);
