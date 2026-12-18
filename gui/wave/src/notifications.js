/* Pagina Notifiche: regole configurabili (valore, condizione, soglia) e cronologia. Dati dal backend (/api/notifications). */
(function(root){
  'use strict';
  const OPERATOR_TEXT={'>':'maggiore di','>=':'almeno','<':'minore di','<=':'al massimo'};
  const SEVERITY_LABEL={info:'Informazione',warning:'Attenzione',critical:'Critica'};
  const COOLDOWN_LABEL={0:'una sola volta per superamento',60:'ogni minuto finché persiste',300:'ogni 5 minuti finché persiste',900:'ogni 15 minuti finché persiste',3600:'ogni ora finché persiste'};
  const number=v=>Number.isInteger(v)?String(v):String(Math.round(v*100)/100).replace('.',',');
  function describeRule(rule){
    const unit=rule.unit?` ${rule.unit}`:'';
    return `${rule.metric_label} ${OPERATOR_TEXT[rule.operator]||rule.operator} ${number(rule.threshold)}${unit}`;
  }
  function cooldownLabel(seconds){return COOLDOWN_LABEL[seconds]||`ogni ${Math.round(seconds/60)} minuti finché persiste`;}
  const SWITCH_LABEL={enabled:'Attivo',in_app:'Sul sito',telegram:'Telegram',push:'Telefono'};
  const SWITCH_OVERRIDE={trip_ai:{enabled:'Scrivi dopo ogni viaggio',telegram:'Aggiungi a Telegram'},week_ai:{enabled:'Scrivi dopo ogni riepilogo',telegram:'Aggiungi a Telegram'}};
  const switchLabel=(kind,field)=>(SWITCH_OVERRIDE[kind]||{})[field]||SWITCH_LABEL[field];
  const PARAM_LABEL={silence_s:'Silenzio prima dell\'allarme (secondi)',grace_s:'Tolleranza prima dell\'allarme (secondi)',free_percent:'Allarme sotto questo spazio libero (%)',hour:'Ora di invio il lunedì (ora italiana)',lamp_s:'Secondi con la spia accesa a motore avviato prima dell’avviso'};
  const PARAM_RANGE={silence_s:[30,3600],grace_s:[10,3600],free_percent:[1,50],hour:[0,23],lamp_s:[10,300]};
  function channelText(status){
    if(!status||!status.enabled)return 'Canale non configurato: imposta WAVECAR_TELEGRAM_TOKEN e WAVECAR_TELEGRAM_CHAT_ID nell\'ambiente del backend. Finché manca, le notifiche restano solo sul sito.';
    const parts=['Canale attivo',`${status.pending} in coda`,`${status.failed} non consegnati`];
    if(status.dropped)parts.push(`${status.dropped} scartati (coda piena)`);
    parts.push(status.public_link?'link fuori casa impostato':'link fuori casa mancante',status.lan_link?'link a casa impostato':'link a casa mancante');
    return parts.join(' · ')+(status.last_error?`. Ultimo errore: ${status.last_error}`:'');
  }
  const api={describeRule,cooldownLabel,number,channelText,switchLabel,PARAM_LABEL,PARAM_RANGE,OPERATOR_TEXT,SEVERITY_LABEL};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const $=id=>document.getElementById(id);
  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  let metrics=new Map(),rules=[],channel=null;

  async function request(method,path,body){
    const response=await fetch(path,{method,cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.message||data.error||`Errore ${response.status}`);
    return data;
  }
  function message(text,error=false){
    const el=$('rule-message');el.textContent=text||'';el.hidden=!text;el.classList.toggle('is-error',error);
  }
  function fillCatalog(catalog){
    metrics=new Map(catalog.items.map(m=>[m.id,m]));
    const select=$('rule-metric'),groups=new Map();
    for(const metric of catalog.items){
      if(!groups.has(metric.group)){const g=node('optgroup');g.label=metric.group;groups.set(metric.group,g);select.append(g);}
      const option=node('option',undefined,`${metric.label}${metric.unit?` (${metric.unit})`:''}`);option.value=metric.id;groups.get(metric.group).append(option);
    }
    const operators=$('rule-operator');for(const op of catalog.operators){const o=node('option',undefined,op.label);o.value=op.id;operators.append(o);}
    const severities=$('rule-severity');for(const id of catalog.severities){const o=node('option',undefined,SEVERITY_LABEL[id]||id);o.value=id;severities.append(o);}
    severities.value='warning';syncMetric();
  }
  function syncMetric(){
    const metric=metrics.get($('rule-metric').value);
    $('rule-unit').textContent=metric?.unit?`(${metric.unit})`:'';
    $('rule-hint').textContent=metric?.hint||'';
  }
  function renderRules(){
    const list=$('rule-list');list.replaceChildren();$('rule-empty').hidden=rules.length>0;
    for(const rule of rules){
      const li=node('li',`notif-rule notif-rule--${rule.severity}${rule.enabled?'':' is-disabled'}`);
      const main=node('div','notif-rule__main');
      main.append(node('strong',undefined,rule.name));
      const sub=node('span','notif-rule__sub',`${describeRule(rule)} · ${SEVERITY_LABEL[rule.severity]} · ${rule.device_id||'tutti i dispositivi'} · ${cooldownLabel(rule.cooldown_s)}`);
      main.append(sub);
      const actions=node('div','notif-rule__actions');
      const toggle=node('label','notif-option');
      const input=node('input','notif-checkbox');input.type='checkbox';input.checked=rule.enabled;input.setAttribute('aria-label',`Regola attiva: ${rule.name}`);
      input.addEventListener('change',async()=>{try{await request('PATCH',`/api/notifications/rules/${rule.id}`,{enabled:input.checked});await loadRules();}catch(e){message(e.message,true);await loadRules();}});
      toggle.append(input,node('span',undefined,'Regola attiva'));
      const edit=node('button','m-btn m-btn--ghost');edit.type='button';edit.title='Cambia soglia';
      edit.append(node('i','fa-solid fa-pen'),document.createTextNode(' Soglia'));edit.firstChild.setAttribute('aria-hidden','true');
      edit.addEventListener('click',async()=>{
        const answer=prompt(`Nuova soglia${rule.unit?` (${rule.unit})`:''} per «${rule.name}»`,String(rule.threshold));
        if(answer===null)return;const value=Number(answer.replace(',','.'));
        if(!answer.trim()||!Number.isFinite(value)){message('Inserisci un numero valido.',true);return;}
        try{await request('PATCH',`/api/notifications/rules/${rule.id}`,{threshold:value});message('Soglia aggiornata.');await loadRules();}catch(e){message(e.message,true);}
      });
      const remove=node('button','m-btn m-btn--ghost');remove.type='button';remove.title='Elimina regola';
      remove.append(node('i','fa-solid fa-trash'),document.createTextNode(' Elimina'));remove.firstChild.setAttribute('aria-hidden','true');
      remove.addEventListener('click',async()=>{
        if(!confirm(`Eliminare la regola «${rule.name}»? La cronologia resta.`))return;
        try{await request('DELETE',`/api/notifications/rules/${rule.id}`);message('Regola eliminata.');await loadRules();}catch(e){message(e.message,true);}
      });
      const tg=node('label','notif-option');
      const tgInput=node('input','notif-checkbox');tgInput.type='checkbox';tgInput.checked=!!rule.telegram;tgInput.setAttribute('aria-label',`Telegram: ${rule.name}`);
      tgInput.addEventListener('change',async()=>{try{await request('PATCH',`/api/notifications/rules/${rule.id}`,{telegram:tgInput.checked});await loadRules();}catch(e){message(e.message,true);await loadRules();}});
      tg.append(tgInput,node('span',undefined,'Invia su Telegram'));
      const ph=node('label','notif-option');
      const phInput=node('input','notif-checkbox');phInput.type='checkbox';phInput.checked=!!rule.push;phInput.setAttribute('aria-label',`Telefono: ${rule.name}`);
      phInput.addEventListener('change',async()=>{try{await request('PATCH',`/api/notifications/rules/${rule.id}`,{push:phInput.checked});await loadRules();}catch(e){message(e.message,true);await loadRules();}});
      ph.append(phInput,node('span',undefined,'Invia sul telefono'));
      actions.append(toggle,tg,ph,edit,remove);li.append(main,actions);list.append(li);
    }
  }
  function renderHistory(data){
    const list=$('notif-list');list.replaceChildren();$('notif-empty').hidden=data.items.length>0;
    const unread=$('notif-unread');unread.hidden=!data.unread_count;unread.textContent=`${data.unread_count} non lette`;
    $('notif-read-all').disabled=!data.unread_count;
    for(const item of data.items){
      const li=node('li',`notif-item notif-item--${item.severity}${item.read_at_ms?' is-read':''}`);
      const head=node('div','notif-item__head');
      head.append(node('strong',undefined,item.rule_name),node('time',undefined,when(item.created_at_ms)));
      li.append(head,node('p','notif-item__message',item.message),node('p','notif-item__meta',`${SEVERITY_LABEL[item.severity]||item.severity} · ${item.device_id||'sistema'}`));
      if(!item.read_at_ms){
        const read=node('button','m-btn m-btn--ghost','Segna come letta');read.type='button';
        read.addEventListener('click',async()=>{try{const r=await request('POST','/api/notifications/read',{ids:[item.id]});document.dispatchEvent(new CustomEvent('wave:notifications-read',{detail:r}));await loadHistory();}catch(e){message(e.message,true);}});
        li.append(read);
      }
      list.append(li);
    }
  }
  function systemSwitch(item,field,label){
    const wrap=node('label','notif-option');
    const input=node('input','notif-checkbox');input.type='checkbox';input.checked=!!item[field];input.setAttribute('aria-label',`${label}: ${item.label}`);
    input.addEventListener('change',async()=>{try{await request('PATCH',`/api/notifications/system/${item.kind}`,{[field]:input.checked});await loadSystem();}catch(e){message(e.message,true);await loadSystem();}});
    wrap.append(input,node('span',undefined,label));return wrap;
  }
  function renderSystem(items){
    const list=$('system-list');list.replaceChildren();
    for(const item of items){
      const li=node('li',`notif-rule notif-rule--${item.severity}${item.enabled?'':' is-disabled'}`);
      const main=node('div','notif-rule__main');main.append(node('strong',undefined,item.label),node('span','notif-rule__sub',item.description));
      const actions=node('div','notif-rule__actions');
      for(const [name,value] of Object.entries(item.params||{})){
        const field=node('label','notif-param');field.append(node('span','notif-rule__sub',PARAM_LABEL[name]||name));
        const input=node('input','form-control');input.type='number';input.min=String((PARAM_RANGE[name]||[10,3600])[0]);input.max=String((PARAM_RANGE[name]||[10,3600])[1]);input.value=String(value);input.setAttribute('aria-label',`${PARAM_LABEL[name]||name}: ${item.label}`);
        input.addEventListener('change',async()=>{try{await request('PATCH',`/api/notifications/system/${item.kind}`,{params:{[name]:Number(input.value)}});message('Impostazione aggiornata.');await loadSystem();}catch(e){message(e.message,true);await loadSystem();}});
        field.append(input);actions.append(field);
      }
      for(const field of item.switches||['enabled','in_app','telegram','push'])actions.append(systemSwitch(item,field,switchLabel(item.kind,field)));
      li.append(main,actions);list.append(li);
    }
  }
  function channelMessage(text,error=false){const el=$('channel-message');el.textContent=text||'';el.hidden=!text;el.classList.toggle('is-error',error);}
  async function loadChannel(){
    channel=await request('GET','/api/notifications/channel');
    $('channel-status').textContent=channelText(channel);$('channel-test').disabled=!channel.enabled;
  }
  async function loadSystem(){renderSystem((await request('GET','/api/notifications/system')).items);}
  async function loadRules(){rules=(await request('GET','/api/notifications/rules')).items;renderRules();}
  async function loadHistory(){const data=await request('GET','/api/notifications?limit=100');renderHistory(data);document.dispatchEvent(new CustomEvent('wave:notifications-read',{detail:data}));}
  async function loadDevices(){
    try{const items=(await request('GET','/devices?limit=100')).items||[];
      for(const d of items){const id=d.device_id||d.id;if(!id)continue;const o=node('option',undefined,id);o.value=id;$('rule-device').append(o);}
    }catch{/* l'elenco resta «tutti i dispositivi» */}
  }
  async function start(){
    $('rule-metric').addEventListener('change',syncMetric);
    $('rule-form').addEventListener('submit',async event=>{
      event.preventDefault();
      const value=$('rule-threshold').value.trim(),threshold=Number(value);
      if(!value||!Number.isFinite(threshold)){message('Inserisci una soglia numerica.',true);$('rule-threshold').focus();return;}
      $('rule-submit').disabled=true;
      try{
        await request('POST','/api/notifications/rules',{metric:$('rule-metric').value,operator:$('rule-operator').value,threshold,severity:$('rule-severity').value,
          device_id:$('rule-device').value||null,cooldown_s:Number($('rule-cooldown').value),name:$('rule-name').value,telegram:$('rule-telegram').checked,push:$('rule-push').checked});
        message('Regola aggiunta.');$('rule-threshold').value='';$('rule-name').value='';await loadRules();
      }catch(e){message(e.message,true);}finally{$('rule-submit').disabled=false;}
    });
    $('notif-read-all').addEventListener('click',async()=>{try{const r=await request('POST','/api/notifications/read',{all:true});document.dispatchEvent(new CustomEvent('wave:notifications-read',{detail:r}));await loadHistory();}catch(e){message(e.message,true);}});
    $('channel-test').addEventListener('click',async()=>{
      $('channel-test').disabled=true;
      try{await request('POST','/api/notifications/channel/test',{});channelMessage('Messaggio di prova in coda: controlla Telegram tra qualche secondo.');setTimeout(()=>loadChannel().catch(()=>{}),4000);}
      catch(e){channelMessage(e.message,true);}finally{$('channel-test').disabled=!(channel&&channel.enabled);}
    });
    document.addEventListener('wave:notifications',()=>loadHistory().catch(()=>{}));
    try{fillCatalog(await request('GET','/api/notifications/metrics'));await Promise.all([loadRules(),loadHistory(),loadDevices(),loadSystem(),loadChannel()]);}
    catch(e){message(`Impossibile caricare le notifiche: ${e.message}`,true);}
  }
  // ---- notifiche sul telefono (WI-145): questo dispositivo e quelli già iscritti ----------------------------------------
  async function loadPush(){
    const P=root.WavePushClient,status=$('push-site-status'),button=$('push-site-toggle'),test=$('push-site-test');
    let info=null,state=null;
    try{[info,state]=await Promise.all([request('GET','/api/notifications/push'),P?P.state():null]);}
    catch(e){status.textContent=`Stato non disponibile: ${e.message}`;return;}
    const list=$('push-site-devices');list.replaceChildren();
    for(const d of info.subscriptions){
      const li=node('li','notif-rule notif-rule--info'),main=node('div','notif-rule__main');
      main.append(node('strong',undefined,d.label||'Dispositivo'),node('span','notif-rule__sub',
        `${d.service} · iscritto il ${when(d.created_at_ms)}${d.last_ok_ms?` · ultima consegna ${when(d.last_ok_ms)}`:''}${d.last_error?` · errore: ${d.last_error}`:''}`));
      const actions=node('div','notif-rule__actions'),drop=node('button','m-btn m-btn--ghost','Rimuovi');drop.type='button';
      drop.addEventListener('click',async()=>{if(!confirm(`Smettere di inviare notifiche a «${d.label||'questo dispositivo'}»?`))return;
        try{await request('DELETE',`/api/notifications/push/subscriptions/${d.id}`);await loadPush();}catch(e){message(e.message,true);}});
      actions.append(drop);li.append(main,actions);list.append(li);
    }
    $('push-site-empty').hidden=info.subscriptions.length>0;
    test.disabled=!info.subscriptions.length;
    if(!info.enabled){status.textContent='Il server non può inviare notifiche push.';button.hidden=true;return;}
    if(!state||!state.support.ok){status.textContent=state?state.support.text:'Questo browser non supporta le notifiche push.';button.hidden=true;return;}
    button.hidden=false;button.textContent=state.subscribed?'Disattiva su questo dispositivo':'Attiva su questo dispositivo';
    status.textContent=state.subscribed?'Questo dispositivo riceve le notifiche.':'Questo dispositivo non riceve notifiche.';
    button.onclick=async()=>{button.disabled=true;try{state.subscribed?await P.disable():await P.enable();}catch(e){message(e.message,true);}finally{button.disabled=false;loadPush();}};
  }
  $('push-site-test').addEventListener('click',async()=>{
    try{const r=await request('POST','/api/notifications/push/test',{});message(`Prova inviata a ${r.queued} ${r.queued===1?'dispositivo':'dispositivi'}.`);setTimeout(()=>loadPush().catch(()=>{}),4000);}
    catch(e){message(e.message,true);}
  });
  start();
  loadPush();
})(globalThis);
