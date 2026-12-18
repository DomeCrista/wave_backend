/* WAVE Next — le schede che il sito classico aveva e Next non ancora (ADR-0131): misure del veicolo, rete/GNSS/batteria, segnali, diagnostica, stato del sistema,
   le schede KPI del viaggio (le stesse per «ultimo viaggio» su Auto/Live e per il dettaglio di un viaggio), manovre per tipo, andamenti. Ogni voce di `catalog()`
   è una scheda per la griglia (grid.js): {title, icon, about, kind? (solo 3D, mappe, grafici e schede a riga intera; le altre si misurano dal contenuto), build(ctx) → {el, update?, show?, hide?}}. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts}=W,M=root.WaveAppModel,B=W.b;
  const LM=()=>root.LiveModel;
  const num=(v,d=0)=>Number.isFinite(Number(v))&&v!==null?fmt.num(Number(v),d):'—';
  const fin=v=>v!=null&&Number.isFinite(Number(v));
  const LIVE_EVENTS=['live','live-tick','car'];
  // le schede si compongono con i blocchi standard (blocks.js)
  const kv=B.kv,stateOf=B.stateOf,empty=B.empty;

  /** Scheda del veicolo da un record Live: draw(rec) → blocchi del corpo (uno o un elenco); ridisegnata a ogni dato nuovo. */
  function liveCard(title,ic,draw,{wait='In attesa dei dati dall\'auto…'}={}){
    const el=B.card({title,icon:ic});let on=false;
    function paint(){
      const s=store.live.snapshot;
      if(!s?.publish){B.fill(el,empty('wifioff',store.device?wait:'Nessuna auto collegata.'));return;}
      try{B.fill(el,draw({r:s.publish,online:!!s.online,elapsed:Date.now()-store.live.at,now:Date.now(),snap:s}));}
      catch{B.fill(el,empty('pulse','Dato non leggibile in questo momento.'));}
    }
    paint();
    return {el,update(what){if(on&&LIVE_EVENTS.includes(what))paint();},show(){on=true;store.startLive();paint();},hide(){on=false;store.stopLive();}};
  }
  const vs=({r,elapsed,online})=>LM().vehicleSignals(r,elapsed,online);
  const assistText=v=>v===true?'Intervento in corso':v===false?'Inattivo':'Non disponibile';

  const LIVE={
    'v-doors':{title:'Porte e cinture',icon:'door',about:'Cinque porte e le due cinture anteriori',
      draw:c=>{const v=vs(c);return kv([['Guida',v.doors.driver,stateOf(v.doors.driver)],['Passeggero',v.doors.passenger,stateOf(v.doors.passenger)],['Posteriore sinistra',v.doors.rearLeft,stateOf(v.doors.rearLeft)],
        ['Posteriore destra',v.doors.rearRight,stateOf(v.doors.rearRight)],['Bagagliaio',v.doors.trunk,stateOf(v.doors.trunk)],['Cintura guida',v.driverBelt,stateOf(v.driverBelt)],['Cintura passeggero',v.passengerBelt,stateOf(v.passengerBelt)]]);}},
    'v-lights':{title:'Luci',icon:'bolt',about:'Anabbaglianti, abbaglianti, frecce, stop, retromarcia',
      draw:c=>{const l=vs(c).lights;return kv([['Anabbaglianti',l.low,stateOf(l.low)],['Abbaglianti',l.high,stateOf(l.high)],['Frecce',l.turn],['Stop',l.stop,stateOf(l.stop)],['Retromarcia',l.reverse,stateOf(l.reverse)]]);}},
    'v-steer':{title:'Volante e accelerazione',icon:'gauge',about:'Angolo del volante e accelerazione longitudinale',
      draw:c=>{const v=vs(c),a=v.steeringDeg,g=v.accelMs2;
        return kv([['Volante',a==null?null:`${num(Math.abs(a),1)}° ${a>0?'a sinistra':a<0?'a destra':'al centro'}`],['Accelerazione',g==null?null:`${num(g,2)} m/s²`,g==null?null:g>0.3?'ok':g<-0.3?'warn':null]]);}},
    'v-assist':{title:'Assistenze di guida',icon:'check',about:'ESP, controllo di trazione, ABS',
      draw:c=>{const a=vs(c).assist;return kv([['ESP',assistText(a.esp),a.esp?'warn':null],['Controllo di trazione',assistText(a.tcs),a.tcs?'warn':null],['ABS',assistText(a.abs),a.abs?'warn':null]]);}},
    'v-wheels':{title:'Velocità delle ruote',icon:'pulse',about:'Le quattro ruote, in km/h',
      draw:c=>{const w=vs(c).wheelSpeeds;if(!w)return empty('pulse','Servono tutte e quattro le ruote con dato fresco.');
        return B.chart(h('div.wheels',[['Ant. sx',w.LF],['Ant. dx',w.RF],['Post. sx',w.LB],['Post. dx',w.RB]].map(([k,v])=>h('div.wheel',h('small',k),h('strong',num(v,0)),h('span','km/h')))));}},
    'v-lanes':{title:'Linee di corsia',icon:'route',about:'Distanza e tipo delle linee viste dalla telecamera',
      draw:c=>{const l=vs(c).lanes;return kv([['Sinistra',l.left.text],['Destra',l.right.text],['Esterna sinistra',l.leftOuter.text],['Esterna destra',l.rightOuter.text]]);}},
    'd-mobile':{title:'Rete mobile',icon:'wifioff',about:'Tecnologia e potenza del segnale',
      // dati minimi, come il GNSS: barre, tecnologia e potenza, forza del segnale (le età delle due letture restano nel sito classico)
      draw:c=>{const m=LM().mobile(c.r,new (LM().ObservationClock)(),'card',c.elapsed,c.now,c.online);
        return [B.stat({level:m.level,title:m.label,sub:m.strength}),c.online?null:B.foot('ESP offline')];}},
    'd-gnss':{title:'GNSS',icon:'pin',about:'Fix, satelliti e qualità della posizione',
      draw:c=>{const g=LM().gps(c.r.gps,c.online);
        return [B.stat({level:g.level,title:g.label,sub:g.valid?`qualità ${g.word||''} · ${num(g.score)}/100`:'nessuna posizione affidabile'}),B.foot(g.detail)];}},
    'd-battery':{title:'Batteria ESP',icon:'bolt',about:'Carica, tensione e variazione della batteria del dispositivo',
      draw:c=>{const b=c.r.battery,q=LM().battery(c.r,c.elapsed,c.online);
        // la carica è il dato principale (valore grande e barra); il resto in coppie
        const soc=fin(b?.state_of_charge_pct)?Number(b.state_of_charge_pct):null;
        return [soc!=null?B.value(`${num(soc,0)} %`):null,soc!=null?B.meter(soc,{tone:soc<20?'bad':soc<40?'warn':'ok'}):null,
          kv([soc==null?['Carica',null]:null,['Tensione',fin(b?.voltage_v)?`${num(b.voltage_v,2)} V`:null],
          ['Variazione',fin(b?.rate_pct_per_hour)?`${num(b.rate_pct_per_hour,1)} %/h`:null],['Stato',q.trend],['Lettura',q.label,q.fresh?'ok':'off']]),B.foot(q.detail)];}},
    'd-health':{title:'Salute del dispositivo',icon:'pulse',about:'ESP, alimentazione del modem, temperatura, firmware',
      draw:c=>{const d=LM().deviceHealth(c.r,c.elapsed,c.online);
        return kv([['ESP',d.espLabel,d.present&&c.online?'ok':'off'],['Firmware',d.firmware],['Ultimo riavvio',d.resetReason],['Alimentazione modem',fin(d.supply.value)?`${num(d.supply.value,2)} V`:d.supply.label],['Temperatura modem',fin(d.temperature.value)?`${num(d.temperature.value,0)} °C`:d.temperature.label]]);}},
    's-diag':{title:'Diagnostica',icon:'list',about:'CAN, MQTT, GNSS e firmware in sintesi',
      draw:c=>{const all=[...(c.r.dbc_measurements||[]),...(c.r.measurements||[])],fresh=all.filter(m=>m.quality===1).length,old=all.filter(m=>m.quality===2).length,g=LM().gps(c.r.gps,c.online);
        return kv([['Segnali CAN osservati',String(all.length)],['Aggiornati',String(fresh),fresh?'ok':'off'],['Scaduti',String(old),old?'warn':null],['GNSS',g.label],['Firmware',c.r.firmware_version||c.snap.firmware_version||null],
          ['Versione del formato',c.r.schema_version!=null?`v${c.r.schema_version}`:null],['Viaggio',c.snap.trip_number!=null?`n. ${c.snap.trip_number}`:null]]);}}};

  function deviceCard(){
    const el=B.card({title:'Dispositivo e connessione',icon:'antenna'});
    const draw=()=>{const s=store.live.snapshot,v=store.liveView();
      B.fill(el,kv([['Dispositivo',store.device||'Nessuno'],['Stato',s?(v.online?'In diretta':'Auto spenta'):'In collegamento…',v.online?'ok':'off'],['Ultimo dato',s?M.ago(s.last_seen_ms,Date.now()):null],
        ['Stato del sistema',store.data.system?.overall?.level==='ok'?'Tutto in regola':store.data.system?.overall?'Controlla il sistema':null,store.data.system?.overall?.level==='ok'?'ok':'warn']]));};
    draw();return {el,update(what){if(LIVE_EVENTS.includes(what)||what==='system')draw();},show(){store.startLive();draw();},hide(){store.stopLive();}};
  }
  function systemCard(ctx){
    const el=B.card({title:'Stato del sistema',icon:'server',action:h('a.btn.btn--ghost.btn--sm',{href:ctx.href('system')},'Apri')});
    const draw=()=>{const s=store.data.system;if(!s?.overall){B.fill(el,empty('pulse','Stato del sistema in arrivo…'));return;}
      const checks=(s.checks||[]).slice(0,6),lv=s.overall.level;
      B.fill(el,B.note(h(`span.pill.pill--${lv==='ok'?'ok':lv==='critical'?'bad':'warn'}`,lv==='ok'?'Tutto in regola':lv==='critical'?'Problemi gravi':'Attenzione'),` ${s.overall.warnings||0} avvisi · ${s.overall.critical||0} critici`),
        B.list(checks.map(c=>B.row({icon:c.level==='ok'?'check':'x',tone:c.level==='ok'?null:'bad',title:c.label,sub:c.detail||''}))));};
    draw();return {el,update(what){if(what==='system')draw();}};
  }

  // ---- Andamento (un segnale alla volta) e tutti i segnali -------------------------------------------------------------------------------------
  const allSignals=r=>[...(r?.measurements||[]).map(m=>({key:`s${m.signal_id}`,label:LM().SEMANTIC?.[m.signal_id]?.label||`Segnale ${m.signal_id}`,unit:LM().SEMANTIC?.[m.signal_id]?.unit||'',m})),
    ...(r?.dbc_measurements||[]).map(m=>({key:`d${m.can_id}:${m.signal_name}`,label:m.signal_name,unit:m.unit||'',m,can:m.can_id}))];
  function trendLive(){
    const sel=h('select.field',{'aria-label':'Segnale'}),box=B.slot(),WIN=60;let key='s2',built='',shown='';
    const chart=charts.streamChart({width:560,height:190,seconds:WIN,series:[{color:'var(--chart-1)'}],axis:x=>num(x,Math.abs(x)<10?1:0)}),flow=charts.flow(chart),foot=B.foot(),plot=B.chart(chart);
    const el=B.card({title:'Andamento',icon:'chart'},sel,box);
    function options(r){
      const list=allSignals(r).filter(x=>fin(x.m.value)),sig=list.map(x=>x.key).join('|');if(sig===built)return list;built=sig;
      sel.replaceChildren(...list.slice(0,300).map(x=>h('option',{value:x.key,selected:x.key===key},x.label)));
      if(!list.some(x=>x.key===key)&&list[0]){key=list[0].key;sel.value=key;}return list;
    }
    sel.addEventListener('change',()=>{key=sel.value;chart.reset();draw();});
    function draw(){
      const r=store.live.snapshot?.publish,view=(k,...nodes)=>{if(shown!==k){shown=k;B.fill(box,...nodes);}};
      if(!r){view('wait',empty('wifioff','In attesa dei dati dall\'auto…'));return;}
      const list=options(r),cur=list.find(x=>x.key===key);
      if(cur&&store.liveView().online)chart.push([Number(cur.m.value)],Date.now());
      if(chart.size()<2){view('few',empty('pulse','Il grafico si riempie mentre arrivano i dati.'));return;}
      const label=`${cur?.label||''}${cur?.unit?` · ${cur.unit}`:''} · ultimi ${WIN} secondi`;if(foot._t!==label){foot._t=label;foot.textContent=label;}
      view('chart',plot,foot);flow.tick();
    }
    let on=false;
    return {el,update(what){if(on&&what==='live')draw();},show(){on=true;store.startLive();draw();flow.start();},hide(){on=false;flow.stop();store.stopLive();}};
  }
  function signalsCard(){
    const q=h('input.field',{type:'search',placeholder:'Cerca un segnale',autocomplete:'off','aria-label':'Cerca un segnale',oninput:()=>paint()}),list=h('div.list.b-list.signals'),note=B.foot();
    const el=B.card({title:'Tutti i segnali',icon:'signal'},q,list,note);let on=false;
    function paint(){
      const r=store.live.snapshot?.publish;if(!r){list.replaceChildren(empty('wifioff','In attesa dei dati dall\'auto…'));note.textContent='';return;}
      const term=q.value.trim().toLowerCase(),all=allSignals(r).filter(x=>!term||x.label.toLowerCase().includes(term)||String(x.can||'').includes(term));
      list.replaceChildren(...all.slice(0,60).map(x=>B.row({cls:'.signal',title:x.label,sub:x.can?`CAN ${x.can}`:'Segnale del veicolo',side:fin(x.m.value)?`${num(x.m.value,2)}${x.unit?` ${x.unit}`:''}`:'—',sideSub:LM().QUALITY[x.m.quality??0]})));
      note.textContent=all.length>60?`Primi 60 di ${all.length}: restringi con la ricerca.`:`${all.length} segnali`;
    }
    paint();return {el,update(what){if(on&&what==='live')paint();},show(){on=true;store.startLive();paint();},hide(){on=false;store.stopLive();}};
  }

  // ---- schede KPI del viaggio -----------------------------------------------------------------------------------------------------------------------
  const BY=(s,type)=>Object.values(s?.maneuvers?.by_type?.[type]||{}).reduce((a,b)=>a+(Number(b)||0),0),STRONG=(s,type)=>Number(s?.maneuvers?.by_type?.[type]?.HIGH)||0;
  const strongAll=s=>Object.keys(s?.maneuvers?.by_type||{}).reduce((a,t)=>a+STRONG(s,t),0);
  const hhmm=ms=>Number.isFinite(ms)?new Date(ms).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}):'—';
  const usMs=us=>us?Number(us)/1000:null;
  const manTile=(id,title,ic,type)=>[id,{title,icon:ic,group:'Manovre',f:s=>{const n=BY(s,type);return [`${n} ${n===1?'manovra':'manovre'}`,`${STRONG(s,type)} forti`];}}];
  const TRIP_TILES=Object.fromEntries([
    ['distance',{title:'Distanza',icon:'route',group:'Percorso',f:(s,o,t)=>[fin(s?.distance_km)?`${num(s.distance_km,2)} km`:t?.distance_km!=null?`${num(t.distance_km,2)} km`:'—','']}],
    ['duration',{title:'Durata',icon:'clock',group:'Percorso',f:(s,o,t)=>[fin(s?.duration_ms)?M.duration(s.duration_ms/60000):t?.duration_min!=null?M.duration(t.duration_min):'—','']}],
    ['start',{title:'Partenza',icon:'pin',group:'Percorso',f:(s,o,t)=>{const ms=usMs(s?.clock?.utc_start_us)??t?.start_ms;return [hhmm(ms),fin(ms)?fmt.short(ms):''];}}],
    ['end',{title:'Arrivo',icon:'check',group:'Percorso',f:(s,o,t)=>{const ms=usMs(s?.clock?.utc_end_us)??(t?.start_ms!=null&&t.duration_min!=null?t.start_ms+t.duration_min*60000:null);return [hhmm(ms),fin(ms)?fmt.short(ms):''];}}],
    ['gps_points',{title:'Posizioni GPS',icon:'map',group:'Percorso',f:(s,o)=>[num(o?.route?.points,0),'percorso osservato']}],
    ['speed',{title:'Velocità media',icon:'gauge',group:'Guida',f:(s,o)=>[fin(o?.speed_mean_kmh)?`${num(o.speed_mean_kmh,1)} km/h`:'—',fin(o?.speed_max_kmh)?`picco ${num(o.speed_max_kmh,0)} km/h`:'']}],
    ['speed_max',{title:'Velocità massima',icon:'gauge',group:'Guida',f:(s,o)=>[fin(s?.speed_max_kmh??o?.speed_max_kmh)?`${num(s?.speed_max_kmh??o?.speed_max_kmh,0)} km/h`:'—','']}],
    ['rpm',{title:'Regime medio',icon:'pulse',group:'Guida',f:(s,o)=>[fin(o?.rpm_mean)?`${num(o.rpm_mean,0)} giri`:'—',fin(o?.rpm_max)?`picco ${num(o.rpm_max,0)}`:'']}],
    ['fuel',{title:'Litri consumati',icon:'fuel',group:'Consumi',f:(s,o)=>[fin(o?.fuel?.liters)?`${num(o.fuel.liters,2)} L`:'—','stima del tuo modello']}],
    ['l100',{title:'Consumo medio',icon:'fuel',group:'Consumi',f:(s,o,t)=>{const v=o?.fuel?.l_per_100km??t?.l_per_100km;return [fin(v)?`${num(v,1)} L/100 km`:'—',fin(o?.fuel?.peak_l_per_100km)?`picco ${num(o.fuel.peak_l_per_100km,1)}`:'stima'];}}],
    ['l_per_h',{title:'Consumo orario',icon:'clock',group:'Consumi',f:(s,o)=>[fin(o?.fuel?.liters)&&o?.duration_seconds>0?`${num(o.fuel.liters/(o.duration_seconds/3600),2)} L/h`:'—','media del viaggio']}],
    ['fuel_coverage',{title:'Copertura consumi',icon:'list',group:'Consumi',f:(s,o)=>[fin(o?.fuel?.coverage_percent)?`${num(o.fuel.coverage_percent,0)} %`:'—','durata con stima valida',fin(o?.fuel?.coverage_percent)?Number(o.fuel.coverage_percent):null]}],
    ['maneuvers',{title:'Manovre',icon:'gforce',group:'Manovre',f:s=>[String(s?.maneuvers?.total??'—'),`${strongAll(s)} forti`]}],
    ...[manTile('brakes','Frenate','down','BRAKING'),manTile('accels','Accelerazioni','up','ACCELERATION'),manTile('steers','Sterzate','sliders','STEERING'),manTile('jerks','Strattoni','bolt','JERK')],
    ['maneuvers_100km',{title:'Manovre ogni 100 km',icon:'route',group:'Manovre',f:s=>[fin(s?.distance_km)&&s.distance_km>0?num((s.maneuvers?.total??0)/s.distance_km*100,0):'—','']}],
    ['incomplete',{title:'Manovre incomplete',icon:'wifioff',group:'Manovre',f:s=>[String(s?.maneuvers?.data_incomplete??'—'),`${s?.maneuvers?.missed_samples??0} campioni persi`]}],
    ['score',{title:'Punteggio di guida',icon:'star',group:'Qualità',f:s=>{const v=s?.maneuvers?.score??s?.drive_score?.score;return [fin(v)?num(v,0):'—',fin(v)?'su 100':(s?.drive_score?.reason||s?.score_v2?.label||'Non valutabile'),fin(v)?Number(v):null,fin(v)?(v>=75?'ok':v>=50?'warn':'bad'):null];}}],
    ['coverage',{title:'Copertura dati',icon:'check',group:'Qualità',f:s=>[fin(s?.coverage_percent)?`${num(s.coverage_percent,0)} %`:'—','durata con dati osservati',fin(s?.coverage_percent)?Number(s.coverage_percent):null]}],
    ['observed',{title:'Tempo osservato',icon:'clock',group:'Qualità',f:s=>[fin(s?.observed_seconds)?M.duration(s.observed_seconds/60):'—','']}],
    ['observations',{title:'Osservazioni',icon:'list',group:'Qualità',f:s=>[num(s?.observations,0),'']}],
    ['can',{title:'Dati CAN',icon:'signal',group:'Qualità',f:s=>[s?(s.has_can?'Osservati':'Assenti'):'—',s?.capture_status?String(s.capture_status).replace(/_/g,' '):'']}]]);

  // Dati di un viaggio (riepilogo + panoramica): le stesse letture della mappa (store.shared), un minuto in memoria se riuscite.
  // `err` = perché una delle due non è arrivata: le schede lo dicono invece di sembrare un viaggio senza dati.
  function tripData(id){
    const dev=encodeURIComponent(store.device),base=`/driving/devices/${dev}/trips/${id}`;
    return Promise.all([store.shared(`${base}/detail`),store.shared(`${base}/overview`)]).then(([d,o])=>({s:d.ok?{...d.value,...(d.value.statistics||{})}:null,o:o.ok?o.value:null,t:store.trip(id),
      err:(!d.ok?d.error:!o.ok?o.error:null)?.message||null}));
  }
  const lastTripId=()=>[...store.allTrips()].sort((a,b)=>b.start_ms-a.start_ms)[0]?.trip_id??null;

  /** Scheda KPI di un viaggio: segue il viaggio aperto (`ctx.tripId`) oppure l'ultimo viaggio. */
  function tripTile(ctx,id){
    const d=TRIP_TILES[id],follow=!!ctx.tripId,el=B.tile({tile:`k-${id}`,icon:d.icon,label:d.title});
    let shown=null,token=0;
    async function load(){
      const tid=follow?ctx.tripId():lastTripId();if(tid==null||!store.device){el.set('—',follow?'scegli un viaggio':'nessun viaggio');return;}
      const my=++token;shown=tid;const data=await tripData(tid);if(my!==token)return;
      const [v,note,pct,tone]=d.f(data.s,data.o,data.t),lost=v==='—'&&data.err;
      el.set(v,lost?`Non arrivato: ${data.err}`:note||(follow?'':'ultimo viaggio'),pct??null,tone??null);
    }
    return {el,show:load,setTrip(){load();},update(what){if(!follow&&(what==='summary')&&lastTripId()!==shown)load();}};
  }

  // ---- Manovre per tipo (ciambella) e Andamenti del viaggio ----------------------------------------------------------------------------------------------------
  function typesCard(ctx){
    const el=B.card({title:'Manovre per tipo',icon:'gforce'});const NAMES={BRAKING:'Frenate',ACCELERATION:'Accelerazioni',STEERING:'Sterzate',JERK:'Strattoni'};let token=0;
    async function load(){
      const tid=ctx.tripId();if(tid==null){B.fill(el,empty('route','Scegli un viaggio.'));return;}
      const my=++token,{s,err}=await tripData(tid);if(my!==token)return;
      if(!s){B.fill(el,empty('wifioff',`Manovre non disponibili: ${err||'nessuna risposta'}`));return;}
      const parts=Object.keys(NAMES).map((k,i)=>({label:NAMES[k],value:BY(s,k),color:charts.colorOf(i)})).filter(p=>p.value>0);
      B.fill(el,parts.length?B.chart(h('div.row.wrap',{style:{gap:'18px',alignItems:'center'}},charts.donut({parts,size:130,stroke:18,center:String(s.maneuvers.total)}),charts.legend(parts.map(p=>[`${p.label}: ${p.value}`,p.color])))):empty('check','Nessuna manovra in questo viaggio.'));
    }
    return {el,show:load,setTrip:load};
  }
  // ---- Freni del viaggio (WI-151): dalla pressione del cilindro maestro, un campione al secondo ---------------------------------------------------------------
  function brakesCard(ctx){
    const el=B.card({title:'Freni',icon:'down'});let token=0;
    async function load(){
      const tid=ctx.tripId();if(tid==null||!store.device){B.fill(el,empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,empty('wifioff',`Freni non disponibili: ${err||'nessuna risposta'}`));return;}
      const b=o.brake;
      if(!b||b.status!=='measured'){B.fill(el,empty('down','La pressione dei freni non è arrivata in questo viaggio.'));return;}
      if(!b.applications){B.fill(el,empty('check','Nessuna frenata in marcia registrata.'),B.foot(`${num(b.observed_km,1)} km osservati`));return;}
      const t=b.applications,parts=[['a',b.gentle,'dolci'],['b',b.firm,'decise'],['c',b.hard,'forti']];
      B.fill(el,B.facts([['Frenate',String(t),b.per_100km!=null?`${num(b.per_100km,0)} ogni 100 km`:null],['Dolci',b.gentle_percent!=null?`${b.gentle_percent} %`:'—','picco sotto 10 bar'],
        ['Picco',`${num(b.peak_bar,0)} bar`,b.peak_p90_bar!=null?`9 frenate su 10 entro ${num(b.peak_p90_bar,0)} bar`:null],['Tempo sul freno',b.braking_percent!=null?`${num(b.braking_percent,1)} %`:'—','del tempo in movimento']]),
        h('span.stackbar',{'aria-label':parts.map(p=>`${p[1]} ${p[2]}`).join(', ')},parts.map(([k,n])=>h(`i.stackbar__${k}`,{style:{flex:String(n/t)}}))),
        h('span.legend',h('span',h('i.lg-a'),`Dolci ${b.gentle}`),h('span',h('i.lg-b'),`Decise ${b.firm}`),h('span',h('i.lg-c'),`Forti ${b.hard}`)),
        B.foot('Un campione al secondo: i picchi veri sono un po’ più alti.'));
    }
    return {el,show:load,setTrip:load};
  }
  const SPEED_WIRE=1,RPM_WIRE=2,PEDAL_WIRE=7;
  function trendsCard(ctx){
    const body=B.slot(),metric={v:'speed'},META={speed:['Velocità','km/h',SPEED_WIRE],rpm:['Giri motore','giri',RPM_WIRE],pedal:['Acceleratore','%',PEDAL_WIRE]};
    const seg=W.segmented(Object.entries(META).map(([k,m])=>[k,m[0]]),'speed',v=>{metric.v=v;paint();});
    // tutti i valori, insieme e ingranditi, stanno nella scheda Grafici del viaggio (GUI-100)
    const more=W.h('a.btn.btn--soft.btn--sm',{href:'#',onclick(e){e.preventDefault();const tid=ctx.tripId?.();if(tid!=null)location.replace(ctx.href(`trips/${tid}/charts`));}},'Tutti i grafici');
    const el=B.card({title:'Andamenti',icon:'chart',action:ctx.href?more:null},seg,body);let series=null,token=0,loadingFor=null;
    function paint(){
      if(!series){return;}
      const [label,unit,wire]=META[metric.v],pts=series[wire]||[];
      if(pts.length<2){B.fill(body,empty('pulse',`Nessun dato di ${label.toLowerCase()} in questo viaggio.`));return;}
      const N=90,step=Math.max(1,Math.floor(pts.length/N)),vals=[],labs=[];
      for(let i=0;i<pts.length;i+=step){const chunk=pts.slice(i,i+step);vals.push(chunk.reduce((a,p)=>a+p.v,0)/chunk.length);labs.push(Math.round(pts[i].t/60000)%1===0&&(i/step)%Math.ceil(N/5)===0?`${Math.round(pts[i].t/60000)} min`:'');}
      B.fill(body,B.chart(charts.lineChart({series:[{values:vals,fill:true}],labels:labs,width:wide(ctx)?640:340,height:210,unit:x=>num(x,0)})),B.foot(`${label} (${unit}) lungo il viaggio`));
    }
    const wide=c=>c.mode==='desktop';
    async function load(){
      const tid=ctx.tripId();if(tid==null||!store.device){B.fill(body,empty('route','Scegli un viaggio.'));return;}
      if(loadingFor===tid&&series)return;loadingFor=tid;const my=++token;series=null;B.fill(body,B.skeleton(180));
      const base=`/driving/devices/${encodeURIComponent(store.device)}/trips/${tid}/replay`,out={},dur=store.trip(tid)?.duration_min!=null?store.trip(tid).duration_min*60000:36e5;
      let cursor=null,pages=0;
      do{
        const q=new URLSearchParams({from_ms:0,to_ms:Math.ceil(dur)+60000,limit:'2000'});if(cursor)q.set('cursor',cursor);
        const r=await W.settle(W.get(`${base}?${q}`));if(my!==token)return;if(!r.ok){B.fill(body,empty('pulse',`Andamenti non disponibili: ${r.error.message}`));return;}
        for(const row of r.value.items||[])for(const s of row.signals||[])if(s.value!=null&&Number.isFinite(Number(s.value)))(out[s.signal]=out[s.signal]||[]).push({t:Number(s.t_ms??row.t_ms),v:Number(s.value)});
        cursor=r.value.next_cursor;pages++;
      }while(cursor&&pages<5);
      series=out;paint();
    }
    return {el,show:load,setTrip:load};
  }

  // ---- catalogo ------------------------------------------------------------------------------------------------------------------------------------------------------
  function catalog(){
    const c={};
    for(const [id,d] of Object.entries(LIVE))c[id]={title:d.title,icon:d.icon,about:d.about,group:'Veicolo e dispositivo',build:()=>liveCard(d.title,d.icon,d.draw)};
    c['d-device']={title:'Dispositivo e connessione',icon:'antenna',about:'Quale dispositivo, se è in diretta, ultimo dato',group:'Veicolo e dispositivo',build:deviceCard};
    c['s-system']={title:'Stato del sistema',icon:'server',about:'Controlli di salute in sintesi',group:'Sistema',build:systemCard};
    c['s-chart']={title:'Andamento',icon:'chart',about:'Un segnale a scelta negli ultimi 60 secondi',kind:'chart',group:'Dati',build:trendLive};
    c['s-signals']={title:'Tutti i segnali',icon:'signal',about:'Ogni segnale ricevuto, con ricerca',group:'Dati',build:signalsCard};
    return c;
  }
  /** Le schede KPI del viaggio, per Auto/Live (ultimo viaggio) o per il dettaglio (viaggio aperto, `ctx.tripId`). */
  function tripCatalog(){
    const c={};
    for(const [id,d] of Object.entries(TRIP_TILES))c[`k-${id}`]={title:d.title,icon:d.icon,about:`Viaggio · ${d.group}`,group:`Viaggio · ${d.group}`,build:ctx=>tripTile(ctx,id)};
    return c;
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{cards:{catalog,tripCatalog,typesCard,trendsCard,brakesCard,TRIP_TILES,tripData,lastTripId}});
})(globalThis);
