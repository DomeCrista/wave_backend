/* WAVE Next — modello puro del Replay (GUI-069, ADR-0138), provato in Node: serie del viaggio dai campioni registrati, buchi, soste, manovre sull'orologio del replay,
   momenti salienti e «solo i momenti». Nessun valore oltre un buco: assente resta assente (null), mai zero. Tempi in ms dall'inizio del viaggio. */
(function(root){
  'use strict';
  // segnali di /replay (codici del protocollo driving): velocità, giri, acceleratore, marcia
  const SIGNALS={speed:1,rpm:2,pedal:7,gear:9};
  const JOIN_MS=2500,GAP_MS=3000,LEAD_MS=3000,TAIL_MS=3500;
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const num=v=>v==null||v===''?null:Number.isFinite(Number(v))?Number(v):null;
  /** Indice dell'ultimo elemento con t <= ms (-1 se nessuno). */
  function floor(t,ms){let lo=0,hi=t.length;while(lo<hi){const m=(lo+hi)>>1;if(t[m]<=ms)lo=m+1;else hi=m;}return lo-1;}

  /** Serie per segnale (tempi crescenti, senza doppioni) e buchi di registrazione dai campioni di /replay. */
  function collect(rows,duration=0){
    const names=Object.keys(SIGNALS),byWire=Object.fromEntries(names.map(k=>[SIGNALS[k],k])),raw=Object.fromEntries(names.map(k=>[k,new Map()])),series={},gaps=[];let prev=null;
    const list=[...(rows||[])].filter(r=>fin(r?.t_ms)).sort((a,b)=>a.t_ms-b.t_ms);
    for(const r of list){
      for(const s of r.signals||[]){const k=byWire[s.signal],t=num(s.t_ms??r.t_ms);if(k&&t!==null)raw[k].set(t,num(s.value));}
      if(prev===null){if(r.t_ms>GAP_MS)gaps.push([0,r.t_ms]);}
      else if(r.t_ms-prev.t_ms>GAP_MS)gaps.push([prev.t_ms,r.t_ms]);
      prev=r;
    }
    if(prev&&duration-prev.t_ms>GAP_MS)gaps.push([prev.t_ms,duration]);
    for(const k of names){const t=[...raw[k].keys()].sort((a,b)=>a-b);series[k]={t,v:t.map(x=>raw[k].get(x))};}
    return {series,gaps,rows:list,first:list[0]?.t_ms??null,last:prev?.t_ms??null};
  }
  /** Valore a `ms`: in linea retta fra due campioni vicini; `step` = resta quello dell'ultimo campione. null oltre un buco. */
  function valueAt(s,ms,{step=false}={}){
    if(!s||!s.t.length)return null;
    const i=floor(s.t,ms);if(i<0)return null;
    const a=s.v[i],dt=ms-s.t[i],b=s.v[i+1],n=i+1<s.t.length?s.t[i+1]-s.t[i]:Infinity;
    if(a===null||dt>JOIN_MS)return null;
    if(step)return a;
    if(n>JOIN_MS||b===null||b===undefined)return dt<=1500?a:null;
    return a+(b-a)*(dt/n);
  }
  /** Chilometri fatti: `odometer(velocità)(ms)` (integrale della velocità; i buchi non contano). */
  function odometer(speed){
    const d=[0];
    for(let i=1;i<speed.t.length;i++){const dt=speed.t[i]-speed.t[i-1],a=speed.v[i-1],b=speed.v[i];d.push(d[i-1]+(dt<=JOIN_MS&&a!==null&&b!==null?(a+b)/2*dt/3.6e6:0));}
    return ms=>{
      if(!speed.t.length)return null;const i=floor(speed.t,ms);if(i<0)return 0;if(i>=d.length-1)return d[d.length-1];
      const n=speed.t[i+1]-speed.t[i];return d[i]+(d[i+1]-d[i])*(n>0?Math.min(1,(ms-speed.t[i])/n):0);
    };
  }
  /** Media per intervallo (n intervalli fra `from` e `to`), null dove non c'è nulla di registrato. */
  function profile(s,from,to,n){
    const out=Array(n).fill(null),w=(to-from)/n;if(!(w>0)||!s)return out;
    const sum=new Float64Array(n),cnt=new Uint32Array(n);
    for(let i=Math.max(0,floor(s.t,from));i<s.t.length&&s.t[i]<=to;i++){if(s.v[i]===null||s.t[i]<from)continue;const k=Math.min(n-1,Math.floor((s.t[i]-from)/w));sum[k]+=s.v[i];cnt[k]++;}
    for(let k=0;k<n;k++)out[k]=cnt[k]?sum[k]/cnt[k]:valueAt(s,from+(k+.5)*w);
    return out;
  }
  /** Soste: velocità sotto 1,5 km/h per almeno `min` ms senza buchi. */
  function stops(speed,min=20000){
    const out=[];let a=null,last=null;
    const close=()=>{if(a!==null&&last-a>=min)out.push({from:a,to:last});a=null;};
    for(let i=0;i<speed.t.length;i++){
      const t=speed.t[i],v=speed.v[i];
      if(last!==null&&t-last>GAP_MS)close();
      if(v!==null&&v<1.5){if(a===null)a=t;}else close();
      last=t;
    }
    close();return out;
  }
  /** Tratti in movimento senza soste (≥ 20 s) né buchi. */
  function runs(speed,pauses){
    const out=[],inPause=t=>pauses.some(p=>t>=p.from&&t<=p.to);let a=null,last=null;
    const close=()=>{if(a!==null&&last>a)out.push({from:a,to:last});a=null;};
    for(let i=0;i<speed.t.length;i++){const t=speed.t[i];if(last!==null&&t-last>GAP_MS)close();if(inPause(t)||speed.v[i]===null)close();else if(a===null)a=t;last=t;}
    close();return out;
  }

  // ---- manovre ---------------------------------------------------------------------------------------------------------------------------------
  const peakOf=m=>Math.max(0,...(m.components||[]).filter(c=>c.type===m.type).map(c=>Math.abs(num(c.peak)??0)));
  /** Manovre con un posto sull'orologio del viaggio, in ordine di tempo. */
  function maneuvers(items,duration=Infinity){
    return (items||[]).filter(m=>num(m?.timeline?.start_ms)!==null).map(m=>{
      const start=Math.max(0,num(m.timeline.start_ms)),end=Math.max(start,num(m.timeline.end_ms)??start+(num(m.duration_ms)||0));
      return {id:m.id,type:m.type,severity:m.severity||1,start,end,peak:peakOf(m),item:m};
    }).filter(m=>m.start<=duration+1000).sort((a,b)=>a.start-b.start||a.id-b.id);
  }
  /** Manovra in corso, precedente e successiva al tempo `ms`. */
  function around(list,ms){
    let now=null,prev=null,next=null;
    for(const m of list){if(m.start>ms){next=m;break;}if(ms<=Math.max(m.end,m.start+600))now=m;else prev=m;}
    return {now,prev,next};
  }

  // ---- momenti salienti -------------------------------------------------------------------------------------------------------------------------
  const it=(v,d=0)=>v.toLocaleString('it-IT',{maximumFractionDigits:d,minimumFractionDigits:d,useGrouping:'always'});
  /** «45 s», «1 min 20 s», «14 min», «1 h 5 min»: durate parlate. */
  function spoken(ms){
    const s=Math.round(ms/1000);if(s<60)return `${s} s`;
    const m=Math.floor(s/60),r=s%60;if(m<10&&r)return `${m} min ${r} s`;
    const t=Math.round(s/60);if(t<60)return `${t} min`;
    return t%60?`${Math.floor(t/60)} h ${t%60} min`:`${t/60} h`;
  }
  const maxOf=s=>{let k=-1;for(let i=0;i<s.t.length;i++)if(s.v[i]!==null&&(k<0||s.v[i]>s.v[k]))k=i;return k<0?null:{t:s.t[k],v:s.v[k]};};
  const NAMES={1:'Frenata più forte',2:'Accelerazione più forte',3:'Sterzata più forte',4:'Strattone più forte'},ICONS={1:'down',2:'up',3:'route',4:'bolt'},SEV_WORD={1:'lieve',2:'media',3:'forte'},SEV_TONE={1:'ok',2:'warn',3:'bad'};
  const MAX_LANE=6;
  /** I momenti salienti, in ordine di tempo: {id, kind, icon, title, detail, t (il momento), from, to, tone, clip (sta in «Solo i momenti»), ref (manovra)}. */
  function highlights({series,gaps=[],mans=[],changes=[],duration=0}){
    const out=[],push=h=>out.push({tone:null,clip:true,ref:null,from:h.t,to:h.t,...h});
    const v=maxOf(series.speed),r=maxOf(series.rpm);
    if(v&&v.v>=5)push({id:'vmax',kind:'speed',icon:'gauge',title:'Velocità massima',detail:`${it(v.v)} km/h`,t:v.t});
    if(r&&r.v>=1500)push({id:'rpm',kind:'rpm',icon:'pulse',title:'Giri più alti',detail:`${it(r.v)} giri/min`,t:r.t});
    for(const type of [1,2,3,4]){
      const lat=m=>num(m.item.peaks?.max_lat_accel)||0,key=m=>m.severity*100+(type===3?lat(m)||m.peak:m.peak);
      const m=mans.filter(x=>x.type===type).reduce((a,x)=>!a||key(x)>key(a)?x:a,null);if(!m)continue;
      const p=m.item.peaks||{},force=type===1?num(p.max_decel)??m.peak:type===3?num(p.max_lat_accel):type===2?m.peak:null;
      push({id:`man-${type}`,kind:'maneuver',icon:ICONS[type],title:NAMES[type],detail:[SEV_WORD[m.severity],force?`${it(force,1)} m/s²`:null].filter(Boolean).join(', '),t:m.start,from:m.start,to:m.end,tone:SEV_TONE[m.severity]||null,ref:m.id});
    }
    const pauses=stops(series.speed);
    pauses.filter(p=>p.to-p.from>=45000).sort((a,b)=>(b.to-b.from)-(a.to-a.from)).slice(0,3).forEach(p=>push({id:`stop-${Math.round(p.from)}`,kind:'stop',icon:'pause',title:'Sosta',detail:spoken(p.to-p.from),t:p.from,from:p.from,to:p.to,clip:false}));
    const run=runs(series.speed,pauses).reduce((a,x)=>!a||x.to-x.from>a.to-a.from?x:a,null);
    if(run&&run.to-run.from>=300000&&pauses.length)push({id:'run',kind:'run',icon:'route',title:'Tratto più lungo senza soste',detail:spoken(run.to-run.from),t:run.from,from:run.from,to:run.to,clip:false});
    [...changes].sort((a,b)=>(b.speed||0)-(a.speed||0)).slice(0,MAX_LANE).forEach(c=>push({id:`lane-${Math.round(c.t)}`,kind:'lane',icon:'lane',title:c.dir==='left'?'Cambio corsia a sinistra':'Cambio corsia a destra',detail:c.speed?`a ${it(c.speed*3.6)} km/h`:'',t:c.t,from:c.from??c.t,to:c.to??c.t}));
    gaps.filter(([a,b])=>b-a>=10000&&a>0&&b<duration-500).sort((x,y)=>(y[1]-y[0])-(x[1]-x[0])).slice(0,2).forEach(([a,b])=>push({id:`gap-${Math.round(a)}`,kind:'gap',icon:'wifioff',title:'Dati mancanti',detail:spoken(b-a),t:a,from:a,to:b,tone:'off',clip:false}));
    return out.sort((a,b)=>a.t-b.t);
  }
  /** Dove portare il cursore per vedere un momento o una manovra: un po' prima che accada (regola del replay classico: 3 s). */
  const leadIn=h=>Math.max(0,(h.from??h.start??h.t)-LEAD_MS);
  /** «Solo i momenti»: gli spezzoni da riprodurre, uniti quando si toccano. */
  function reel(list,duration){
    const clips=list.filter(h=>h.clip!==false).map(h=>({from:leadIn(h),to:Math.min(duration,Math.max(h.to??h.t,h.t)+TAIL_MS)})).filter(c=>c.to>c.from).sort((a,b)=>a.from-b.from),out=[];
    for(const c of clips){const l=out[out.length-1];if(l&&c.from<=l.to+1000)l.to=Math.max(l.to,c.to);else out.push({...c});}
    return out;
  }
  /** Passo della riproduzione a spezzoni: dove deve stare il cursore: {ms, jump (salta lì), done}. */
  function reelStep(clips,ms){
    for(const c of clips){if(ms<c.from)return {ms:c.from,jump:true,done:false};if(ms<c.to)return {ms,jump:false,done:false};}
    return {ms,jump:false,done:true};
  }
  /** Tempo mm:ss (o h:mm:ss). */
  function mmss(ms){const s=Math.max(0,Math.floor(ms/1000)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=String(s%60).padStart(2,'0');return h?`${h}:${String(m).padStart(2,'0')}:${r}`:`${m}:${r}`;}
  /** Ora vera al cursore (epoch ms) se l'orologio del viaggio è UTC, altrimenti null. */
  function wallClock(clock,ms){
    if(clock?.basis!=='utc'||clock.origin_us==null)return null;
    try{return Number(BigInt(String(clock.origin_us))/1000n)+Math.round(ms);}catch{return null;}
  }
  /** Velocità di rotazione (rad/s, + = sinistra) dal percorso del viaggio: direzione mezzo secondo prima e dopo. */
  function yawRate(track,ms,half=500){
    const a=track?.at(ms-half),b=track?.at(ms+half);if(!a||!b||a.stretch!==b.stretch)return null;
    const d=((a.heading-b.heading+540)%360)-180;return d*Math.PI/180/(2*half/1000);
  }
  // ---- caricamento (riquadro sopra tutto il replay, GUI-073) -----------------------------------------------------------------------
  const itNum=(v,d)=>v.toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  /** Byte in parole brevi: «820 B», «8,4 kB», «850 kB», «3,2 MB», «12 MB». */
  function bytes(n){
    if(!Number.isFinite(n)||n<0)return '—';
    if(n<1000)return `${Math.round(n)} B`;
    if(n<1e6)return `${itNum(n/1e3,n<1e4?1:0)} kB`;
    return `${itNum(n/1e6,n<1e7?1:0)} MB`;
  }
  /** Stato del trasferimento per il riquadro di caricamento.
   *  net = {bytes (tutti), routeBytes (solo le pagine del percorso), hist [[ms, bytes]] in ordine}; share = parte del viaggio già coperta (0..1); now in ms.
   *  Il totale si stima dalle pagine del percorso (arrivano in ordine di tempo) solo da 5 % in su; la velocità è quella degli ultimi 2 s. */
  /** Byte al secondo negli ultimi 2 s di `hist` ([[ms, byte totali]]), o null se è fermo da più di 1,5 s o i campioni sono troppo vicini. */
  function rateOf(hist,now){
    const first=(hist||[]).find(x=>now-x[0]<=2000),last=hist?.[hist.length-1];
    return first&&last&&last[0]-first[0]>=250&&now-last[0]<=1500?(last[1]-first[1])/(last[0]-first[0])*1000:null;
  }
  const etaText=left=>left===null||!Number.isFinite(left)?null:left<1?'meno di un secondo':left<60?`circa ${Math.ceil(left)} s`:`circa ${Math.ceil(left/60)} min`;
  function transfer(net,share,now){
    const b=net?.bytes||0,route=net?.routeBytes||0,rate=rateOf(net?.hist,now);
    const total=share>=.05&&share<1&&route>0?Math.max(b,route/share+(b-route)):null;
    const left=total!==null&&rate>0?(total-b)/rate:null;
    return {done:bytes(b),total:total===null?null:bytes(total),rate:rate===null?null:`${bytes(rate)}/s`,waiting:b>0&&rate===null,eta:etaText(left)};
  }
  /** Più richieste in parallelo (riepilogo del viaggio, GUI-074). reqs = [{part, length (Content-Length o null), bytes, ended, ok}], order = chiavi delle parti.
   *  Totale solo se ogni richiesta aperta ha la sua lunghezza; percentuale = byte/totale, oppure media delle richieste (finita 1, in corso byte/lunghezza, senza lunghezza 0). */
  function requests(reqs,order,hist,now){
    const list=reqs||[],b=list.reduce((a,r)=>a+(r.bytes||0),0),rate=rateOf(hist,now);
    const frac=r=>r.ended?1:r.length?Math.min(1,(r.bytes||0)/r.length):0;
    const open=list.filter(r=>!r.ended),total=list.length&&open.every(r=>r.length)?list.reduce((a,r)=>a+(r.ended?r.bytes||0:Math.max(r.length,r.bytes||0)),0):null;
    // con il totale noto la percentuale segue i byte (una lettura grande pesa per quello che è), altrimenti la media delle letture
    const pct=!list.length?null:total?Math.min(1,b/total):list.reduce((a,r)=>a+frac(r),0)/list.length;
    const left=total!==null&&rate>0?(total-b)/rate:null;
    const parts=order.map(key=>{const rs=list.filter(r=>r.part===key);if(!rs.length)return null;
      return {key,bytes:rs.reduce((a,r)=>a+(r.bytes||0),0),state:rs.some(r=>!r.ended)?'run':rs.every(r=>r.ok)?'ok':'off',waiting:rs.some(r=>!r.ended&&!r.bytes)};}).filter(Boolean);
    return {pct,done:bytes(b),total:total===null||total<=b?null:bytes(total),rate:rate===null?null:`${bytes(rate)}/s`,eta:etaText(left),waiting:open.length>0&&rate===null,parts};
  }

  // ---- consumo istantaneo (stima, GUI-076) -------------------------------------------------------------------------------------------------
  /** Sotto questa velocità i L/100 km non hanno senso: si mostra il consumo all'ora. Uguale a MIN_L100_SPEED_KMH della Live classica (live.js). */
  const MIN_L100_KMH=5;
  /** Consumo istantaneo da L/h e km/h: {value, unit 'L/100 km' | 'L/h'}; null = nessuna stima.
      Con `l100Only` (cockpit) l'unità è sempre L/100 km: sotto la velocità minima il valore è null (niente L/h da fermi). */
  function instantFuel(rateLh,speedKmh,l100Only){
    if(rateLh==null||!Number.isFinite(rateLh)||rateLh<0)return null;
    if(Number.isFinite(speedKmh)&&speedKmh>=MIN_L100_KMH)return {value:rateLh/speedKmh*100,unit:'L/100 km'};
    return l100Only?null:{value:rateLh,unit:'L/h'};
  }
  /** L/h del blocco dati dell'auto più recente al cursore, se non è più vecchio di 2 s (righe in ordine di tempo, con `fuel_rate_lh`). */
  function fuelAt(rows,ms){
    if(!rows?.length)return null;
    let lo=0,hi=rows.length-1,at=-1;
    while(lo<=hi){const mid=(lo+hi)>>1;if(rows[mid].t_ms<=ms){at=mid;lo=mid+1;}else hi=mid-1;}
    for(let i=at;i>=0&&ms-rows[i].t_ms<=2000;i--)if(Number.isFinite(rows[i].fuel_rate_lh))return rows[i].fuel_rate_lh;
    return null;
  }
  const api={MIN_L100_KMH,instantFuel,fuelAt,bytes,rateOf,transfer,requests,SIGNALS,LEAD_MS,collect,valueAt,odometer,profile,stops,runs,maneuvers,around,highlights,leadIn,reel,reelStep,mmss,spoken,wallClock,yawRate,floor};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveNext=Object.assign(root.WaveNext||{},{rm:api});
})(globalThis);
