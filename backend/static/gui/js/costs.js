/* Pagina Costi (WI-135): rifornimenti rilevati dal livello del serbatoio, prezzo ufficiale alla pompa, costo reale dei viaggi (FIFO).
   Dati da /api/costs/*. La griglia è personalizzabile come nel resto del sito (layout salvato nel browser). */
(function(root){
  'use strict';
  const M=root.WaveCostsModel,$=id=>document.getElementById(id);
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined&&text!==null)n.textContent=text;if(cls)n.className=cls;return n;};
  const icon=(glyph,color)=>{const s=node('span',undefined,`stat-card__icon stat-card__icon--${color}`),i=node('i',undefined,`fa-solid ${glyph}`);i.setAttribute('aria-hidden','true');s.setAttribute('aria-hidden','true');s.append(i);return s;};
  const COLORS={blue:'#4272d7',green:'#11998e',orange:'#f97316',pink:'#ec4899'};
  const state={preset:'30d',group:'auto',data:null,seq:0,editing:null,device:new URLSearchParams(location.search).get('device'),openRefuel:Number(new URLSearchParams(location.search).get('refuel'))||null,charts:{},kpi:{}};
  // Il pet dell'assistente (pet.js) sa quale periodo e' mostrato: le domande senza periodo usano quello.
  if(root.WavePet)root.WavePet.setContext(()=>({period:{today:'oggi','7d':'ultimi_7_giorni','30d':'ultimi_30_giorni',month:'questo_mese',year:'quest_anno'}[state.preset]}));
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
  const day=ms=>new Date(ms).toLocaleDateString('it-IT',{day:'2-digit',month:'short',year:'numeric'});

  async function api(url,options){
    const response=await fetch(url,{cache:'no-store',...options});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(body.message||body.error||`Errore ${response.status}`);
    return body;
  }
  const withDevice=url=>state.device?`${url}${url.includes('?')?'&':'?'}device=${encodeURIComponent(state.device)}`:url;
  function message(text){const box=$('costs-message');box.hidden=!text;box.textContent=text||'';}

  // ---- card KPI ---------------------------------------------------------------------------------
  const KPIS=[['spent','Spesa rifornimenti','fa-euro-sign','c1'],['price','Prezzo medio','fa-tag','c2'],['trips','Costo dei viaggi','fa-car-side','c3'],
    ['per100','Costo ogni 100 km','fa-road','c4'],['litres','Litri riforniti','fa-gas-pump','c1'],['burned','Litri consumati','fa-droplet','c2'],
    ['last','Ultimo rifornimento','fa-clock','c3'],['source','Prezzi ufficiali','fa-database','c4']];
  function buildKpis(){
    for(const [key,label,glyph,color] of KPIS){
      const body=$(`costs-kpi-${key}`).querySelector('.trip-kpi__body'),head=node('div',undefined,'stat-card__head');
      head.append(node('p',label,'stat-card__label'),icon(glyph,color));
      const value=node('p',undefined,'stat-card__value'),note=node('span',undefined,'stat-card__delta-period'),delta=node('p',undefined,'stat-card__delta');
      delta.append(note);if(root.WaveLoading)root.WaveLoading.kpi(value,note);body.replaceChildren(head,value,delta);state.kpi[key]={value,note};
    }
  }
  const setKpi=(key,value,note)=>{state.kpi[key].value.textContent=value;state.kpi[key].note.textContent=note;};
  function renderKpis(d){
    const t=d.totals,prices=d.prices,priced=d.refuels.filter(r=>r.price_eur_l!=null).map(r=>r.price_eur_l);
    setKpi('spent',M.eur(t.refuel_cost),`${t.refuel_count} rifornimenti${d.refuels_without_price?` · ${d.refuels_without_price} senza prezzo`:''}`);
    setKpi('price',M.price(t.avg_price),priced.length?`da ${M.num(Math.min(...priced),3)} a ${M.num(Math.max(...priced),3)} €/L`:'Nessun prezzo nel periodo');
    setKpi('trips',M.eur(t.trip_cost),`${t.trips_priced} viaggi su ${t.trip_count} con prezzo${t.trips_incomplete?` · ${t.trips_incomplete} parziali`:''} · stima`);
    setKpi('per100',t.cost_per_100km==null?'—':`${M.num(t.cost_per_100km,2)} €`,t.cost_per_km==null?'Serve almeno un viaggio con prezzo':`${M.num(t.cost_per_km,3)} € al km · stima`);
    setKpi('litres',`${M.num(t.refuel_litres,1)} L`,`${t.refuel_count} rifornimenti`);
    setKpi('burned',`${M.num(t.trip_litres,1)} L`,`${M.num(t.trip_km,0)} km percorsi · modello non validato`);
    const last=d.refuels[d.refuels.length-1];
    setKpi('last',last?day(last.occurred_ms):'Nessuno',last?`${M.num(last.litres,1)} L${last.price_eur_l!=null?` a ${M.num(last.price_eur_l,3)} €/L`:''}`:'Nessun rifornimento nel periodo');
    const sourceNote=prices.last_error?`Ultimo errore: ${prices.last_error}`:prices.last_import_ms?`Aggiornati il ${day(prices.last_import_ms)} · ${prices.stations} impianti`:'Non ancora scaricati';
    setKpi('source',prices.last_import_ms?'MIMIT':'In attesa',sourceNote);
  }

  // ---- grafici ----------------------------------------------------------------------------------
  const baseOptions=()=>({responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}}});
  function draw(id,config,hasData){
    const canvas=$(id),panel=canvas.closest('section'),empty=panel.querySelector('.costs-empty');
    if(root.WaveLoading)root.WaveLoading.chartDone(canvas);
    empty.hidden=hasData;canvas.parentElement.hidden=!hasData;
    if(!root.Chart)return;
    if(!hasData){state.charts[id]?.destroy();delete state.charts[id];return;}
    const chart=state.charts[id];
    if(chart){chart.data=config.data;chart.options=config.options;chart.update();}else state.charts[id]=new root.Chart(canvas,config);
  }
  const moneyTick=v=>`${M.num(v,0)} €`;
  function renderCharts(d){
    const group=d.group,spend=M.spendChart(d.series,group),litres=M.litresChart(d.series,group);
    draw('costs-spend-canvas',{type:'bar',data:{labels:spend.labels,datasets:[
      {label:'Spesa rifornimenti',data:spend.refuels,backgroundColor:COLORS.blue},{label:'Costo viaggi (stima)',data:spend.trips,backgroundColor:COLORS.green}]},
      options:{...baseOptions(),scales:{y:{beginAtZero:true,ticks:{callback:moneyTick}}}}},d.series.length>0);
    const prices=M.priceSeries(d.refuels);
    draw('costs-price-canvas',{type:'line',data:{datasets:[{label:'€/L pagato',data:prices,parsing:false,borderColor:COLORS.orange,backgroundColor:COLORS.orange,pointRadius:5,tension:0}]},
      options:{...baseOptions(),parsing:false,scales:{x:{type:'linear',ticks:{callback:v=>day(v),maxTicksLimit:6}},y:{ticks:{callback:v=>`${M.num(v,2)} €`}}},
        plugins:{legend:{display:false},tooltip:{callbacks:{title:items=>day(items[0].raw.x),label:i=>`${M.num(i.raw.y,3)} €/L · ${M.num(i.raw.litres,1)} L`,afterLabel:i=>i.raw.station}}}}},prices.length>0);
    draw('costs-litres-canvas',{type:'bar',data:{labels:litres.labels,datasets:[
      {label:'Litri riforniti',data:litres.bought,backgroundColor:COLORS.blue},{label:'Litri consumati (stima)',data:litres.burned,backgroundColor:COLORS.pink}]},
      options:{...baseOptions(),scales:{y:{beginAtZero:true,ticks:{callback:v=>`${M.num(v,0)} L`}}}}},d.series.length>0);
    const trips=M.tripSeries(d.trips);
    draw('costs-trips-canvas',{type:'bar',data:{labels:trips.map(t=>day(t.x)),datasets:[{label:'Costo del viaggio',data:trips.map(t=>t.cost),
      backgroundColor:trips.map(t=>t.complete?COLORS.green:COLORS.orange)}]},options:{...baseOptions(),plugins:{legend:{display:false},tooltip:{callbacks:{
        title:items=>trips[items[0].dataIndex].title||`Viaggio ${trips[items[0].dataIndex].id}`,label:i=>`${M.eur(i.raw)}${trips[i.dataIndex].complete?'':' · parziale'}`,
        afterLabel:i=>{const t=trips[i.dataIndex];return t.trips.length===1?`${M.num(t.km,1)} km`:[`${M.num(t.km,1)} km in totale`,...t.trips.map(v=>`· ${v.title||`Viaggio ${v.id}`}: ${M.eur(v.cost)}`)];}}}},scales:{y:{beginAtZero:true,ticks:{callback:moneyTick}}}}},trips.length>0);
  }

  // ---- tabelle ----------------------------------------------------------------------------------
  const cell=(content,cls)=>{const td=node('td',typeof content==='string'?content:undefined,cls);if(typeof content!=='string')td.append(...[].concat(content));return td;};
  const badge=(text,cls)=>node('span',text,`m-badge tag ${cls}`);
  function stationCell(r){
    const name=[r.brand,r.station_name].filter(Boolean).join(' · ')||(r.latitude==null?'Posizione non rilevata':'Nessun distributore vicino');
    const box=node('div',undefined,'costs-station'),title=node('strong',name);
    if(r.address)title.title=r.address;
    box.append(title);
    const small=[];if(r.distance_m!=null)small.push(`a ${r.distance_m} m dal GPS`);if(r.confidence==='low')small.push('posizione incerta');
    if(small.length)box.append(node('small',small.join(' · '),'subtle'));
    return box;
  }
  function renderRefuels(d){
    const body=$('costs-refuels-body'),rows=[...d.refuels].reverse();
    $('costs-refuels-table').hidden=rows.length===0;$('costs-refuels-empty').hidden=rows.length>0;
    $('costs-refuels-note').textContent=`${rows.length} nel periodo · prezzo self ${d.settings.fuel} · soglia ${M.num(d.settings.threshold_l,1)} L`;
    body.replaceChildren(...rows.map(r=>{
      const tr=node('tr'),actions=node('div',undefined,'costs-actions');
      const edit=node('button','Modifica','btn btn-sm btn-outline-secondary');edit.type='button';edit.addEventListener('click',()=>openEdit(r));
      const drop=node('button','Scarta','btn btn-sm btn-outline-secondary');drop.type='button';drop.addEventListener('click',()=>dismiss(r));
      actions.append(edit);
      if(r.status==='auto'){const ok=node('button','Conferma','btn btn-sm btn-primary');ok.type='button';ok.addEventListener('click',()=>patch(r.id,{status:'confirmed'}));actions.append(ok);}
      actions.append(drop);
      const level=r.level_before_l==null?'—':`${M.num(r.level_before_l,1)} → ${M.num(r.level_after_l,1)} L`;
      const priceBox=node('div',undefined,'costs-price');priceBox.append(node('span',M.price(r.price_eur_l)),node('small',M.sourceLabel(r),'subtle'));
      tr.append(cell(when(r.occurred_ms)),cell(stationCell(r)),cell(M.num(r.litres,1),'num'),cell(priceBox,'num'),cell(M.eur(r.cost),'num'),cell(level),
        cell(badge(r.status==='confirmed'?'Confermato':r.origin==='manual'?'Manuale':'Rilevato',r.status==='confirmed'?'status--approved':'status--process')),cell(actions));
      return tr;
    }));
  }
  function renderTrips(d){
    const rows=d.trips;$('costs-trips-table').hidden=rows.length===0;$('costs-trips-empty').hidden=rows.length>0;
    $('costs-trips-note').textContent=`${rows.length} viaggi · litri stimati dal modello carburante × prezzo dei lotti nel serbatoio (il più vecchio per primo)`;
    $('costs-trips-body').replaceChildren(...rows.map(t=>{
      const tr=node('tr'),link=node('a',t.title||`Viaggio ${t.trip_id}`);link.href=`/trip?${new URLSearchParams({device:d.device_id,trip:t.trip_id})}`;
      const box=node('div',undefined,'costs-station');box.append(link,node('small',when(t.start_ms),'subtle'));
      const per100=t.cost!=null&&t.distance_km?M.num(t.cost/t.distance_km*100,2):'—';
      const note=cell(M.tripCostNote(t),t.cost==null||!t.complete?'subtle':'');
      tr.append(cell(box),cell(M.num(t.distance_km,1),'num'),cell(t.litres==null?'—':M.num(t.litres,2),'num'),cell(t.cost==null?'—':M.eur(t.cost)+(t.complete?'':' *'),'num'),cell(per100,'num'),note);
      return tr;
    }));
  }

  // Sezione separata dal carburante: interventi, bollo, assicurazione e fatture del periodo (WI-137).
  function renderMaintenance(d){
    const m=d.maintenance,rows=m?m.entries:[];
    $('costs-maint-table').hidden=rows.length===0;$('costs-maint-empty').hidden=rows.length>0;
    $('costs-maint-total').textContent=m&&m.count?`Totale nel periodo: ${M.eur(m.total)} su ${m.count} ${m.count===1?'voce':'voci'}${m.without_cost?` · ${m.without_cost} senza costo`:''}${m.by_item.length>1?` · più alta: ${m.by_item[0].title} (${M.eur(m.by_item[0].cost)})`:''}`:'';
    $('costs-maint-note').textContent='Non è mescolata al carburante: i totali sopra restano quelli dei rifornimenti e dei viaggi.';
    $('costs-maint-body').replaceChildren(...rows.map(e=>{
      const tr=node('tr'),files=node('td',undefined,'maint-files');
      for(const a of e.attachments){const link=node('a',a.filename,'maint-file');link.href=`/api/maintenance/attachments/${a.id}`;link.target='_blank';link.rel='noopener';files.append(link);}
      tr.append(cell(day(e.occurred_ms)),cell(e.title),cell(e.km==null?'—':M.num(Math.round(e.km),0),'num'),cell(M.eur(e.cost),'num'),files);
      return tr;
    }));
  }

  // ---- modifica / aggiunta ---------------------------------------------------------------------
  const localInput=ms=>{const d=new Date(ms-new Date(ms).getTimezoneOffset()*60000);return d.toISOString().slice(0,16);};
  function openEdit(refuel){
    state.editing=refuel||null;const form=$('costs-edit');form.hidden=false;
    $('costs-edit-title').textContent=refuel?`Rifornimento del ${when(refuel.occurred_ms)}`:'Nuovo rifornimento';
    $('costs-edit-when-row').hidden=!!refuel;$('costs-edit-when').value=localInput(Date.now());$('costs-edit-when').required=!refuel;
    $('costs-edit-litres').value=refuel?refuel.litres:'';$('costs-edit-price').value=refuel&&refuel.price_eur_l!=null?refuel.price_eur_l:'';
    $('costs-edit-station').value=refuel?[refuel.brand,refuel.station_name].filter(Boolean).join(' · '):'';
    $('costs-edit-nearby').hidden=!refuel||refuel.latitude==null;$('costs-edit-stations').hidden=true;$('costs-edit-error').hidden=true;
    $('costs-edit-litres').focus();
  }
  const closeEdit=()=>{state.editing=null;$('costs-edit').hidden=true;};
  async function nearby(){
    const r=state.editing;if(!r)return;const box=$('costs-edit-stations');
    try{
      const data=await api(`/api/costs/stations?lat=${r.latitude}&lon=${r.longitude}&at=${r.occurred_ms}&radius=300`);
      box.hidden=false;
      if(!data.items.length){box.replaceChildren(node('p','Nessun distributore con prezzo self entro 300 m.','subtle'));return;}
      box.replaceChildren(node('p','Scegli il distributore giusto: il prezzo è quello che aveva in quel momento.','subtle'),...data.items.map(s=>{
        const b=node('button',undefined,'tile-chip');b.type='button';
        b.append(node('span',`${[s.brand,s.name].filter(Boolean).join(' · ')} · ${s.distance_m} m · ${M.num(s.price_eur_l,3)} €/L`));
        b.addEventListener('click',async()=>{try{await api(`/api/costs/refuels/${r.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({station_id:s.station_id})});closeEdit();await load();}
          catch(e){showEditError(e.message);}});
        return b;}));
    }catch(e){showEditError(e.message);}
  }
  function showEditError(text){const p=$('costs-edit-error');p.hidden=false;p.textContent=text;}
  async function patch(id,data){
    try{await api(`/api/costs/refuels/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});await load();}
    catch(e){message(`Impossibile aggiornare il rifornimento: ${e.message}`);}
  }
  const dismiss=r=>{if(confirm(`Scartare il rifornimento del ${when(r.occurred_ms)}? Non verrà più contato nei costi.`))patch(r.id,{status:'dismissed'});};
  async function save(event){
    event.preventDefault();$('costs-edit-error').hidden=true;
    const litres=parseFloat($('costs-edit-litres').value),priceText=$('costs-edit-price').value,station=$('costs-edit-station').value.trim();
    const data={litres};if(priceText!=='')data.price_eur_l=parseFloat(priceText);
    try{
      if(state.editing){
        const r=state.editing,current=[r.brand,r.station_name].filter(Boolean).join(' · ');
        if(station!==current)data.station_name=station;
        await api(`/api/costs/refuels/${r.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      }else{
        data.occurred_ms=new Date($('costs-edit-when').value).getTime();if(station)data.station_name=station;
        if(!Number.isFinite(data.occurred_ms))throw Error('Indica data e ora');
        await api(withDevice('/api/costs/refuels'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      }
      closeEdit();await load();
    }catch(e){showEditError(e.message);}
  }

  // ---- periodo ---------------------------------------------------------------------------------
  function buildFilters(){
    const box=$('costs-presets');
    for(const p of M.PRESETS){
      const b=node('button',p.label,'btn btn-sm btn-outline-secondary');b.type='button';b.dataset.preset=p.id;b.setAttribute('aria-pressed',String(p.id===state.preset));
      b.addEventListener('click',()=>{state.preset=p.id;syncFilters();if(p.id!=='custom')load();else $('costs-from').focus();});box.append(b);
    }
    $('costs-group').append(...M.GROUPS.map(g=>new Option(g.label,g.id)));
    $('costs-group').addEventListener('change',()=>{state.group=$('costs-group').value;load();});
    const today=M.dayText(new Date());$('costs-from').value=M.dayText(new Date(Date.now()-29*86400000));$('costs-to').value=today;
    $('costs-custom').addEventListener('submit',e=>{e.preventDefault();load();});
    $('costs-refresh').addEventListener('click',()=>load());
  }
  function syncFilters(){
    for(const b of $('costs-presets').children)b.setAttribute('aria-pressed',String(b.dataset.preset===state.preset));
    $('costs-custom').hidden=state.preset!=='custom';
  }

  // ---- previsione del mese (sempre il mese in corso, indipendente dal periodo) ---------------------------
  function renderForecast(f){
    const v=M.forecastView(f);
    $('costs-forecast-name').textContent=v.title;$('costs-forecast-value').textContent=v.headline;$('costs-forecast-range').textContent=v.range;
    $('costs-forecast-note').textContent=v.note;
    $('costs-forecast-kpis').replaceChildren(...v.kpis.flatMap(k=>{const box=node('div',undefined,'costs-forecast__kpi');box.append(node('dt',k.label),node('dd',k.value),node('small',k.note,'subtle'));return [box];}));
    const c=v.chart;
    draw('costs-forecast-canvas',{type:'line',data:{labels:c?c.labels:[],datasets:[
      {label:'Speso finora',data:c?c.actual:[],borderColor:COLORS.green,backgroundColor:COLORS.green,pointRadius:0,tension:.2,spanGaps:false},
      {label:'Previsto',data:c?c.projected:[],borderColor:COLORS.orange,backgroundColor:COLORS.orange,borderDash:[6,5],pointRadius:0,tension:.2,spanGaps:false}]},
      options:{...baseOptions(),interaction:{mode:'index',intersect:false},scales:{x:{title:{display:true,text:'Giorno del mese'}},y:{beginAtZero:true,ticks:{callback:moneyTick}}},
        plugins:{legend:{position:'bottom'},tooltip:{callbacks:{label:i=>i.raw==null?null:`${i.dataset.label}: ${M.eur(i.raw)}`}}}}},!!(c&&c.actual.some(x=>x!=null)));
  }
  async function loadForecast(){
    try{renderForecast(await api(withDevice('/api/costs/forecast')));}
    catch(e){$('costs-forecast-note').textContent=`Previsione non disponibile: ${e.message}`;}
  }

  async function load(){
    const seq=++state.seq;
    let span;
    try{span=M.range(state.preset,Date.now(),{from:$('costs-from').value,to:$('costs-to').value});}
    catch(e){message(e.message);return;}
    const group=M.groupFor(span.from,span.to,state.group);
    try{
      const data=await api(withDevice(`/api/costs/summary?from=${span.from}&to=${span.to}&group=${group}`));
      if(seq!==state.seq)return;
      state.data=data;message(data.digests_missing?`Sto ancora elaborando ${data.digests_missing} viaggi: i costi si completeranno a breve.`:'');
      $('costs-range-note').textContent=`${day(span.from)} – ${day(span.to)} · raggruppati per ${M.GROUPS.find(g=>g.id===group).label.toLowerCase()}`;
      renderKpis(data);renderCharts(data);renderRefuels(data);renderTrips(data);renderMaintenance(data);
      const wanted=state.openRefuel;
      if(wanted){state.openRefuel=null;const r=data.refuels.find(x=>x.id===wanted);if(r){openEdit(r);$('costs-edit').scrollIntoView({block:'center'});}}
      if(data.digests_missing)setTimeout(()=>{if(seq===state.seq)load();},5000);
    }catch(e){if(seq===state.seq)message(`Impossibile leggere i costi: ${e.message}`);}
  }

  // ---- griglia personalizzabile --------------------------------------------------------------------
  const LAYOUT=[
    {id:'filters',el:'costs-filters',label:'Periodo',glyph:'fa-calendar-days',group:'Filtri',x:0,y:0,w:12,h:4,minW:3,minH:2},
    {id:'forecast',el:'costs-forecast',label:'Previsione del mese',glyph:'fa-wand-magic-sparkles',group:'Grafici',x:0,y:4,w:12,h:10,minW:4,minH:7},
    {id:'kpi-spent',el:'costs-kpi-spent',label:'Spesa rifornimenti',glyph:'fa-euro-sign',group:'Riepilogo',x:0,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-price',el:'costs-kpi-price',label:'Prezzo medio',glyph:'fa-tag',group:'Riepilogo',x:3,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-trips',el:'costs-kpi-trips',label:'Costo dei viaggi',glyph:'fa-car-side',group:'Riepilogo',x:6,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-per100',el:'costs-kpi-per100',label:'Costo ogni 100 km',glyph:'fa-road',group:'Riepilogo',x:9,y:14,w:3,h:2,minW:2,minH:2},
    {id:'kpi-litres',el:'costs-kpi-litres',label:'Litri riforniti',glyph:'fa-gas-pump',group:'Riepilogo',x:0,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-burned',el:'costs-kpi-burned',label:'Litri consumati',glyph:'fa-droplet',group:'Riepilogo',x:3,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-last',el:'costs-kpi-last',label:'Ultimo rifornimento',glyph:'fa-clock',group:'Riepilogo',x:6,y:16,w:3,h:2,minW:2,minH:2},
    {id:'kpi-source',el:'costs-kpi-source',label:'Prezzi ufficiali',glyph:'fa-database',group:'Riepilogo',x:9,y:16,w:3,h:2,minW:2,minH:2},
    {id:'chart-spend',el:'costs-chart-spend',label:'Spesa nel tempo',glyph:'fa-chart-column',group:'Grafici',x:0,y:18,w:6,h:8,minW:3,minH:5},
    {id:'chart-price',el:'costs-chart-price',label:'Prezzo al litro',glyph:'fa-chart-line',group:'Grafici',x:6,y:18,w:6,h:8,minW:3,minH:5},
    {id:'chart-litres',el:'costs-chart-litres',label:'Litri riforniti e consumati',glyph:'fa-droplet',group:'Grafici',x:0,y:26,w:6,h:8,minW:3,minH:5},
    {id:'chart-trips',el:'costs-chart-trips',label:'Costo dei singoli viaggi',glyph:'fa-route',group:'Grafici',x:6,y:26,w:6,h:8,minW:3,minH:5},
    {id:'refuels',el:'costs-refuels',label:'Rifornimenti',glyph:'fa-gas-pump',group:'Elenchi',x:0,y:34,w:12,h:7,minW:4,minH:4},
    {id:'trips',el:'costs-trips',label:'Costo dei viaggi',glyph:'fa-car-side',group:'Elenchi',x:0,y:41,w:12,h:10,minW:4,minH:4},
    {id:'maintenance',el:'costs-maint',label:'Manutenzione e spese fisse',glyph:'fa-wrench',group:'Elenchi',x:0,y:51,w:12,h:9,minW:4,minH:4}];

  buildKpis();buildFilters();syncFilters();
  $('costs-add').addEventListener('click',()=>openEdit(null));
  $('costs-edit').addEventListener('submit',save);$('costs-edit-cancel').addEventListener('click',closeEdit);$('costs-edit-nearby').addEventListener('click',nearby);
  if(root.WaveLayoutGrid)new root.WaveLayoutGrid.LayoutGrid({key:'costs',container:$('costs-layout'),catalog:LAYOUT,barHost:$('costs-page-bar')});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  setInterval(()=>{if(!document.hidden&&$('costs-edit').hidden)load();},60000);
  load();loadForecast();
  setInterval(()=>{if(!document.hidden)loadForecast();},300000);
})(globalThis);
