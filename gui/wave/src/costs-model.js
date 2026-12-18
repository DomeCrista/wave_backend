/* Pagina Costi (WI-135): periodi, formati e dati dei grafici. Funzioni pure, nessun DOM: i test Node le usano direttamente. */
(function(root){
  'use strict';
  const DAY=86400000;
  const PRESETS=[{id:'today',label:'Oggi'},{id:'7d',label:'7 giorni'},{id:'30d',label:'30 giorni'},{id:'month',label:'Questo mese'},{id:'year',label:"Quest'anno"},{id:'custom',label:'Intervallo'}];
  const GROUPS=[{id:'auto',label:'Automatico'},{id:'day',label:'Giorno'},{id:'week',label:'Settimana'},{id:'month',label:'Mese'}];
  const REASON={no_refuel:'Nessun rifornimento rilevato prima di questo viaggio',price_missing:'Prezzo del rifornimento mancante',
    tank_model_empty:'Consumo oltre il carburante noto in serbatoio',no_fuel_estimate:'Consumo non stimabile'};
  const startOfDay=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  const endOfDay=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate(),23,59,59,999).getTime();
  // 'YYYY-MM-DD' (campo data) -> Date locale, oppure null se non è una data vera.
  function parseDay(text){
    const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(text||'');if(!m)return null;
    const d=new Date(+m[1],+m[2]-1,+m[3]);return d.getFullYear()===+m[1]&&d.getMonth()===+m[2]-1&&d.getDate()===+m[3]?d:null;
  }
  const dayText=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  /** Intervallo [from,to] in ms per un preset. Intervallo personalizzato non valido: errore con messaggio per l'utente. */
  function range(preset,now=Date.now(),custom={}){
    const today=new Date(now);
    switch(preset){
      case 'today':return {from:startOfDay(today),to:endOfDay(today)};
      case '7d':return {from:startOfDay(new Date(now-6*DAY)),to:endOfDay(today)};
      case '30d':return {from:startOfDay(new Date(now-29*DAY)),to:endOfDay(today)};
      case 'month':return {from:new Date(today.getFullYear(),today.getMonth(),1).getTime(),to:endOfDay(today)};
      case 'year':return {from:new Date(today.getFullYear(),0,1).getTime(),to:endOfDay(today)};
      case 'custom':{
        const a=parseDay(custom.from),b=parseDay(custom.to);
        if(!a||!b)throw Error('Scegli la data di inizio e di fine');
        if(a>b)throw Error("La data di inizio è dopo quella di fine");
        return {from:startOfDay(a),to:endOfDay(b)};
      }
      default:throw Error('Periodo sconosciuto');
    }
  }
  /** Raggruppamento adatto alla durata: giorni fino a un mese, poi settimane, poi mesi. */
  function groupFor(from,to,choice='auto'){
    if(choice&&choice!=='auto')return choice;
    const days=(to-from)/DAY;return days<=31?'day':days<=190?'week':'month';
  }
  const it=(options)=>new Intl.NumberFormat('it-IT',options);
  const eur=v=>v==null?'—':it({style:'currency',currency:'EUR'}).format(v);
  const price=v=>v==null?'—':`${it({minimumFractionDigits:3,maximumFractionDigits:3}).format(v)} €/L`;
  const num=(v,digits=1)=>v==null?'—':it({minimumFractionDigits:digits,maximumFractionDigits:digits}).format(v);
  const MONTHS=['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'];
  // Etichetta del periodo di un punto della serie: '2026-11-12' (giorno o lunedì della settimana) o '2026-11' (mese).
  function periodLabel(period,group){
    const [y,m,d]=period.split('-').map(Number);
    if(group==='month')return `${MONTHS[m-1]} ${y}`;
    return group==='week'?`sett. ${d} ${MONTHS[m-1]}`:`${d} ${MONTHS[m-1]}`;
  }
  const money=v=>Math.round(v*100)/100;
  /** Grafico spesa: rifornimenti (soldi usciti) e costo dei viaggi (carburante consumato, stima). */
  function spendChart(series,group){
    return {labels:series.map(p=>periodLabel(p.period,group)),
      refuels:series.map(p=>money(p.refuel_cost)),trips:series.map(p=>money(p.trip_cost))};
  }
  function litresChart(series,group){
    return {labels:series.map(p=>periodLabel(p.period,group)),bought:series.map(p=>p.refuel_litres),burned:series.map(p=>p.trip_litres)};
  }
  /** Prezzo pagato a ogni rifornimento nel tempo (solo quelli con prezzo), dal più vecchio. */
  function priceSeries(refuels){
    return refuels.filter(r=>r.price_eur_l!=null).sort((a,b)=>a.occurred_ms-b.occurred_ms)
      .map(r=>({x:r.occurred_ms,y:r.price_eur_l,station:[r.brand,r.station_name].filter(Boolean).join(' · ')||'Distributore non identificato',litres:r.litres}));
  }
  const dayKey=ms=>{const d=new Date(ms);return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;};
  /** Costo dei viaggi con un costo noto, una colonna per giorno (tutti i viaggi del giorno insieme), al massimo gli ultimi `limit` giorni. */
  function tripSeries(trips,limit=40){
    const days=new Map();
    for(const t of trips.filter(t=>t.cost!=null).sort((a,b)=>a.start_ms-b.start_ms)){
      const key=dayKey(t.start_ms);
      if(!days.has(key))days.set(key,{x:t.start_ms,cost:0,complete:true,km:0,trips:[]});
      const d=days.get(key);
      d.cost+=t.cost;d.km+=t.distance_km||0;d.complete=d.complete&&t.complete!==false;
      d.trips.push({id:t.trip_id,cost:t.cost,km:t.distance_km,title:t.title});
    }
    return [...days.values()].slice(-limit).map(d=>({...d,id:d.trips[0].id,title:d.trips.length===1?d.trips[0].title:`${d.trips.length} viaggi`}));
  }
  /** Come sono stati calcolati i litri di un viaggio: «10,0 L a 1,899 € + 2,0 L a 2,299 €». */
  function lotsText(lots){
    return (lots||[]).filter(l=>l.price!=null).map(l=>`${num(l.litres,1)} L a ${num(l.price,3)} €${l.estimated?' (stima)':''}`).join(' + ');
  }
  const reasonText=reason=>REASON[reason]||'Prezzo non disponibile';
  // Un viaggio senza costo, con il motivo; uno parziale è un costo con una parte di litri senza prezzo.
  function tripCostNote(trip){
    if(trip.cost==null)return reasonText(trip.reason);
    return trip.complete?lotsText(trip.lots):`Parziale: ${reasonText(trip.reason).toLowerCase()}`;
  }
  /** Card «Previsione del mese»: testi e serie del grafico dalla risposta di /api/costs/forecast. */
  const PRICE_SOURCE={last_refuel:"prezzo dell'ultimo rifornimento",recent_trips:'prezzo pagato nei viaggi recenti'};
  function forecastView(f){
    const a=f.actual||{},fc=f.forecast,b=f.basis||{},month=f.month||{};
    const view={status:f.status,title:`Previsione di ${month.label||'questo mese'}`,headline:'—',range:'',kpis:[],chart:null,note:''};
    if(f.status==='no_data'){view.note='Ancora nessun viaggio registrato.';return view;}
    if(!fc){
      view.headline=a.cost==null?'—':eur(a.cost);
      view.range='La previsione arriva dopo due settimane di viaggi: per ora vedi quanto hai speso';
      view.kpis=[{label:'Km finora',value:`${num(a.km,0)} km`,note:`${a.trips||0} viaggi`}];
      view.note=`Viaggi analizzati: ${b.history_trips||0} in ${b.history_days||0} giorni.`;
      return view;
    }
    view.headline=fc.cost==null?'—':eur(fc.cost);
    view.range=fc.cost==null?'Manca il prezzo del carburante: servono un rifornimento con prezzo'
      :fc.cost_low!=null&&fc.cost_high!=null&&fc.cost_low!==fc.cost_high?`tra ${eur(fc.cost_low)} e ${eur(fc.cost_high)} · stima a fine mese`:'stima a fine mese';
    const vs=fc.vs_previous_percent;
    view.kpis=[
      {label:'Speso finora',value:a.cost==null?'—':eur(a.cost),note:`${num(a.km,0)} km in ${month.day} giorni`},
      {label:'Km previsti',value:`${num(fc.km,0)} km`,note:`ancora ${num(fc.remaining_km,0)} km in ${month.days_left} giorni`},
      {label:'Litri previsti',value:fc.litres==null?'—':`${num(fc.litres,1)} L`,note:b.l_per_100km==null?'consumo non stimabile':`a ${num(b.l_per_100km,1)} L/100 km`},
      {label:f.previous?`Rispetto a ${f.previous.label}`:'Mese scorso',value:vs==null?'—':vs===0?'uguale':`${vs>0?'+':''}${vs} %`,
        note:f.previous&&f.previous.cost!=null?`${eur(f.previous.cost)} il mese scorso`:'nessun confronto'}];
    const days=f.days||[];
    view.chart={labels:days.map(d=>String(d.day)),actual:days.map(d=>d.cost),projected:days.map(d=>d.projected_cost)};
    view.note=`Basata sui tuoi ultimi ${b.history_days} giorni (${b.history_trips} viaggi, ${num(b.km_per_day,1)} km al giorno in media, giorno per giorno della settimana)`
      +(b.price_eur_l!=null?` e sul ${PRICE_SOURCE[b.price_source]||'prezzo'} (${num(b.price_eur_l,3)} €/L).`:'.');
    return view;
  }
  const SOURCE={mimit:'MIMIT',manual:'Manuale'};
  const sourceLabel=r=>r.price_eur_l==null?'Mancante':SOURCE[r.price_source]||'—';
  const api={PRESETS,GROUPS,range,groupFor,parseDay,dayText,eur,price,num,periodLabel,spendChart,litresChart,priceSeries,tripSeries,lotsText,reasonText,tripCostNote,sourceLabel,forecastView};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveCostsModel=api;
})(globalThis);
