/* Presentation of existing API values. No DBC decoding or wire conversion. */
(function (root) {
  'use strict';
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const LIVE_DEVICE_TIMEOUT_MS = 2000;
  function formatDuration(milliseconds) {
    let ms;
    try {
      if(typeof milliseconds==='bigint')ms=milliseconds;
      else if(typeof milliseconds==='string'&&/^\d+$/.test(milliseconds))ms=BigInt(milliseconds);
      else if(finite(milliseconds)&&milliseconds>=0)ms=BigInt(Math.floor(milliseconds));
      else return '—';
    }catch{return '—';}
    if(ms<0n)return '—';
    const seconds=ms/1000n,minutes=seconds/60n;
    const part=n=>`${n} ${n===1n?'secondo':'secondi'}`;
    if(seconds<60n)return part(seconds);
    if(minutes<60n)return `${minutes} min e ${part(seconds%60n)}`;
    return `${minutes/60n} h e ${minutes%60n} min`;
  }
  const QUALITY = ['non osservato','aggiornato','scaduto','fuori intervallo'];
  const SEMANTIC = {
    1:{label:'Regime motore',unit:'giri/min',category:'Motore e propulsione'},
    2:{label:'Velocità · proxy ruota ant. sx',unit:'km/h',category:'Velocita e regolazione'},
    4:{label:'Marcia · codice DBC',unit:'',category:'Trasmissione e marcia'},
    5:{label:'Pedale acceleratore',unit:'%',category:'Motore e propulsione'},
  };
  function quality(m, elapsed = 0, online = true) {
    const value = m && [1,2].includes(m.quality) && finite(m.value) ? m.value : null;
    const age = finite(m?.age_ms) && m.age_ms >= 0 ? m.age_ms + Math.max(0,elapsed) : null;
    // Frames sent only when they change (m.retained) stay valid while the ESP is online; the age is still shown.
    const fresh = value !== null && m.quality === 1 && online && age !== null && (age < 2000 || m.retained === true);
    return {value,raw:finite(m?.value)?m.value:null,age,fresh,
      label:m?.quality===1&&!fresh ? (!online?'ultima lettura · ESP offline':'scaduto') :
        m?.quality===2&&!online?'scaduto · ESP offline':QUALITY[m?.quality ?? 0]||'qualità sconosciuta'};
  }
  const dbc = (r,id,name) => r?.dbc_measurements?.find(m=>m.can_id===id&&m.signal_name===name);
  const semantic = (r,id) => r?.measurements?.find(m=>m.signal_id===id);
  const speed = r => semantic(r,2)||dbc(r,781,'P263_VehV_VPsvValWhlFrtL');
  function metric(r,name) {
    return {speed:speed(r),rpm:semantic(r,1)||dbc(r,520,'P000_Com_nEng'),
      temp:dbc(r,1458,'P146_Com_tEnvT'),fuel:dbc(r,1554,'INFO_NIV_CARB'),
      range:dbc(r,1326,'AUTONOMY_KM'),gear:semantic(r,4)||dbc(r,840,'P152_Gearbx_stGear')}[name];
  }
  // Marcia consigliata DEDOTTA da giri e velocità (la freccia GSI del quadro, 0x128, non è raccolta dal firmware). Soglie [D], non validate.
  const GEAR_ADVICE={upRpm:2500,downRpm:1200,minSpeedKmh:10,maxGear:6};
  function gearAdvice(gear,rpm,speedKmh,cfg=GEAR_ADVICE) {
    const g=Number.isInteger(gear)&&gear>=1&&gear<=cfg.maxGear?gear:null;
    if(g===null||!finite(rpm)||!finite(speedKmh))return {gear:g,advised:g,arrow:null};
    if(rpm>=cfg.upRpm&&g<cfg.maxGear)return {gear:g,advised:g+1,arrow:'up'};
    if(rpm<=cfg.downRpm&&speedKmh>=cfg.minSpeedKmh&&g>1)return {gear:g,advised:g-1,arrow:'down'};
    return {gear:g,advised:g,arrow:null};
  }
  function widgetMeasurement(record,name) {
    if(name.startsWith('battery_'))return batteryMeasurement(record,name);
    if(name==='gps')return gps(record?.gps).valid?{value:record.gps.sats_total,quality:1,age_ms:0}:null;
    if(name==='mobile'){
      const field=record?.mobile_network?.power;
      const power=mobile(record,new ObservationClock(),'sparkline',0,0,true).power;
      return power.fresh&&finite(field?.rssi_dbm)&&field.rssi_dbm<0&&['EXACT','AT_MOST','AT_LEAST'].includes(field.relation)?
        {value:field.rssi_dbm,quality:1,age_ms:0,relation:field.relation}:null;
    }
    return metric(record,name);
  }
  function twin(r,elapsed=0,online=true) {
    const s=quality(speed(r),elapsed,online),l=quality(dbc(r,1010,'LANE_DEPARTURE'),elapsed,online);
    // Trip38 SEQ1623..1646: user confirmed passenger door open for12s.
    // Driver/rear polarity is deliberately not inferred from this evidence.
    const passenger=quality(dbc(r,1042,'PASSENGER_DOOR'),elapsed,online);
    const status=dbc(r,1010,'STATUS'),q=quality(status,elapsed,online);
    const label=!status?'LKA · non osservato':status.quality===3&&status.value===4?
      'LKA · ACTIVE riportato, fuori intervallo':!q.fresh?`LKA · ${q.label}`:
      ({0:'LKA · non disponibile',1:'LKA · non selezionato',2:'LKA · selezionato',3:'LKA · autorizzato'}[status.value]||'LKA · stato non verificato');
    return {speed:s.value,driving:s.fresh&&s.value>0,stopped:s.fresh&&s.value===0,
      departure:s.fresh&&s.value>0&&l.fresh?({1:'right',2:'left'}[l.value]||null):null,
      lkaLabel:label,online,qualityLabel:s.label,
      doors:{passenger:passenger.fresh&&[0,1].includes(passenger.value)?passenger.value===1:null,driver:null,rear:null},
      lights:null,anchors:null};
  }
  const validGps = g => g?.fix_valid===true&&g.stale!==true&&finite(g.latitude)&&Math.abs(g.latitude)<=90&&finite(g.longitude)&&Math.abs(g.longitude)<=180;
  // Qualità GNSS 0..100: media pesata di più indicatori realmente ricevuti dal firmware, ridotta se il fix non è recente.
  // Gli indicatori assenti (es. HDOP non valido) escono dalla media invece di valere zero. Soglie scelte a tavolino [D], non tarate sul campo.
  const lerp=(x,points)=>{
    if(x<=points[0][0])return points[0][1];
    for(let i=1;i<points.length;i++)if(x<=points[i][0]){const [x0,y0]=points[i-1],[x1,y1]=points[i];return y0+(y1-y0)*(x-x0)/(x1-x0);}
    return points[points.length-1][1];
  };
  const CONSTELLATIONS=[['sats_gps','sats_gps_valid'],['sats_glo','sats_glo_valid'],['sats_bd','sats_bd_valid'],['sats_gal','sats_gal_valid']];
  function gpsQuality(g) {
    const parts=[],add=(id,weight,score,problem)=>parts.push({id,weight,score,problem});
    let ceiling=100;  // la precisione non può essere migliore dell'HDOP: molti satelliti non compensano una geometria cattiva
    if(finite(g.hdop)&&g.hdop>0&&g.hdop_valid!==false){const h=lerp(g.hdop,[[1,100],[2,85],[4,55],[8,20],[20,0]]);ceiling=h+30;add('hdop',40,h,'HDOP alto');}
    add('sats',30,lerp(g.sats_total,[[4,15],[6,45],[8,65],[12,90],[16,100]]),'pochi satelliti');
    add('mode',10,g.fix_mode===3?100:50,'solo fix 2D');
    if(finite(g.pdop)&&g.pdop>0&&g.pdop_valid!==false)add('pdop',10,lerp(g.pdop,[[1.5,100],[3,80],[6,45],[12,10]]),'PDOP alto');
    if(CONSTELLATIONS.some(([,flag])=>g[flag]===true)){
      const used=CONSTELLATIONS.filter(([field,flag])=>g[flag]===true&&g[field]>0).length;
      add('mix',10,used>=3?100:used===2?65:30,'poche costellazioni');
    }
    const age=finite(g.age_ms)&&g.age_ms>=0?g.age_ms:null,freshness=age===null?1:lerp(age,[[2000,1],[5000,0.6]]);
    const total=parts.reduce((s,p)=>s+p.weight,0);
    const score=Math.max(0,Math.min(100,Math.round(Math.min(ceiling,parts.reduce((s,p)=>s+p.weight*p.score,0)/total)*freshness)));
    const weakest=[...parts].sort((a,b)=>a.score-b.score)[0];
    const limit=freshness<0.9?'fix non recente':weakest&&weakest.score<60?weakest.problem:null;
    return {score,word:score>=80?'Ottimo':score>=60?'Buono':score>=40?'Discreto':'Scarso',limit,freshness,parts:parts.map(({id,score:s})=>({id,score:Math.round(s)}))};
  }
  const decimals=(v,d=2)=>v.toLocaleString('it-IT',{maximumFractionDigits:d});
  function gps(g,online=true) {
    const valid=validGps(g)&&[2,3].includes(g.fix_mode)&&Number.isInteger(g.sats_total)&&g.sats_total>=(g.fix_mode===3?4:3)&&g.sats_total<=255;
    const q=valid?gpsQuality(g):null;
    const extra=valid?`${finite(g.pdop)&&g.pdop>0&&g.pdop_valid!==false?` · PDOP ${decimals(g.pdop)}`:''}${q.limit&&q.score<70?` · limite: ${q.limit}`:''}`:'';
    return {valid,level:!valid?0:g.sats_total>=12?5:g.sats_total>=8?4:g.sats_total>=6?3:g.sats_total>=4?2:1,
      score:valid?q.score:0,word:valid?q.word:null,quality:q,
      label:valid?`Fix ${g.fix_mode}D`:g?.stale?'Fix GPS scaduto':validGps(g)&&g.fix_mode_valid===false?'Fix GPS (qualita non disponibile)':g?.fix_valid?'GPS incoerente':'Nessun fix',
      detail:valid?`${g.sats_total} satelliti usati · HDOP ${finite(g.hdop)&&g.hdop>0?decimals(g.hdop):'non disponibile'}${extra}${online?'':' · ultima lettura'}`:
        `GPS non disponibile${online?'':' · ESP offline'}`,muted:!online||g?.stale===true};
  }
  function interpolate(a,b,p) { p=Math.max(0,Math.min(1,p));return a+(b-a)*p*p*(3-2*p); }
  function uint(value) {
    if(typeof value!=='string'||!/^\d+$/.test(value))throw Error('Età uint64 non valida');
    const n=BigInt(value);if(n>18446744073709551615n)throw Error('Età uint64 oltre range');return n;
  }
  class ObservationClock {
    constructor(){this.anchors=new Map();}
    reset(){this.anchors.clear();}
    read(field,context,ttl=15000,elapsed=0,now=0,kind='power') {
      const o=field?.observation;let age=null,malformed=false;
      try{if(o?.has_observation)age=uint(o.age_ms)+BigInt(Math.max(0,Math.floor(elapsed)));}catch{malformed=true;}
      if(age!==null) {
        const key=`${context}:${o.observed_uptime_ms}`,old=this.anchors.get(kind);
        if(old?.key===key) {const advanced=old.age+BigInt(Math.max(0,Math.floor(now-old.now)));if(advanced>age)age=advanced;}
        this.anchors.set(kind,{key,age,now});
      } else this.anchors.delete(kind);
      const ttlMs=Number.isSafeInteger(ttl)&&ttl>0?ttl:15000;
      return {age,malformed,fresh:age!==null&&age<BigInt(ttlMs)&&!o?.invalidated&&o?.absence_reason==='AVAILABLE'};
    }
  }
  function observation(field,ttl=15000,elapsed=0){return new ObservationClock().read(field,'',ttl,elapsed);}
  const ABSENCE={NEVER_OBSERVED:'mai osservato',UNKNOWN_VALUE:'non disponibile',NOT_REPORTED:'non riportato',NOT_SUPPORTED:'non supportato',NO_SERVICE:'nessun servizio'};
  const ATTEMPT={NEVER:'mai eseguito',OK:'riuscito',ERROR:'errore AT',TIMEOUT:'timeout',LINK_LOST:'connessione persa',INVALID_RESPONSE:'risposta invalida',UNSUPPORTED:'non supportato'};
  function mobile(r,clock,context,elapsed,now,online) {
    const n=r?.mobile_network;
    const missing=!r?'in attesa':n?.absence_reason==='legacy_absent'||!n&&r.schema_version===3?'assente nel trip v3':'non fornito';
    const fields={};
    for(const kind of ['power','connection']) {
      const f=n?.present?n[kind]:null,o=f?.observation,a=clock.read(f,context,n?.ttl_ms,elapsed,now,kind);
      const hasValue=kind==='power'?finite(f?.rssi_dbm)&&f.rssi_dbm<0:['2G','3G','4G'].includes(f?.technology);
      const value=!o?.invalidated&&o?.has_observation&&!a.malformed&&hasValue ? kind==='power'?
        `${f.relation==='AT_MOST'?'≤':f.relation==='AT_LEAST'?'≥':''}${f.rssi_dbm} dBm`:f.technology:'—';
      const status=a.malformed?'dato invalido':!o?missing:o.invalidated?(ABSENCE[o.absence_reason]||'invalidato'):
        ABSENCE[o.absence_reason]||(a.fresh?'aggiornato':'scaduto');
      fields[kind]={...a,value,label:status,attempt:ATTEMPT[o?.attempt_status]||'non disponibile',
        ageText:a.age===null?'nessuna osservazione':formatDuration(a.age),
        muted:!online||!a.fresh};
    }
    const power=n?.power,rat=n?.connection?.technology,p=fields.power,c=fields.connection;
    let level=0,strength='Nessuna misura';
    if(p.value!=='—'&&c.value!=='—'&&finite(power?.rssi_dbm)) {
      const d=power.rssi_dbm;
      level=rat==='4G'?(d<=-95?1:d<-85?2:d<-75?3:d<=-65?4:5):(d<=-110?1:d<-100?2:d<-85?3:d<-70?4:5);
      if(power.relation!=='EXACT'&&!((power.relation==='AT_MOST'&&level===1)||(power.relation==='AT_LEAST'&&level===5)))level=0;
      strength=level?['','Molto debole','Debole','Discreto','Buono','Forte'][level]:'Limite RSSI';
    }
    // The bars show the signal power. The firmware reads power every ~10 s but the technology only every ~60 s (measured on boot 17751967263997920269), against a 15 s TTL:
    // a stale technology must not grey the bars, its age stays in the detail text.
    return {power:p,connection:c,level,strength,muted:p.muted,
      label:`${c.value} · ${p.value}`,detail:`${strength} · RSSI ${p.label}, età ${p.ageText} · rete ${c.label}, età ${c.ageText} · tentativo RSSI ${p.attempt}, rete ${c.attempt}${online?'':' · ESP offline'}`};
  }
  function format(m,meta={}) {
    if(!m||m.quality===0||!finite(m.value))return '—';
    const choice=meta.choices?.[String(m.value)];
    if(choice!==undefined)return `${m.value} · ${choice}`;
    if(!meta.unit&&['enum','flag','campo discreto'].includes(meta.classification))return `codice ${m.value}`;
    return new Intl.NumberFormat('it-IT',{maximumFractionDigits:2}).format(m.value);
  }
  // Serbatoio: la percentuale è quella dell'auto (0x54E FILTERED_FUEL_LEVEL, PSA-RE AEE2010.full).
  // I litri vengono dal galleggiante 0x612 INFO_NIV_CARB (passo 0,5 L); se 0x54E manca o non è
  // valido la percentuale è derivata come litri ÷ capacità.
  const DEFAULT_TANK_L=44; // serbatoio dell'auto, confermato dall'utente
  function fuelLevel(record,elapsed=0,online=true,capacity=DEFAULT_TANK_L) {
    const m=metric(record,'fuel'),q=quality(m,elapsed,online);
    const pm=dbc(record,1358,'FILTERED_FUEL_LEVEL'),pq=quality(pm,elapsed,online);
    const tank=finite(capacity)&&capacity>0?capacity:DEFAULT_TANK_L;
    const liters=q.value!==null&&q.value>=0&&q.value<=127?q.value:null;
    const over=liters!==null&&liters>tank;
    const measured=pq.value!==null&&pq.value>=0&&pq.value<=100?Math.round(pq.value):null;
    const percent=measured!==null?measured:liters===null?null:Math.min(100,Math.round(liters/tank*100));
    const fresh=measured!==null?pq.fresh:q.fresh,age=measured!==null?pq.age:q.age;
    const stale=measured!==null?pq.label:q.label;
    return {liters,percent,fresh,over,tank,age,measured:measured!==null,
      label:percent===null?(m||pm?'Valore non valido o non disponibile':'In attesa di INFO_NIV_CARB · 0x612'):
        `${measured!==null?'Percentuale auto · 0x54E':'Galleggiante · 0x612'}${fresh?'':` · ${stale}`}${over?' · oltre la capacità impostata':''}`};
  }
  // Titolo automatico in base all'ora locale di avvio del viaggio.
  function dayPart(date) {
    const hour=date.getHours();
    return hour>=5&&hour<12?'Mattutino':hour>=12&&hour<18?'Pomeridiano':hour>=18&&hour<22?'Serale':'Notturno';
  }
  function defaultTripTitle(startMs) {
    const date=new Date(startMs);
    return finite(startMs)&&!Number.isNaN(date.getTime())?`Percorso ${dayPart(date)}`:'Percorso';
  }
  // Cinture, sportelli, luci, corsie, velocità e posizione: stessa lettura per la Live e per il replay del viaggio.
  // I segnali letti qui sono elencati anche in backend/trip_replay.py (VEHICLE_SIGNALS).
  // Pressione del freno (0x3CD, cilindro maestro, WI-155). Il DBC del repo porta il valore grezzo (fattore 1): scala PSA-RE come
  // backend/driving/brake_usage.py (0,1 bar, −55, 0xFFF non valido, massimo 354,4). Sotto zero è il riposo del sensore: 0 bar.
  // Soglie uguali al backend (rilasciato < 2 bar, dolce < 10, forte da 25); il 100 % è fullBar, una frenata ben più forte del p99 reale (42 bar).
  const BRAKE={invalidRaw:0xFFF,maxBar:354.4,onBar:2,gentleBar:10,hardBar:25,fullBar:50};
  function brakePressureBar(raw){
    if(!finite(raw)||raw===BRAKE.invalidRaw)return null;
    const bar=Math.round((raw*.1-55)*10)/10;
    return bar>BRAKE.maxBar||bar<-55?null:Math.max(0,bar);
  }
  /** {bar, percent 0-100, level off|gentle|firm|hard} o null senza dato. */
  function brakeReading(bar){
    if(bar===null||bar===undefined||!finite(bar))return null;
    const level=bar<BRAKE.onBar?'off':bar<BRAKE.gentleBar?'gentle':bar<BRAKE.hardBar?'firm':'hard';
    return {bar,percent:Math.round(Math.min(100,Math.max(0,bar/BRAKE.fullBar*100))),level};
  }
  function vehicleSignals(r,elapsed=0,online=true) {
    // Front belts: codes confirmed by the user; other codes remain unknown.
    const belt=name=>{
      const q=quality(dbc(r,1394,name),elapsed,online);
      if(q.raw===null)return 'Non disponibile';
      const state=q.value===1?'Non inserita':q.value===2?'Inserita':null;
      if(state)return `${state}${q.fresh?'':` · ${q.label}`}`;
      return `Non disponibile${q.raw===null?'':` · codice ${q.raw}${[1,2].includes(q.raw)?'':' non definito'}`}${q.label==='non osservato'?'':` · ${q.label}`}`;
    };
    // 0x412 DOORS_STATUS (5 bit, bit a 1 = aperto): 1 guida, 2 passeggero, 4 posteriore sx, 8 posteriore dx, 16 bagagliaio.
    const doorsQ=quality(dbc(r,1042,'DOORS_STATUS'),elapsed,online),doorMask=Number.isInteger(doorsQ.value)?doorsQ.value:null;
    const door=bit=>doorMask===null?'Non disponibile':`${doorMask&bit?'Aperto':'Chiuso'}${doorsQ.fresh?'':` · ${doorsQ.label}`}`;
    // Luci: stati da PSA-RE e DBC. Frecce: vedi sotto. Stop: pedale freno 0x412.
    const lightOf=(id,name,on,off)=>{const q=quality(dbc(r,id,name),elapsed,online);if(q.value===null||!Number.isInteger(q.value))return 'Non disponibile';return `${q.value===1?on:off}${q.fresh?'':` · ${q.label}`}`;};
    // Fonte primaria 0x612 CDE_CLG_ET_HDC (byte 2 bit 7-6, PSA-RE TURN_INDICATOR_SWITCH_REQUEST; verificato su veicolo, trip 12): 1 sinistra,
    // 2 destra, 3 non valido. È la leva, quindi le quattro frecce (emergenza) non compaiono. 0x452 TURN_SIGNAL_STATUS è solo un ripiego:
    // sulla 208 non è mai stato osservato.
    const stalkQ=quality(dbc(r,1554,'CDE_CLG_ET_HDC'),elapsed,online),useStalk=stalkQ.value!==null;
    const turnQ=useStalk?stalkQ:quality(dbc(r,1106,'TURN_SIGNAL_STATUS'),elapsed,online);
    const turnName=(useStalk?{0:'Spente',1:'Sinistra',2:'Destra'}:{0:'Spente',1:'Destra',2:'Sinistra',3:'Emergenza'})[turnQ.value];
    const lights={low:lightOf(1554,'ETAT_FEUX_CROIST','Accesi','Spenti'),high:lightOf(1554,'ETAT_FEUX_ROUTE','Accesi','Spenti'),
      turn:turnName?`${turnName}${turnQ.fresh?'':` · ${turnQ.label}`}`:'Non disponibile',stop:lightOf(1042,'P013_MainBrake','Accesi','Spenti'),reverse:lightOf(1394,'REVERSE_STATUS','Accesi','Spenti')};
    // Linee di corsia dalla telecamera. Distanza dal centro auto: sinistra positiva, destra negativa.
    // Ruota = carreggiata 1,50 m / 2 + pneumatico 205 mm / 2: la distanza mostrata è dal fianco dello pneumatico.
    const WHEEL_SIDE_M=.8525,LINE_NAMES={1:'Continua',2:'Tratteggiata',3:'Doppia continua',5:'Bordo strada',6:'Barriera'};
    // Forma della linea (curvatura 1/m, derivata 1/m², angolo gradi): solo se freschi e nel campo documentato; i codici «non valido» e «predefinito» sono
    // fuori campo e arrivano con qualità non valida, quindi diventano null. Positivi = verso sinistra (verificato sul GPS, ADR-0096).
    const lane=(id,distance,kind,valid,curvatureName,rateName,headingName)=>{
      const d=quality(dbc(r,id,distance),elapsed,online),t=quality(dbc(r,id,kind),elapsed,online),v=quality(dbc(r,id,valid),elapsed,online);
      const shape=(name,perUnit)=>{const q=quality(dbc(r,id,name),elapsed,online);return q.fresh&&d.fresh?Math.round(q.value*perUnit)/perUnit:null;};
      const curvature=shape(curvatureName,1e5),curvatureRate=shape(rateName,1e6),heading=shape(headingName,10);
      const m=d.fresh?d.value:null,gap=m===null?null:Math.abs(m)-WHEEL_SIDE_M,type=t.fresh&&LINE_NAMES[t.value]?t.value:0;
      const where=gap===null?'':gap<=0?' · sulla linea':` · ${new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2}).format(gap)} m`;
      return {distance:m,type,curvature,curvatureRate,heading,valid:m!==null&&v.fresh&&v.value===1,name:LINE_NAMES[type]||'Non determinata',where:where.replace(' · ',''),text:m===null?'Non disponibile':`${LINE_NAMES[type]||'Non determinata'}${where}`};
    };
    const lanes={left:lane(1067,'DISTANCE_TO_LEFT_LINE','LEFT_LINE_TYPE','LEFT_LINE_VALIDITY_LKA','LEFT_LINE_ESTIMATED_CURVATURE','LEFT_LINE_CURVATURE_DERIVATIVE','LEFT_LINE_HEADING_ANGLE'),right:lane(1099,'DISTANCE_TO_RIGHT_LINE','RIGHT_LINE_TYPE','RIGHT_LINE_VALIDITY_LKA','RIGHT_LINE_ESTIMATED_CURVATURE','RIGHT_LINE_CURVATURE_DERIVATIVE','RIGHT_LINE_HEADING_ANGLE'),
      leftOuter:lane(1035,'SECONDARY_LEFT_LINE_DISTANCE','SECONDARY_LEFT_LINE_TYPE','SECONDARY_LEFT_LINE_LKA_STATUS'),rightOuter:lane(1035,'SECONDARY_RIGHT_LINE_DISTANCE','SECONDARY_RIGHT_LINE_TYPE','SECONDARY_RIGHT_LINE_LKA_STATUS')};
    // Angolo del volante (0x305, gradi, positivo = a sinistra come la curvatura delle linee, verificato sui dati). Il decoder segna fuori campo oltre ±780
    // e il codice «non valido» 0x7FFF: quel valore non arriva qui. Arrotondato a 0,5°: il resto è rumore del sensore.
    const steerQ=quality(dbc(r,773,'ANGLE'),elapsed,online),steeringDeg=steerQ.fresh?Math.round(steerQ.value*2)/2:null;
    const brakeQ=quality(dbc(r,973,'BRAKE_PRESSURE'),elapsed,online),brakeBar=brakeQ.fresh?brakePressureBar(brakeQ.value):null;
    const motion=quality(speed(r),elapsed,online);
    // Longitudinal acceleration measured by the ABS (0x38D, m/s2, + = accelerating). The DBC range ends at 6.32: that raw value is «not available».
    const accelQ=quality(dbc(r,909,'ACCEL_LONGI_ROUES'),elapsed,online),accelMs2=accelQ.fresh&&Math.abs(accelQ.value)<6.3?Math.round(accelQ.value*100)/100:null;
    // Velocità delle quattro ruote (0x30D, km/h): servono tutte e quattro fresche, altrimenti il modello usa la velocità unica.
    const q=m=>quality(m,elapsed,online);
    const wq=[q(dbc(r,781,'P263_VehV_VPsvValWhlFrtL')),q(dbc(r,781,'P264_VehV_VPsvValWhlFrtR')),q(dbc(r,781,'P265_VehV_VPsvValWhlBckL')),q(dbc(r,781,'P266_VehV_VPsvValWhlBckR'))];
    const wheelSpeeds=wq.every(q=>q.fresh&&q.value>=0&&q.value<300)?{LF:wq[0].value,RF:wq[1].value,LB:wq[2].value,RB:wq[3].value}:null;
    // Interventi di stabilità: ESP 0x34D bit 6 (P147) o bit 52 (P353), trazione 0x34D bit 50 (P352), ABS 0x50D bit 5 (P351). true/false solo con dato fresco, altrimenti null.
    const flag=(...list)=>{const ok=list.filter(x=>x.fresh&&(x.value===0||x.value===1));return ok.length?ok.some(x=>x.value===1):null;};
    const assist={esp:flag(q(dbc(r,845,'P147_Com_bESPIntvActv')),q(dbc(r,845,'P353_StbIntv_bESPExclvIntvActv'))),tcs:flag(q(dbc(r,845,'P352_StbIntv_bTCSIntvActv'))),abs:flag(q(dbc(r,1293,'P351_Com_bABSIntvActv')))};
    // Posizione e direzione esatte (non arrotondate come `position`) per gli edifici della mappa: solo con fix valido e dato non scaduto.
    const course=r?.gps?.course_deg,geo=online&&validGps(r?.gps)?{lon:r.gps.longitude,lat:r.gps.latitude,heading:finite(course)&&course>=0&&course<=360?course%360:null}:null;
    return {steeringDeg,brakeBar,accelMs2,wheelSpeeds,assist,geo,driverBelt:belt('DRIVER_SEATBELT'),passengerBelt:belt('PASSENGER_SEATBELT'),
      doors:{driver:door(1),passenger:door(2),rearLeft:door(4),rearRight:door(8),trunk:door(16)},lights,lanes,speedKmh:motion.fresh?motion.value:null,
      // Solo per il sole: arrotondata, così gli spostamenti minimi non ridisegnano nulla.
      position:validGps(r?.gps)?{lat:Math.round(r.gps.latitude*10)/10,lon:Math.round(r.gps.longitude*10)/10}:null};
  }
  function currentTrip(snapshot,elapsed=0,online=true) {
    const r=snapshot?.publish,c=snapshot?.current_trip;
    const same=!!c&&String(c.boot_id)===String(snapshot.boot_id)&&c.trip_number===snapshot.trip_number&&
      (!snapshot.device_id||c.device_id===snapshot.device_id);
    const pending=!same||c.loading===true,fuel=same?c.fuel_estimate:null;
    const estimated=!pending&&fuel?.model==='user_puretech_warm_v1'&&fuel.status==='estimated'&&finite(fuel.liters)&&fuel.liters>=0;
    let fuelAge=Infinity;
    try{fuelAge=Number(uint(c.uptime_ms)-uint(fuel.observation_uptime_ms))+Math.max(0,elapsed);}catch{}
    const fuelFresh=estimated&&finite(fuel.rate_lh)&&fuelAge>=0&&fuelAge<2000&&online;
    const number=value=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:2}).format(value);
    const distance=!pending&&finite(c.distance?.value_m)?c.distance.value_m/1000:null;
    const rawDistance=quality(dbc(r,909,'DISTANCE_ROUES'),elapsed,online);
    let duration='—';
    try {
      let ms=uint(same?c.uptime_ms:'');
      // Only advance an observation received online, stopping at the Live TTL.
      if(snapshot.online&&finite(elapsed))ms+=BigInt(Math.floor(Math.max(0,Math.min(LIVE_DEVICE_TIMEOUT_MS,elapsed))));
      duration=formatDuration(ms);
    }catch {}
    const driveMode=quality(dbc(r,1390,'DRIVER_SELECTED_DRIVE_MODE'),elapsed,online);
    const modeNames={0:'NORMAL',1:'SPORT',2:'ECO'};
    const selectedMode=driveMode.value===null?undefined:modeNames[driveMode.value];
    // Senza nome salvato (trip_name null) il titolo dipende dalla fascia oraria di avvio.
    let startMs=NaN;
    try{startMs=Number(snapshot.last_seen_ms)-Number(uint(c.uptime_ms));}catch{}
    const automatic=same&&c.trip_name===null;
    const title=same?(automatic?defaultTripTitle(startMs):typeof c.title==='string'?c.title:'Titolo non disponibile'):r?'Titolo in caricamento':'In attesa di trip';
    return {title,automatic,startMs,
      titleRef:same&&c.device_id?{deviceId:c.device_id,bootId:String(c.boot_id),tripNumber:c.trip_number}:null,
      pending,duration,durationLabel:online?'Uptime ESP · aggiornato':'Uptime ESP · ultima durata nota',
      distance,distanceFresh:rawDistance.fresh,distanceLabel:pending?'Recupero storico CAN…':distance===null?'DISTANCE_ROUES non disponibile':
        `Dal primo dato CAN · parziale${c.distance?.omitted_intervals?` · ${c.distance.omitted_intervals} intervalli omessi`:''}${rawDistance.fresh?'':` · ${rawDistance.label}`}`,
      fuelRate:estimated&&finite(fuel.rate_lh)?fuel.rate_lh:null,
      fuelRateLabel:pending?'Calcolo sui campioni ricevuti…':!estimated?'Stima in attesa di dati CAN sufficienti':fuelFresh?'Stima in tempo reale · modello utente':'Ultima stima nota',
      consumption:estimated?fuel.liters:null,consumptionL100:estimated&&finite(fuel.l_per_100km)?fuel.l_per_100km:null,fuelFresh,
      consumptionLabel:pending?'Calcolo sui campioni ricevuti…':!estimated?'Stima in attesa di dati CAN sufficienti':
        `Stima su ${number(fuel.observed_seconds)} s osservati${fuelFresh?` · ${number(fuel.rate_lh)} L/h`:' · ultima stima disponibile'}${finite(fuel.l_per_100km)?'':' · L/100 km non calcolabile (distanza e carburante non coprono lo stesso tempo)'}`,
      mode:selectedMode||'Non disponibile',modeLabel:`0x56E · DRIVER_SELECTED_DRIVE_MODE · ${driveMode.label}${driveMode.raw===3?' · codice 3 non definito':''}`,
      ...vehicleSignals(r,elapsed,online),
      origin:'Distanza CAN · 0x38D; carburante stimato da 0x208/0x468/0x38D · modello utente senza correzione temperatura, non validato fisicamente · cinture posteriori non disponibili',
      status:!r?'In attesa':!online?'Publish interrotto':pending?'Recupero storico':'Dati CAN'};
  }
  // Stato per il modello 3D, derivato dagli stessi testi mostrati nell'elenco: nessuna semantica in più.
  function carState(trip) {
    const belt=t=>/^Inserita/.test(t)?'on':/^Non inserita/.test(t)?'off':'unknown';
    const door=t=>/^Aperto/.test(t)?'open':/^Chiuso/.test(t)?'closed':'unknown';
    const doors=Object.fromEntries(Object.entries(trip.doors).map(([k,v])=>[k,door(v)]));
    const belts={driver:belt(trip.driverBelt),passenger:belt(trip.passengerBelt),rear:'unknown'};
    const names={driver:'porta guida',passenger:'porta passeggero',rearLeft:'porta posteriore sinistra',rearRight:'porta posteriore destra',trunk:'bagagliaio'};
    const opened=Object.keys(doors).filter(k=>doors[k]==='open').map(k=>names[k]);
    const known=Object.values(doors).some(v=>v!=='unknown');
    const staleText=t=>/offline|scadut|non osservato/i.test(t);
    const stale=[trip.driverBelt,trip.passengerBelt,...Object.values(trip.doors)].some(staleText);
    // Una luce si accende nel modello solo con un dato fresco: stale o assente resta spenta, mai «accesa per ipotesi».
    const lit=t=>/^Accesi/.test(t)&&!staleText(t)?'on':/^Spenti/.test(t)&&!staleText(t)?'off':'unknown';
    const source=trip.lights||{},turn=source.turn||'',turnFresh=!staleText(turn);
    const lights={low:lit(source.low||''),high:lit(source.high||''),stop:lit(source.stop||''),reverse:lit(source.reverse||''),left:turnFresh&&/^(Sinistra|Emergenza)/.test(turn),right:turnFresh&&/^(Destra|Emergenza)/.test(turn)};
    const beltWord=b=>({on:'inserita',off:'non inserita',unknown:'non disponibile'}[b]);
    const lanes=Object.fromEntries(Object.entries(trip.lanes||{}).map(([k,v])=>[k,{distance:v.distance,type:v.type,valid:v.valid,curvature:v.curvature??null,curvatureRate:v.curvatureRate??null,heading:v.heading??null}]));
    return {doors,belts,lights,lanes,steering:trip.steeringDeg??null,accel:trip.accelMs2??null,wheels:trip.wheelSpeeds??null,geo:trip.geo??null,assist:trip.assist??{esp:null,tcs:null,abs:null},speedKmh:trip.speedKmh??null,position:trip.position??null,stale,label:`Peugeot 208 GT. ${!known?'Stato sportelli non disponibile':opened.length?`Aperti: ${opened.join(', ')}`:'Sportelli e bagagliaio chiusi'}. Cintura guida ${beltWord(belts.driver)}, cintura passeggero ${beltWord(belts.passenger)}, cinture posteriori non disponibili.`};
  }
  // Stato del servizio: HTTP e MQTT sono distinti, così «degradato» non nasconde la causa.
  function backendStatus(h) {
    if(!h)return 'Backend non raggiungibile';
    const m=h.mqtt;
    if(!m)return h.status==='ok'?'Backend connesso':'Backend degradato';
    if(m.enabled===false)return h.status==='ok'?'Backend connesso · MQTT disattivato':'Backend degradato · MQTT disattivato';
    if(m.connected&&m.healthy)return 'Backend connesso · MQTT attivo';
    if(!m.connected){
      const failures=Number.isFinite(m.connect_failures)&&m.connect_failures>0?` (${m.connect_failures} ${m.connect_failures===1?'tentativo fallito':'tentativi falliti'})`:'';
      return failures?`Backend attivo · broker MQTT non raggiungibile${failures}`:'Backend attivo · connessione al broker MQTT in corso';
    }
    return 'Backend degradato · MQTT connesso con anomalie';
  }
  const BATTERY_FIELDS={battery_soc:'state_of_charge_pct',battery_voltage:'voltage_v',battery_rate:'rate_pct_per_hour'};
  function battery(record,elapsed=0,online=true) {
    const b=record?.battery;
    const base=b?.age_ms===null||b?.age_ms===undefined?null:Number(b.age_ms);
    const age=Number.isSafeInteger(base)&&base>=0?base+Math.max(0,elapsed):null;
    const fresh=!!b?.fresh&&age!==null&&age<b.ttl_ms&&online;
    const label=!b?.present?'Non disponibile':!b.has_observation?`Nessuna lettura · ${b.read_status}`:
      !online?'Ultima lettura · ESP offline':b.read_status!=='BATTERY_READ_OK'?`Ultima lettura · ${b.read_status}`:!fresh?'Scaduto':'Valido';
    const trend=fresh?({charging:'In carica (stima)',discharging:'In scarica (stima)',steady:'Stabile · stato carica sconosciuto'}[b.trend]||'Sconosciuto'):'Sconosciuto';
    return {fresh,age,label,trend,detail:`Sorgente alimentazione non rilevabile · caricatore non rilevabile${b?.low_soc_alert?' · allarme SOC basso memorizzato':''}${b?.voltage_high_alert?' · allarme tensione alta memorizzato':''}${b?.voltage_low_alert?' · allarme tensione bassa memorizzato':''}${b?.alert_asserted?' · allarme sensore':''}${b?.hibernate?' · sensore in ibernazione':''}`};
  }
  function batteryMeasurement(record,name) {
    const b=record?.battery,q=battery(record),value=b?.[BATTERY_FIELDS[name]];
    return b?.has_observation&&finite(value)?{value,quality:q.fresh?1:2,age_ms:q.age,ttl_ms:b.ttl_ms}:null;
  }
  // ESP32 + SIM7670G (wire v5 tag 27). Valori ESP validi finché l'ESP è online; i valori del modulo SIM hanno una propria freschezza (TTL 15 s).
  const RESET_REASONS={RESET_UNKNOWN:'Sconosciuto',RESET_POWERON:'Accensione',RESET_EXT:'Reset esterno',RESET_SW:'Riavvio software',RESET_PANIC:'Errore (panic)',RESET_INT_WDT:'Watchdog interrupt',RESET_TASK_WDT:'Watchdog task',RESET_WDT:'Watchdog',RESET_DEEPSLEEP:'Uscita da deep sleep',RESET_BROWNOUT:'Brownout (tensione bassa)',RESET_SDIO:'Reset SDIO',RESET_OTHER:'Altro'};
  function healthModem(h,kind,elapsed,online) {
    const f=h?.present?h.modem?.[kind]:null,o=f?.observation;
    const base=o?.age_ms===null||o?.age_ms===undefined?null:Number(o.age_ms);
    const age=Number.isSafeInteger(base)&&base>=0?base+Math.max(0,elapsed):null;
    const fresh=!!o?.fresh&&age!==null&&age<h.ttl_ms&&online;
    const label=!h?.present?'Non disponibile':!o?.has_observation?`Nessuna lettura · ${ATTEMPT[o?.attempt_status]||'non disponibile'}`:
      !online?'Ultima lettura · ESP offline':o.invalidated?'Invalidato · modem riavviato':!fresh?'Scaduto':'Valido';
    return {value:f?(kind==='supply'?f.volts:f.celsius):null,fresh,age,label,attempt:ATTEMPT[o?.attempt_status]||'non disponibile'};
  }
  function deviceHealth(record,elapsed=0,online=true) {
    const h=record?.device_health,present=!!h?.present;
    return {present,online,esp:present?h.esp:null,firmware:record?.firmware_version||h?.firmware_version||null,
      espLabel:!present?'Non disponibile':online?'Valido':'Ultima lettura · ESP offline',
      resetReason:present?(RESET_REASONS[h.esp.reset_reason]||h.esp.reset_reason):null,
      supply:healthModem(h,'supply',elapsed,online),temperature:healthModem(h,'temperature',elapsed,online)};
  }
  const api={BRAKE,brakePressureBar,brakeReading,vehicleSignals,carState,backendStatus,DEFAULT_TANK_L,fuelLevel,dayPart,defaultTripTitle,LIVE_DEVICE_TIMEOUT_MS,finite,formatDuration,QUALITY,SEMANTIC,quality,dbc,semantic,speed,metric,gearAdvice,GEAR_ADVICE,widgetMeasurement,battery,batteryMeasurement,deviceHealth,twin,currentTrip,validGps,gps,interpolate,uint,observation,ObservationClock,mobile,format};
  root.LiveModel=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
