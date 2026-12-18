/* WAVE Next — coppe dei viaggi (WI-161, GUI-085, ADR-0147): sezione «Traguardi» (bacheca e coppe personali), scheda «Coppe» del viaggio
   e coppa nella riga dell'elenco. Le coppe le calcola il backend dai riassunti dei viaggi (`/api/achievements`); qui solo lettura e regole. */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-trophies.test.cjs) -----------------------------------------------------------------------------
  const TIERS=['bronzo','argento','oro'];
  const TIER_LABEL={oro:'Oro',argento:'Argento',bronzo:'Bronzo'};
  const GROUPS=['Strada','Consumo','Guida','Meteo','Storia','Record','Personali'];
  const OPS=[['gte','almeno (≥)'],['lte','al massimo (≤)'],['eq','uguale a (=)']];
  const MAX_CONDITIONS=4,NAME=[2,40];
  const rank=t=>TIERS.indexOf(t);
  const byTier=(a,b)=>rank(b.tier)-rank(a.tier)||String(a.name).localeCompare(String(b.name),'it');
  /** Le coppe di un viaggio dalla lettura di /api/achievements, prima le più preziose; [] se non ne ha o i dati non ci sono ancora. */
  function tripItems(data,tripId){
    if(!data||tripId==null)return [];
    const codes=(data.by_trip||{})[String(tripId)]||[],map=new Map((data.items||[]).map(i=>[i.code,i]));
    return codes.map(c=>map.get(c)).filter(Boolean).sort(byTier);
  }
  /** La coppa da mostrare nella riga di un viaggio: il livello più alto e quante sono. null se nessuna. */
  function badge(data,tripId){
    const items=tripItems(data,tripId);
    return items.length?{tier:items[0].tier,count:items.length,names:items.map(i=>i.name)}:null;
  }
  /** Le coppe divise per gruppo, nell'ordine della bacheca: prima le vinte (le più preziose in testa), poi quelle ancora da vincere. */
  function grouped(items){
    const out=GROUPS.map(g=>[g,(items||[]).filter(i=>i.group===g)]);
    for(const [,list] of out)list.sort((a,b)=>(b.count>0)-(a.count>0)||byTier(a,b));
    return out;
  }
  /** «×3 · l'ultima il 12 novembre» o «Non ancora vinta». */
  function wonText(item){
    if(!item.count)return 'Non ancora vinta';
    const when=Number.isFinite(item.last_ms)?new Date(item.last_ms).toLocaleDateString('it-IT',{day:'numeric',month:'long'}):null;
    return `${item.count===1?'Vinta una volta':`Vinta ${item.count} volte`}${when?`, l’ultima il ${when}`:''}`;
  }
  /** Avanzamento verso la coppa in percentuale intera (100 = vinta), null se nessun viaggio ha i dati per misurarlo. */
  const progressPct=item=>item.count?100:Number.isFinite(item.progress)?Math.max(0,Math.min(99,Math.floor(item.progress*100))):null;
  /** Controlla il modulo di una coppa personale come il backend: restituisce il testo dell'errore o null. */
  function checkRule(rule,metrics){
    const name=String(rule?.name||'').trim().replace(/\s+/g,' ');
    if(name.length<NAME[0]||name.length>NAME[1])return `Il nome va da ${NAME[0]} a ${NAME[1]} caratteri.`;
    if(!TIERS.includes(rule.tier))return 'Scegli bronzo, argento o oro.';
    const conds=rule.conditions||[];
    if(!conds.length||conds.length>MAX_CONDITIONS)return `Servono da 1 a ${MAX_CONDITIONS} condizioni.`;
    for(const c of conds){
      const m=(metrics||[]).find(x=>x.key===c.metric);
      if(!m)return 'Scegli la grandezza di ogni condizione.';
      if(!OPS.some(([k])=>k===c.op))return 'Scegli il confronto di ogni condizione.';
      if(typeof c.value!=='number'||!Number.isFinite(c.value))return `Scrivi un numero per «${m.label}».`;
      if(c.value<m.min||c.value>m.max)return `«${m.label}» va da ${m.min} a ${m.max}.`;
    }
    return null;
  }
  /** Numero scritto all'italiana (virgola) → numero, o NaN. */
  const parseNum=v=>{const t=String(v??'').trim().replace(',','.');return t===''||!/^-?\d+(\.\d+)?$/.test(t)?NaN:Number(t);};
  const model={TIERS,TIER_LABEL,GROUPS,OPS,MAX_CONDITIONS,tripItems,badge,grouped,wonText,progressPct,checkRule,parseNum};
  if(typeof module!=='undefined'&&module.exports){module.exports=model;return;}

  // ---- interfaccia ----------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,icon,store,toast,overlay,send,segmented}=W;
  const cup=(tier,{won=true,size=''}={})=>h(`span.cup.cup--${tier}${won?'':'.is-locked'}${size?`.cup--${size}`:''}`,{title:won?TIER_LABEL[tier]:'Non ancora vinta'},icon('trophy'));
  /** Coppa piccola nella riga di un viaggio dell'elenco (con il numero se sono più d'una). */
  function rowBadge(tripId){
    const b=badge(store.data.trophies,tripId);
    if(!b)return null;
    return h(`span.cup-badge.cup--${b.tier}`,{title:b.names.join(', '),'aria-label':`${b.count} ${b.count===1?'coppa':'coppe'}: ${b.names.join(', ')}`},icon('trophy'),b.count>1?h('b',String(b.count)):null);
  }
  /** Riga di elenco con la coppa al posto dell'icona (stessa struttura di W.b.row). */
  const cupRow=({tier,won=true,title,sub,side,sideSub})=>h('div.item.cup-row',cup(tier,{won,size:'sm'}),h('span.item__main',h('strong',title),sub?h('span',sub):null),
    side!=null||sideSub!=null?h('span.item__side',side!=null?h('strong',side):null,sideSub??null):null);
  function tile(ctx,item){
    // barra fino alla coppa: sfumatura dal colore del tema al verde, che si vede intera solo quando la coppa è vinta
    const pct=progressPct(item),bar=W.b.meter(pct??0);bar.classList.add('meter--cup');
    bar.removeAttribute('aria-hidden');
    for(const [k,v] of [['role','progressbar'],['aria-label',`Avanzamento verso «${item.name}»`],['aria-valuemin','0'],['aria-valuemax','100'],['aria-valuenow',pct==null?null:String(pct)]])if(v!=null)bar.setAttribute(k,v);
    const note=item.count||pct==null?wonText(item):`${wonText(item)} · ${pct} %`;
    const kids=[cup(item.tier,{won:item.count>0}),h('span.cup-tile__t',h('strong',item.name),h('span',item.description),h('small',note),bar)];
    return item.count&&item.last_trip_id!=null
      ?h('a.cup-tile.is-won',{href:ctx.href(`trip/${item.last_trip_id}`),title:'Apri l’ultimo viaggio che l’ha vinta'},...kids)
      :h(`div.cup-tile${item.count?'.is-won':''}`,...kids);
  }

  // ============================ Bacheca ==============================================================================================
  function boardPane(ctx){
    const B=W.b,st={on:false};
    const kt=W.pages.tileSet([['tr-won','Coppe vinte','trophy'],['tr-open','Coppe sbloccate','check'],['tr-gold','Ori','star']]);
    const cards=GROUPS.map(g=>[g,B.card({title:g,icon:g==='Personali'?'user':'trophy'},B.skeleton(120))]);
    const grid=W.grid.of('trophies-board',ctx,[...kt.entries,...cards.map(([g,el])=>[`g-${g.toLowerCase()}`,g,'trophy','full',el])]);
    function draw(){
      const d=store.data.trophies;
      if(!d){if(store.loaded.trophies)for(const [,el] of cards)B.fill(el,B.empty('trophy','Coppe non disponibili: riprova più tardi.'));return;}
      const t=d.totals;
      kt.set([['',String(t.won),t.won?`in ${t.trips} viaggi analizzati`:'ancora nessuna'],
        ['',`${t.unlocked} di ${t.available}`,'coppe diverse vinte almeno una volta',null,t.available?t.unlocked/t.available*100:null],
        ['',String(t.by_tier.oro||0),`argento ${t.by_tier.argento||0}, bronzo ${t.by_tier.bronzo||0}`]]);
      const missing=d.digests_missing?B.foot(`Sto ancora analizzando ${d.digests_missing} viaggi: le loro coppe arrivano riaprendo la pagina.`):null;
      for(const [g,list] of grouped(d.items)){
        const el=cards.find(c=>c[0]===g)[1];
        if(!list.length){B.fill(el,B.empty('trophy','Nessuna coppa personale: creane una nella scheda Personali.'),
          h('div.row',h('a.btn.btn--soft.btn--sm',{href:ctx.href('traguardi/personali')},icon('plus'),'Crea una coppa')));continue;}
        B.fill(el,h('div.cup-grid',list.map(i=>tile(ctx,i))),g==='Storia'?missing:null);
      }
      grid.relayout();
    }
    store.on(what=>{if(what==='trophies'&&st.on)draw();});
    return {el:grid.el,show(){st.on=true;grid.show();draw();store.loadTrophies();},hide(){st.on=false;grid.hide();}};
  }

  // ============================ Personali ============================================================================================
  function editRule(ctx,rule,metrics,saved){
    const fresh=!rule.id,B=W.b;
    const name=h('input.field',{type:'text',maxlength:NAME[1],value:rule.name||'',placeholder:'Per esempio: Pendolare mattiniero','aria-label':'Nome della coppa',autofocus:true});
    let tier=rule.tier||'bronzo';
    const tierSeg=segmented(TIERS.map(t=>[t,TIER_LABEL[t]]),tier,v=>{tier=v;});
    const note=h('input.field',{type:'text',maxlength:120,value:rule.note||'',placeholder:'Facoltativa: altrimenti si scrive dalle condizioni','aria-label':'Descrizione'});
    const rows=h('div.cup-conds'),addBtn=h('button.btn.btn--ghost.btn--sm',{type:'button',onclick(){addRow();}},icon('plus'),'Aggiungi una condizione');
    const err=h('p.form-error',{hidden:true,role:'alert'}),save=h('button.btn',{type:'submit'},fresh?'Crea la coppa':'Salva');
    const fail=t=>{err.textContent=t;err.hidden=false;};
    function addRow(c={metric:metrics[0]?.key,op:'gte',value:''}){
      if(rows.children.length>=MAX_CONDITIONS)return;
      const unit=h('span.muted.small');
      const sel=h('select.field',{'aria-label':'Grandezza',onchange(){sync();}},metrics.map(m=>h('option',{value:m.key},m.label)));
      const op=h('select.field',{'aria-label':'Confronto'},OPS.map(([k,l])=>h('option',{value:k},l)));
      const val=h('input.field',{type:'text',inputmode:'decimal',value:c.value===''?'':String(c.value).replace('.',','),'aria-label':'Valore',placeholder:'valore'});
      const drop=h('button.icon-btn',{type:'button','aria-label':'Togli la condizione',onclick(){row.remove();syncAdd();}},icon('x'));
      const sync=()=>{const m=metrics.find(x=>x.key===sel.value);unit.textContent=!m?'':m.key==='weekday'?'1 = lunedì … 7 = domenica':`${m.unit||''} (${m.min}…${m.max})`.trim();};
      sel.value=c.metric;op.value=c.op;sync();
      const row=h('div.cup-cond',sel,op,h('div.cup-cond__v',val,unit),drop);row.read=()=>({metric:sel.value,op:op.value,value:parseNum(val.value)});
      rows.append(row);syncAdd();
    }
    const syncAdd=()=>{addBtn.disabled=rows.children.length>=MAX_CONDITIONS;};
    (rule.conditions?.length?rule.conditions:[undefined]).forEach(c=>addRow(c));
    const drop=fresh?null:h('button.btn.btn--ghost',{type:'button',async onclick(){
      if(!confirm(`Eliminare la coppa «${rule.name}»? Sparisce da tutti i viaggi.`))return;
      try{await send('DELETE',`/api/achievements/rules/${rule.id}`);ov.close();toast('Coppa eliminata');saved();}catch(e){fail(e.message);}}},icon('trash'),'Elimina');
    const box=h('form.cup-edit',{novalidate:true,async onsubmit(e){
      e.preventDefault();err.hidden=true;
      const body={name:name.value.trim(),tier,note:note.value.trim(),conditions:[...rows.children].map(r=>r.read())};
      const problem=checkRule(body,metrics);if(problem){fail(problem);return;}
      save.disabled=true;
      try{await send(fresh?'POST':'PATCH',fresh?'/api/achievements/rules':`/api/achievements/rules/${rule.id}`,body);ov.close();toast(fresh?'Coppa creata':'Coppa salvata');saved();}
      catch(x){fail(x.message);}finally{save.disabled=false;}
    }},h('h2',fresh?'Nuova coppa':'Modifica coppa'),
      W.pages.fld('Nome',name),W.pages.fld('Livello',tierSeg),
      h('div.fld',h('span.fld__l','Si vince quando un viaggio rispetta tutte queste condizioni'),rows,addBtn),
      W.pages.fld('Descrizione',note),
      B.note('Vale anche per i viaggi passati: appena salvata, la bacheca la conta su tutto lo storico. Un dato che manca (per esempio la temperatura) non soddisfa la condizione.'),
      err,h('div.row.wrap',drop,h('span.grow'),save));
    const ov=overlay(box,{sheet:ctx.mode==='mobile'});
  }
  function personalPane(ctx){
    const B=W.b,st={on:false};
    const add=h('button.btn.btn--sm',{type:'button',onclick(){open({});}},icon('plus'),'Nuova coppa');
    const list=B.card({title:'Le tue coppe',icon:'user',action:add},B.skeleton(120));
    const how=B.card({title:'Come funzionano',icon:'list'},B.text('Una coppa personale si vince con ogni viaggio che rispetta tutte le sue condizioni: per esempio «Distanza ≥ 20 km» e «Ora di partenza ≤ 8 h» per i viaggi lunghi del mattino.'),
      B.text('Le coppe valgono anche per i viaggi passati e compaiono nella bacheca, nel viaggio e nel messaggio Telegram di fine viaggio.'));
    const grid=W.grid.of('trophies-mine',ctx,[['mine','Le tue coppe','user','full',list],['how','Come funzionano','list',null,how]]);
    const reload=()=>store.loadTrophies();
    const metrics=()=>store.data.trophies?.metrics||[];
    function open(rule){
      if(!metrics().length){toast('Le grandezze non sono ancora arrivate: riprova tra un momento.',true);return;}
      editRule(ctx,rule,metrics(),reload);
    }
    async function toggle(rule,on){
      try{await send('PATCH',`/api/achievements/rules/${rule.id}`,{enabled:on});toast(on?'Coppa attiva':'Coppa sospesa');reload();}
      catch(e){toast(e.message,true);reload();}
    }
    function draw(){
      const d=store.data.trophies;
      if(!d){if(store.loaded.trophies)B.fill(list,B.empty('trophy','Coppe non disponibili: riprova più tardi.'));return;}
      const counts=new Map((d.items||[]).filter(i=>i.kind==='custom').map(i=>[i.rule_id,i.count]));
      const rules=d.rules||[];
      B.fill(list,rules.length?B.list(rules.map(r=>cupRow({tier:r.tier,won:r.enabled,title:r.name,
        sub:r.description,side:r.enabled?(counts.get(r.id)?`${counts.get(r.id)} ${counts.get(r.id)===1?'viaggio':'viaggi'}`:'nessun viaggio'):'sospesa',
        sideSub:B.acts(W.pages.sw(r.enabled,i=>toggle(r,i.checked),`Coppa «${r.name}» attiva`),h('button.btn.btn--ghost.btn--sm',{type:'button',onclick(){open(r);}},'Modifica'))}))):
        B.empty('trophy','Nessuna coppa personale. Creane una: per esempio i viaggi oltre 20 km prima delle 8.'));
      grid.relayout();
    }
    store.on(what=>{if(what==='trophies'&&st.on)draw();});
    return {el:grid.el,show(){st.on=true;grid.show();draw();if(!store.data.trophies)reload();},hide(){st.on=false;grid.hide();}};
  }

  function page(ctx){
    return W.pages.tabbed('view-trophies',[['bacheca','Bacheca','trophy',boardPane(ctx)],['personali','Personali','user',personalPane(ctx)]],'bacheca',{ctx,route:'traguardi'});
  }

  // ============================ Scheda «Coppe» del viaggio ===========================================================================
  function tripCard(ctx){
    const B=W.b,card=B.card({title:'Coppe',icon:'trophy'},B.skeleton(64));let trip=null;
    function draw(){
      if(trip==null)trip=ctx.tripId?.()??null;
      if(trip==null)return;
      const d=store.data.trophies;
      if(!d){B.fill(card,store.loaded.trophies?B.empty('trophy','Coppe non disponibili.'):B.skeleton(64));return;}
      const items=tripItems(d,trip);
      B.fill(card,items.length?B.list(items.map(i=>cupRow({tier:i.tier,title:i.name,sub:i.description,side:TIER_LABEL[i.tier]}))):
        B.empty('trophy','Nessuna coppa in questo viaggio.'),
        h('div.row',h('a.btn.btn--ghost.btn--sm',{href:ctx.href('traguardi')},icon('trophy'),'Tutte le coppe')));
    }
    store.on(what=>{if(what==='trophies')draw();});
    return {el:card,show:draw,setTrip(id){trip=id;draw();}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{trophies:{...model,page,tripCard,rowBadge,cup}});
})(globalThis);
