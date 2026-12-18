/* WAVE Next — clima e consumi del viaggio (WI-164, GUI-088, ADR-0150): scheda «Clima» del viaggio (minuti col clima acceso, andamento, temperature)
   e blocco riassuntivo in Spese → Carburante (`/api/costs/climate`). «Clima acceso» = evaporatore freddo (indicatore indiretto, ben corroborato);
   il costo in carburante non si attribuisce finché il modello di consumo non vede il compressore (il backend lo verifica). Parte pura testata
   in test/frontend/next-climate.test.cjs. */
(function(root){
  'use strict';
  // ---- parte pura ------------------------------------------------------------------------------------------------------------------
  const it=(v,d=0)=>Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  const fin=v=>v!=null&&Number.isFinite(Number(v));
  /** Durata in parole: «38 min», «1 h 05», «meno di 1 min». */
  function minutes(seconds){
    if(!fin(seconds)||seconds<0)return '—';
    const m=Math.round(seconds/60);
    if(m<1)return seconds>0?'meno di 1 min':'0 min';
    return m<60?`${m} min`:`${Math.floor(m/60)} h ${String(m%60).padStart(2,'0')}`;
  }
  const spread=a=>a&&fin(a.min)&&fin(a.max)&&Math.abs(a.max-a.min)>=.5?`da ${it(a.min,1)} a ${it(a.max,1)} °C`:null;

  /** Dalla chiave `signals.climate` della panoramica a ciò che la scheda mostra; `null` = clima non arrivato in questo viaggio. */
  function tripView(c){
    if(!c||c.status!=='measured'||!c.engine_s)return null;
    const facts=[['Clima acceso',minutes(c.ac_s),fin(c.ac_percent)?`${c.ac_percent} % del tempo a motore acceso`:null]];
    if(c.ac_s>=30&&fin(c.duty_percent))facts.push(['Compressore',`${c.duty_percent} %`,'del tempo col clima, a scatti di circa 14 s (stima)']);
    if(fin(c.fan_s)&&Math.abs(c.fan_s-c.ac_s)>=60)facts.push(['Ventilatore',minutes(c.fan_s),'soffia anche senza raffreddare: ventilazione o riscaldamento']);
    if(c.ambient_c&&fin(c.ambient_c.mean))facts.push(['Fuori',`${it(c.ambient_c.mean,1)} °C`,spread(c.ambient_c)]);
    if(c.evaporator_c&&fin(c.evaporator_c.mean))facts.push(['Evaporatore',`${it(c.evaporator_c.mean,1)} °C`,'col clima acceso; il sistema punta a circa 3 °C']);
    if(fin(c.ac_liters))facts.push(['Litri nel frattempo',`${it(c.ac_liters,2)} L`,'stima del modello mentre il clima era acceso: non è il costo del clima']);
    const s=c.series||{},ac=Array.isArray(s.ac)?s.ac:[],evap=Array.isArray(s.evap)?s.evap:[];
    const stepMin=fin(s.step_s)?s.step_s/60:1;
    return {headline:minutes(c.ac_s),percent:fin(c.ac_percent)?c.ac_percent:null,facts,cells:ac,evap:evap.filter(fin).length>=8?evap:null,stepMin,
      none:c.ac_s<30,label:`Clima acceso ${minutes(c.ac_s)}`};
  }

  const SENTENCE={model_blind:'Il costo del clima non si può attribuire: il modello di consumo non vede il carico del compressore.',
    insufficient_data:'Non ci sono ancora abbastanza viaggi con i dati del clima per un confronto.',
    estimated:'Costo stimato dal confronto da fermo, a parità di temperatura.'};
  /** Dalla risposta di `/api/costs/climate` al blocco di Spese → Carburante; `null` = nessun viaggio con dati del clima. */
  function statsView(s){
    if(!s||!s.trips_measured)return null;
    const facts=[['Viaggi con il clima misurato',`${s.trips_measured} su ${s.trips_total}`,s.trips_with_ac!=null?`in ${s.trips_with_ac} il clima era acceso per oltre il 10 % del tempo`:null],
      ['Clima acceso',minutes(s.ac_s),s.ac_percent!=null?`${s.ac_percent} % del tempo a motore acceso`:null]];
    if(fin(s.ac_liters))facts.push(['Litri nel frattempo',`${it(s.ac_liters,1)} L`,'stima del modello mentre il clima era acceso: non è il costo del clima']);
    const bins=(s.by_ambient||[]).map(b=>{
      const i=b.idle||{},on=i.on||{},off=i.off||{},ok=on.reliable&&off.reliable;
      return {label:`${b.from_c}–${b.to_c} °C`,value:`clima ${b.ac_percent} %`,
        note:ok?`Da fermo, motore caldo: ${it(on.l_h,2)} L/h col clima, ${it(off.l_h,2)} L/h senza (stima del modello)`:`${b.trips} viaggi; senza clima ci sono troppo pochi dati per un confronto`};
    });
    const cost=s.cost||{status:'insufficient_data'};
    let sentence=SENTENCE[cost.reason]||SENTENCE[cost.status]||SENTENCE.insufficient_data;
    if(cost.status==='estimated'&&fin(cost.extra_l))sentence=`${SENTENCE.estimated} Circa ${it(cost.extra_l,1)} L, solo da fermo.`;
    const check=s.model_check;
    const detail=check?`Prova del modello: da fermo, col compressore innestato o staccato, i consumi differiscono di ${it(check.delta_l_h,2)} L/h (${minutes(check.engaged_s)} contro ${minutes(check.released_s)}).`:null;
    const scope=s.ambient_c?`Dati fra ${it(s.ambient_c.min,0)} e ${it(s.ambient_c.max,0)} °C esterni: d’estate può andare diversamente.`:null;
    return {facts,bins,sentence,detail,scope,attributable:cost.status==='estimated'};
  }

  const model={minutes,tripView,statsView};
  if(typeof module!=='undefined'&&module.exports){module.exports=model;return;}

  // ---- schede -----------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,store,charts}=W,B=W.b;
  const empty=B.empty;

  /** Scheda «Clima» del viaggio (catalogo di views.js). */
  function tripCard(ctx){
    const el=B.card({title:'Clima',icon:'thermo'});let token=0;
    async function load(){
      const tid=ctx.tripId();if(tid==null||!store.device){B.fill(el,empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await W.cards.tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,empty('wifioff',`Clima non disponibile: ${err||'nessuna risposta'}`));return;}
      const v=tripView(o.signals&&o.signals.climate);
      if(!v){B.fill(el,empty('thermo','I dati del clima non sono arrivati in questo viaggio.'));return;}
      const parts=[B.facts(v.facts)];
      if(v.cells.length&&!v.none){
        const strip=h('div.clim-strip',{role:'img','aria-label':v.label},v.cells.map(p=>p==null?h('i',{dataset:{n:'1'}}):h('i',{style:{'--v':String(p)}})));
        parts.push(strip,h('div.clim-axis',h('span','0'),h('span',`${Math.round(v.cells.length*v.stepMin)} min`)),
          B.foot('Ogni tacca è un tratto del viaggio: più il colore è intenso, più il clima era acceso.'));
      }
      if(v.evap){
        const every=Math.ceil(v.evap.length/5),labels=v.evap.map((_,i)=>i%every===0&&v.evap.length-i>every/2?`${Math.round(i*v.stepMin)} min`:'');
        parts.push(B.chart(charts.lineChart({series:[{values:v.evap}],labels,width:ctx.mode==='desktop'?640:340,height:150,unit:x=>it(x,0)})),
          B.foot('Temperatura dell’evaporatore (°C): scende a scatti quando il compressore lavora.'));
      }
      parts.push(B.foot('Il clima è «acceso» quando l’evaporatore è freddo: è un indicatore indiretto, in ritardo di qualche decina di secondi allo spegnimento. La temperatura dell’abitacolo non arriva dal bus.'));
      B.fill(el,...parts);
    }
    return {el,show:load,setTrip:load};
  }

  /** Blocco «Clima e consumi» di Spese → Carburante. */
  function costCard(){
    const el=B.card({title:'Clima e consumi',icon:'thermo'});let at=0;
    async function load(){
      if(Date.now()-at<60000)return;at=Date.now();
      B.fill(el,B.skeleton(90));
      const r=await W.settle(W.get(store.withDevice('/api/costs/climate')));
      if(!r.ok){B.fill(el,empty('thermo',`Clima non disponibile: ${r.error.message}`));return;}
      const v=statsView(r.value);
      if(!v){B.fill(el,empty('thermo',r.value.digests_missing?'Sto ancora preparando i riassunti dei viaggi.':'Nessun viaggio con i dati del clima.'));return;}
      B.fill(el,B.facts(v.facts),B.note(v.sentence),v.bins.length?B.facts(v.bins.map(b=>[b.label,b.value,b.note])):null,
        B.foot([v.detail,v.scope].filter(Boolean).join(' ')));
    }
    return {el,show:load};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{climate:{...model,tripCard,costCard}});
})(globalThis);
