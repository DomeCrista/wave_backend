/* WAVE Next — pressione gomme indiretta, sperimentale (WI-166, GUI-090, ADR-0152).
   `WaveNext.tyres.card(ctx)`: scheda «Gomme» in Spese → Manutenzione (auto vista dall'alto, deviazione di ogni ruota dalla taratura,
   affidabilità, pulsante «Ho controllato le gomme»). `WaveNext.tyres.tripCard(ctx)`: i rapporti fra le ruote di un viaggio.
   Dati: GET /api/maintenance/tyres, POST /api/maintenance/tyres/calibrate, `overview.signals.tyres`. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,get,send,toast}=W,B=W.b;
  const NS='http://www.w3.org/2000/svg';
  const svg=(tag,attrs={},...kids)=>{const e=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);e.append(...kids);return e;};
  const ppt=v=>v==null?'—':`${v>0?'+':v<0?'−':''}${fmt.num(Math.abs(v),1)} ‰`;
  const POS={FL:[0,0],FR:[1,0],RL:[0,1],RR:[1,1]};
  const NAME={FL:'Anteriore sinistra',FR:'Anteriore destra',RL:'Posteriore sinistra',RR:'Posteriore destra'};
  const STATE={not_calibrated:['Da tarare',null],calibrating:['Taratura in corso',null],waiting:['Taratura fatta',null],ok:['Nella norma','ok'],check:['Da verificare','warn']};
  const tag=()=>h('span.pill.tyre-exp','Sperimentale');

  /** Auto dall'alto: carrozzeria, quattro ruote colorate per stato e la deviazione accanto a ciascuna. */
  function schema(s){
    const by=Object.fromEntries((s.wheels||[]).map(w=>[w.position,w])),lim=s.thresholds?.wheel_ppt??1.5;
    const tone=p=>{const w=by[p];if(!w)return 'none';if(s.flagged_wheel===p)return 'bad';return w.deviation_ppt>=lim?'warn':'ok';};
    const car=svg('svg',{viewBox:'0 0 120 200',class:'tyre-car','aria-hidden':'true'},
      svg('rect',{x:24,y:14,width:72,height:172,rx:26,class:'tyre-car__body'}),
      svg('path',{d:'M34 66 Q60 54 86 66 L82 84 Q60 78 38 84 Z',class:'tyre-car__glass'}),
      svg('path',{d:'M38 150 Q60 156 82 150 L84 164 Q60 170 36 164 Z',class:'tyre-car__glass'}),
      ...Object.entries(POS).map(([p,[x,y]])=>svg('rect',{x:x?92:12,y:y?128:36,width:16,height:36,rx:5,class:`tyre-car__wheel is-${tone(p)}`})));
    const label=p=>{const w=by[p];return h(`div.tyre-tag.tyre-tag--${p.toLowerCase()}`,{dataset:{tone:tone(p)}},h('strong',w?ppt(w.deviation_ppt):'—'),h('span',NAME[p]));};
    const all=Object.keys(POS).map(p=>by[p]?`${NAME[p]} ${ppt(by[p].deviation_ppt)}`:NAME[p]).join(', ');
    return h('div.tyre-schema',{role:'img','aria-label':`Auto vista dall'alto: ${all}`},h('span.tyre-front',icon('up'),'Davanti'),label('FL'),label('FR'),car,label('RL'),label('RR'));
  }

  function summary(s){
    const c=s.calibration,t=s.thresholds||{};
    if(s.state==='not_calibrated')return B.text('Gonfia le gomme alla pressione giusta, poi premi «Ho controllato le gomme»: dai viaggi successivi il sito impara come girano le ruote quando la pressione è corretta.');
    if(s.state==='calibrating')return [B.text(`Sto imparando la normalità: ${fmt.num(c.base_km,0)} km puliti su ${fmt.num(t.base_km,0)} (rettilineo, velocità costante, niente freno).`),
      B.meter(Math.round(c.base_km/t.base_km*100))];
    if(s.state==='waiting')return B.text(`Taratura completa. Serve un viaggio con almeno ${fmt.num(t.min_trip_km,0)} km puliti per il primo confronto.`);
    if(s.state==='check')return B.text(`${NAME[s.flagged_wheel]}: gira più veloce delle altre in ${s.flagged_trips||t.consecutive_trips} viaggi di fila. Forse è un po' sgonfia: controlla la pressione al prossimo distributore.`);
    return B.text(`Nessuna ruota oltre la soglia di ${fmt.num(t.wheel_ppt,1)} ‰ negli ultimi viaggi.`);
  }

  function card(ctx){
    const btn=h('button.btn.btn--soft.btn--sm',{type:'button',onclick:calibrate},icon('check'),'Ho controllato le gomme');
    const el=B.card({title:'Gomme',icon:'tpms',cls:'.tyre-card',action:btn},B.skeleton(160));
    let s=null,busy=false;
    async function calibrate(){
      if(busy)return;
      if(!confirm('Le quattro gomme sono alla pressione giusta? Da ora il sito impara la normalità dai prossimi viaggi (circa 50 km puliti).'))return;
      busy=true;btn.disabled=true;
      try{s=await send('POST',store.withDevice('/api/maintenance/tyres/calibrate'),{});draw();toast('Taratura delle gomme avviata');}
      catch(e){toast(`Taratura non salvata: ${e.message}`,true);}
      finally{busy=false;btn.disabled=false;}
    }
    function draw(){
      if(!s)return;
      const c=s.calibration,r=s.recent,w=(s.wheels||[])[0],st=STATE[s.state]||[s.state,null];
      B.fill(el,h('div.row.tyre-head',h(`span.pill${st[1]?`.pill--${st[1]}`:''}`,st[0]),tag()),
        schema(s),summary(s),
        B.kv([w?['Affidabilità',`${w.reliability} (± ${fmt.num(w.uncertainty_ppt,1)} ‰, ${fmt.num(r.clean_km,0)} km puliti)`,null]:null,
          c?['Ultima taratura',`${fmt.short(c.created_at_ms)}${c.odometer_km!=null?`, a ${fmt.num(c.odometer_km,0)} km`:''}`,null]:null,
          s.pending_trips?['Viaggi da analizzare',String(s.pending_trips),null]:null]),
        B.foot('Stima indiretta dagli impulsi delle ruote, non ancora validata sull’auto. + vuol dire che la ruota gira più veloce, cioè ha un raggio più piccolo. Non vede quattro gomme sgonfie insieme.'));
    }
    async function load(){
      try{s=await get(store.withDevice('/api/maintenance/tyres'));draw();}
      catch(e){B.fill(el,B.empty('wifioff',`Gomme non disponibili: ${e.message}`));}
    }
    return {el,show:load,update(what){if(what==='summary'||what==='maint')load();}};
  }

  function tripCard(ctx){
    const el=B.card({title:'Gomme',icon:'tpms',action:tag()});let token=0;
    async function load(){
      const tid=ctx.tripId?.();if(tid==null||!store.device){B.fill(el,B.empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await W.cards.tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,B.empty('wifioff',`Gomme non disponibili: ${err||'nessuna risposta'}`));return;}
      const t=o.signals?.tyres;
      if(!t||t.status==='error'){B.fill(el,B.empty('gauge','Gli impulsi delle ruote non sono arrivati in questo viaggio.'));return;}
      if(t.status!=='measured'){B.fill(el,B.empty('route',`Troppo pochi tratti puliti per confrontare le ruote (${fmt.num(t.clean_km,1)} km).`));return;}
      B.fill(el,B.facts([['Sinistra/destra davanti',ppt(t.left_right_front_ppt),null],['Sinistra/destra dietro',ppt(t.left_right_rear_ppt),null],
        ['Diagonale',ppt(t.diagonal_ppt),null],['Davanti/dietro',ppt(t.front_rear_ppt),'cresce con la velocità']]),
        B.foot(`${fmt.num(t.clean_km,1)} km puliti a ${fmt.num(t.speed_mean_kmh,0)} km/h di media, incertezza ± ${fmt.num(t.uncertainty_ppt,1)} ‰. Lo stato delle gomme è in Spese → Manutenzione.`));
    }
    return {el,show:load,setTrip:load};
  }

  /** «Gomme nel tempo» (GUI-099): scarto di ogni ruota dalla taratura negli ultimi viaggi misurati, con la soglia. Solo dopo la taratura;
   *  i viaggi senza misura restano buchi (assente non è zero). Stessi dati della scheda «Gomme» (`/api/maintenance/tyres`). */
  const WHEEL_SERIES=[['FL','Ant. sx','var(--chart-1)'],['FR','Ant. dx','var(--chart-2)'],['RL','Post. sx','var(--chart-3)'],['RR','Post. dx','var(--chart-5)']];
  function trendRows(s){return [...(s?.trips||[])].reverse().filter(r=>r.phase!=='before'&&r.phase!=='base');}
  function trendCard(ctx){
    const el=B.card({title:'Gomme nel tempo',icon:'tpms'},B.skeleton(120));
    async function show(){
      let s=null;try{s=await get(store.withDevice('/api/maintenance/tyres'));}catch{s=null;}
      if(!s){B.fill(el,B.empty('wifioff','Andamento delle gomme non disponibile in questo momento.'));return;}
      const rows=trendRows(s);
      if(s.state==='not_calibrated'||s.state==='calibrating'||rows.length<2){B.fill(el,B.empty('gauge',s.state==='not_calibrated'?'Il grafico parte dopo la taratura: «Ho controllato le gomme» nella scheda Gomme.':'Servono almeno due viaggi misurati dopo la taratura.'));return;}
      const th=s.thresholds?.wheel_ppt??1.5,series=[{values:rows.map(()=>th),proj:true,color:'var(--bad)'},
        ...WHEEL_SERIES.map(([w,,c])=>({values:rows.map(r=>r.deltas&&Number.isFinite(r.deltas[w])?r.deltas[w]:null),color:c}))];
      B.fill(el,B.chart(W.charts.lineChart({series,labels:rows.map(r=>W.m.dayMonth(r.start_ms)),width:ctx.mode==='desktop'?520:320,height:ctx.mode==='desktop'?200:170,unit:v=>`${fmt.num(v,1)}`,valueLabel:v=>`${fmt.num(v,2)} ‰`})),
        W.charts.legend([...WHEEL_SERIES.map(([,l,c])=>[l,c]),[`Soglia ${fmt.num(th,1)} ‰`,'var(--bad)']]),
        B.foot('Scarto di ogni ruota dalla taratura, in millesimi di giro: una gomma sgonfia gira un po’ più veloce. Sperimentale, non sostituisce il manometro.'));
    }
    return {el,show};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{tyres:{card,tripCard,schema,trendCard,trendRows}});
})(globalThis);
