/* Pagina Manutenzione (WI-137): scadenze, interventi con fatture e foto, componenti sul modello 3D semitrasparente.
   Dati da /api/maintenance/*; i km vengono dal CAN (0x552) o da una lettura a mano. Testi sempre con textContent, mai HTML. */
(function(root){
  'use strict';
  const M=root.WaveMaintenanceModel,$=id=>document.getElementById(id);
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined&&text!==null)n.textContent=text;if(cls)n.className=cls;return n;};
  const button=(text,cls,onClick,glyph)=>{const b=node('button',undefined,cls);b.type='button';if(glyph){const i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');b.append(i,' ');}b.append(text);b.addEventListener('click',onClick);return b;};
  const state={status:null,logs:[],part:null,editing:null,device:new URLSearchParams(location.search).get('device'),three:null,voided:false,seq:0};
  const withDevice=url=>state.device?`${url}${url.includes('?')?'&':'?'}device=${encodeURIComponent(state.device)}`:url;

  async function api(url,options){
    const response=await fetch(url,{cache:'no-store',...options});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(body.message||body.error||`Errore ${response.status}`);
    return body;
  }
  const post=(url,data,method='POST')=>api(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  function message(text){const box=$('maint-message');box.hidden=!text;box.textContent=text||'';}
  const fail=(id,error)=>{const box=$(id);box.hidden=!error;box.textContent=error?error.message||String(error):'';};
  const badge=level=>{const s=node('span',M.LEVEL_LABEL[level],`maint-badge maint-badge--${level}`);return s;};
  const items=()=>state.status?.items||[];
  const itemById=id=>items().find(i=>i.id===id);

  // ---- card KPI ---------------------------------------------------------------------------------------
  const KPIS=[['odo','Chilometri','fa-gauge-high','c1'],['soon','In scadenza','fa-hourglass-half','c2'],['overdue','Scadute','fa-triangle-exclamation','c3'],['rate','Uso medio','fa-road','c4']];
  const kpi={};
  function buildKpis(){
    for(const [key,label,glyph,color] of KPIS){
      const body=$(`maint-kpi-${key}`).querySelector('.trip-kpi__body'),head=node('div',undefined,'stat-card__head');
      const icon=node('span',undefined,`stat-card__icon stat-card__icon--${color}`),i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');icon.append(i);
      head.append(node('p',label,'stat-card__label'),icon);
      const value=node('p',undefined,'stat-card__value'),note=node('span',undefined,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      delta.append(note);if(root.WaveLoading)root.WaveLoading.kpi(value,note);body.replaceChildren(head,value,delta);kpi[key]={value,note};
    }
  }
  const setKpi=(key,value,note)=>{kpi[key].value.textContent=value;kpi[key].note.textContent=note;};
  function renderKpis(s){
    const o=s.odometer;
    setKpi('odo',o.km==null?'—':M.km(o.km),o.source==='can'?'Dal contachilometri (CAN)':o.source==='manual'?'Stima: lettura a mano + viaggi':'Non disponibile: inserisci una lettura nelle impostazioni');
    setKpi('soon',String(s.counts.soon),s.counts.unknown?`${s.counts.unknown} voci da configurare`:'Entro la soglia di avviso');
    setKpi('overdue',String(s.counts.overdue),s.counts.overdue?'Da fare appena possibile':'Nessuna voce scaduta');
    setKpi('rate',s.km_per_day==null?'—':`${M.num(s.km_per_day,1)} km/g`,'Media degli ultimi 90 giorni');
  }

  // ---- componenti: legenda, chip, 3D --------------------------------------------------------------------
  function renderLegend(){
    const ul=$('maint-legend');ul.replaceChildren();
    for(const level of ['ok','soon','overdue','unknown']){
      const li=node('li'),dot=node('span',undefined,'maint-dot');dot.style.background=M.LEVEL_COLOR[level];li.append(dot,M.LEVEL_LABEL[level]);ul.append(li);
    }
  }
  function renderChips(){
    const box=$('maint-chips'),grouped=M.byPart(items());box.replaceChildren();
    for(const part of M.PARTS){
      const info=grouped[part];if(!info||info.level==='disabled')continue;
      const b=button(M.COMPONENTS[part].label,'maint-chip',()=>selectPart(part));
      b.setAttribute('aria-pressed',String(state.part===part));
      const dot=node('span',undefined,'maint-dot');dot.style.background=M.LEVEL_COLOR[info.level];b.prepend(dot);box.append(b);
    }
  }
  function selectPart(part){
    state.part=part;$('maint-tip').hidden=true;
    state.three?.select(part);
    renderChips();renderDetail();
    if(part)$('maint-detail').scrollIntoView?.({block:'nearest',behavior:'smooth'});
  }
  async function start3d(){
    const host=$('maint-3d');
    try{
      state.three=await root.WaveMaintenance3D.create(host,{
        onPick:part=>selectPart(part),
        onHover:(part,event)=>{
          const tip=$('maint-tip');
          if(!part){tip.hidden=true;return;}
          const info=M.byPart(items())[part],box=host.getBoundingClientRect();
          tip.textContent=`${M.COMPONENTS[part].label} · ${M.LEVEL_LABEL[info?.level||'unknown']}`;tip.hidden=false;
          tip.style.left=`${Math.min(box.width-170,Math.max(4,event.clientX-box.left+14))}px`;tip.style.top=`${Math.max(4,event.clientY-box.top-30)}px`;
        }});
      if(state.status)state.three.setItems(items());
      if(state.part)state.three.select(state.part);
    }catch(error){host.dataset.state='unavailable';}
  }

  // ---- dettaglio ------------------------------------------------------------------------------------------
  function progressBar(item){
    const wrap=node('div',undefined,'maint-bar'),fill=node('span');
    wrap.setAttribute('role','progressbar');wrap.setAttribute('aria-label',`Avanzamento: ${M.LEVEL_LABEL[item.level]}`);
    const pct=item.progress==null?0:Math.min(100,Math.round(item.progress*100));
    wrap.setAttribute('aria-valuenow',String(pct));wrap.setAttribute('aria-valuemin','0');wrap.setAttribute('aria-valuemax','100');
    fill.style.width=`${pct}%`;fill.style.background=M.LEVEL_COLOR[item.level];wrap.append(fill);return wrap;
  }
  function lastText(item){
    const last=item.last||{};
    if(last.km==null&&last.ms==null)return 'Mai registrato';
    return [last.km!=null?M.km(last.km):null,last.ms!=null?M.day(last.ms):null].filter(Boolean).join(' · ');
  }
  function itemCard(item){
    const card=node('article',undefined,'maint-item');
    const head=node('div',undefined,'maint-item__head');head.append(node('h4',item.name),badge(item.level));
    card.append(head,progressBar(item),node('p',M.remaining(item),'maint-item__remaining'));
    const facts=node('dl',undefined,'maint-facts');
    const fact=(k,v)=>{facts.append(node('dt',k),node('dd',v));};
    fact('Intervallo',M.intervalText(item));fact('Ultimo intervento',lastText(item));
    if(item.due_km!=null)fact('Scade a',M.km(item.due_km));
    if(item.due_ms!=null)fact('Scade il',M.day(item.due_ms));
    if(item.forecast_ms!=null&&item.level!=='overdue')fact('Previsione',`${M.day(item.forecast_ms)} (dall'uso medio)`);
    card.append(facts);
    for(const note of item.notes||[])card.append(node('p',M.noteText(note),'maint-item__note'));
    if(item.info)card.append(node('p',item.info,'maint-item__info'));
    const actions=node('div',undefined,'maint-item__actions');
    actions.append(button('Registra intervento','btn btn-primary btn-sm',()=>openLog(item.id),'fa-check'),button('Modifica','btn btn-outline-secondary btn-sm',()=>openItem(item.id),'fa-pen'));
    card.append(actions);return card;
  }
  function renderDetail(){
    const body=$('maint-detail-body'),s=state.status;body.replaceChildren();
    if(!s){return;}
    if(state.part){
      const info=M.byPart(items())[state.part],def=M.COMPONENTS[state.part];
      $('maint-detail-name').textContent=def.label;$('maint-detail-sub').textContent=info?`${info.items.length} ${info.items.length===1?'voce':'voci'} collegate a questo componente`:'Nessuna voce collegata';
      for(const item of info?.items||[])body.append(itemCard(item));
      const back=button('Torna alle prossime scadenze','btn btn-outline-secondary btn-sm',()=>selectPart(null),'fa-arrow-left');body.append(back);
      return;
    }
    $('maint-detail-name').textContent='Prossime scadenze';
    const upcoming=items().filter(i=>['overdue','soon','ok'].includes(i.level)&&i.progress!=null)
      .sort((a,b)=>M.rank(b.level)-M.rank(a.level)||(b.progress||0)-(a.progress||0)).slice(0,6);
    $('maint-detail-sub').textContent=upcoming.length?'Le voci più vicine alla scadenza':'Registra gli ultimi interventi per far partire le scadenze';
    for(const item of upcoming){
      const row=node('div',undefined,'maint-next'),text=node('div');
      text.append(node('strong',item.name),node('span',M.remaining(item),'maint-next__when'));
      row.append(text,badge(item.level));
      if(item.part&&M.COMPONENTS[item.part])row.append(button('Mostra','btn btn-outline-secondary btn-sm',()=>selectPart(item.part),'fa-magnifying-glass-plus'));
      body.append(row);
    }
    const unknown=items().filter(i=>i.level==='unknown');
    if(unknown.length)body.append(node('p',`${unknown.length} voci non hanno ancora un ultimo intervento: aprile dall'elenco e registrane la data e i km.`,'maint-hint'));
  }

  // ---- tabella delle voci ---------------------------------------------------------------------------------
  function renderItems(){
    const table=$('maint-items-table'),body=$('maint-items-body');body.replaceChildren();table.hidden=!items().length;
    for(const item of items()){
      const tr=node('tr'),name=node('td'),next=node('td'),actions=node('td',undefined,'costs-actions');
      name.append(node('strong',item.name));if(item.part&&M.COMPONENTS[item.part])name.append(node('span',M.COMPONENTS[item.part].label,'costs-station__sub'));
      next.append(node('span',M.remaining(item)));
      if(item.due_ms!=null)next.append(node('small',`entro il ${M.day(item.due_ms)}`,'d-block text-muted'));
      const state_=node('td');state_.append(badge(item.level));
      actions.append(button('Registra','btn btn-outline-primary btn-sm',()=>openLog(item.id)),button('Modifica','btn btn-outline-secondary btn-sm',()=>openItem(item.id)));
      tr.append(name,node('td',M.intervalText(item)),node('td',lastText(item)),next,state_,actions);body.append(tr);
    }
  }

  // ---- voce: modifica / nuova -----------------------------------------------------------------------------
  function openItem(id){
    const item=id?itemById(id):null;state.editing={item:id||null};
    const form=$('maint-item-form');form.hidden=false;fail('maint-item-error',null);
    $('maint-item-title').textContent=item?`Modifica «${item.name}»`:'Nuova voce di manutenzione';
    $('maint-item-name').value=item?.name||'';$('maint-item-name').required=!item;
    $('maint-item-km').value=item?.interval_km??'';$('maint-item-months').value=item?.interval_months??'';
    $('maint-item-base-km').value=item?.last?.log_id==null&&item?.last?.km!=null?item.last.km:'';
    $('maint-item-base-date').value=item?.last?.log_id==null&&item?.last?.ms?new Date(item.last.ms).toISOString().slice(0,10):'';
    $('maint-item-enabled').checked=item?item.enabled:true;
    form.scrollIntoView?.({block:'nearest'});$('maint-item-name').focus();
  }
  async function saveItem(event){
    event.preventDefault();fail('maint-item-error',null);
    try{
      const num=id=>{const v=$(id).value.trim();return v===''?null:Number(v);};
      const body={interval_km:num('maint-item-km'),interval_months:num('maint-item-months'),enabled:$('maint-item-enabled').checked,
        baseline_km:num('maint-item-base-km'),baseline_date:$('maint-item-base-date').value||null};
      const name=$('maint-item-name').value.trim();if(name)body.name=name;
      if(state.editing.item)await post(`/api/maintenance/items/${state.editing.item}`,body,'PATCH');
      else{if(!name)throw Error('Scrivi il nome della voce');await post(withDevice('/api/maintenance/items'),body);}
      $('maint-item-form').hidden=true;await load();
    }catch(error){fail('maint-item-error',error);}
  }

  // ---- registra intervento -------------------------------------------------------------------------------
  function fillItemSelect(selected){
    const select=$('maint-form-item');select.replaceChildren(new Option('Altra spesa (senza voce)',''));
    for(const item of items())select.append(new Option(item.name,String(item.id)));
    select.value=selected?String(selected):'';
  }
  function syncChildren(){
    const item=itemById(Number($('maint-form-item').value)),row=$('maint-form-children-row');
    row.hidden=!(item&&item.children?.length);
    if(!row.hidden)$('maint-form-children-text').textContent=`Registra anche: ${item.children.map(code=>items().find(i=>i.code===code)?.name||code).join(', ')}`;
  }
  function openLog(itemId){
    const form=$('maint-form');form.hidden=false;fail('maint-form-error',null);
    fillItemSelect(itemId);syncChildren();
    $('maint-form-title-input').value='';$('maint-form-kind').value=itemId?'service':'expense';
    $('maint-form-date').value=M.todayText();$('maint-form-date').max=M.todayText();
    for(const id of ['maint-form-km','maint-form-cost','maint-form-note','maint-form-files'])$(id).value='';
    $('maint-form-children').checked=true;
    form.scrollIntoView?.({block:'nearest'});$('maint-form-date').focus();
  }
  async function upload(logId,files){
    const problems=[];
    for(const file of files){
      const problem=M.fileProblem(file);if(problem){problems.push(problem);continue;}
      try{
        const type=file.type||(/\.pdf$/i.test(file.name)?'application/pdf':'application/octet-stream');
        await api(`/api/maintenance/log/${logId}/attachments?name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':type},body:file});
      }catch(error){problems.push(`${file.name}: ${error.message}`);}
    }
    return problems;
  }
  async function saveLog(event){
    event.preventDefault();fail('maint-form-error',null);
    const save=$('maint-form-save');save.disabled=true;
    try{
      const body=M.logPayload({item_id:$('maint-form-item').value,title:$('maint-form-title-input').value,kind:$('maint-form-kind').value,date:$('maint-form-date').value,
        km:$('maint-form-km').value,cost:$('maint-form-cost').value,note:$('maint-form-note').value,include_children:$('maint-form-children-row').hidden?true:$('maint-form-children').checked});
      const files=[...$('maint-form-files').files];
      for(const file of files){const problem=M.fileProblem(file);if(problem)throw Error(problem);}
      const created=await post(withDevice('/api/maintenance/log'),body);
      const problems=files.length?await upload(created.item.id,files):[];
      $('maint-form').hidden=true;await load();
      if(problems.length)message(`Intervento salvato, ma ${problems.length===1?'un allegato non è stato caricato':'alcuni allegati non sono stati caricati'}: ${problems.join(' · ')}`);
    }catch(error){fail('maint-form-error',error);}
    finally{save.disabled=false;}
  }
  function attachTo(logId){
    const input=node('input');input.type='file';input.multiple=true;input.accept='application/pdf,image/*,.pdf,.heic';
    input.addEventListener('change',async()=>{
      const problems=await upload(logId,[...input.files]);await load();if(problems.length)message(problems.join(' · '));
    });
    input.click();
  }

  // ---- storico -----------------------------------------------------------------------------------------------
  const attachmentLink=a=>{
    const link=node('a',a.filename,'maint-file');link.href=`/api/maintenance/attachments/${a.id}`;link.target='_blank';link.rel='noopener';
    link.title=`${a.mime==='application/pdf'?'PDF':'Foto'} · ${M.num(a.size/1024)} KB`;
    const i=node('i',undefined,`fa-solid ${a.mime==='application/pdf'?'fa-file-pdf':'fa-image'}`);i.setAttribute('aria-hidden','true');link.prepend(i,' ');return link;
  };
  function renderLog(){
    const table=$('maint-log-table'),body=$('maint-log-body');body.replaceChildren();
    const logs=state.logs;table.hidden=!logs.length;$('maint-log-empty').hidden=!!logs.length;
    const total=logs.filter(l=>l.status==='active'&&l.cost!=null).reduce((sum,l)=>sum+l.cost,0);
    $('maint-log-note').textContent=logs.length?`${logs.filter(l=>l.status==='active').length} registrazioni · spesa totale ${M.eur(total)} (le spese entrano nella pagina Costi)`:'';
    for(const entry of logs){
      const tr=node('tr',undefined,entry.status==='voided'?'maint-voided':''),title=node('td'),files=node('td',undefined,'maint-files'),actions=node('td',undefined,'costs-actions');
      title.append(node('strong',entry.title));
      title.append(node('span',[M.KIND_LABEL[entry.kind],entry.status==='voided'?'annullato':null,entry.note||null].filter(Boolean).join(' · '),'costs-station__sub'));
      for(const a of entry.attachments)files.append(attachmentLink(a));
      if(entry.status==='active'){
        actions.append(button('Allega','btn btn-outline-secondary btn-sm',()=>attachTo(entry.id),'fa-paperclip'),
          button('Annulla','btn btn-outline-danger btn-sm',()=>voidLog(entry,true),'fa-ban'));
      }else actions.append(button('Ripristina','btn btn-outline-secondary btn-sm',()=>voidLog(entry,false),'fa-rotate-left'));
      const cost=node('td',M.eur(entry.cost),'num');
      tr.append(node('td',M.day(entry.occurred_ms)),title,node('td',M.km(entry.km),'num'),cost,files,actions);body.append(tr);
    }
  }
  async function voidLog(entry,voided){
    if(voided&&!confirm(`Annullare «${entry.title}»? Resta nello storico e si può ripristinare.`))return;
    try{await post(`/api/maintenance/log/${entry.id}/${voided?'void':'restore'}`,{});await load();}catch(error){message(error.message);}
  }

  // ---- impostazioni ------------------------------------------------------------------------------------------
  function fillSettings(){
    const s=state.status.settings;
    $('maint-set-registration').value=s.registration_date||'';$('maint-set-warn-km').value=s.warn_km;$('maint-set-warn-days').value=s.warn_days;
    $('maint-set-notify').checked=s.notify;$('maint-set-odo').value=s.odometer_manual?.km??'';
  }
  async function saveSettings(event){
    event.preventDefault();fail('maint-set-error',null);
    try{
      const odo=$('maint-set-odo').value.trim(),before=state.status.settings.odometer_manual;
      const body={registration_date:$('maint-set-registration').value||null,warn_km:Number($('maint-set-warn-km').value),warn_days:Number($('maint-set-warn-days').value),
        notify:$('maint-set-notify').checked};
      if(odo==='')body.odometer_manual=null;
      else if(!before||before.km!==Number(odo))body.odometer_manual={km:Number(odo),at_ms:Date.now()};
      await post('/api/maintenance/settings',body);await load(true);message('');
    }catch(error){fail('maint-set-error',error);}
  }

  // ---- caricamento ------------------------------------------------------------------------------------------
  async function load(refillSettings=false){
    const seq=++state.seq;
    try{
      const [status,log]=await Promise.all([api(withDevice('/api/maintenance/status')),api(withDevice(`/api/maintenance/log?limit=200${state.voided?'&voided=1':''}`))]);
      if(seq!==state.seq)return;
      const first=!state.status;state.status=status;state.logs=log.items;message('');
      renderKpis(status);renderChips();renderDetail();renderItems();renderLog();state.three?.setItems(status.items);
      if(first||refillSettings)fillSettings();
    }catch(error){if(seq===state.seq)message(`Impossibile leggere la manutenzione: ${error.message}`);}
  }

  const LAYOUT=[
    {id:'kpi-odo',el:'maint-kpi-odo',label:'Chilometri',glyph:'fa-gauge-high',group:'Riepilogo',x:0,y:0,w:3,h:2,minW:2,minH:2},
    {id:'kpi-soon',el:'maint-kpi-soon',label:'In scadenza',glyph:'fa-hourglass-half',group:'Riepilogo',x:3,y:0,w:3,h:2,minW:2,minH:2},
    {id:'kpi-overdue',el:'maint-kpi-overdue',label:'Scadute',glyph:'fa-triangle-exclamation',group:'Riepilogo',x:6,y:0,w:3,h:2,minW:2,minH:2},
    {id:'kpi-rate',el:'maint-kpi-rate',label:'Uso medio',glyph:'fa-road',group:'Riepilogo',x:9,y:0,w:3,h:2,minW:2,minH:2},
    {id:'stage',el:'maint-stage',label:'Modello 3D',glyph:'fa-wrench',group:'Auto',x:0,y:2,w:7,h:17,minW:4,minH:10},
    {id:'detail',el:'maint-detail',label:'Dettagli e scadenze',glyph:'fa-list-check',group:'Auto',x:7,y:2,w:5,h:17,minW:3,minH:6},
    {id:'items',el:'maint-items',label:'Tutte le voci',glyph:'fa-clipboard-check',group:'Elenchi',x:0,y:19,w:12,h:12,minW:4,minH:4},
    {id:'log',el:'maint-log',label:'Interventi e fatture',glyph:'fa-file-invoice',group:'Elenchi',x:0,y:31,w:12,h:12,minW:4,minH:4},
    {id:'settings',el:'maint-settings',label:'Impostazioni',glyph:'fa-sliders',group:'Impostazioni',x:0,y:43,w:12,h:7,minW:4,minH:5}];

  if(typeof document==='undefined')return;
  root.WaveMaintenancePage={state,selectPart};   // used by the browser smoke test
  buildKpis();renderLegend();
  $('maint-reset').addEventListener('click',()=>selectPart(null));
  $('maint-add-item').addEventListener('click',()=>openItem(null));$('maint-item-form').addEventListener('submit',saveItem);
  $('maint-item-cancel').addEventListener('click',()=>{$('maint-item-form').hidden=true;});
  $('maint-add-log').addEventListener('click',()=>openLog(null));$('maint-form').addEventListener('submit',saveLog);
  $('maint-form-cancel').addEventListener('click',()=>{$('maint-form').hidden=true;});
  $('maint-form-item').addEventListener('change',()=>{syncChildren();const item=itemById(Number($('maint-form-item').value));$('maint-form-kind').value=item?'service':'expense';});
  $('maint-show-voided').addEventListener('change',e=>{state.voided=e.target.checked;load();});
  $('maint-settings-form').addEventListener('submit',saveSettings);
  if(root.WaveLayoutGrid)new root.WaveLayoutGrid.LayoutGrid({key:'maintenance',container:$('maint-layout'),catalog:LAYOUT,barHost:$('maint-page-bar')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  setInterval(()=>{if(!document.hidden&&$('maint-form').hidden&&$('maint-item-form').hidden)load();},120000);
  load().then(start3d);
})(globalThis);
