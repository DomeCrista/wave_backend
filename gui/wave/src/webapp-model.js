/* Webapp per il telefono (WI-145): funzioni pure (testi, raggruppamenti, percorso, grafico) usate da webapp.js e dai test in Node. */
(function(root){
  'use strict';
  const it=options=>new Intl.NumberFormat('it-IT',options);
  const num=(v,digits=1)=>v==null||!Number.isFinite(v)?'—':it({minimumFractionDigits:digits,maximumFractionDigits:digits}).format(v);
  const eur=v=>v==null||!Number.isFinite(v)?'—':it({style:'currency',currency:'EUR'}).format(v);
  const pad=n=>String(n).padStart(2,'0');
  const clock=ms=>{const d=new Date(ms);return `${pad(d.getHours())}:${pad(d.getMinutes())}`;};
  const DAY=86400000;
  const midnight=ms=>{const d=new Date(ms);d.setHours(0,0,0,0);return d.getTime();};

  /** "adesso", "5 min fa", "3 h fa", "ieri alle 18:40", "12/11 alle 09:05". */
  function ago(ms,now){
    if(ms==null)return 'mai';
    const s=Math.max(0,Math.round((now-ms)/1000));
    if(s<60)return 'adesso';
    if(s<3600)return `${Math.round(s/60)} min fa`;
    if(midnight(ms)===midnight(now))return `${Math.round(s/3600)} h fa`;
    if(midnight(ms)===midnight(now)-DAY)return `ieri alle ${clock(ms)}`;
    const d=new Date(ms);return `${pad(d.getDate())}/${pad(d.getMonth()+1)} alle ${clock(ms)}`;
  }
  function duration(min){
    if(min==null||!Number.isFinite(min))return '—';
    const m=Math.round(min);return m<60?`${m} min`:`${Math.floor(m/60)} h ${pad(m%60)}`;
  }

  const WORD={ok:'TUTTO OK',info:'TUTTO OK',warning:'ATTENZIONE',critical:'PROBLEMA'};
  /** The big word, its level and the line under the car on the home screen. */
  function carStatus(car,system,now){
    const level=system?.overall?.level||'ok';
    const status={word:WORD[level]||'TUTTO OK',level:WORD[level]?level:'ok',line:'',driving:false};
    if(!car||car.last_seen_ms==null){status.line="Nessun dato dall'auto";return status;}
    if(car.driving&&car.trip){status.driving=true;status.line=`In viaggio da ${duration((now-car.trip.started_ms)/60000)}`;return status;}
    status.line=`${car.parking?'Parcheggiata':'Ferma'} · aggiornata ${ago(car.last_seen_ms,now)}`;
    return status;
  }
  function fuelTile(fuel){
    if(!fuel||(fuel.percent==null&&fuel.litres==null))return {value:'—',sub:'Livello non disponibile',percent:null};
    const parts=[];
    if(fuel.litres!=null)parts.push(`${num(fuel.litres,1)} L`);
    if(fuel.range_km!=null)parts.push(`${num(fuel.range_km,0)} km di autonomia`);
    return {value:fuel.percent!=null?`${num(fuel.percent,0)} %`:`${num(fuel.litres,1)} L`,sub:parts.join(' · ')||'Livello',percent:fuel.percent??null};
  }
  /** Apple Maps on iPhone/iPad (opens the Maps app), Google Maps elsewhere. */
  function mapsLink(lat,lon,ua){
    const q=`${Number(lat).toFixed(6)},${Number(lon).toFixed(6)}`;
    return /iPhone|iPad|Macintosh/.test(ua||'')?`https://maps.apple.com/?q=${encodeURIComponent('La mia auto')}&ll=${q}`:`https://www.google.com/maps/search/?api=1&query=${q}`;
  }
  const LEVEL_ORDER={overdue:0,soon:1,ok:2};
  function maintenanceTile(status){
    const items=(status?.items||[]).filter(i=>i.level in LEVEL_ORDER).sort((a,b)=>LEVEL_ORDER[a.level]-LEVEL_ORDER[b.level]||(b.progress||0)-(a.progress||0));
    const next=items[0];
    if(!next)return {value:'—',sub:'Nessuna scadenza',level:'ok'};
    const left=[];
    if(next.remaining_km!=null)left.push(next.remaining_km<0?`scaduto da ${num(-next.remaining_km,0)} km`:`tra ${num(next.remaining_km,0)} km`);
    if(next.remaining_days!=null)left.push(next.remaining_days<0?`scaduto da ${-next.remaining_days} giorni`:`tra ${next.remaining_days} giorni`);
    return {value:next.name,sub:left.join(' o ')||'in programma',level:next.level};
  }

  /** Trips newest first, grouped by day: Oggi, Ieri, then «lunedì 10 novembre». */
  function groupTrips(trips,now){
    const groups=[],today=midnight(now);
    for(const t of [...trips].sort((a,b)=>b.start_ms-a.start_ms)){
      const day=midnight(t.start_ms);
      const label=day===today?'Oggi':day===today-DAY?'Ieri':new Date(t.start_ms).toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long'});
      const last=groups[groups.length-1];
      if(last&&last.day===day)last.items.push(t);else groups.push({day,label,items:[t]});
    }
    return groups;
  }
  function tripRow(t){
    return {id:t.trip_id,title:t.title||'Viaggio',time:clock(t.start_ms),km:t.distance_km==null?'—':`${num(t.distance_km,1)} km`,
      duration:duration(t.duration_min),cost:t.cost==null?null:eur(t.cost),consumption:t.l_per_100km==null?null:`${num(t.l_per_100km,1)} L/100 km`};
  }

  /** SVG path of a trip (lon/lat paths) fitted in w×h with a margin; null without points. */
  function routePath(paths,w,h,margin=12){
    const pts=(paths||[]).flat().filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
    if(pts.length<2)return null;
    const lat0=pts.reduce((s,p)=>s+p[1],0)/pts.length,k=Math.cos(lat0*Math.PI/180);
    const xs=pts.map(p=>p[0]*k),ys=pts.map(p=>-p[1]);
    const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
    const scale=Math.min((w-2*margin)/Math.max(maxX-minX,1e-9),(h-2*margin)/Math.max(maxY-minY,1e-9));
    const ox=(w-(maxX-minX)*scale)/2,oy=(h-(maxY-minY)*scale)/2;
    const at=p=>[+(ox+(p[0]*k-minX)*scale).toFixed(1),+(oy+(-p[1]-minY)*scale).toFixed(1)];
    const d=(paths||[]).filter(path=>path&&path.length).map(path=>path.map((p,i)=>`${i?'L':'M'}${at(p).join(' ')}`).join('')).join('');
    return {d,start:at(pts[0]),end:at(pts[pts.length-1])};
  }
  /** Polyline points for a series with gaps (null), scaled to w×h with `max` at the top. */
  function linePoints(values,w,h,max){
    const n=values.length;if(!n||!(max>0))return [];
    const segments=[];let current=null;
    values.forEach((v,i)=>{
      if(v==null){current=null;return;}
      const x=n===1?w/2:i*(w/(n-1)),y=h-(v/max)*h;
      if(!current){current=[];segments.push(current);}
      current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return segments.map(s=>s.join(' '));
  }

  /** Live screen from a /live snapshot. `LM` = LiveModel (backend/static/live-model.js): the same readings and freshness rules as
   *  the desktop Live, nothing decoded here. `elapsed` = ms since the snapshot arrived. */
  const RPM_MAX=7000;
  const DOOR_NAMES={driver:'guida',passenger:'passeggero',rearLeft:'post. sx',rearRight:'post. dx',trunk:'bagagliaio'};
  function liveView(snapshot,LM,now,elapsed=0){
    const view={online:false,status:"Nessun dato dall'auto",speed:null,speedFresh:false,rpm:null,rpmPercent:0,gear:null,advice:null,advised:null,
      fuel:null,range:null,temp:null,trip:null,position:null,doors:null,belts:null,lights:null,motion:null};
    const r=snapshot?.publish;if(!r||!LM)return view;
    const online=!!snapshot.online,read=name=>LM.quality(LM.metric(r,name),elapsed,online);
    const speed=read('speed'),rpm=read('rpm'),temp=read('temp'),range=read('range'),gear=read('gear');
    const advice=LM.gearAdvice(gear.value,rpm.value,speed.value);
    const fuel=LM.fuelLevel(r,elapsed,online),trip=LM.currentTrip(snapshot,elapsed,online),gps=LM.gps(r.gps,online);
    let state=null;try{state=LM.carState(trip);}catch{state=null;}
    view.online=online;
    view.status=online?'In diretta':`Auto spenta · dati di ${ago(snapshot.last_seen_ms,now)}`;
    view.speed=speed.value==null?null:Math.round(speed.value);view.speedFresh=speed.fresh;
    view.rpm=rpm.value==null?null:Math.round(rpm.value);view.rpmPercent=rpm.value==null?0:Math.max(0,Math.min(100,rpm.value/RPM_MAX*100));
    view.gear=advice.gear;view.advice=advice.arrow;view.advised=advice.advised;
    view.fuel=fuel.percent==null?null:{percent:fuel.percent,liters:fuel.liters};
    view.range=range.value==null?null:Math.round(range.value);
    view.temp=temp.value==null?null:Math.round(temp.value*10)/10;
    view.trip={title:trip.title,duration:trip.duration,distanceKm:trip.distance,liters:trip.consumption,l100:trip.consumptionL100,rate:trip.fuelRate,mode:trip.mode};
    view.position=gps.valid?{lat:r.gps.latitude,lon:r.gps.longitude,course:r.gps.course_deg??null}:null;
    if(state){
      view.lights=state.lights||null;   // per le luci della 208 nella scheda «Auto» (GUI-064): stesse regole di freschezza della Live
      // per l'auto 3D che cammina nella scheda «Auto» (GUI-065): volante (gradi, + sinistra), velocità, accelerazione, quattro ruote, ESP/TCS/ABS; null = non fresco
      view.motion={steering:state.steering,speedKmh:state.speedKmh,accel:state.accel,wheels:state.wheels,assist:state.assist};
      const opened=Object.entries(state.doors||{}).filter(([,v])=>v==='open').map(([k])=>DOOR_NAMES[k]||k);
      const known=Object.values(state.doors||{}).some(v=>v!=='unknown');
      view.doors=!known?null:opened.length?`Aperte: ${opened.join(', ')}`:'Porte chiuse';
      const b=state.belts||{};
      view.belts=b.driver==='unknown'&&b.passenger==='unknown'?null:b.driver==='off'||b.passenger==='off'?
        `Cintura non allacciata: ${[b.driver==='off'?'guida':null,b.passenger==='off'?'passeggero':null].filter(Boolean).join(', ')}`:'Cinture allacciate';
    }
    return view;
  }

  /** 'day' | 'golden' (sun low) | 'dusk' (twilight) | 'night', from the sun's elevation in degrees. */
  const daylight=elevation=>!Number.isFinite(elevation)||elevation>=12?'day':elevation>=2?'golden':elevation>=-6?'dusk':'night';

  /** Home cards the user can add or remove (WI-145). `TILES[id]` = label and icon; `tileContent` = what the card shows from the data
   *  already loaded by the app. `helpers.forecastView` is CostsModel's (kept out of here so this file stays standalone). */
  const TILES={
    fuel:{label:'Carburante',glyph:'fa-gas-pump',about:'Livello, litri e autonomia'},
    park:{label:'Parcheggio',glyph:'fa-square-parking',about:"Dov'è parcheggiata, da aprire in Mappe"},
    month:{label:'Questo mese',glyph:'fa-wand-magic-sparkles',about:'Spesa prevista a fine mese'},
    maint:{label:'Manutenzione',glyph:'fa-wrench',about:'La prossima scadenza'},
    weekkm:{label:'Questa settimana',glyph:'fa-calendar-week',about:'Chilometri e viaggi da lunedì'},
    monthkm:{label:'Km del mese',glyph:'fa-road',about:'Chilometri e viaggi del mese'},
    consumption:{label:'Consumo medio',glyph:'fa-droplet',about:'Litri ogni 100 km, ultime settimane'},
    cost100:{label:'Costo ogni 100 km',glyph:'fa-euro-sign',about:'Stima sui viaggi recenti'},
    price:{label:'Prezzo medio',glyph:'fa-tag',about:'Quanto paghi la benzina al litro'},
    lastrefuel:{label:'Ultimo pieno',glyph:'fa-gas-pump',about:'Quando, quanti litri e quanto hai speso'},
    unread:{label:'Notifiche',glyph:'fa-bell',about:'Quelle ancora da leggere'}};
  const DEFAULT_TILES=['fuel','park','month','maint'];
  /** Saved list → known, unique ids in order; anything unusable gives the default set (the user cleared everything on purpose: []). */
  function cleanTiles(saved){
    if(!Array.isArray(saved))return [...DEFAULT_TILES];
    const seen=new Set();
    return saved.filter(id=>typeof id==='string'&&id in TILES&&!seen.has(id)&&seen.add(id));
  }
  const weekStart=now=>{const d=new Date(now);d.setHours(0,0,0,0);d.setDate(d.getDate()-((d.getDay()+6)%7));return d.getTime();};
  function tileContent(id,d,now,ua,helpers={}){
    const none={value:'—',sub:'Dati in arrivo'};
    switch(id){
      case 'fuel':{const f=fuelTile(d.car?.fuel);return {value:f.value,sub:f.sub,percent:f.percent,low:f.percent!=null&&f.percent<15,href:'#costi'};}
      case 'park':{
        if(d.car?.parking)return {value:'Apri in Mappe',sub:'Ultima posizione GPS del viaggio',href:mapsLink(d.car.parking.latitude,d.car.parking.longitude,ua),external:true};
        return d.car?.driving?{value:'In viaggio',sub:'La posizione arriva a fine viaggio',disabled:true}:{value:'—',sub:'Posizione non disponibile',disabled:true};
      }
      case 'month':{
        const f=d.forecast;if(!f||!helpers.forecastView)return {...none,href:'#costi'};
        return {value:helpers.forecastView(f).headline,sub:f.forecast?`previsti · finora ${eur(f.actual?.cost)}`:'finora (previsione in arrivo)',href:'#costi'};
      }
      case 'maint':{const m=maintenanceTile(d.maint);return {value:m.value,sub:m.sub,level:m.level,href:'#altro'};}
      case 'weekkm':{
        const trips=(d.summary?.trips||[]).filter(t=>t.start_ms>=weekStart(now));
        if(!d.summary)return {...none,href:'#viaggi'};
        const km=trips.reduce((s,t)=>s+(t.distance_km||0),0);
        return {value:`${num(km,0)} km`,sub:`${trips.length} ${trips.length===1?'viaggio':'viaggi'} da lunedì`,href:'#viaggi'};
      }
      case 'monthkm':{
        const a=d.forecast?.actual;if(!a)return {...none,href:'#viaggi'};
        return {value:`${num(a.km,0)} km`,sub:`${a.trips} ${a.trips===1?'viaggio':'viaggi'} in ${d.forecast.month?.label?.split(' ')[0]||'questo mese'}`,href:'#viaggi'};
      }
      case 'consumption':{
        const l=d.forecast?.basis?.l_per_100km;
        return l==null?{value:'—',sub:'Servono più viaggi',href:'#costi'}:{value:`${num(l,1)} L/100 km`,sub:'media delle ultime settimane · stima',href:'#costi'};
      }
      case 'cost100':{
        const c=d.summary?.totals?.cost_per_100km;
        return c==null?{value:'—',sub:'Serve un rifornimento con prezzo',href:'#costi'}:{value:eur(c),sub:'ogni 100 km · stima',href:'#costi'};
      }
      case 'price':{
        const p=d.summary?.totals?.avg_price;
        return p==null?{value:'—',sub:'Nessun prezzo nel periodo',href:'#costi'}:{value:`${num(p,3)} €/L`,sub:'media dei rifornimenti recenti',href:'#costi'};
      }
      case 'lastrefuel':{
        const list=d.summary?.refuels||[],r=list[list.length-1];
        if(!r)return {value:'—',sub:'Nessun rifornimento recente',href:'#costi'};
        const day=new Date(r.occurred_ms).toLocaleDateString('it-IT',{day:'numeric',month:'short'});
        return {value:`${num(r.litres,1)} L`,sub:`${day}${r.cost!=null?` · ${eur(r.cost)}`:''}`,href:'#costi'};
      }
      case 'unread':{
        const n=d.notes?.unread_count;if(n==null)return {...none,href:'#notifiche'};
        return {value:n?String(n):'Nessuna',sub:n?(n===1?'notifica da leggere':'notifiche da leggere'):'tutto letto',href:'#notifiche'};
      }
      default:return none;
    }
  }

  const SCREENS=['auto','live','viaggi','viaggio','costi','assistente','altro','notifiche'];
  const TAB_OF={viaggio:'viaggi',notifiche:'altro',assistente:''};
  /** "#viaggio/42" → {screen:'viaggio', id:42, tab:'viaggi'}; anything unknown is the home screen. */
  function route(hash){
    const [name,arg]=String(hash||'').replace(/^#/,'').split('/');
    const screen=SCREENS.includes(name)?name:'auto';
    const id=screen==='viaggio'&&/^\d+$/.test(arg||'')?Number(arg):null;
    if(screen==='viaggio'&&id==null)return {screen:'viaggi',id:null,tab:'viaggi'};
    return {screen,id,tab:screen in TAB_OF?TAB_OF[screen]:screen};
  }
  /** The page context the assistant receives (WI-143 pet): what the user was looking at before opening the chat. */
  const CONTEXT={auto:'live',live:'live',viaggi:'trips',viaggio:'trip',costi:'costs',altro:'settings',notifiche:'notifications'};
  const contextPage=screen=>CONTEXT[screen]||'live';

  const api={num,eur,clock,ago,duration,carStatus,fuelTile,mapsLink,maintenanceTile,groupTrips,tripRow,routePath,linePoints,route,contextPage,liveView,daylight,TILES,DEFAULT_TILES,cleanTiles,tileContent,SCREENS};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveAppModel=api;
})(globalThis);
