/* WAVE Next — pagine Manutenzione (3D, scadenze, interventi con allegati), Sistema (salute e storico), Assistente (chat, quota, modelli, statistiche) e Aiuto (glossario). */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts,toast,segmented,get,send,settle,overlay}=W,m=W.m,{pill,empty,fld,sw,guard,tileSet,tabbed}=W.pages;
  const wide=ctx=>ctx.mode==='desktop';
  const post=async(url,body,method='POST')=>send(method,url,body);
  const dev=url=>store.withDevice(url);

  // ============================ Manutenzione =====================================================================================
  function maintenance(ctx){
    const MM=root.WaveMaintenanceModel;
    // colori degli stati dallo stile attivo: la legenda e i chip usano le variabili CSS, il 3D i valori calcolati (si ridisegna al cambio di stile)
    const LV={ok:'var(--ok)',soon:'var(--warn)',overdue:'var(--bad)',unknown:'var(--faint)',disabled:'var(--faint)'};
    const levelColors=()=>({ok:W.tokenColor('--ok','#22c55e'),soon:W.tokenColor('--warn','#f59e0b'),overdue:W.tokenColor('--bad','#ef4444'),unknown:W.tokenColor('--faint','#94a3b8'),disabled:W.tokenColor('--faint','#64748b')});
    document.addEventListener('wave:skin',()=>st.three?.refresh?.());document.addEventListener('wave:thememode',()=>st.three?.refresh?.());
    const st={status:null,logs:[],part:null,voided:false,three:null,seq:0,mounted:false};
    const B=W.b,items=()=>st.status?.items||[],byId=id=>items().find(i=>i.id===id);
    const threeEl=h('div.m3d',{role:'img','aria-label':'Modello 3D semitrasparente con i componenti'}),tip=h('div.tip',{hidden:true}),chips=h('div.row.wrap'),
      legend=h('span.legend',['ok','soon','overdue','unknown'].map(l=>h('span',h('i',{style:{background:LV[l]}}),MM.LEVEL_LABEL[l])));
    const kt=tileSet([['mt-km','Chilometri','gauge'],['mt-soon','In scadenza','clock'],['mt-over','Scadute','wrench'],['mt-use','Uso medio','route']]);
    const stage=B.card({title:'Auto',icon:'car',cls:'.m3d-card',action:h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>selectPart(null)},'Panoramica')},B.chart(h('div.m3d-wrap',threeEl,tip)),chips,B.foot(legend));
    const backBtn=h('button.btn.btn--ghost.btn--sm',{type:'button',hidden:true,onclick:()=>selectPart(null)},icon('left'),'Prossime scadenze');
    const detail=B.card({title:'Prossime scadenze',icon:'clock',action:backBtn},B.skeleton(120)),detailTitle=detail.querySelector('.card__head h2');
    const showVoided=sw(false,i=>{st.voided=i.checked;load();},'Mostra annullati');
    const itemsCard=B.card({title:'Tutte le voci',icon:'list',action:h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>openItem(null)},icon('plus'),'Nuova voce')}),
      logCard=B.card({title:'Interventi e fatture',icon:'euro',action:h('button.btn.btn--sm',{type:'button',onclick:()=>openLog(null)},icon('plus'),'Registra')}),
      voidedRow=h('label.row.small',showVoided,'Mostra annullati'),
      setCard=B.card({title:'Impostazioni',icon:'gear'}),tyres=W.tyres.card(ctx);   // WI-166: gomme, sperimentale
    const health=W.health.card(ctx),tyreTrend=W.tyres.trendCard(ctx);   // GUI-099: andamento delle gomme
    const grid=W.grid.of('maint',ctx,[...kt.entries,['stage','Auto','car','scene',stage],['detail','Prossime scadenze','clock',null,detail],['items','Tutte le voci','list',null,itemsCard],['tyres','Gomme','tpms',null,tyres.el],['tyretrend','Gomme nel tempo','tpms','chart',tyreTrend.el,true],
      ['log','Interventi e fatture','euro',null,logCard],['health','Spia motore e guasti','engine',null,health.el],['settings','Impostazioni','gear','full',setCard]]);
    const el=h('div.view.view-maint',grid.el);
    const badge=level=>pill(MM.LEVEL_LABEL[level]||level,level==='overdue'?'bad':level==='soon'?'warn':level==='ok'?'ok':null);
    const toneOf=level=>level==='overdue'?'bad':level==='soon'?'warn':level==='ok'?'ok':null;
    const lastText=item=>{const l=item.last||{};return l.km==null&&l.ms==null?'Mai registrato':[l.km!=null?MM.km(l.km):null,l.ms!=null?MM.day(l.ms):null].filter(Boolean).join(' · ');};
    function drawKpis(){
      const s=st.status,o=s.odometer;
      kt.set([['',o.km==null?'—':MM.km(o.km),o.source==='can'?'Dal contachilometri (CAN)':o.source==='manual'?'Stima: lettura a mano + viaggi':'Non disponibile: inserisci una lettura'],
        ['',String(s.counts.soon),s.counts.unknown?`${s.counts.unknown} voci da configurare`:'Entro la soglia di avviso'],
        ['',String(s.counts.overdue),s.counts.overdue?'Da fare appena possibile':'Nessuna voce scaduta',s.counts.overdue?'critical':null],
        ['',s.km_per_day==null?'—':`${MM.num(s.km_per_day,1)} km/g`,'Media degli ultimi 90 giorni']]);
    }
    function selectPart(part){st.part=part;tip.hidden=true;st.three?.select(part);drawChips();drawDetail();}
    function drawChips(){
      const grouped=MM.byPart(items());
      chips.replaceChildren(...MM.PARTS.filter(p=>grouped[p]&&grouped[p].level!=='disabled').map(p=>h('button.chip',{type:'button','aria-pressed':String(st.part===p),onclick:()=>selectPart(p)},h('i.dot',{style:{background:LV[grouped[p].level]}}),MM.COMPONENTS[p].label)));
    }
    // WI-151: quanto hanno lavorato i freni negli ultimi 30 giorni rispetto a prima. Solo un'informazione: la scadenza non cambia.
    function brakeUse(item){
      const u=st.status?.brake_use;if(!u||!(u.items||[]).includes(item.code))return null;
      if(u.ratio==null)return ['Uso dei freni',u.trips_measured?`servono più viaggi per il confronto (${u.trips_measured} misurati)`:'non ancora misurato',null];
      const p=Math.round((u.ratio-1)*100);
      return ['Uso dei freni',`${u.direction} negli ultimi ${u.recent_days} giorni${p?` (${p>0?'+':'−'}${Math.abs(p)} %)`:''}`,u.direction==='meno del solito'?'ok':null];
    }
    function itemCard(item){
      const pct=Math.min(100,Math.round((item.progress||0)*100));
      return h('article.maint-card',B.row({title:item.name,sub:MM.remaining(item),side:badge(item.level)}),B.meter(pct,{tone:toneOf(item.level)}),
        B.kv([['Intervallo',MM.intervalText(item),null],['Ultimo intervento',lastText(item),null],item.due_km!=null?['Scade a',MM.km(item.due_km),null]:null,item.due_ms!=null?['Scade il',MM.day(item.due_ms),null]:null,
          item.forecast_ms!=null&&item.level!=='overdue'?['Previsione',`${MM.day(item.forecast_ms)} (dall'uso medio)`,null]:null,
          brakeUse(item)]),
        ...(item.notes||[]).map(n=>B.text(MM.noteText(n))),item.info?B.text(item.info):null,
        h('div.row.wrap',h('button.btn.btn--sm',{type:'button',onclick:()=>openLog(item.id)},icon('check'),'Registra intervento'),h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>openItem(item.id)},'Modifica')));
    }
    function drawDetail(){
      if(!st.status)return;
      backBtn.hidden=!st.part;
      if(st.part){
        const info=MM.byPart(items())[st.part];
        detailTitle.textContent=MM.COMPONENTS[st.part].label;
        B.fill(detail,B.note(info?`${info.items.length} ${info.items.length===1?'voce collegata':'voci collegate'}`:'Nessuna voce collegata'),...(info?.items||[]).map(itemCard));return;
      }
      detailTitle.textContent='Prossime scadenze';
      const up=items().filter(i=>['overdue','soon','ok'].includes(i.level)&&i.progress!=null).sort((a,b)=>MM.rank(b.level)-MM.rank(a.level)||(b.progress||0)-(a.progress||0)).slice(0,6),unknown=items().filter(i=>i.level==='unknown');
      // una riga con un componente sul modello 3D lo mostra
      B.fill(detail,up.length?B.list(up.map(i=>B.row({icon:'wrench',tone:i.level==='overdue'?'bad':null,title:i.name,sub:MM.remaining(i),side:badge(i.level),
        ...(i.part&&MM.COMPONENTS[i.part]?{onclick:()=>selectPart(i.part),go:'right'}:{})}))):B.empty('wrench','Registra gli ultimi interventi per far partire le scadenze.'),
        unknown.length?B.foot(`${unknown.length} voci non hanno ancora un ultimo intervento: aprile dall'elenco e registrane la data e i km.`):null);
    }
    function drawItems(){
      const use=i=>{const u=brakeUse(i);return u&&st.status.brake_use.ratio!=null?` · uso dei freni ${u[1].replace(/ negli ultimi \d+ giorni/,'')}`:'';};
      B.fill(itemsCard,items().length?B.list(items().map(i=>B.row({title:i.name,sub:`${MM.remaining(i)} · ${MM.intervalText(i)} · ultimo: ${lastText(i)}${use(i)}`,side:badge(i.level),
        sideSub:B.acts(h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>openLog(i.id)},'Registra'),h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>openItem(i.id)},'Modifica'))}))):B.empty('wrench','Nessuna voce.'));
    }
    function drawLog(){
      const total=st.logs.filter(l=>l.status==='active'&&l.cost!=null).reduce((s,l)=>s+l.cost,0);
      B.fill(logCard,B.note(voidedRow,st.logs.length?`${st.logs.filter(l=>l.status==='active').length} registrazioni · spesa totale ${MM.eur(total)} (le spese entrano in Costi)`:null),
        st.logs.length?B.list(st.logs.map(e=>B.row({cls:e.status==='voided'?'.is-read':'',title:e.title,sub:[MM.day(e.occurred_ms),MM.km(e.km),MM.KIND_LABEL[e.kind],e.status==='voided'?'annullato':null,e.note||null].filter(Boolean).join(' · '),
          side:MM.eur(e.cost),sideSub:B.acts(...e.attachments.map(a=>h('a.chip',{href:`/api/maintenance/attachments/${a.id}`,target:'_blank',rel:'noopener',title:a.filename},icon(a.mime==='application/pdf'?'list':'map'),a.filename)),
            ...(e.status==='active'?[h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>attach(e.id)},'Allega'),h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>voidLog(e,true)},'Annulla')]
              :[h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>voidLog(e,false)},'Ripristina')]))}))):B.empty('list','Nessun intervento registrato.'));
    }
    async function voidLog(e,voided){if(voided&&!confirm(`Annullare «${e.title}»? Resta nello storico e si può ripristinare.`))return;guard(()=>post(`/api/maintenance/log/${e.id}/${voided?'void':'restore'}`,{}),load);}
    async function upload(logId,files){
      const problems=[];
      for(const f of files){const p=MM.fileProblem(f);if(p){problems.push(p);continue;}
        try{const type=f.type||(/\.pdf$/i.test(f.name)?'application/pdf':'application/octet-stream');const r=await fetch(`/api/maintenance/log/${logId}/attachments?name=${encodeURIComponent(f.name)}`,{method:'POST',headers:{'Content-Type':type},body:f});if(!r.ok){const b=await r.json().catch(()=>({}));throw Error(b.message||`errore ${r.status}`);}}catch(e){problems.push(`${f.name}: ${e.message}`);}}
      return problems;
    }
    function attach(logId){const i=h('input',{type:'file',multiple:true,accept:'application/pdf,image/*,.pdf,.heic'});i.addEventListener('change',async()=>{const p=await upload(logId,[...i.files]);await load();if(p.length)toast(p.join(' · '),true);});i.click();}
    function numOrNull(v){v=String(v).trim().replace(',','.');return v===''?null:Number(v);}
    function openItem(id){
      const item=id?byId(id):null;
      const name=h('input.field',{type:'text',value:item?.name||'',placeholder:'Nome della voce'}),km=h('input.field',{type:'number',min:0,value:item?.interval_km??''}),mo=h('input.field',{type:'number',min:0,value:item?.interval_months??''}),
        bkm=h('input.field',{type:'number',min:0,value:item?.last?.log_id==null&&item?.last?.km!=null?item.last.km:''}),bd=h('input.field',{type:'date',value:item?.last?.log_id==null&&item?.last?.ms?new Date(item.last.ms).toISOString().slice(0,10):''}),
        en=sw(item?item.enabled:true,()=>{},'Attiva'),err=h('p.form-error',{hidden:true});
      const ov=overlay(h('form.form',{async onsubmit(e){e.preventDefault();err.hidden=true;
        try{const body={interval_km:numOrNull(km.value),interval_months:numOrNull(mo.value),enabled:en.checked,baseline_km:numOrNull(bkm.value),baseline_date:bd.value||null};const n=name.value.trim();if(n)body.name=n;
          if(item)await post(`/api/maintenance/items/${item.id}`,body,'PATCH');else{if(!n)throw Error('Scrivi il nome della voce');await post(dev('/api/maintenance/items'),body);}
          ov.close();await load();}catch(x){err.textContent=x.message;err.hidden=false;}}},
        h('h2',item?`Modifica «${item.name}»`:'Nuova voce di manutenzione'),h('div.fgrid',fld('Nome',name),fld('Ogni quanti km',km),fld('Ogni quanti mesi',mo),fld('Ultimo intervento: km',bkm),fld('Ultimo intervento: data',bd)),
        h('label.row',en,'Voce attiva'),err,h('div.row',h('button.btn.btn--ghost.grow',{type:'button',onclick:()=>ov.close()},'Annulla'),h('button.btn.grow',{type:'submit'},'Salva'))),{sheet:!wide(ctx)});
    }
    function openLog(itemId){
      const sel=h('select.field',h('option',{value:''},'Altra spesa (senza voce)'),...items().map(i=>h('option',{value:String(i.id)},i.name))),title=h('input.field',{type:'text',placeholder:'Cosa hai fatto'}),
        kind=h('select.field',Object.entries(MM.KIND_LABEL).map(([v,l])=>h('option',{value:v},l))),date=h('input.field',{type:'date',value:MM.todayText(),max:MM.todayText()}),km=h('input.field',{type:'text',inputmode:'decimal',placeholder:'km'}),
        cost=h('input.field',{type:'text',inputmode:'decimal',placeholder:'€'}),note=h('textarea.field',{rows:2,placeholder:'Note',style:{padding:'10px 14px'}}),files=h('input',{type:'file',multiple:true,accept:'application/pdf,image/*,.pdf,.heic'}),
        kids=sw(true,()=>{},'Registra anche le altre voci'),kidsRow=h('label.row',{hidden:true},kids,h('span')),err=h('p.form-error',{hidden:true});
      sel.value=itemId?String(itemId):'';kind.value=itemId?'service':'expense';
      const sync=()=>{const it=byId(Number(sel.value));kidsRow.hidden=!(it&&it.children?.length);if(!kidsRow.hidden)kidsRow.lastChild.textContent=`Registra anche: ${it.children.map(c=>items().find(i=>i.code===c)?.name||c).join(', ')}`;kind.value=it?'service':'expense';};
      sel.addEventListener('change',sync);sync();
      const ov=overlay(h('form.form',{async onsubmit(e){e.preventDefault();err.hidden=true;const save=e.submitter;if(save)save.disabled=true;
        try{const body=MM.logPayload({item_id:sel.value,title:title.value,kind:kind.value,date:date.value,km:km.value,cost:cost.value,note:note.value,include_children:kidsRow.hidden?true:kids.checked});
          const fl=[...files.files];for(const f of fl){const p=MM.fileProblem(f);if(p)throw Error(p);}
          const created=await post(dev('/api/maintenance/log'),body),problems=fl.length?await upload(created.item.id,fl):[];ov.close();await load();if(problems.length)toast(`Intervento salvato, ma ${problems.join(' · ')}`,true);else toast('Intervento registrato');}
        catch(x){err.textContent=x.message;err.hidden=false;}finally{if(save)save.disabled=false;}}},
        h('h2','Registra un intervento'),h('div.fgrid',fld('Voce',sel),fld('Cosa hai fatto',title),fld('Tipo',kind),fld('Data',date),fld('Km dell\'auto',km),fld('Costo €',cost)),fld('Note',note),kidsRow,
        fld('Fatture e foto (PDF, JPEG, PNG, WebP, HEIC · max 12 MB)',files),err,h('div.row',h('button.btn.btn--ghost.grow',{type:'button',onclick:()=>ov.close()},'Annulla'),h('button.btn.grow',{type:'submit'},'Salva'))),{sheet:!wide(ctx)});
    }
    function drawSettings(){
      const s=st.status.settings,reg=h('input.field',{type:'date',value:s.registration_date||''}),wk=h('input.field',{type:'number',min:0,max:20000,value:s.warn_km}),wd=h('input.field',{type:'number',min:0,max:180,value:s.warn_days}),
        odo=h('input.field',{type:'number',min:0,value:s.odometer_manual?.km??''}),nt=sw(s.notify,()=>{},'Notifiche'),err=h('p.form-error',{hidden:true});
      B.fill(setCard,h('form.form',{async onsubmit(e){e.preventDefault();err.hidden=true;
        try{const o=odo.value.trim(),before=st.status.settings.odometer_manual,body={registration_date:reg.value||null,warn_km:Number(wk.value),warn_days:Number(wd.value),notify:nt.checked};
          if(o==='')body.odometer_manual=null;else if(!before||before.km!==Number(o))body.odometer_manual={km:Number(o),at_ms:Date.now()};
          await post('/api/maintenance/settings',body);await load();toast('Impostazioni salvate');}catch(x){err.textContent=x.message;err.hidden=false;}}},
        h('div.fgrid',fld('Data di immatricolazione',reg),fld('Avvisa quando mancano (km)',wk),fld('Avvisa quando mancano (giorni)',wd),fld('Lettura a mano: km',odo,'Usata se il CAN non dà i km')),h('label.row',nt,'Avvisami quando una voce sta per scadere'),err,h('button.btn',{type:'submit'},'Salva')));
    }
    async function start3d(){
      if(st.three||!root.WaveMaintenance3D)return;
      try{
        st.three=await root.WaveMaintenance3D.create(threeEl,{colors:levelColors,onPick:p=>selectPart(p),onHover:(part,ev)=>{
          if(!part){tip.hidden=true;return;}const info=MM.byPart(items())[part],box=threeEl.getBoundingClientRect();
          tip.textContent=`${MM.COMPONENTS[part].label} · ${MM.LEVEL_LABEL[info?.level||'unknown']}`;tip.hidden=false;tip.style.left=`${Math.min(box.width-170,Math.max(4,ev.clientX-box.left+14))}px`;tip.style.top=`${Math.max(4,ev.clientY-box.top-30)}px`;tip.style.position='absolute';tip.style.transform='none';}});
        if(st.status)st.three.setItems(items());if(st.part)st.three.select(st.part);
      }catch{threeEl.dataset.state='unavailable';}
    }
    async function load(){
      const seq=++st.seq;
      const [s,l]=await Promise.all([settle(get(dev('/api/maintenance/status'))),settle(get(dev(`/api/maintenance/log?limit=200${st.voided?'&voided=1':''}`)))]);
      if(seq!==st.seq)return;
      if(!s.ok){B.fill(detail,B.empty('wrench',`Impossibile leggere la manutenzione: ${s.error.message}`));return;}
      const first=!st.status;st.status=s.value;st.logs=l.ok?l.value.items:[];drawKpis();drawChips();drawDetail();drawItems();drawLog();if(first||!setCard.body.firstChild)drawSettings();st.three?.setItems(items());
    }
    // il 3D parte dopo la prima disposizione della griglia, quando la scheda ha la sua misura
    return {el,update(what){if(what==='maint'&&st.status)load();},show(){grid.show();tyres.show();tyreTrend.show();health.show();load().then(()=>{if(!st.mounted){st.mounted=true;requestAnimationFrame(()=>start3d());}});},hide(){grid.hide();health.hide();}};
  }

  // ============================ Sistema ==========================================================================================
  function system(ctx){
    const B=W.b,st={range:'24h',status:null,history:null,seq:0};
    const range=segmented(m.SYS_RANGES.map(([v,l])=>[v,l]),st.range,v=>{st.range=v;load();});
    const statusCard=B.card({title:'Stato del sistema',icon:'server'},B.skeleton(64));
    const kt=tileSet([['sy-overall','Stato complessivo','check'],['sy-last',"Ultimo dato dall'auto",'car'],['sy-msgs','Messaggi salvati','chat'],['sy-db','Database','list'],
      ['sy-free','Spazio libero','download'],['sy-queue','Coda di elaborazione','pulse'],['sy-mem','Memoria del backend','gauge'],['sy-up','Acceso da','clock']]);
    // i grafici dello storico: [id, titolo, legenda?]; una scheda per grafico, con la legenda nell'intestazione
    const CH=[['ing','Messaggi al minuto'],['db','Dimensione del database',[['Database','var(--chart-1)'],['WAL','var(--chart-3)']]],['disk','Spazio libero su disco'],['queue','Coda di elaborazione'],
      ['lag','Ritardo massimo'],['mem','Memoria del backend'],['mqtt','Collegamento MQTT'],['drop','Scarti ed errori',[['Scartati','var(--chart-3)'],['Rifiutati','#e879a9'],['Errori di salvataggio','var(--bad)']]]];
    const chartCards=Object.fromEntries(CH.map(([id,title,lg])=>[id,B.card({title,icon:'chart',action:lg?charts.legend(lg):null},B.skeleton(120))]));
    const checks=B.card({title:'Controlli di salute',icon:'check'}),comps=B.card({title:'Componenti',icon:'grid'}),devices=B.card({title:'Dispositivi',icon:'antenna'}),caches=B.card({title:'Cache e allegati',icon:'download'});
    const grid=W.grid.of('system',ctx,[['status','Stato del sistema','server',null,statusCard],...kt.entries,['checks','Controlli di salute','check',null,checks],
      ...CH.map(([id,title])=>[`c-${id}`,title,'chart','chart',chartCards[id]]),['comps','Componenti','grid',null,comps],['devices','Dispositivi','antenna',null,devices],['caches','Cache e allegati','download',null,caches]]);
    // si aggiorna da solo ogni 30 s e con l'aggiorna della pagina (icona in alto su desktop, trascinando in giù sul telefono)
    const el=h('div.view.view-sys',h('div.row.wrap',range),grid.el);
    const cw=wide(ctx)?380:320,ch=wide(ctx)?180:170;
    const col=(key)=>st.history.series.map(p=>p[key]);
    const lab=()=>st.history.series.map(p=>m.bucketLabel(p.t,st.range));
    const has=v=>v.some(x=>x!=null);
    const panel=(id,chart)=>B.fill(chartCards[id],chart?B.chart(chart):B.empty('pulse','Ancora nessun campione.'));
    function drawCharts(){
      const hs=st.history;if(!hs)return;
      const L=lab(),ing=col('messages_per_min'),db=col('db_bytes'),wal=col('wal_bytes'),disk=col('disk_free_bytes'),q=col('queue_max'),lag=col('lag_max_ms'),mem=col('rss_bytes'),up=col('connected_pct'),dr=col('dropped'),rj=col('rejected'),er=col('storage_errors');
      panel('ing',has(ing)?charts.barChart({bars:L.map((l,i)=>({label:l,value:ing[i]||0})),width:cw,height:ch}):null);
      panel('db',has(db)?charts.lineChart({series:[{values:db,fill:true},{values:wal,color:'var(--chart-3)'}],labels:L,width:cw,height:ch,unit:m.bytes}):null);
      panel('disk',has(disk)?charts.lineChart({series:[{values:disk,fill:true,color:'var(--chart-2)'}],labels:L,width:cw,height:ch,unit:m.bytes}):null);
      panel('queue',has(q)?charts.lineChart({series:[{values:q,fill:true}],labels:L,width:cw,height:ch,unit:v=>String(Math.round(v))}):null);
      panel('lag',has(lag)?charts.lineChart({series:[{values:lag,fill:true,color:'var(--chart-3)'}],labels:L,width:cw,height:ch,unit:m.duration}):null);
      panel('mem',has(mem)?charts.lineChart({series:[{values:mem,fill:true,color:'var(--chart-5)'}],labels:L,width:cw,height:ch,unit:m.bytes}):null);
      panel('mqtt',has(up)?charts.lineChart({series:[{values:up,fill:true,color:'var(--chart-2)'}],labels:L,width:cw,height:ch,max:100,unit:v=>`${Math.round(v)}%`}):null);
      panel('drop',has(dr)||has(rj)||has(er)?charts.stackChart({labels:L,sets:[{label:'Scartati',values:dr.map(v=>v||0),color:'var(--chart-3)'},{label:'Rifiutati',values:rj.map(v=>v||0),color:'#e879a9'},{label:'Errori di salvataggio',values:er.map(v=>v||0),color:'var(--bad)'}],width:cw,height:ch}):null);
      drawStatusCard();
    }
    function drawStatusCard(){
      const s=st.status,hs=st.history;if(!s)return;
      const level=s.overall?.level||'ok',newest=(s.devices||[])[0],word=B.value({ok:'TUTTO OK',info:'TUTTO OK',warning:'ATTENZIONE',critical:'PROBLEMA'}[level]||'TUTTO OK');
      word.classList.add('status-word');word.dataset.level=level;
      B.fill(statusCard,word,B.foot(newest?`Dato dall'auto ${m.stamp(newest.last_seen_ms)}`:"Nessun dato dall'auto"),
        hs?B.foot(!hs.first_sample_ms?'Il campionamento è appena iniziato: i grafici si riempiono col tempo (un punto al minuto).':`Un campione ogni minuto, conservati 14 giorni. Il primo del periodo è di ${m.span(Date.now()-hs.first_sample_ms)} fa.`):null);
    }
    function drawStatus(){
      const s=st.status;
      drawStatusCard();kt.set(m.systemKpis(s));
      const row=(t,l,d)=>B.row({title:t,sub:d||null,side:pill(m.levelText(l),m.levelPill(l))});
      B.fill(checks,B.list(s.checks.map(c=>row(c.label,c.level,c.detail))));
      B.fill(comps,s.components.length?B.list(s.components.map(c=>row(c.name,c.state,c.detail))):B.empty('pulse','Nessun componente.'));
      B.fill(devices,s.devices.length?B.list(s.devices.map(d=>B.row({icon:'antenna',title:d.device_id,sub:m.stamp(d.last_seen_ms),sideSub:`${m.span(d.age_ms)} fa`}))):B.empty('pulse','Nessun dispositivo.'));
      B.fill(caches,s.caches.length?B.list(s.caches.map(c=>B.row({title:c.name,side:c.bytes==null?'non leggibile':m.bytes(c.bytes)}))):B.empty('download','Nessuna cache.'));
    }
    async function load(){
      const seq=++st.seq;
      const [s,hi]=await Promise.all([settle(get('/api/system/status')),settle(get(`/api/system/history?range=${st.range}`))]);if(seq!==st.seq)return;
      if(hi.ok)st.history=hi.value;
      if(s.ok){st.status=s.value;drawStatus();}else B.fill(statusCard,B.empty('pulse',`Impossibile leggere lo stato (${s.error.message})`));
      if(hi.ok)drawCharts();
    }
    let timer=null;
    return {el,reload:()=>load(),show(){grid.show();load();clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)load();},30000);},hide(){clearInterval(timer);grid.hide();}};
  }

  // ============================ Assistente ======================================================================================
  function assistantHub(ctx){
    const L=root.WaveModelLabel,label=id=>(L&&L.label(id))||id||'';
    const B=W.b,st={range:'24h',model:'',status:null,stats:null,seq:0};
    const cw=wide(ctx)?380:320,ch=wide(ctx)?180:170;
    // ---- Chiedi: la conversazione resta fuori dalla griglia (cresce a ogni domanda)
    const chat=W.views.assistant(ctx,{page:()=>'live'});
    const ask={el:chat.el,show:()=>chat.show(),hide(){}};

    // ---- Modelli e quota
    const testRows={};let busy=false;
    const statePill=h('span'),probeSel=h('select.field',{'aria-label':'Ragionamento della prova'},h('option',{value:''},'Come impostato qui sopra'),...m.LEVELS.map(([v,l])=>h('option',{value:v},l)));
    const runTest=async name=>{
      if(busy)return;busy=true;const cell=testRows[name];cell.textContent='Provo… (può volerci fino a un minuto)';cell.className='muted';
      const r=await settle(post('/api/insights/ai/test',{model:name,thinking:probeSel.value})),o=r.ok?m.testOutcome(r.value.result):{kind:'error',text:r.error.status===409?"L'assistente è spento: manca la chiave di Gemini.":r.error.message};
      cell.textContent=o.text;cell.className=o.kind==='ok'?'ok-text':'bad-text';busy=false;
    };
    const stateCard=B.card({title:'Stato',icon:'spark',action:statePill},B.skeleton(120)),quotaCard=B.card({title:'Quota di oggi',icon:'battery'},B.skeleton(120)),
      prefsCard=B.card({title:'Modello e ragionamento',icon:'sliders'}),
      testCard=B.card({title:'Test dei modelli',icon:'check',action:h('button.btn.btn--soft.btn--sm',{type:'button',onclick:async()=>{for(const x of st.status?.models||[])await runTest(x.model);}},'Prova tutti')}),
      daysCard=B.card({title:'Ultimi giorni',icon:'calendar'});
    const modelsGrid=W.grid.of('ai-models',ctx,[['state','Stato','spark',null,stateCard],['quota','Quota di oggi','battery',null,quotaCard],['days','Ultimi giorni','calendar',null,daysCard],
      ['prefs','Modello e ragionamento','sliders','full',prefsCard],['test','Test dei modelli','check','full',testCard]]);
    function drawModels(){
      const s=st.status;if(!s)return;
      const prefs=s.preferences||{model:'',thinking:''};
      const msel=h('select.field',{'aria-label':'Modello',onchange:save},h('option',{value:''},'Automatico (catena, in ordine)'),...s.models.map(x=>h('option',{value:x.model},label(x.model)))),
        tsel=h('select.field',{'aria-label':'Ragionamento',onchange:save},h('option',{value:''},`Predefinito (${m.thinkingLabel(s.default_thinking)})`),...m.LEVELS.map(([v,l])=>h('option',{value:v},l)));
      msel.value=prefs.model;tsel.value=prefs.thinking;
      async function save(){const r=await settle(post('/api/insights/ai/settings',{model:msel.value,thinking:tsel.value}));if(r.ok){st.status=r.value;toast('Salvato');drawModels();drawComments();}else toast('Non sono riuscito a salvare: riprova.',true);}
      statePill.replaceChildren(pill(s.enabled?'Attivo':'Non configurato',s.enabled?'ok':'bad'));
      B.fill(stateCard,B.kv([['Modelli, in ordine',s.models.map(x=>label(x.model)).join(' → ')||'—',null],['Ragionamento',m.thinkingLabel(s.thinking),null],['Commenti salvati',String(s.stored_insights),null],
        ['Commento dopo ogni viaggio',s.auto_report?(s.auto_report.enabled?'sì':'no'):'—',null],['Aggiunto a Telegram',s.auto_report?(s.auto_report.telegram?'sì':'no'):'—',null]]),
        s.enabled?null:B.text("L'assistente è spento: manca la chiave di Gemini (WAVECAR_GEMINI_API_KEY)."),s.last_error?B.text(h('span.bad-text',`Ultimo errore: ${s.last_error}`)):null);
      B.fill(quotaCard,...s.models.map((mo,i)=>{const mt=m.meter(mo),role=m.roleOf(i,s.models.length);
        return h('article.ai-model',B.row({title:label(mo.model),sub:`${role} · ${m.ROLE_NOTE[role]}`,side:pill(m.STATE_TEXT[mt.state],mt.state==='ok'?'ok':'bad')}),
          h('div.meter.ai-meter',{role:'img','aria-label':`${mo.calls_today} richieste su ${mo.daily_limit} al giorno`},h('i',{style:{'--w':`${mt.usedPct}%`}}),h('b.ai-meter__cap',{style:{left:`${mt.capPct}%`}})),
          B.note(h('span',h('strong',String(mo.calls_today)),' fatte oggi · ',h('strong',String(mt.remaining)),' ancora disponibili')),
          B.text(`Limite gratuito: ${mo.daily_limit} al giorno, ${mo.per_minute} al minuto. Il backend si ferma a ${mo.daily_cap} (80 %).`),mo.disabled?B.text(h('span.bad-text',`Motivo: ${mo.disabled}`)):null);}),
        B.foot(`La quota si azzera alle ${m.clock(s.resets_at_ms)} (mezzanotte in California), ${m.resetIn(s.resets_at_ms,Date.now())}.`));
      B.fill(prefsCard,h('div.fgrid',fld('Modello',msel),fld('Ragionamento',tsel)),B.foot(prefs.model?`I testi li scrive ${label(prefs.model)}; se non risponde, passano agli altri modelli.`:'I testi li scrive il primo modello che risponde, in ordine.'));
      // gli esiti delle prove restano anche quando lo stato si aggiorna
      B.fill(testCard,fld('Ragionamento della prova',probeSel),B.list(s.models.map(x=>{const cell=testRows[x.model]||(testRows[x.model]=h('span',{class:'muted'},'Non ancora provato'));
        return B.row({title:label(x.model),sub:cell,side:h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>runTest(x.model)},'Prova')});})));
      B.fill(daysCard,(s.history||[]).length?B.list(s.history.map(d=>B.row({title:d.day,sub:s.models.map(mo=>`${label(mo.model).replace(/^Gemini /,'')}: ${(d.models.find(x=>x.model===mo.model)||{calls:0}).calls}`).join(' · '),side:String(d.calls)}))):B.empty('clock','Ancora nessun giorno.'));
    }
    const models={el:modelsGrid.el,show:()=>modelsGrid.show(),hide:()=>modelsGrid.hide()};

    // ---- Statistiche
    const rsel=segmented(m.AI_RANGES.map(([v,l])=>[v,l]),st.range,v=>{st.range=v;loadStats();}),
      modelSel=h('select.field.select--sm',{'aria-label':'Modello',onchange(e){st.model=e.target.value;loadStats();}},h('option',{value:''},'Tutti i modelli'));
    const kt=tileSet([['ai-req','Richieste','chat'],['ai-rate','Tasso di successo','check'],['ai-err','Errori','bell'],['ai-in','Token inviati','send'],
      ['ai-out','Token scritti','spark'],['ai-lat','Latenza media','clock'],['ai-left','Rimaste oggi','gauge'],['ai-reset','Quota azzerata','refresh']]);
    const SC=[['req','Richieste'],['kinds','Errori per tipo'],['per','Richieste per modello'],['lat','Latenza media'],['tin','Token inviati'],['tout','Token scritti']];
    const statCards=Object.fromEntries(SC.map(([id,title])=>[id,B.card({title,icon:'bars'},B.skeleton(120))])),errCard=B.card({title:'Ultimi errori',icon:'bell'});
    const statsGrid=W.grid.of('ai-stats',ctx,[...kt.entries,...SC.map(([id,title])=>[`c-${id}`,title,'bars','chart',statCards[id]]),['errors','Ultimi errori','bell',null,errCard]]);
    function drawStats(){
      const s=st.stats;if(!s)return;
      const lb=s.series.map(p=>m.bucketLabel(p.t,s.range)),any=s.totals.requests>0;
      const panel=(id,c,lg)=>B.fill(statCards[id],c?B.chart(c,lg?charts.legend(lg):null):B.empty('pulse','Nessun dato nel periodo.'));
      const perModel=key=>{const names=s.models.filter(mo=>s.series.some(p=>p.by_model[mo]));return names.length?charts.stackChart({labels:lb,sets:names.map(mo=>({label:label(mo),values:s.series.map(p=>(p.by_model[mo]||{})[key]||0),color:charts.colorOf(s.models.indexOf(mo))})),width:cw,height:ch,unit:key==='requests'?undefined:m.tokens}):null;};
      const kinds=Object.keys(s.errors_by_kind).sort((a,b)=>s.errors_by_kind[b]-s.errors_by_kind[a]),modelLegend=s.models.map(mo=>[label(mo),charts.colorOf(s.models.indexOf(mo))]);
      kt.set(m.aiKpis(s,st.status,Date.now()));
      panel('req',any?charts.stackChart({labels:lb,sets:[{label:'Riuscite',values:s.series.map(p=>p.ok),color:'var(--ok)'},{label:'Con errore',values:s.series.map(p=>p.errors),color:'var(--bad)'}],width:cw,height:ch}):null,[['Riuscite','var(--ok)'],['Con errore','var(--bad)']]);
      panel('kinds',kinds.length?charts.stackChart({labels:lb,sets:kinds.map((k,i)=>({label:m.outcomeLabel(k),values:s.series.map(p=>p.by_error[k]||0),color:charts.colorOf(i+3)})),width:cw,height:ch}):null,kinds.map((k,i)=>[m.outcomeLabel(k),charts.colorOf(i+3)]));
      panel('per',any?perModel('requests'):null,modelLegend);
      panel('lat',s.series.some(p=>p.latency_ms!=null)?charts.lineChart({series:[{values:s.series.map(p=>p.latency_ms),fill:true,color:'var(--chart-3)'}],labels:lb,width:cw,height:ch,unit:m.duration}):null);
      panel('tin',any?perModel('input_tokens'):null,modelLegend);panel('tout',any?perModel('output_tokens'):null,modelLegend);
      B.fill(errCard,(s.recent_errors||[]).length?B.list(s.recent_errors.map(e=>B.row({icon:'bell',tone:'bad',title:m.outcomeLabel(e.outcome),sub:e.detail||`${label(e.model)}`,sideSub:`${label(e.model).replace(/^Gemini /,'')} · ${m.stamp(e.at_ms)}`}))):B.empty('check','Nessun errore.'));
    }
    function drawModelSel(){
      modelSel.replaceChildren(h('option',{value:''},'Tutti i modelli'),...(st.status?.models||[]).map(x=>h('option',{value:x.model},label(x.model))));modelSel.value=st.model;
    }
    const stats={el:statsGrid.el,tools:h('div.row.wrap',rsel,modelSel),show:()=>statsGrid.show(),hide:()=>statsGrid.hide()};

    // ---- Commenti: riepiloghi della settimana e commenti dei viaggi; un tocco apre il testo intero con il link al viaggio
    const weeksCard=B.card({title:'Riepiloghi della settimana',icon:'calendar'},B.skeleton(80));
    const notesCard=B.card({title:'Commenti dei viaggi',icon:'spark'},B.skeleton(120));
    const notesGrid=W.grid.of('ai-comments',ctx,[['weeks','Riepiloghi della settimana','calendar','full',weeksCard],['notes','Commenti dei viaggi','spark','full',notesCard]]);
    const toneTag=t=>pill(m.TONE[t]||t,t==='sportiva'?'bad':t==='calma'?'ok':null);
    const byModel=id=>label(id).replace(/^Gemini /,'');
    const tripName=t=>t.title||`Viaggio ${t.trip_id}`;
    const day=ms=>new Date(ms).toLocaleDateString('it-IT',{weekday:'short',day:'numeric',month:'short'});
    function openNote(head,body){
      const ov=overlay(h('div.ai-note',h('div.card__head',h('h2',head.title),head.tag||null),h('p.muted.small.ai-note__meta',head.meta),...body),{sheet:!wide(ctx)});
      ov.box.addEventListener('click',e=>{if(e.target.closest('a[href]'))ov.close();});
    }
    function openTrip(r){
      const o=r.output||{summary:r.summary},c=o.coaching||{};
      openNote({title:r.title||(r.trip_id?`Viaggio ${r.trip_id}`:'Viaggio'),tag:toneTag(r.tone),meta:`${m.stamp(r.created_at_ms)} · Scritto da ${label(r.model)}`},[
        h('p.ai__summary',o.summary),o.driving?.comment?h('p.muted',o.driving.comment):null,
        c.focus?h('p',h('strong','Su cosa lavorare: '),c.focus):null,...(c.steps||[]).map(x=>B.text(`• ${x}`)),c.goal?B.text(h('strong','Obiettivo: '),c.goal):null,
        o.tip?B.foot(o.tip):null,
        r.trip_id?h('div.row.wrap.ai-note__acts',h('a.btn.btn--soft.btn--sm',{href:ctx.href(`trip/${r.trip_id}`)},icon('route'),'Apri il viaggio')):null]);
    }
    function openWeek(w){
      const o=w.output||{},trips=w.trips||[];
      openNote({title:`Settimana ${w.label}`,meta:`${m.stamp(w.created_at_ms)} · Scritto da ${label(w.model)}`},[
        h('p.ai__summary',o.summary),...(o.highlights||[]).map(x=>B.text(`• ${x}`)),o.tip?B.foot(o.tip):null,
        h('h3.ai-note__sub',trips.length?`I viaggi della settimana (${trips.length})`:'I viaggi della settimana'),
        trips.length?B.list(trips.map(t=>B.row({href:ctx.href(`trip/${t.trip_id}`),icon:'route',title:tripName(t),sub:day(t.start_ms),side:t.distance_km!=null?`${fmt.num(t.distance_km,1)} km`:null,go:'right'})))
          :B.empty('route','Nessun viaggio da aprire per questa settimana.')]);
    }
    function drawComments(){
      const s=st.status;if(!s)return;
      const weeks=s.weeks||[];
      B.fill(weeksCard,weeks.length?B.list(weeks.map(w=>B.row({onclick:()=>openWeek(w),icon:'calendar',title:`Settimana ${w.label}`,sub:w.output?.summary,
        side:`${(w.trips||[]).length} ${(w.trips||[]).length===1?'viaggio':'viaggi'}`,sideSub:`${m.stamp(w.created_at_ms)} · ${byModel(w.model)}`})))
        :B.empty('calendar','Nessun riepilogo ancora: arriva il lunedì per la settimana appena finita.'));
      B.fill(notesCard,s.recent.length?B.list(s.recent.map(r=>B.row({onclick:()=>openTrip(r),icon:'spark',title:r.title||(r.trip_id?`Viaggio ${r.trip_id}`:'Viaggio'),sub:r.summary,
        side:toneTag(r.tone),sideSub:`${m.stamp(r.created_at_ms)} · ${byModel(r.model)}`}))):B.empty('spark','Nessun commento ancora.'));
      notesGrid.relayout?.();
    }
    const comments={el:notesGrid.el,show:()=>notesGrid.show(),hide:()=>notesGrid.hide()};

    // Chiedi riempie lo spazio che resta sotto le schede (fino al fondo dello schermo, sopra dock o barra): l'altezza si ricalcola a ogni cambio di finestra
    let fillOn=false,fillEl=null;
    function fit(){
      if(!fillOn||!fillEl||!fillEl.isConnected)return;
      fillEl.style.removeProperty('--fill-h');
      const doc=document.documentElement,r=fillEl.getBoundingClientRect(),vh=root.visualViewport?.height||root.innerHeight,top=r.top+root.scrollY,below=Math.max(0,doc.scrollHeight-(root.scrollY+r.bottom));
      fillEl.style.setProperty('--fill-h',`${Math.max(320,Math.floor(vh-top-below))}px`);
    }
    const onTab=(key,el)=>{fillEl=el;fillOn=key==='chiedi';el.classList.toggle('is-fill',fillOn);if(fillOn){fit();setTimeout(fit,550);}};
    root.addEventListener('resize',fit);root.visualViewport?.addEventListener('resize',fit);
    const tabs=tabbed('view-ai',[['chiedi','Chiedi','chat',ask],['modelli','Modelli e quota','battery',models],['stats','Statistiche','bars',stats],['commenti','Commenti','spark',comments]],'chiedi',{ctx,route:'assistant',onTab});
    async function loadStatus(){const r=await settle(get('/api/insights/ai/status'));if(r.ok){st.status=r.value;drawModels();drawComments();drawModelSel();drawStats();}}
    async function loadStats(){
      const q=new URLSearchParams({range:st.range});if(st.model)q.set('model',st.model);const seq=++st.seq;
      const r=await settle(get(`/api/insights/ai/stats?${q}`));if(seq!==st.seq)return;if(r.ok){st.stats=r.value;drawStats();}
    }
    return {el:tabs.el,update(){},show(){tabs.show();loadStatus();loadStats();},hide:tabs.hide,open:tabs.open,prefill(q){tabs.open('chiedi');chat.prefill(q);}};
  }

  // ============================ Aiuto (glossario) ==============================================================================
  function help(ctx){
    const box=h('div.guide'),search=h('input.field',{type:'search',placeholder:'Cerca un termine, per esempio «Intensità» o «boot»','aria-label':'Cerca un termine',autocomplete:'off'}),status=h('p.muted.small',{role:'status'});
    const el=h('div.view.view-help',h('section.card',h('h2',{style:{marginBottom:'6px'}},'Glossario'),h('p.muted',{style:{marginBottom:'10px'}},'Significato di ogni nome, etichetta e indicatore, diviso per sezione. Cerca un termine.'),search,status),box);
    const norm=v=>String(v).toLocaleLowerCase('it').normalize('NFD').replace(/[̀-ͯ]/g,'');
    let loaded=false;
    function filter(){
      const q=norm(search.value).trim();let shown=0;
      const items=[...box.querySelectorAll('[data-guide-term],.guide-table tbody tr')],groups=[...box.querySelectorAll('[data-guide-group]')],sections=[...box.querySelectorAll('[data-guide-section]')];
      for(const it of items){const ok=!q||norm(it.textContent).includes(q);it.hidden=!ok;if(ok)shown++;}
      for(const g of [...groups,...sections])g.hidden=!!q&&![...g.querySelectorAll('[data-guide-term],tbody tr')].some(i=>!i.hidden);
      status.textContent=q?(shown?`${shown} ${shown===1?'voce trovata':'voci trovate'}`:'Nessuna voce corrisponde alla ricerca.'):'';
    }
    search.addEventListener('input',filter);
    return {el,async show(){
      if(loaded)return;loaded=true;
      try{const r=await fetch('/gui/next-guide.html');if(!r.ok)throw Error();box.innerHTML=await r.text();filter();}catch{box.replaceChildren(empty('list','Guida non disponibile.'));}
    },hide(){},
    /** Dalla ricerca globale: mostra le voci che contengono `q` (anche se il glossario arriva dopo). */
    query(q){search.value=q;filter();}};
  }

  // ============================ Spese (GUI-072): carburante e manutenzione in una sezione, una scheda ciascuno ==================
  // Le griglie interne restano «costs» e quella della manutenzione: le disposizioni salvate non cambiano.
  function spese(ctx){
    return W.pages.tabbed('view-spese',[['fuel','Carburante','fuel',W.views.costs(ctx)],['maint','Manutenzione','wrench',maintenance(ctx)]],'fuel',{ctx,route:'spese'});
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{pages:Object.assign(W.pages,{maintenance,system,assistantHub,help,spese})});
})(globalThis);
