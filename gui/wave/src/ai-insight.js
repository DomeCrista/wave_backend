/* Commento dell'assistente (Gemini) di un viaggio: letto dal database, scritto solo a richiesta (ADR-0107). Usato nello Storico viaggi. */
(function(root){
  'use strict';
  const TONE={calma:'Guida calma',normale:'Guida normale',sportiva:'Guida sportiva',non_valutabile:'Stile non valutabile'};
  const TONE_CLASS={calma:'status--approved',normale:'status--process',sportiva:'status--denied',non_valutabile:'status--process'};
  const TOPIC={consumo:'Consumo',stile:'Stile',prossimo_viaggio:'Per il prossimo viaggio',carburante:'Carburante'};
  const CONFIDENCE={bassa:'confidenza bassa',media:'confidenza media',alta:'confidenza alta'};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const toneLabel=tone=>TONE[tone]||'Stile non valutabile';
  const toneClass=tone=>TONE_CLASS[tone]||'status--process';
  const topicLabel=topic=>TOPIC[topic]||'Previsione';
  const confidenceLabel=value=>CONFIDENCE[value]||'';
  const modelName=id=>{const labels=root.WaveModelLabel||(typeof require==='function'?require('./model-label.js'):null);return (labels&&labels.label(id))||id||'Gemini';};
  const footnote=insight=>`Scritto da ${modelName(insight.model)} · ${when(insight.created_at_ms)} · sono stime, non misure`;
  /** Requests left today on the first model that can still answer, from /api/insights/ai/status. */
  function remainingToday(status){
    if(!status||!status.enabled)return 0;
    return (status.models||[]).reduce((sum,model)=>sum+(model.remaining_today||0),0);
  }
  /** Why a generation failed, in words: the status carries the last error of the model chain. */
  function failureText(status){
    const reason=status&&status.last_error;
    return reason?`Gemini non ha risposto (${reason}). Il report numerico resta valido: riprova più tardi.`:'Gemini non ha risposto. Riprova più tardi.';
  }
  /** What the backend is doing right now, in words (the job's real phase; `wait_s` counts down to `until_ms`). */
  function phaseText(job,now=Date.now()){
    if(!job)return "L'assistente sta scrivendo…";
    const left=job.until_ms?Math.max(0,Math.ceil((job.until_ms-now)/1000)):job.wait_s||0,model=job.model?` (${modelName(job.model)})`:'';
    switch(job.phase){
      case 'queued':return "In coda: un'altra generazione è in corso…";
      case 'spacing':return `Pausa di ${left} s tra una richiesta e l'altra: il piano gratuito ne consente poche al minuto${model}…`;
      case 'asking':return `Gemini sta scrivendo${model}…`;
      case 'retrying':return `Il modello non ha risposto, riprovo tra ${left} s${model}…`;
      case 'limit':return `Limite al minuto raggiunto, attendo ${left} s${model}…`;
      case 'fallback':return `Passo al modello di ripiego${model}…`;
      case 'checking':return 'Controllo e salvo il testo…';
      default:return "L'assistente sta scrivendo…";
    }
  }
  /** Position in the chain of models: a generation has no time limit, so the bar counts the models already left behind. */
  function progressPercent(job){
    if(!job||!job.steps)return 0;
    return Math.max(0,Math.min(100,Math.round((Math.max(0,(job.step||1)-1)/job.steps)*100)));
  }
  const number=value=>String(Math.round(value*10)/10).replace('.',',');
  const TREND_NOTE={'in miglioramento':'sta migliorando','in peggioramento':'sta peggiorando',stabile:'stabile'};
  /** One line per habit: this trip against the driver's own usual, as the backend measured it (WI-140). */
  function coachRows(coaching){
    if(!coaching||coaching.status!=='ok')return [];
    const row=(item,kind)=>({kind,label:item.label,value:`${number(item.value)} ${item.unit}`,usual:`${number(item.usual)}`,
      change:`${kind==='focus'?'+':'−'}${item.percent} %`,trend:TREND_NOTE[item.trend]||''});
    return [...coaching.focus.map(i=>row(i,'focus')),...coaching.strengths.map(i=>row(i,'strength'))];
  }
  /** Why the coach has nothing to compare, in words; '' when it has. */
  function coachNote(coaching){
    if(!coaching)return '';
    if(coaching.status==='too_short')return 'Viaggio troppo breve per giudicare le abitudini di guida.';
    if(coaching.status==='few_trips')return 'Servono almeno 3 viaggi precedenti per confrontarti con il tuo solito.';
    return coaching.focus.length||coaching.strengths.length?'':'Questo viaggio è in linea con il tuo solito: niente da correggere.';
  }
  const api={coachRows,coachNote,toneLabel,toneClass,topicLabel,confidenceLabel,footnote,remainingToday,failureText,phaseText,progressPercent};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  const icon=glyph=>{const i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');return i;};
  let statusPromise=null;
  async function call(method,path,body){
    const response=await fetch(path,{method,cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
    const data=await response.json().catch(()=>({}));
    return {status:response.status,data};
  }
  const loadStatus=(fresh=false)=>{if(fresh||!statusPromise)statusPromise=call('GET','/api/insights/ai/status').then(r=>r.status===200?r.data:null).catch(()=>null);return statusPromise;};

  let renderSeq=0;
  /** The coach: the assistant's words (if written) and the habits measured by the backend, with no model call. */
  async function addCoach(host,ctx,words){
    const mine=host.dataset.renderId;
    let coaching=null;
    try{const r=await call('GET',`/api/insights/devices/${encodeURIComponent(ctx.device)}/trips/${ctx.trip}/coaching`);if(r.status===200)coaching=r.data.coaching;}catch(e){coaching=null;}
    if(host.dataset.renderId!==mine||(!coaching&&!words))return;
    const card=node('section',undefined,'ai-card ai-coach'),title=node('h4');title.append(icon('fa-flag-checkered'),document.createTextNode(' Coaching'));card.append(title);
    if(words){
      card.append(node('p',words.focus,'ai-summary'));
      const steps=node('ul',undefined,'ai-predictions');for(const step of words.steps)steps.append(node('li',step));card.append(steps);
    }
    const rows=coachRows(coaching);
    if(rows.length){
      const list=node('ul',undefined,'ai-coach__rows');
      for(const r of rows){
        const li=node('li',undefined,`ai-coach__row ai-coach__row--${r.kind}`);
        li.append(node('strong',r.label),node('span',`${r.value} · tuo solito ${r.usual}`,'subtle'),node('span',r.change,`m-badge tag ${r.kind==='focus'?'status--denied':'status--approved'}`));
        if(r.trend)li.append(node('small',r.trend,'subtle'));
        list.append(li);
      }
      card.append(list);
    }else{const note=coachNote(coaching);if(note)card.append(node('p',note,'subtle'));}
    const goal=words?words.goal:coaching&&coaching.goal&&coaching.goal.text;
    if(goal){const p=node('p',undefined,'ai-tip');p.append(icon('fa-flag-checkered'),document.createTextNode(` Obiettivo: ${goal}`));card.append(p);}
    if(card.childNodes.length>1)host.append(card);
  }

  function renderInsight(host,ctx,insight,status){
    const out=insight.output,card=node('section',undefined,'ai-card');
    const head=node('div',undefined,'ai-card__head'),title=node('h4');title.append(icon('fa-robot'),document.createTextNode(" Commento dell'assistente"));
    head.append(title,node('span',toneLabel(out.driving.tone),`m-badge tag ai-tone ${toneClass(out.driving.tone)}`));
    const list=node('ul',undefined,'ai-predictions');
    for(const p of out.predictions){
      const li=node('li');li.append(node('strong',`${topicLabel(p.topic)}: `),document.createTextNode(p.text),node('small',` · ${confidenceLabel(p.confidence)}`,'subtle'));list.append(li);
    }
    const tip=node('p',undefined,'ai-tip');tip.append(icon('fa-lightbulb'),document.createTextNode(` ${out.tip}`));
    const foot=node('div',undefined,'ai-card__foot'),note=node('small',footnote(insight),'subtle');
    const again=node('button','Riscrivi','m-btn m-btn--ghost ai-regenerate');again.type='button';
    const left=remainingToday(status);
    again.title=status&&status.enabled?`Usa una richiesta a Gemini (oggi ne restano ${left})`:"L'assistente non è attivo";
    again.disabled=!status||!status.enabled||left<1;
    again.addEventListener('click',()=>generate(host,ctx,true));
    foot.append(note,again);
    card.append(head,node('p',out.summary,'ai-summary'),node('p',out.driving.comment,'ai-comment subtle'),list,tip,foot);
    host.dataset.renderId=String(++renderSeq);host.replaceChildren(card);addCoach(host,ctx,out.coaching);
  }
  function renderEmpty(host,ctx,status,message){
    const box=node('div',undefined,'ai-card ai-card--empty');
    const title=node('h4');title.append(icon('fa-robot'),document.createTextNode(" Commento dell'assistente"));
    box.append(title);
    if(message)box.append(node('p',message,'ai-error'));
    if(status&&status.enabled){
      box.append(node('p','Nessun commento per questo viaggio.','subtle'));
      const button=node('button','Scrivi il commento','m-btn m-btn--primary ai-generate');button.type='button';
      button.disabled=remainingToday(status)<1;
      button.title=button.disabled?'Le richieste di oggi sono finite: si azzerano a mezzanotte, ora della California':`Usa una richiesta a Gemini (oggi ne restano ${remainingToday(status)})`;
      button.addEventListener('click',()=>generate(host,ctx,false));
      box.append(button);
    }else{
      const p=node('p',"L'assistente non è attivo: manca la chiave di Gemini sul server. ",'subtle'),link=node('a','Stato dell\'assistente');link.href='/assistant';p.append(link);box.append(p);
    }
    host.dataset.renderId=String(++renderSeq);host.replaceChildren(box);addCoach(host,ctx,null);
  }
  function renderWaiting(host,job){
    host.dataset.renderId=String(++renderSeq);
    const box=node('div',undefined,'ai-card ai-card--empty'),spinner=node('span',undefined,'btn-spinner');spinner.setAttribute('aria-hidden','true');
    const text=node('span',phaseText(job),'ai-waiting'),bar=node('div',undefined,'progress ai-progress'),fill=node('div',undefined,'progress-bar'),pct=progressPercent(job);
    fill.style.width=`${pct}%`;bar.setAttribute('role','progressbar');bar.setAttribute('aria-label','Modelli provati');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax','100');bar.setAttribute('aria-valuenow',String(pct));bar.append(fill);
    const time=node('small',`${Math.round((job&&job.elapsed_s)||0)} s${job&&job.steps>1&&job.step?` · modello ${job.step} di ${job.steps}`:''} · il testo viene salvato anche se chiudi la pagina`,'subtle');
    box.append(spinner,text,bar,time);host.replaceChildren(box);host.setAttribute('aria-busy','true');
  }
  /** Follows a generation running in the backend until it ends; the text is saved there, so closing the page loses nothing. */
  async function follow(host,ctx,job){
    const path=`/api/insights/devices/${encodeURIComponent(ctx.device)}/trips/${ctx.trip}/ai/job`;let failures=0;
    try{
      while(job&&job.state==='running'){
        renderWaiting(host,job);
        await new Promise(r=>setTimeout(r,1000));
        try{const r=await call('GET',path);if(r.status===200){job=r.data.job;failures=0;}else if(++failures>5)break;}
        catch(e){if(++failures>5)break;}
      }
      const status=await loadStatus(true);
      if(job&&job.state==='done'&&job.insight)renderInsight(host,ctx,job.insight,status);
      else renderEmpty(host,ctx,status,failureText({last_error:(job&&job.error)||(status&&status.last_error)}));
    }finally{host.removeAttribute('aria-busy');}
  }
  async function generate(host,ctx,force){
    renderWaiting(host,null);
    try{
      const result=await call('POST',`/api/insights/devices/${encodeURIComponent(ctx.device)}/trips/${ctx.trip}/ai`,force?{force:true,background:true}:{background:true});
      if(result.status===202)return await follow(host,ctx,result.data.job);
      const status=await loadStatus(true);
      if(result.status===200)renderInsight(host,ctx,result.data.insight,status);
      else renderEmpty(host,ctx,status,result.status===409?"L'assistente non è attivo sul server.":failureText(result.data.status||status));
    }catch(e){renderEmpty(host,ctx,await loadStatus(),`Richiesta non riuscita: ${e.message}`);}
    finally{host.removeAttribute('aria-busy');}
  }
  /** Shows the saved comment of a trip (or the way to write one). Safe to call twice on the same host. */
  async function mount(host,ctx){
    if(!host||host.dataset.aiMounted==='true')return;
    host.dataset.aiMounted='true';host.append(node('span',undefined,'skeleton-line skeleton-line--md'));
    try{
      const [found,status]=await Promise.all([call('GET',`/api/insights/devices/${encodeURIComponent(ctx.device)}/trips/${ctx.trip}/ai`),loadStatus()]);
      if(found.status===200)renderInsight(host,ctx,found.data.insight,status);
      else{
        const running=await call('GET',`/api/insights/devices/${encodeURIComponent(ctx.device)}/trips/${ctx.trip}/ai/job`).catch(()=>null);
        if(running&&running.status===200&&running.data.job.state==='running')await follow(host,ctx,running.data.job);  // the page was reloaded mid-generation
        else renderEmpty(host,ctx,status);
      }
    }catch(e){host.dataset.aiMounted='false';host.replaceChildren(node('p',`Commento dell'assistente non disponibile: ${e.message}`,'subtle'));}
  }
  root.WaveAiInsight=Object.assign({mount},api);
})(globalThis);
