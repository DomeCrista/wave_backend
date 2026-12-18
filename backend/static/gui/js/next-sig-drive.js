/* WAVE Next — aderenza ESP/ASR e modalità di guida (WI-167/168, GUI-091/092): le schede «Aderenza» e «Modalità di guida» del viaggio e il blocco
   «Consumi per modalità» del Coach. Il modulo espone WaveNext.drive. La parte pura è provata da test/frontend/sig-drive.test.cjs. */
(function(root){
  'use strict';
  // ---- parte pura ----------------------------------------------------------------------------------------------------------------------
  const GRIP_KINDS={tcs:['Controllo di trazione','le ruote motrici pattinavano: l’auto ha tolto coppia'],esp:['ESP','l’auto ha corretto la traiettoria'],
    msr:['Freno motore','le ruote perdevano aderenza rilasciando l’acceleratore'],abs:['ABS','le ruote stavano per bloccarsi in frenata']};
  const GRIP_ORDER=['esp','abs','tcs','msr'];
  const MODE_ORDER=['ECO','NORMAL','SPORT'];
  const MODE_TONE={ECO:'a',NORMAL:'b',SPORT:'c'};   // stessi colori delle altre barre: verde, grigio, rosso
  const MIN_KM=.3,MIN_COMPARED_S=60;
  const dec=(v,d)=>Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  const fin=v=>v!=null&&Number.isFinite(Number(v));
  const duration=s=>!fin(s)?'—':s<90?`${Math.round(s)} s`:s<5400?`${dec(s/60,s<600?1:0)} min`:`${dec(s/3600,1)} h`;
  const times=n=>n===1?'1 volta':`${n} volte`;
  /** Righe dell'aderenza di un viaggio: [{kind,label,count,seconds,cold,note}] dai tipi con almeno un intervento, i più seri per primi. */
  function gripRows(g){
    return GRIP_ORDER.filter(k=>g?.by_type?.[k]?.count>0).map(k=>{const t=g.by_type[k];
      return {kind:k,label:GRIP_KINDS[k][0],note:GRIP_KINDS[k][1],count:t.count,seconds:t.seconds,cold:t.cold_count||0};});
  }
  /** Una riga per ogni punto registrato: «Controllo di trazione · 22 km/h · 10,5 °C». Le coordinate non si mostrano. */
  function gripPointText(p){
    return [(GRIP_KINDS[p.kind]||['Intervento'])[0],fin(p.speed_kmh)?`${dec(p.speed_kmh,0)} km/h`:null,fin(p.temp_c)?`${dec(p.temp_c,1)} °C`:null].filter(Boolean).join(' · ');
  }
  /** Litri/100 km di una modalità: solo con abbastanza strada e abbastanza tempo con carburante noto (altrimenti il numero non direbbe nulla). */
  function modeL100(m){
    return m&&m.km>=MIN_KM&&m.liters>0&&(m.compared_seconds==null||m.compared_seconds>=MIN_COMPARED_S)?m.liters/m.km*100:null;
  }
  /** Modalità di un viaggio in ordine fisso: [{mode,seconds,share,km,l100}]. */
  function modeRows(d){
    const total=Object.values(d?.modes||{}).reduce((a,m)=>a+(m.seconds||0),0);
    return MODE_ORDER.filter(k=>d?.modes?.[k]?.seconds>0).map(k=>{const m=d.modes[k];return {mode:k,seconds:m.seconds,share:total?m.seconds/total:null,km:m.km,l100:modeL100(m)};});
  }
  /** Differenza di consumo fra due modalità, a parole: «ECO consuma il 12 % in meno di NORMAL» (null se manca un termine). */
  function modeVerdict(rows){
    const eco=rows.find(r=>r.mode==='ECO'&&r.l100!=null),nor=rows.find(r=>r.mode==='NORMAL'&&r.l100!=null);
    if(!eco||!nor)return null;
    const pct=Math.round(Math.abs(eco.l100-nor.l100)/nor.l100*100);
    return pct<3?'Eco e Normale consumano quasi uguale.':`In Eco consumi il ${pct} % ${eco.l100<nor.l100?'in meno':'in più'} che in Normale.`;
  }
  const pure={GRIP_KINDS,gripRows,gripPointText,modeL100,modeRows,modeVerdict,duration,times};
  if(typeof module!=='undefined'&&module.exports){module.exports=pure;return;}

  // ---- schede -------------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,store}=W,B=W.b;
  const empty=B.empty;
  const tripCard=(title,ic,render)=>ctx=>{
    const el=B.card({title,icon:ic});let token=0;
    async function load(){
      const tid=ctx.tripId();if(tid==null||!store.device){B.fill(el,empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await W.cards.tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,empty('wifioff',`${title} non disponibile: ${err||'nessuna risposta'}`));return;}
      B.fill(el,...[].concat(render(o.signals||{})));
    }
    return {el,show:load,setTrip:load};
  };
  const gripCard=tripCard('Aderenza','abs',signals=>{
    const g=signals.grip;
    if(!g||g.status!=='ok')return empty('thermo','Il segnale dell’ESP non è arrivato in questo viaggio.');
    const rows=gripRows(g);
    if(!rows.length)return [empty('check','Nessun intervento di ESP, controllo di trazione o ABS.'),B.foot('Un campione al secondo: un intervento di meno di un secondo può sfuggire.')];
    const cold=rows.reduce((a,r)=>a+r.cold,0),pts=(g.points||[]).slice(0,6);
    return [B.facts(rows.map(r=>[r.label,times(r.count),`${duration(r.seconds)} in tutto`])),
      cold?B.note(`${cold===1?'Un intervento':`${cold} interventi`} con 3 °C o meno fuori: possibile fondo ghiacciato.`):null,
      pts.length?B.list(pts.map(p=>B.row({icon:'pin',title:gripPointText(p),sub:(GRIP_KINDS[p.kind]||[0,''])[1]}))):null,
      B.foot('Un campione al secondo: gli interventi brevissimi sfuggono, quindi i numeri sono per difetto.')];
  });
  const modeCard=tripCard('Modalità di guida','knob',signals=>{
    const d=signals.drive_mode;
    if(!d||d.status!=='ok')return empty('gauge','La modalità di guida non è arrivata in questo viaggio.');
    const rows=modeRows(d);
    if(!rows.length)return empty('gauge','Modalità non riconosciuta in questo viaggio.');
    const verdict=modeVerdict(rows);
    return [rows.length>1?[h('span.stackbar',{'aria-label':rows.map(r=>`${r.mode} ${Math.round(r.share*100)} %`).join(', ')},rows.map(r=>h(`i.stackbar__${MODE_TONE[r.mode]}`,{style:{flex:String(r.share)}}))),
        h('span.legend',rows.map(r=>h('span',h(`i.lg-${MODE_TONE[r.mode]}`),r.mode)))]:null,
      B.facts(rows.map(r=>[r.mode,duration(r.seconds),[`${dec(r.km,1)} km`,r.l100!=null?`${dec(r.l100,1)} L/100 km`:null].join(' · ')])),
      verdict?B.note(verdict):null,B.foot('Consumo stimato dal modello, non misurato dall’auto.')];
  });

  /** «Consumi per modalità» del Coach: consumo medio e quota di tempo di ogni modalità sul periodo scelto. `set(ov.drive_modes)`. */
  function modesCard(){
    const el=B.card({title:'Consumi per modalità',icon:'knob'},B.skeleton(90));
    function set(d){
      const rows=MODE_ORDER.map(k=>(d?.modes||[]).find(m=>m.mode===k)).filter(Boolean);
      if(!rows.length){B.fill(el,empty('gauge','Nel periodo non c’è ancora una modalità di guida registrata.'));return;}
      const verdict=modeVerdict(rows.map(m=>({mode:m.mode,l100:m.l_per_100km})));
      B.fill(el,B.list(rows.map(m=>B.row({title:m.mode,sub:h('span.stackbar',{'aria-label':`${Math.round((m.share||0)*100)} % del tempo`},h(`i.stackbar__${MODE_TONE[m.mode]}`,{style:{flex:String(m.share||0)}}),h('i',{style:{flex:String(1-(m.share||0))}})),
        side:m.l_per_100km!=null?`${dec(m.l_per_100km,1)} L/100 km`:'—',sideSub:`${Math.round((m.share||0)*100)} % del tempo · ${dec(m.km,0)} km`}))),
        verdict?B.note(verdict):null,B.foot(`${d.trips} ${d.trips===1?'viaggio':'viaggi'} nel periodo. Consumo stimato dal modello, non misurato dall’auto.`));
    }
    return {el,set};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{drive:{...pure,gripCard,modeCard,modesCard}});
})(globalThis);
