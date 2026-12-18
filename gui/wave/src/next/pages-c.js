/* WAVE Next — completamenti di Costi e Viaggio: rifornimenti a mano e modifica, impostazioni e prezzi, manovre/coaching/costo di un viaggio, preferiti. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,toast,get,send,settle,overlay}=W,m=W.m,C=root.WaveCostsModel,{pill,head,empty,fld,sw,guard}=W.pages;
  const wide=ctx=>ctx.mode==='desktop';
  const dayInput=ms=>{const d=new Date(ms),p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;};

  // ---- rifornimento: nuovo o modifica ---------------------------------------------------------------------------------------
  function refuelForm(ctx,refuel,done){
    const date=h('input.field',{type:'date',value:dayInput(refuel?.occurred_ms||Date.now()),max:dayInput(Date.now()),disabled:!!refuel}),lit=h('input.field',{type:'text',inputmode:'decimal',value:refuel?String(refuel.litres).replace('.',','):'',placeholder:'litri'}),
      price=h('input.field',{type:'text',inputmode:'decimal',value:refuel?.price_eur_l!=null?String(refuel.price_eur_l).replace('.',','):'',placeholder:'€/L (facoltativo)'}),
      st=h('input.field',{type:'text',value:refuel?.station_name||'',placeholder:'Distributore (facoltativo)',maxlength:80}),note=h('input.field',{type:'text',value:refuel?.note||'',placeholder:'Note (facoltative)',maxlength:200}),err=h('p.form-error',{hidden:true});
    const num=t=>{t=String(t).trim().replace(',','.');return t===''?null:Number(t);};
    const ov=overlay(h('form.form',{async onsubmit(e){e.preventDefault();err.hidden=true;
      try{const l=num(lit.value),p=num(price.value);if(!(l>0))throw Error('Scrivi i litri');if(p!=null&&!(p>0))throw Error('Il prezzo non è valido');
        if(refuel)await send('PATCH',`/api/costs/refuels/${refuel.id}`,{litres:l,price_eur_l:p,station_name:st.value.trim()||null,note:note.value.trim()||null});
        else await send('POST',store.withDevice('/api/costs/refuels'),{occurred_ms:new Date(`${date.value}T12:00:00`).getTime(),litres:l,price_eur_l:p,station_name:st.value.trim()||undefined,note:note.value.trim()||undefined});
        ov.close();toast(refuel?'Rifornimento aggiornato':'Rifornimento aggiunto');await store.load();if(done)done();}catch(x){err.textContent=x.message;err.hidden=false;}}},
      h('h2',refuel?'Modifica rifornimento':'Aggiungi un rifornimento'),h('div.fgrid',fld('Data',date),fld('Litri',lit),fld('Prezzo €/L',price),fld('Distributore',st)),fld('Note',note),
      refuel?h('p.muted.small','Una modifica blocca il prezzo automatico di questo rifornimento.'):null,err,
      h('div.row',h('button.btn.btn--ghost.grow',{type:'button',onclick:()=>ov.close()},'Annulla'),h('button.btn.grow',{type:'submit'},'Salva'))),{sheet:!wide(ctx)});
  }

  // ---- impostazioni dei rifornimenti e prezzi --------------------------------------------------------------------------------
  function costSettings(ctx){
    // due schede: le impostazioni del rilevamento (modulo) e i prezzi MIMIT (coppie, con «Aggiorna» nell'intestazione)
    const B=W.b,box=h('div'),card=B.card({title:'Rifornimenti',icon:'fuel'},box);let defaults=null,poll=0;
    const refresh=h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>guard(()=>send('POST','/api/costs/prices/refresh',{}),()=>{toast('Scaricamento dei prezzi avviato');setTimeout(load,1500);})},icon('refresh'),'Aggiorna'),
      prices=B.card({title:'Prezzi dei carburanti (MIMIT)',icon:'fuel',action:refresh},B.skeleton(80));
    const when=ms=>ms?new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
    function draw(data){
      defaults=data.defaults;const r=data.ranges,s=data.settings,p=data.prices;
      const auto=sw(s.auto_detect,()=>{},'Rileva i rifornimenti in automatico'),th=h('input.field',{type:'number',min:r.threshold_l[0],max:r.threshold_l[1],step:'0.5',value:s.threshold_l}),settle_=h('input.field',{type:'number',min:r.settle_ms[0],max:r.settle_ms[1],value:s.settle_ms}),
        rad=h('input.field',{type:'number',min:r.radius_m[0],max:r.radius_m[1],value:s.radius_m}),fuel=h('select.field',Object.entries(data.fuels).map(([id,l])=>h('option',{value:id},l))),self=h('select.field',h('option',{value:'self'},'Self service'),h('option',{value:'served'},'Servito')),err=h('p.form-error',{hidden:true});
      fuel.value=s.fuel;self.value=s.self_service?'self':'served';
      const fill=d=>{auto.checked=d.auto_detect;th.value=d.threshold_l;settle_.value=d.settle_ms;rad.value=d.radius_m;fuel.value=d.fuel;self.value=d.self_service?'self':'served';};
      box.replaceChildren(h('form.form',{async onsubmit(e){e.preventDefault();err.hidden=true;
        try{draw(await send('POST','/api/costs/settings',{auto_detect:auto.checked,threshold_l:Number(th.value),settle_ms:Number(settle_.value),radius_m:Number(rad.value),fuel:fuel.value,self_service:self.value==='self'}));toast('Impostazioni salvate: valgono dai prossimi rifornimenti');}
        catch(x){err.textContent=x.message;err.hidden=false;}}},
        h('label.row',auto,'Rileva i rifornimenti in automatico'),h('div.fgrid',fld('Soglia di rifornimento (litri)',th,`Da ${r.threshold_l[0]} a ${r.threshold_l[1]} L: sotto i 2 L si rischiano falsi rifornimenti.`),fld('Attesa dopo la riaccensione (ms)',settle_),fld('Distanza massima dal distributore (m)',rad),fld('Carburante',fuel),fld('Modalità di servizio',self)),err,
        h('div.row.wrap',h('button.btn.btn--ghost',{type:'button',onclick:()=>{if(defaults){fill(defaults);toast('Valori predefiniti caricati: premi Salva');}}},'Valori predefiniti'),h('button.btn',{type:'submit'},'Salva'))));
      refresh.disabled=!!p.importing;
      B.fill(prices,B.kv([['Impianti conosciuti',String(p.stations),null],['Prezzi salvati',String(p.prices),null],['Ultimo scaricamento',when(p.last_import_ms),null],
        ['Stato',p.importing?'Scaricamento in corso…':p.last_error?`Ultimo errore: ${p.last_error}`:'Aggiornato',p.last_error&&!p.importing?'bad':p.importing?null:'ok']]));
      if(p.importing&&!poll)poll=setTimeout(()=>{poll=0;load();},3000);
    }
    async function load(){const r=await settle(get('/api/costs/settings'));if(r.ok)draw(r.value);else{box.replaceChildren(empty('fuel',`Rifornimenti non disponibili: ${r.error.message}`));B.fill(prices,B.empty('fuel','Prezzi non disponibili.'));}}
    return {el:card,prices,load};
  }

  // ---- un viaggio: manovre, coaching, costo ----------------------------------------------------------------------------------
  function tripExtras(ctx){
    // Le tre schede sono sempre visibili: se non c'è nulla da mostrare dicono perché. Blocchi standard (blocks.js).
    const B=W.b,man=B.card({title:'Manovre',icon:'gforce'}),coach=B.card({title:'Coaching',icon:'smile'}),cost=B.card({title:'Costo del viaggio',icon:'euro'}),el=h('div.cols',man,coach,cost);
    const loading=card=>B.fill(card,B.skeleton(64));
    const note=(card,ic,text)=>B.fill(card,B.empty(ic,text));
    note(man,'pulse','Scegli un viaggio.');note(coach,'smile','Scegli un viaggio.');note(cost,'euro','Scegli un viaggio.');
    let token=0;
    async function show(id){
      const my=++token;if(!store.device||id==null)return;
      loading(man);loading(coach);loading(cost);
      const d=encodeURIComponent(store.device);
      const [mn,co,ct]=await Promise.all([settle(get(`/driving/devices/${d}/trips/${id}/maneuvers?limit=200`)),settle(get(`/api/insights/devices/${d}/trips/${id}/coaching`)),settle(get(`/api/costs/devices/${d}/trips/${id}`))]);
      if(my!==token)return;
      if(mn.ok){
        const items=mn.value.items||[],pick=it=>W.pages.maneuverPick(ctx,it,it.timeline?.start_ms!=null?{watch:()=>ctx.go(`trips/${id}/replay/${Math.floor(Math.max(0,Number(it.timeline.start_ms)-3000)/1000)}`)}:{});
        B.fill(man,B.note(m.manSummary(mn.value.summary)),items.length?B.list(items.slice(0,12).map(it=>W.pages.maneuverRow(ctx,it,pick))):B.empty('pulse','Nessuna manovra in questo viaggio.'),
          items.length>12?B.foot(`Le prime 12 di ${items.length}: le altre sono in Guida → Manovre.`):null);
      }else note(man,'pulse',`Manovre non disponibili: ${mn.error.message}`);
      const c=co.ok?co.value.coaching:null;
      if(!c)note(coach,'smile',co.ok?'Il coaching non è disponibile per questo viaggio.':`Coaching non disponibile: ${co.error.message}`);
      else if(c.status==='too_short')note(coach,'smile','Il viaggio è troppo breve per un confronto con il tuo solito.');
      else if(c.status==='few_trips')note(coach,'smile',`Servono più viaggi per conoscere il tuo solito (${c.baseline_trips||0} finora).`);
      else{
        B.fill(coach,B.list((c.focus||[]).map(f=>B.row({title:f.label,sub:`${fmt.num(f.value,1)} ${f.unit} · tuo solito ${fmt.num(f.usual,1)} (${f.percent>0?'+':''}${Math.round(f.percent)} %)`,
            side:pill(f.trend||'—',f.trend==='in miglioramento'?'ok':f.trend==='in peggioramento'?'bad':null)}))),
          c.goal?B.foot(h('strong','Obiettivo: '),c.goal.text):null,(c.strengths||[]).length?B.foot(`Punti di forza: ${c.strengths.map(s=>s.label).join(', ')}`):null);
      }
      const t=ct.ok?ct.value:null;
      if(!t)note(cost,'euro',`Costo non disponibile: ${ct.error.message}`);
      else{
        const lots=C.lotsText(t.lots);
        B.fill(cost,B.value(t.cost==null?'Non disponibile':fmt.eur(t.cost)),B.foot(t.cost==null?C.reasonText(t.reason):`${t.complete?'':'Parziale · '}${lots||''}${lots?' · ':''}stima`));
      }
    }
    return {el,man,coach,cost,show};
  }

  // ---- il «pet»: l'assistente a portata di mano su ogni pagina (pulsante tondo + pannello di chat con il contesto della pagina) ------------------------------
  function pet(ctx,pageOf){
    const chat=W.views.assistant(ctx,{page:pageOf});
    const panel=h('section.pet-panel',{hidden:true,role:'dialog','aria-label':"Chiedi all'assistente"},
      h('div.pet-panel__head',h('span.pet__face.pet__face--sm',icon('spark')),h('div.grow',h('strong',"Chiedi all'assistente"),h('p.muted.small','Risponde con i tuoi dati')),h('button.icon-btn',{type:'button','aria-label':'Chiudi',onclick:()=>toggle(false)},icon('x'))),chat.el);
    const fab=h('button.pet',{type:'button','aria-label':"Chiedi all'assistente",'aria-expanded':'false',onclick:()=>toggle()},h('span.pet__ring'),h('span.pet__face',icon('spark')));
    function toggle(open){
      open=open===undefined?panel.hidden:open;panel.hidden=!open;fab.setAttribute('aria-expanded',String(open));fab.classList.toggle('is-open',open);
      if(open){chat.show();setTimeout(()=>{if(wide(ctx))panel.querySelector('input')?.focus();},60);}
    }
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden)toggle(false);});
    return {fab,panel,toggle,chat};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{pages:Object.assign(W.pages,{refuelForm,costSettings,tripExtras,pet})});
})(globalThis);
