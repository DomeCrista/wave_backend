/* WAVE Next — cambi di dato morbidi (GUI-070, ADR-0139). Quando un valore cambia, il numero scorre dal vecchio al nuovo invece di saltare: vale da solo per ogni valore del sito e dell'app
   (tessere, coppie, cruscotto, elenchi), senza che le schede facciano nulla. È solo presentazione: il testo vero nel DOM è subito quello nuovo (lettori di schermo, misure della griglia e prove
   leggono quello); il numero che scorre è disegnato sopra con un attributo, quindi non muove e non rimisura nulla.
     · i decimali sono quelli del dato: un intero resta intero per tutto il passaggio
     · si passa solo fra due testi uguali tranne un numero; «—», orari, date, marce, versioni e valori che cambiano unità passano di colpo (assente non è zero, niente numeri inventati)
     · durata: il tempo fra due arrivi dello stesso valore (fino a 1,1 s, velocità costante), 0,65 s per quelli rari; con «riduci movimento» nessun passaggio
   `data-soft="off"` esclude una zona (il replay è già interpolato sul tempo del viaggio), `data-soft="on"` la riammette. `W.soft.drive(fn)` fa lo stesso per archi, barre e posizioni.
   Tetto alla durata (`data-soft-max="ms"` su una zona, `drive(fn, {max})`): gli strumenti della Live arrivano al dato vero entro quel tempo invece di
   scorrere fino al dato dopo (a un dato al secondo lo scorrimento pieno li teneva ~1 s indietro). */
(function(root){
  'use strict';
  const MIN_MS=250,MAX_MS=1100,OFTEN_MS=2600,RARE_MS=650;
  const DATES=/\b(gen|feb|mar|apr|mag|giu|lug|ago|set|sett|ott|nov|dic|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|luned|marted|mercoled|gioved|venerd|sabato|domenica)/i;
  const NUMBER=/[-−]?\d(?:[\d.,]*\d)?/g,PLAIN=/^[-−]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
  /** Testo → pezzi: {parts, nums}. I numeri che non si possono far scorrere (orari, date, versioni, marce) restano testo. */
  function parse(text){
    const parts=[''],nums=[];let at=0;
    for(const m of String(text).matchAll(NUMBER)){
      let tok=m[0],i=m.index;const prev=text[i-1]||'',next=text[i+tok.length]||'';
      // un trattino attaccato a ciò che precede non è un segno (2026-11-25)
      const glued=/[-−]/.test(tok[0])&&/[\p{L}\d]/u.test(prev);
      const ok=!glued&&PLAIN.test(tok)&&!/[\p{L}\d:/.,_#]/u.test(prev)&&!/[\p{L}:/_×ªº]/u.test(next)&&!(next===','||next==='.')&&!/^[-−]?0\d/.test(tok);
      parts[parts.length-1]+=text.slice(at,i);at=i+tok.length;
      if(!ok){parts[parts.length-1]+=tok;continue;}
      const digits=(tok.split(',')[1]||'').length,bare=tok.replace(/[−]/g,'-');
      nums.push({raw:tok,value:Number(bare.replace(/\./g,'').replace(',','.')),digits,grouped:tok.includes('.'),minus:tok.includes('−')?'−':'-'});parts.push('');
    }
    parts[parts.length-1]+=String(text).slice(at);
    return {parts,nums};
  }
  const formats=new Map();
  function format(v,n){
    const g=n.grouped?'always':n.ungrouped?false:'auto',k=`${n.digits}${g}`;
    if(!formats.has(k))formats.set(k,new Intl.NumberFormat('it-IT',{minimumFractionDigits:n.digits,maximumFractionDigits:n.digits,useGrouping:g}));
    const s=formats.get(k).format(Object.is(v,-0)||Math.abs(v)<.5*Math.pow(10,-n.digits)?0:v);return n.minus==='−'?s.replace('-','−'):s;
  }
  /** Passaggio da un testo all'altro: {from, to, text(v)} oppure null se deve essere di colpo. */
  function plan(a,b){
    a=String(a);b=String(b);if(a===b||DATES.test(b))return null;
    const A=parse(a),C=parse(b);
    if(A.nums.length!==C.nums.length||!C.nums.length||A.parts.some((p,i)=>p!==C.parts[i]))return null;
    const diff=C.nums.map((n,i)=>n.value!==A.nums[i].value||n.raw!==A.nums[i].raw?i:-1).filter(i=>i>=0);
    if(diff.length!==1)return null;
    const k=diff[0],n={...C.nums[k],digits:Math.max(C.nums[k].digits,A.nums[k].digits)};
    n.ungrouped=!n.grouped&&Math.max(Math.abs(n.value),Math.abs(A.nums[k].value))>=10000;
    return {from:A.nums[k].value,to:n.value,text:v=>C.parts.map((p,i)=>i<C.nums.length?p+(i===k?format(v,n):C.nums[i].raw):p).join('')};
  }
  /** Durata e andamento del passaggio dal tempo passato dall'arrivo precedente. */
  const timing=(since,max=null)=>{
    const t=since!=null&&since<OFTEN_MS?{ms:Math.max(MIN_MS,Math.min(MAX_MS,since)),linear:true}:{ms:RARE_MS,linear:false};
    return max!=null&&max>0&&t.ms>max?{ms:max,linear:false}:t;   // passaggio corto: rallenta in arrivo invece di andare a velocità costante
  };
  const eased=(k,linear)=>linear?k:1-Math.pow(1-k,3);
  if(typeof module!=='undefined'&&module.exports){module.exports={parse,plan,timing,format};return;}

  const W=root.WaveNext||(root.WaveNext={}),doc=document;
  // ---- un solo orologio per tutti i passaggi --------------------------------------------------------------------------------------------------------
  const running=new Set();let raf=0;
  function loop(now){raf=0;for(const t of [...running])if(t.step(now)===false)running.delete(t);if(running.size)raf=requestAnimationFrame(loop);}
  const start=t=>{running.add(t);if(!raf)raf=requestAnimationFrame(loop);};
  const calm=()=>W.reduced?.()||doc.hidden;
  /** Numero (o lista di numeri) che scorre: `drive(fn)` → set(valore). null passa di colpo. `far(da,a)` vero = salto (posizioni lontane). */
  function drive(apply,{far=null,max=null}={}){
    let cur=null,last=null;const t={step:null};
    const set=v=>{
      const now=performance.now(),list=Array.isArray(v),bad=v==null||(list?v.some(x=>!Number.isFinite(x)):!Number.isFinite(v));
      if(bad||cur===null||calm()||far?.(cur,v)){running.delete(t);cur=bad?null:v;set.to=v;last=now;apply(cur);return;}
      if(list?v.every((x,i)=>x===set.to?.[i]):v===set.to)return;
      const from=cur,{ms,linear}=timing(last===null?null:now-last,max);last=now;set.to=v;
      t.step=n=>{const k=Math.max(0,Math.min(1,(n-now)/ms)),e=eased(k,linear);cur=list?from.map((x,i)=>x+(v[i]-x)*e):from+(v-from)*e;apply(cur);return k<1;};
      start(t);
    };
    set.stop=()=>{running.delete(t);cur=null;set.to=undefined;};
    return set;
  }

  // ---- testi: si riconoscono da soli quando cambiano ------------------------------------------------------------------------------------------------
  const VALUES='.kpi__value,.kpi__sub,.b-value,.b-kv dd,.b-facts dd,.dl dd,.cp-speed__n,.cp-rpm__k strong,.cp-stat strong,.cp-stat .small,.hchip strong,.wheel strong,.item__side > strong,.cost-hero__value,.b-stat__t > strong,.rp-trend__val';
  const state=new WeakMap();   // elemento → {at (ultimo cambio), t (passaggio in corso), now (testo mostrato)}
  const allowed=el=>el.closest('[data-soft]')?.dataset.soft!=='off';
  const label=el=>{
    if(el.matches('.kpi__value,.kpi__sub'))return el.closest('[data-tile]')?.dataset.tile||el.parentElement?.querySelector('.kpi__label')?.textContent||'';
    if(el.matches('dd'))return el.parentElement?.querySelector('dt')?.textContent||'';
    if(el.matches('.item__side > strong')){const i=el.closest('.item');return i?.dataset.trip||i?.querySelector('.item__main > strong')?.textContent||'';}
    return el.parentElement?.querySelector('small,.cp-stat__k')?.textContent||'';
  };
  const collect=nodes=>{
    const out=new Map(),seen=new Map();
    for(const n of nodes){if(n.nodeType!==1)continue;for(const el of [...(n.matches(VALUES)?[n]:[]),...n.querySelectorAll(VALUES)]){const k=`${el.className.split(' ')[0]}|${el.tagName}|${label(el)}`,c=seen.get(k)||0;seen.set(k,c+1);out.set(`${k}|${c}`,el);}}
    return out;
  };
  const shown=el=>state.get(el)?.now??el.textContent;   // anche di un elemento appena tolto: il passaggio in corso si ferma da solo
  function stop(el){const s=state.get(el);if(!s)return;running.delete(s.t);s.now=null;el.classList.remove('is-soft','is-soft--r','is-soft--c');delete el.dataset.softNow;}
  function begin(el,old,prev){
    const now=performance.now(),s=state.get(el)||{at:prev?.at??null,t:{step:null},now:null},text=el.textContent,same=prev?.text===text;state.set(el,s);
    const since=s.at===null?null:now-s.at,left=same&&prev.now!=null?Math.max(80,prev.end-now):null;
    if(!same)s.at=now;stop(el);s.text=text;
    if(calm()||el.firstElementChild||el.classList.contains('mq-on'))return null;
    const p=plan(old,text);if(!p)return null;
    // scheda rifatta con lo stesso valore mentre scorreva: continua per il tempo che mancava
    const max=Number(el.closest('[data-soft-max]')?.dataset.softMax)||null;
    return {el,s,p,now,...(left!==null?{ms:max?Math.min(left,max):left,linear:true}:timing(since,max))};
  }
  function run(list){
    // prima si legge (allineamento, testo tagliato), poi si scrive: un solo calcolo della pagina
    const ready=list.filter(j=>j.el.isConnected&&!(j.el.scrollWidth>j.el.clientWidth+1&&j.el.clientWidth>0)).map(j=>({...j,align:j.el.matches('.cp-speed__n')?'center':j.el.matches('.item__side > strong')?'right':getComputedStyle(j.el).textAlign}));
    for(const {el,s,p,now,ms,linear,align} of ready){
      el.classList.add('is-soft');if(/right|end/.test(align))el.classList.add('is-soft--r');else if(align==='center')el.classList.add('is-soft--c');
      s.end=now+ms;const put=v=>{const t=p.text(v);if(s.now!==t){s.now=t;el.dataset.softNow=t;}};put(p.from);
      s.t.step=n=>{const k=Math.max(0,Math.min(1,(n-now)/ms));if(k>=1||!el.isConnected){stop(el);return false;}put(p.from+(p.to-p.from)*eased(k,linear));return true;};
      start(s.t);
    }
  }
  function onChange(records){
    const jobs=new Map(),bars=[];
    const add=(el,old,prev)=>{if(!jobs.has(el)&&allowed(el))jobs.set(el,{old,prev});};
    for(const r of records){
      const target=r.target.nodeType===1?r.target:r.target.parentElement;
      if(!target||target.closest('.leaflet-container,svg,[data-soft="off"] .leaflet-container'))continue;
      if(r.type==='characterData'){const el=target.matches(VALUES)?target:null;if(el&&r.oldValue!==el.textContent)add(el,state.get(el)?.now??r.oldValue);continue;}
      if(!r.removedNodes.length||!r.addedNodes.length)continue;
      if(target.matches(VALUES)){const old=[...r.removedNodes].map(n=>n.textContent).join('');if(old!==target.textContent&&[...r.removedNodes].every(n=>n.nodeType===3||n.classList?.contains('mq')))add(target,state.get(target)?.now??old);continue;}
      const before=collect(r.removedNodes);if(before.size){const after=collect(r.addedNodes);for(const [k,el] of after){const o=before.get(k);if(o&&o!==el&&el.isConnected)add(el,shown(o),{...state.get(o),text:o.textContent,now:state.get(o)?.now??null});}}
      const mb=meters(r.removedNodes),ma=mb.length?meters(r.addedNodes):[];if(mb.length&&mb.length===ma.length)ma.forEach((el,i)=>{if(mb[i]!==el&&allowed(el))bars.push([el,mb[i].style.getPropertyValue('--w')]);});
    }
    if(jobs.size)run([...jobs].map(([el,j])=>begin(el,j.old,j.prev)).filter(Boolean));
    // barre rifatte insieme alla scheda: ripartono da dov'erano (la transizione è quella di sempre, .meter)
    const moved=calm()?[]:bars.map(([el,w])=>[el,w,el.style.getPropertyValue('--w')]).filter(([el,w,to])=>el.isConnected&&w&&to&&w!==to);
    if(moved.length){for(const [el,w] of moved)el.style.setProperty('--w',w);void moved[0][0].offsetWidth;for(const [el,,to] of moved)el.style.setProperty('--w',to);}
  }
  const meters=nodes=>[...nodes].flatMap(n=>n.nodeType!==1?[]:[...n.querySelectorAll('.meter > i'),...(n.matches('.meter')?[n.firstElementChild]:[])].filter(Boolean));
  if(typeof MutationObserver==='function'){
    const watch=()=>new MutationObserver(onChange).observe(doc.body,{childList:true,subtree:true,characterData:true,characterDataOldValue:true});
    doc.body?watch():doc.addEventListener('DOMContentLoaded',watch);
  }
  W.soft={drive,plan,timing};
})(typeof window!=='undefined'?window:globalThis);

/* WAVE Next — modello puro della scheda «Grafici» del viaggio (GUI-100, ADR-0162), provato in Node.
   Dalla risposta di /charts (intervalli con media/min/max, categorie, bandiere, campioni grezzi, buchi) prepara quello che i grafici disegnano:
   asse del tempo o della distanza, consumo istantaneo, tratti oltre il limite, distribuzioni pesate sul tempo, rapporti del cambio, mappa del motore,
   consumo per fascia di velocità. Assente resta assente (null), mai zero; nessuna interpolazione oltre un buco. */
(function(root){
  'use strict';
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const MIN_L100_KMH=5;          // sotto questa velocità i litri per 100 km non hanno senso (fermo = infinito)
  const LIMIT_TOL=v=>v<=50?5:Math.round(v*.1);   // tolleranza sul limite, come W.speedlimit.tol
  const SAMPLE_GAP_MS=5000;      // due campioni più lontani di così (oltre il passo) non pesano il tempo fra loro
  const SPEED_BANDS=[[0,30],[30,50],[50,70],[70,90],[90,110],[110,130],[130,Infinity]];

  /** Indice dell'ultimo elemento di `t` (crescente) <= x; -1 se nessuno. */
  function floor(t,x){let lo=0,hi=t.length;while(lo<hi){const m=(lo+hi)>>1;if(t[m]<=x)lo=m+1;else hi=m;}return lo-1;}
  /** Indice dell'elemento di `t` più vicino a x. */
  function nearest(t,x){if(!t.length)return -1;const i=floor(t,x);if(i<0)return 0;if(i>=t.length-1)return t.length-1;return x-t[i]<=t[i+1]-x?i:i+1;}

  /** Passo «bello» e tacche fra lo e hi (circa `count`). */
  function ticks(lo,hi,count=4){
    if(!fin(lo)||!fin(hi))return [];if(hi===lo){hi=lo+1;}
    const raw=(hi-lo)/Math.max(1,count),p=Math.pow(10,Math.floor(Math.log10(raw))),f=raw/p,step=(f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p;
    const out=[];for(let v=Math.ceil(lo/step-1e-9)*step;v<=hi+step*1e-9;v+=step)out.push(Math.abs(v)<step*1e-9?0:+v.toFixed(10));
    return out;
  }
  /** Limiti dell'asse attorno ai valori (null ignorati): parte da 0 per grandezze positive se `zero`, altrimenti margine e numeri tondi. */
  function extent(arrays,{zero=false,min=null,max=null,pad=.06}={}){
    let lo=Infinity,hi=-Infinity;
    for(const a of arrays)for(const v of a||[])if(fin(v)){if(v<lo)lo=v;if(v>hi)hi=v;}
    if(lo===Infinity)return null;
    if(zero&&lo>=0)lo=0;
    if(min!=null)lo=Math.min(lo,min);if(max!=null)hi=Math.max(hi,max);
    const span=hi-lo||Math.abs(hi)||1;if(!(zero&&lo===0))lo-=span*pad;hi+=span*pad;
    const t=ticks(lo,hi,4),step=t.length>1?t[1]-t[0]:span;
    return [Math.floor(lo/step+1e-9)*step,Math.ceil(hi/step-1e-9)*step];
  }

  /** Dalla risposta di /charts alle serie pronte: {ok, t, km, mid (centro dell'intervallo), lanes, cats, flags, samples, gaps, duration, bucket}. */
  function prepare(p){
    if(!p||p.status!=='ok'||!Array.isArray(p.t)||p.t.length<2)return {ok:false,status:p?.status||'empty'};
    const n=p.t.length,bucket=p.bucket_ms||1000,lanes={};
    for(const [k,v] of Object.entries(p.lanes||{}))if(Array.isArray(v)&&v[0]?.length===n)lanes[k]={mean:v[0],min:v[1],max:v[2]};
    const keys=p.samples?.keys||[],rows=p.samples?.rows||[];
    const samples=rows.map(r=>Object.fromEntries(keys.map((k,i)=>[k==='t_ms'?'t':k,r[i]??null])));
    const mid=p.t.map(t=>t+bucket/2);
    const km=Array.isArray(p.km)&&p.km.length===n?p.km:null;
    const out={ok:true,n,t:p.t,mid,km,bucket,lanes,cats:p.cats||{},flags:p.flags||{},samples,gaps:p.gaps||[],duration:Math.max(p.duration_ms||0,p.t[n-1]+bucket)};
    // consumo istantaneo: litri/ora divisi per la velocità, solo in movimento
    if(lanes.fuel&&lanes.speed)out.l100=lanes.fuel.mean.map((f,i)=>{const s=lanes.speed.mean[i];return fin(f)&&fin(s)&&s>=MIN_L100_KMH?Math.min(60,f/s*100):null;});
    if(out.cats.limit&&lanes.speed)out.over=overRuns(lanes.speed.mean,out.cats.limit);
    return out;
  }

  /** Intervalli oltre il limite letto (più la tolleranza): [{from, to}] in indici; il limite 0 (fine limite) non conta. */
  function overRuns(speed,limit){
    const out=[];let a=null;
    for(let i=0;i<=speed.length;i++){
      const s=speed[i],l=limit[i],over=i<speed.length&&fin(s)&&fin(l)&&l>=30&&s>l+LIMIT_TOL(l);
      if(over&&a===null)a=i;else if(!over&&a!==null){out.push({from:a,to:i-1});a=null;}
    }
    return out;
  }

  /** Ascissa: tempo (ms dall'inizio) o distanza (km a metà intervallo) per ogni intervallo. */
  function xs(d,axis){
    if(axis==='km'&&d.km)return d.km.map((k,i)=>i?(k+d.km[i-1])/2:k/2);
    return d.mid;
  }

  /** Peso in secondi di ogni campione grezzo: metà della distanza dal precedente e dal successivo, fino a SAMPLE_GAP_MS oltre il passo. */
  function weights(samples){
    const n=samples.length;if(!n)return [];
    const dts=[];for(let i=1;i<n;i++)dts.push(samples[i].t-samples[i-1].t);
    const sorted=[...dts].sort((a,b)=>a-b),step=sorted.length?sorted[sorted.length>>1]:1000,cap=step+SAMPLE_GAP_MS;
    return samples.map((_,i)=>{
      const a=i?samples[i].t-samples[i-1].t:null,b=i<n-1?samples[i+1].t-samples[i].t:null;
      const left=a!=null&&a<=cap?a/2:step/2,right=b!=null&&b<=cap?b/2:step/2;return (left+right)/1000;
    });
  }

  /** Istogramma pesato sul tempo: bins [{from, to, s (secondi), share}] di `key` nei campioni (null esclusi). */
  function histogram(samples,key,edges){
    const w=weights(samples),bins=edges.slice(0,-1).map((from,i)=>({from,to:edges[i+1],s:0}));let total=0;
    samples.forEach((r,i)=>{const v=r[key];if(!fin(v))return;const k=bins.findIndex(b=>v>=b.from&&v<b.to);const b=k<0?(v>=edges[edges.length-1]?bins[bins.length-1]:null):bins[k];if(!b)return;b.s+=w[i];total+=w[i];});
    for(const b of bins)b.share=total?b.s/total:0;
    return {bins,total};
  }
  /** Quantile pesato sul tempo di `key` (q 0-1). */
  function quantile(samples,key,q){
    const w=weights(samples),list=samples.map((r,i)=>[r[key],w[i]]).filter(x=>fin(x[0])).sort((a,b)=>a[0]-b[0]);
    const total=list.reduce((a,x)=>a+x[1],0);if(!total)return null;
    let acc=0;for(const [v,wt] of list){acc+=wt;if(acc>=total*q)return v;}return list[list.length-1][0];
  }
  /** Bordi automatici per una grandezza: passi tondi fra 0 e il massimo (al più ~14 barre). */
  function edgesFor(key,samples){
    const preset={speed:[0,10,20,30,40,50,60,70,80,90,100,110,120,130,150],pedal:[0,1,10,20,30,40,50,60,70,80,90,100.01],rpm:[0,900,1200,1500,1800,2100,2400,2700,3000,3500,4000,5000,7000],
      gear:[1,2,3,4,5,6,7,8],brake:[2,5,10,15,20,25,35,50,80,400],fuel:[0,.5,1,2,3,4,5,6,8,10,15,30]};
    if(preset[key])return preset[key];
    const hi=Math.max(...samples.map(r=>r[key]).filter(fin),1);const t=ticks(0,hi,10);return [...t,t[t.length-1]+(t[1]-t[0]||1)];
  }

  /** Rapporti del cambio dai campioni: per marcia km/h ogni 1000 giri (mediana), quanti campioni, tempo. Solo campioni in movimento col motore in presa. */
  function gearRatios(samples){
    const by=new Map(),w=weights(samples);
    samples.forEach((r,i)=>{if(!fin(r.gear)||!fin(r.speed)||!fin(r.rpm)||r.speed<8||r.rpm<800)return;const g=by.get(r.gear)||{gear:r.gear,ratios:[],s:0};g.ratios.push(r.speed/r.rpm*1000);g.s+=w[i];by.set(r.gear,g);});
    return [...by.values()].sort((a,b)=>a.gear-b.gear).map(g=>{const s=[...g.ratios].sort((a,b)=>a-b);return {gear:g.gear,ratio:s[s.length>>1],count:s.length,s:g.s};});
  }

  /** Mappa del motore: celle giri × coppia con tempo (s) e consumo medio (L/h). rpmStep/nmStep = larghezza delle celle. */
  function engineMap(samples,{rpmStep=250,nmStep=10}={}){
    const w=weights(samples),cells=new Map();let maxS=0,lo=[Infinity,Infinity],hi=[-Infinity,-Infinity];
    samples.forEach((r,i)=>{
      if(!fin(r.rpm)||!fin(r.torque)||r.rpm<500)return;
      const x=Math.floor(r.rpm/rpmStep)*rpmStep,y=Math.floor(r.torque/nmStep)*nmStep,k=`${x}|${y}`;
      const c=cells.get(k)||{rpm:x,nm:y,s:0,fuelW:0,fuelS:0};c.s+=w[i];if(fin(r.fuel)){c.fuelW+=r.fuel*w[i];c.fuelS+=w[i];}cells.set(k,c);
      lo=[Math.min(lo[0],x),Math.min(lo[1],y)];hi=[Math.max(hi[0],x),Math.max(hi[1],y)];
    });
    const list=[...cells.values()].map(c=>({rpm:c.rpm,nm:c.nm,s:c.s,fuel:c.fuelS?c.fuelW/c.fuelS:null}));
    for(const c of list)maxS=Math.max(maxS,c.s);
    return list.length?{cells:list,maxS,maxFuel:Math.max(0,...list.map(c=>c.fuel||0)),rpm:[lo[0],hi[0]+rpmStep],nm:[lo[1],hi[1]+nmStep],rpmStep,nmStep}:null;
  }

  /** Consumo per fascia di velocità: litri, km, tempo e L/100 km (solo con almeno 0,2 km nella fascia). La fascia 0 è «fermo o quasi». */
  function speedBands(samples,bands=SPEED_BANDS){
    const w=weights(samples),out=bands.map(([a,b])=>({from:a,to:b,l:0,km:0,s:0}));let total=0;
    samples.forEach((r,i)=>{
      if(!fin(r.speed))return;const b=out.find(x=>r.speed>=x.from&&r.speed<x.to);if(!b)return;
      b.s+=w[i];total+=w[i];b.km+=r.speed*w[i]/3600;if(fin(r.fuel))b.l+=r.fuel*w[i]/3600;
    });
    for(const b of out){b.l100=b.km>=.2?b.l/b.km*100:null;b.share=total?b.s/total:0;}
    return out;
  }

  /** Spezzoni di valori uguali consecutivi (categorie e bandiere): [{from, to, v}] in indici, i null esclusi. */
  function runs(values,same=(a,b)=>a===b){
    const out=[];let cur=null;
    values.forEach((v,i)=>{if(v==null){cur=null;return;}if(cur&&same(cur.v,v)&&cur.to===i-1){cur.to=i;}else{cur={from:i,to:i,v};out.push(cur);}});
    return out;
  }

  /** mm:ss o h:mm:ss dall'inizio del viaggio. */
  function clock(ms){
    if(!fin(ms))return '—';const s=Math.max(0,Math.round(ms/1000)),h=Math.floor(s/3600),m=Math.floor(s/60)%60,x=s%60;
    return h?`${h}:${String(m).padStart(2,'0')}:${String(x).padStart(2,'0')}`:`${m}:${String(x).padStart(2,'0')}`;
  }
  /** Numero all'italiana con `d` decimali. */
  const num=(v,d=0)=>fin(v)?v.toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';

  const api={MIN_L100_KMH,SPEED_BANDS,LIMIT_TOL,floor,nearest,ticks,extent,prepare,overRuns,xs,weights,histogram,quantile,edgesFor,gearRatios,engineMap,speedBands,runs,clock,num};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveTripChartsModel=api;
})(globalThis);

/* WAVE Next — scheda «Grafici» del viaggio (GUI-100, ADR-0162): il motore dei grafici, senza dipendenze dal resto di Next, così lo usa anche
   la pagina dei link condivisi (share.js). Dati da /charts già preparati da WaveTripChartsModel.
   Un «tavolo» (board) tiene dati, asse (tempo o distanza), tratto visibile e cursore; ogni grafico lo ascolta:
   - Cronologia: corsie una sotto l'altra sulla stessa ascissa, ciascuna col suo asse; cursore comune, trascinare = ingrandire, navigatore sotto;
   - grafici congiunti (marce, mappa del motore, consumo per velocità, distribuzioni, salite, tratto) calcolati sul tratto ingrandito.
   Un clic (o «Apri il Replay» al tocco) porta il Replay a quell'istante. Movimento solo su azione o al primo disegno, mai con «riduci movimento». */
(function(root){
  'use strict';
  const NS='http://www.w3.org/2000/svg';
  const TM=()=>root.WaveTripChartsModel;
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const S=(tag,attrs={},...kids)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))if(v!=null)n.setAttribute(k,v);for(const k of kids)if(k!=null)n.append(k);return n;};
  /** Elemento HTML: 'div.a.b' con attributi (class, dataset, on…) e figli. */
  function H(sel,attrs={},...kids){
    if(attrs==null||typeof attrs!=='object'||attrs instanceof Node||Array.isArray(attrs)){kids.unshift(attrs);attrs={};}
    const [tag,...cls]=sel.split('.'),n=document.createElement(tag||'div');if(cls.length)n.className=cls.join(' ');
    for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else if(k==='dataset')Object.assign(n.dataset,v);else if(k==='style')Object.assign(n.style,v);else n.setAttribute(k,v);}
    for(const k of kids.flat(Infinity))if(k!=null&&k!==false)n.append(k instanceof Node?k:String(k));
    return n;
  }
  const num=(v,d=0)=>TM().num(v,d);
  const ease=k=>1-Math.pow(1-k,3);
  const path=pts=>pts.map((p,i)=>`${i?'L':'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
  const GEAR_COLORS=['--chart-1','--chart-2','--chart-3','--chart-5','--chart-7','--chart-6','--chart-8'];
  const gearColor=g=>`var(${GEAR_COLORS[(g-1)%GEAR_COLORS.length]})`;
  const dur=s=>{if(!fin(s))return '—';s=Math.round(s);return s>=3600?`${Math.floor(s/3600)} h ${String(Math.floor(s/60)%60).padStart(2,'0')} min`:s>=60?`${Math.floor(s/60)} min ${String(s%60).padStart(2,'0')} s`:`${s} s`;};
  /** Cattura del puntatore: un puntatore che non c'è più (o sintetico) non deve fermare il trascinamento. */
  const capture=(el,e)=>{try{el.setPointerCapture?.(e.pointerId);}catch{/* niente cattura: il trascinamento resta dentro l'elemento */}};
  const DBL_MS=260;   // attesa del secondo clic prima di aprire il Replay
  const pct=v=>`${num(v*100,v<.1&&v>0?1:0)}%`;

  // ============================ corsie della cronologia ==============================================================================
  const LANES=[
    {id:'speed',title:'Velocità',unit:'km/h',d:0,color:'--chart-1',h:116,zero:true,band:true},
    {id:'rpm',title:'Giri motore',unit:'giri/min',d:0,color:'--chart-5',h:96,zero:true,band:true},
    {id:'gear',title:'Marcia',kind:'gear',h:30},
    {id:'pedals',title:'Acceleratore e freno',kind:'mirror',h:112},
    {id:'fuel',title:'Consumo',unit:'L/h',d:1,color:'--chart-3',h:88,zero:true,area:true},
    {id:'altitude',title:'Quota',unit:'m',d:0,color:'--chart-8',h:84,area:true},
    {id:'accel',title:'Accelerazione',unit:'m/s²',d:1,color:'--chart-6',h:84,signed:true},
    {id:'steer',title:'Volante',unit:'°',d:0,color:'--chart-7',h:84,signed:true},
    {id:'temps',title:'Temperature',unit:'°C',d:1,kind:'multi',h:84,series:[['ambient','esterna','--chart-7'],['evap','evaporatore','--chart-6'],['intake','aria al clima','--chart-8']]},
    {id:'tank',title:'Serbatoio',unit:'L',d:1,color:'--chart-3',h:72},
    {id:'events',title:'Eventi',kind:'events'}];
  const DEFAULT_ON=['speed','rpm','gear','pedals','fuel','altitude','events'];
  const EVENT_ROWS=[['mode','Modalità'],['stt','Stop&Start'],['grip','ESP · ABS · trazione'],['over','Oltre il limite']];
  const LANE_KEY='wave-next-charts-lanes';
  const readLanes=()=>{try{const v=JSON.parse(localStorage.getItem(LANE_KEY));return Array.isArray(v)?v:null;}catch{return null;}};
  const writeLanes=v=>{try{localStorage.setItem(LANE_KEY,JSON.stringify(v));}catch{/* vale per la sessione */}};

  function available(d,lane){
    const L=d.lanes;
    switch(lane.id){
      case 'gear':return !!d.cats.gear;
      case 'pedals':return !!(L.pedal||L.brake);
      case 'temps':return lane.series.some(([k])=>L[k]);
      case 'events':return eventRows(d).length>0;
      default:return !!L[lane.id];
    }
  }
  function eventRows(d){
    return EVENT_ROWS.filter(([k])=>k==='mode'?d.cats.mode?.some(v=>v&&v!=='NORMAL'):k==='stt'?d.flags.stt?.some(v=>v>0):k==='grip'?['esp','abs','tcs'].some(f=>d.flags[f]?.some(v=>v>0)):k==='over'?d.over?.length:false);
  }

  // ============================ tavolo =================================================================================================
  /** opts: {openReplay(ms), reduced(), segmented(items, current, onChange)?}. */
  function board(opts={}){
    const subs=new Set(),reduced=()=>!!(opts.reduced?.()??root.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const B={d:null,axis:'t',view:null,cursor:null,from:null,
      on(fn){subs.add(fn);return ()=>subs.delete(fn);},
      /** Come `on`, e se i dati ci sono già il grafico li riceve subito (schede create dopo il caricamento). */
      listen(fn){subs.add(fn);if(B.d?.ok)fn('data');return ()=>subs.delete(fn);},
      emit(what,arg){for(const fn of subs){try{fn(what,arg);}catch(e){console.error(e);}}},
      reduced,open:ms=>opts.openReplay?.(ms),openLabel:opts.openLabel||'apri il Replay',openButton:opts.openButton||'Apri il Replay',seg:(items,cur,fn)=>(opts.segmented||segFallback)(items,cur,fn)};
    let anim=0;
    B.set=payload=>{B.d=TM().prepare(payload);B.view=B.d.ok?full():null;B.cursor=null;B.emit('data');B.emit('range');};
    B.xs=()=>B.d?.ok?TM().xs(B.d,B.axis):[];
    const full=()=>{const xs=B.xs();return B.axis==='km'?[0,Math.max(xs[xs.length-1]||0,1e-3)]:[0,B.d.duration];};
    B.full=full;
    B.setAxis=a=>{if(a===B.axis||!B.d?.ok)return;const r=B.range();B.axis=a;B.view=r?viewOf(r):full();B.emit('axis');B.emit('view');};
    /** Tratto visibile in tempo [ms, ms] (per i grafici congiunti); null = tutto il viaggio. */
    B.range=()=>{
      if(!B.d?.ok||!B.view)return null;const f=full();if(B.view[0]<=f[0]+1e-9&&B.view[1]>=f[1]-1e-9)return null;
      if(B.axis==='t')return [B.view[0],B.view[1]];
      const xs=B.xs(),i=Math.max(0,TM().floor(xs,B.view[0])),j=clamp(TM().floor(xs,B.view[1])+1,0,xs.length-1);return [B.d.t[i],B.d.t[j]+B.d.bucket];
    };
    function viewOf([a,b]){
      if(B.axis==='t')return [a,b];
      const xs=B.xs(),i=clamp(TM().nearest(B.d.mid,a),0,xs.length-1),j=clamp(TM().nearest(B.d.mid,b),0,xs.length-1);return j>i?[xs[i],xs[j]]:full();
    }
    /** Porta il tratto visibile a [a, b] (unità dell'asse), con un passaggio morbido se il movimento è ammesso. */
    B.zoom=(a,b,{animate=true}={})=>{
      const f=full(),min=B.axis==='t'?Math.max(B.d.bucket*6,20000):.05;
      let lo=Math.min(a,b),hi=Math.max(a,b);if(hi-lo<min){const c=(lo+hi)/2;lo=c-min/2;hi=c+min/2;}
      if(lo<f[0]){hi+=f[0]-lo;lo=f[0];}if(hi>f[1]){lo-=hi-f[1];hi=f[1];}lo=Math.max(f[0],lo);
      const from=[...B.view],to=[lo,hi],my=++anim;
      if(!animate||B.reduced()){B.view=to;B.emit('view');B.emit('range');return;}
      const t0=performance.now(),T=420;
      const step=now=>{if(my!==anim)return;const k=ease(Math.min(1,(now-t0)/T));B.view=[from[0]+(to[0]-from[0])*k,from[1]+(to[1]-from[1])*k];B.emit('view');if(k<1)requestAnimationFrame(step);else B.emit('range');};
      requestAnimationFrame(step);
    };
    B.reset=()=>{if(B.d?.ok)B.zoom(...full());};
    B.scale=k=>{if(!B.view)return;const c=B.cursor!=null?B.xs()[B.cursor]:(B.view[0]+B.view[1])/2,w=(B.view[1]-B.view[0])*k;B.zoom(c-(c-B.view[0])*k,c-(c-B.view[0])*k+w);};
    /** Cursore su un intervallo (indice), `from` = chi lo muove (il grafico non ridisegna se stesso due volte). */
    B.point=(i,from=null)=>{if(i===B.cursor&&from===B.from)return;B.cursor=i;B.from=from;B.emit('cursor');};
    /** Cursore sull'istante `ms` (dai grafici congiunti). */
    B.pointAt=(ms,from)=>B.point(ms==null||!B.d?.ok?null:TM().nearest(B.d.mid,ms),from);
    /** Campioni grezzi dentro il tratto visibile. */
    B.samples=()=>{const r=B.range(),s=B.d?.ok?B.d.samples:[];return r?s.filter(x=>x.t>=r[0]&&x.t<=r[1]):s;};
    return B;
  }
  function segFallback(items,current,onChange){
    const seg=H('div.seg',{role:'group'});
    for(const [value,label] of items)seg.append(H('button',{type:'button','aria-pressed':String(value===current),onclick(){for(const b of seg.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===this));onChange(value);}},label));
    return seg;
  }
  /** Didascalia del tratto: «Tutto il viaggio» o «dal minuto … al …». */
  function rangeText(B){
    const r=B.range();if(!r)return 'Tutto il viaggio';
    return `Tratto ${TM().clock(r[0])}–${TM().clock(r[1])}`;
  }

  // ============================ tooltip =================================================================================================
  function tipFor(box){
    const tip=H('div.tc-tip',{role:'status','aria-live':'polite'});tip.hidden=true;box.append(tip);
    return {show(x,y,lines){
      tip.replaceChildren(...lines.map((l,i)=>H(i?'span':'strong',l)));tip.hidden=false;
      const bw=box.clientWidth,tw=tip.offsetWidth,th=tip.offsetHeight;
      tip.style.left=`${clamp(x-tw/2,0,Math.max(0,bw-tw))}px`;tip.style.top=`${Math.max(0,y-th-12)}px`;
    },hide(){tip.hidden=true;}};
  }

  // ============================ cronologia ==============================================================================================
  function timeline(B){
    const PAD_R=46,PAD_L=8,AXIS_H=20,GAP=10,NAV_H=46;
    const svg=S('svg',{class:'tc-tl__svg',role:'img','aria-label':'Cronologia del viaggio: corsie sincronizzate'}),nav=S('svg',{class:'tc-nav',role:'img','aria-label':'Navigatore: tutto il viaggio con il tratto visibile'});
    const labels=H('div.tc-tl__labels'),chip=H('div.tc-chip'),stage=H('div.tc-tl__stage',{tabindex:'0','aria-label':'Cronologia. Frecce per spostare il cursore, Invio per aprire il Replay, + e − per ingrandire, 0 per tutto il viaggio.'},svg,labels,chip);
    chip.hidden=true;
    const lanesMenu=H('div.tc-chips',{role:'group','aria-label':'Corsie visibili'}),hint=H('p.tc-hint');
    const zoomBtns=H('div.tc-zoom',
      H('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Riduci',title:'Riduci (−)',onclick:()=>B.scale(1.8)},'−'),
      H('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Ingrandisci',title:'Ingrandisci (+)',onclick:()=>B.scale(1/1.8)},'+'),
      H('button.btn.btn--soft.btn--sm.tc-all',{type:'button',onclick:()=>B.reset()},'Tutto'));
    const axisSeg=B.seg([['t','Tempo'],['km','Distanza']],B.axis,v=>B.setAxis(v));
    const el=H('div.tc-tl',H('div.tc-tl__bar',axisSeg,zoomBtns),lanesMenu,stage,H('div.tc-tl__nav',nav),hint);
    let on=(readLanes()||DEFAULT_ON).slice(),shown=[],W=0,layout=[],revealed=false,drag=null,dragFrom=null,touchy=false,clickT=0;
    const plotW=()=>W-PAD_L-PAD_R;
    const X=v=>PAD_L+(v-B.view[0])/(B.view[1]-B.view[0]||1)*plotW();
    const V=px=>B.view[0]+(px-PAD_L)/plotW()*(B.view[1]-B.view[0]);
    function chips(){
      const d=B.d;lanesMenu.replaceChildren(...LANES.filter(l=>available(d,l)).map(l=>H('button.chip',{type:'button','aria-pressed':String(on.includes(l.id)),onclick(){
        on=on.includes(l.id)?on.filter(x=>x!==l.id):[...on,l.id];if(!on.some(x=>LANES.find(q=>q.id===x&&available(d,q))))on=[l.id];writeLanes(on);chips();build();}},l.title)));
    }
    /** Posizioni delle corsie visibili. */
    function build(){
      const d=B.d;if(!d?.ok)return;
      shown=LANES.filter(l=>on.includes(l.id)&&available(d,l));let y=8;
      layout=shown.map(l=>{const hh=l.kind==='events'?eventRows(d).length*16+8:l.h,box={lane:l,y,h:hh};y+=hh+GAP;return box;});
      svg.dataset.h=String(y+AXIS_H);svg.style.height=`${y+AXIS_H}px`;
      labels.replaceChildren(...layout.map(b=>{const val=H('b.tc-lab__v'),lab=H('div.tc-lab',{style:{top:`${b.y}px`}},H('span',b.lane.title),val);b.val=val;return lab;}));
      revealed=false;draw();
    }
    // ---- disegno ------------------------------------------------------------------------------------------------------------------------------------
    function visibleIdx(xs){const a=Math.max(0,TM().floor(xs,B.view[0])-1),b=Math.min(xs.length-1,TM().floor(xs,B.view[1])+2);return [a,b];}
    function line(xs,vals,a,b,y){const segs=[];let cur=null;for(let i=a;i<=b;i++){const v=vals[i];if(!fin(v)){cur=null;continue;}if(!cur){cur=[];segs.push(cur);}cur.push([X(xs[i]),y(v)]);}return segs;}
    function areaD(segs,base){return segs.filter(s=>s.length>1).map(s=>`${path(s)}L${s[s.length-1][0].toFixed(1)} ${base.toFixed(1)}L${s[0][0].toFixed(1)} ${base.toFixed(1)}Z`).join('');}
    function bandD(xs,lo,hi,a,b,y){
      let out='',cur=[];const flush=()=>{if(cur.length>1){out+=`${path(cur.map(i=>[X(xs[i]),y(hi[i])]))}L${[...cur].reverse().map(i=>`${X(xs[i]).toFixed(1)} ${y(lo[i]).toFixed(1)}`).join('L')}Z`;}cur=[];};
      for(let i=a;i<=b;i++){if(fin(lo[i])&&fin(hi[i]))cur.push(i);else flush();}flush();return out;
    }
    /** Bordo di un intervallo: a metà strada dal vicino (dir -1 sinistra, 1 destra). */
    function edge(xs,i,dir){const j=i+dir,o=xs[j]??(xs[i]+(xs[i]-(xs[i-dir]??xs[i]))*1);return xs[i]+(o-xs[i])/2;}
    function yScale(box,lo,hi){const top=box.y+6,bot=box.y+box.h-2;return v=>bot-(v-lo)/((hi-lo)||1)*(bot-top);}
    function yTicks(g,box,lo,hi,y,fmt){
      for(const v of TM().ticks(lo,hi,box.h<90?2:3)){if(v<lo-1e-9||v>hi+1e-9)continue;const py=y(v);g.append(S('line',{class:'grid',x1:PAD_L,x2:W-PAD_R,y1:py,y2:py}),S('text',{x:W-PAD_R+6,y:py+3},fmt(v)));}
    }
    function draw(){
      const d=B.d;if(!d?.ok||!W||!B.view)return;
      const xs=B.xs(),[a,b]=visibleIdx(xs),total=Number(svg.dataset.h)||200;
      svg.setAttribute('viewBox',`0 0 ${W} ${total}`);
      const clipId='tc-clip',g=S('g',{'clip-path':`url(#${clipId})`}),axes=S('g',{class:'tc-axes'});
      const clip=S('rect',{x:PAD_L,y:0,width:plotW(),height:total});
      const defs=S('defs',{},S('clipPath',{id:clipId},clip),S('pattern',{id:'tc-hatch',width:6,height:6,patternUnits:'userSpaceOnUse',patternTransform:'rotate(45)'},S('line',{x1:0,y1:0,x2:0,y2:6,class:'tc-hatch'})));
      // buchi di registrazione (solo sull'asse del tempo: sulla distanza un buco non avanza)
      if(B.axis==='t')for(const [ga,gb] of d.gaps){if(gb<B.view[0]||ga>B.view[1])continue;const x1=X(ga),x2=X(gb);g.append(S('rect',{x:x1,y:0,width:Math.max(1,x2-x1),height:total-AXIS_H,fill:'url(#tc-hatch)',class:'tc-gap'},S('title',{},`Nessun dato registrato per ${dur((gb-ga)/1000)}`)));}
      for(const box of layout){
        const l=box.lane,L=d.lanes;
        if(l.kind==='gear'){
          for(const r of TM().runs(d.cats.gear)){if(r.to<a||r.from>b)continue;const x1=X(edge(xs,r.from,-1)),x2=X(edge(xs,r.to,1));
            g.append(S('rect',{x:x1,y:box.y+12,width:Math.max(1,x2-x1-1),height:box.h-12,rx:3,class:'tc-gear',style:`fill:${gearColor(r.v)}`}));
            if(x2-x1>16)g.append(S('text',{x:(x1+x2)/2,y:box.y+box.h-5,'text-anchor':'middle',class:'tc-gear__n'},String(r.v)));}
          continue;
        }
        if(l.kind==='events'){
          eventRows(d).forEach(([k,name],row)=>{
            const yy=box.y+row*16+14;
            axes.append(S('text',{x:W-PAD_R+6,y:yy+3,class:'tc-evlab'},name.split(' ')[0]));
            const put=(x1,x2,cls,title)=>{if(x2<PAD_L||x1>W-PAD_R)return;g.append(S('rect',{x:x1,y:yy-4,width:Math.max(2,x2-x1),height:8,rx:2,class:`tc-ev ${cls}`},S('title',{},title)));};
            const span=r=>[X(edge(xs,r.from,-1)),X(edge(xs,r.to,1))];
            if(k==='mode')for(const r of TM().runs(d.cats.mode)){if(r.v==='NORMAL')continue;const [x1,x2]=span(r);put(x1,x2,r.v==='ECO'?'is-eco':'is-sport',r.v==='ECO'?'Modalità Eco':'Modalità Sport');}
            if(k==='stt')for(const r of TM().runs(d.flags.stt.map(v=>v>0?1:null))){const [x1,x2]=span(r);put(x1,x2,'is-stt','Motore fermato dallo Stop&Start');}
            if(k==='grip'){const any=d.flags.esp?.map((_,i)=>['esp','abs','tcs'].filter(f=>d.flags[f]?.[i]>0).join(' ')||null)||[];for(const r of TM().runs(any)){const [x1,x2]=span(r);put(x1,x2,'is-grip',`Intervento: ${r.v.toUpperCase().replace(/ /g,', ')}`);}}
            if(k==='over')for(const r of d.over){const [x1,x2]=span(r);put(x1,x2,'is-over','Oltre il limite letto dalla telecamera');}
          });
          continue;
        }
        if(l.kind==='mirror'){
          const ped=L.pedal?.mean,brk=L.brake?.max,mid=box.y+box.h*.52,topH=mid-box.y-4,botH=box.y+box.h-mid-2;
          const bmax=Math.max(10,...(brk||[]).slice(a,b+1).filter(fin))*1.08;
          const yp=v=>mid-v/100*topH,yb=v=>mid+Math.max(0,v)/bmax*botH;
          axes.append(S('line',{class:'zero',x1:PAD_L,x2:W-PAD_R,y1:mid,y2:mid}),S('text',{x:W-PAD_R+6,y:box.y+12},'100%'),S('text',{x:W-PAD_R+6,y:box.y+box.h-2},`${num(bmax,0)} bar`));
          if(ped){const s=line(xs,ped,a,b,yp);g.append(S('path',{d:areaD(s,mid),class:'tc-area',style:'fill:var(--chart-2)'}),S('path',{d:s.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:'stroke:var(--chart-2)'}));}
          if(brk){const s=line(xs,brk,a,b,yb);g.append(S('path',{d:areaD(s,mid),class:'tc-area',style:'fill:var(--chart-4)'}),S('path',{d:s.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:'stroke:var(--chart-4)'}));}
          box.y2v={ped:yp,brk:yb};continue;
        }
        const series=l.kind==='multi'?l.series.filter(([k])=>L[k]).map(([k,,c])=>({k,c,v:L[k].mean})):[{k:l.id,c:l.color,v:L[l.id].mean,lo:L[l.id].min,hi:L[l.id].max}];
        const vis=series.flatMap(s=>[s.v.slice(a,b+1),l.band?s.hi.slice(a,b+1):[]]);
        if(l.id==='speed'&&d.cats.limit)vis.push(d.cats.limit.slice(a,b+1).map(v=>v>0?v:null));
        const ext=TM().extent(vis,{zero:l.zero})||[0,1],y=yScale(box,ext[0],ext[1]);box.scale=y;
        yTicks(axes,box,ext[0],ext[1],y,v=>num(v,Math.abs(ext[1]-ext[0])<5?1:0));
        if(l.signed&&ext[0]<0&&ext[1]>0)axes.append(S('line',{class:'zero',x1:PAD_L,x2:W-PAD_R,y1:y(0),y2:y(0)}));
        if(l.id==='speed'&&d.over)for(const r of d.over){if(r.to<a||r.from>b)continue;const x1=X(xs[r.from]),x2=X(xs[r.to]);g.append(S('rect',{x:x1-1,y:box.y,width:Math.max(2,x2-x1+2),height:box.h,class:'tc-over'}));}
        for(const s of series){
          if(l.band&&s.lo)g.append(S('path',{d:bandD(xs,s.lo,s.hi,a,b,y),class:'tc-band',style:`fill:var(${s.c})`}));
          const segs=line(xs,s.v,a,b,y);
          if(l.area)g.append(S('path',{d:areaD(segs,y(Math.max(ext[0],0))),class:'tc-area',style:`fill:var(${s.c})`}));
          g.append(S('path',{d:segs.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:`stroke:var(${s.c})`}));
        }
        if(l.id==='speed'&&d.cats.limit){
          // limite letto: linea a gradini, si interrompe dove il cartello dice «fine limite» o non c'è
          let dd='',prev=null;for(let i=a;i<=b;i++){const v=d.cats.limit[i];if(!(v>0)){prev=null;continue;}const x1=X(xs[i]-(i?xs[i]-xs[i-1]:0)/2),yy=y(v);dd+=prev===null?`M${x1.toFixed(1)} ${yy.toFixed(1)}`:`L${x1.toFixed(1)} ${y(prev).toFixed(1)}L${x1.toFixed(1)} ${yy.toFixed(1)}`;dd+=`L${X(xs[i]).toFixed(1)} ${yy.toFixed(1)}`;prev=v;}
          g.append(S('path',{d:dd,class:'tc-limit'}));
        }
      }
      // asse orizzontale
      const ay=total-AXIS_H+2;axes.append(S('line',{class:'tc-baseline',x1:PAD_L,x2:W-PAD_R,y1:ay,y2:ay}));
      const step=B.axis==='t'?timeStep(B.view[1]-B.view[0],plotW()):null;
      const tk=B.axis==='t'?range(Math.ceil(B.view[0]/step)*step,B.view[1],step):TM().ticks(B.view[0],B.view[1],Math.max(2,Math.floor(plotW()/90)));
      for(const v of tk){const px=X(v);if(px<PAD_L+12||px>W-PAD_R-12)continue;axes.append(S('line',{class:'grid',x1:px,x2:px,y1:4,y2:ay}),S('text',{x:px,y:total-4,'text-anchor':'middle'},B.axis==='t'?TM().clock(v):`${num(v,step==null&&(tk[1]-tk[0])<1?1:0)} km`));}
      const cross=S('line',{class:'tc-cross',y1:0,y2:ay,x1:0,x2:0,visibility:'hidden'}),dots=S('g',{class:'tc-dots'}),brush=S('rect',{class:'tc-brush',x:0,y:0,width:0,height:ay,visibility:'hidden'});
      svg.replaceChildren(defs,axes,g,brush,cross,dots);svg.cross=cross;svg.dots=dots;svg.brush=brush;
      if(!revealed&&!B.reduced()){revealed=true;clip.setAttribute('width','0');const t0=performance.now();const grow=now=>{const k=ease(Math.min(1,(now-t0)/1100));clip.setAttribute('width',String(plotW()*k));if(k<1)requestAnimationFrame(grow);};requestAnimationFrame(grow);}
      revealed=true;
      drawNav();cursor();
    }
    const range=(a,b,s)=>{const o=[];for(let v=a;v<=b+1e-9&&o.length<60;v+=s)o.push(v);return o;};
    function timeStep(span,px){const want=span/Math.max(2,px/90),steps=[1e3,5e3,1e4,15e3,3e4,6e4,12e4,3e5,6e5,9e5,18e5,36e5,72e5];return steps.find(s=>s>=want)||steps[steps.length-1];}
    function drawNav(){
      const d=B.d,xs=B.xs(),f=B.full(),w=W,hh=NAV_H,sp=d.lanes.speed?.mean||d.lanes.rpm?.mean;if(!sp)return;
      const x=v=>PAD_L+(v-f[0])/(f[1]-f[0]||1)*(w-PAD_L-PAD_R),mx=Math.max(1,...sp.filter(fin)),y=v=>hh-4-v/mx*(hh-10);
      const segs=[];let cur=null;sp.forEach((v,i)=>{if(!fin(v)){cur=null;return;}if(!cur){cur=[];segs.push(cur);}cur.push([x(xs[i]),y(v)]);});
      const x1=x(B.view[0]),x2=x(B.view[1]);
      nav.setAttribute('viewBox',`0 0 ${w} ${hh}`);
      nav.replaceChildren(S('path',{class:'tc-nav__area',d:segs.filter(s=>s.length>1).map(s=>`${path(s)}L${s[s.length-1][0].toFixed(1)} ${hh-2}L${s[0][0].toFixed(1)} ${hh-2}Z`).join('')}),
        S('rect',{class:'tc-nav__dim',x:PAD_L,y:0,width:Math.max(0,x1-PAD_L),height:hh}),S('rect',{class:'tc-nav__dim',x:x2,y:0,width:Math.max(0,w-PAD_R-x2),height:hh}),
        S('rect',{class:'tc-nav__win',x:x1,y:1,width:Math.max(4,x2-x1),height:hh-2,rx:5}));
      nav.toV=px=>f[0]+(px-PAD_L)/(w-PAD_L-PAD_R)*(f[1]-f[0]);
    }
    // ---- cursore ---------------------------------------------------------------------------------------------------------------------------------
    function readout(i){
      const d=B.d,L=d.lanes;
      for(const box of layout){
        const l=box.lane;let t='';
        if(i!=null){
          if(l.kind==='gear'){const g=d.cats.gear[i];t=g?`${g}ª`:'—';}
          else if(l.kind==='mirror'){t=[L.pedal?`${num(L.pedal.mean[i],0)}%`:null,L.brake?`${num(L.brake.max[i],0)} bar`:null].filter(Boolean).join(' · ');}
          else if(l.kind==='events'){const m=d.cats.mode?.[i];t=[m&&m!=='NORMAL'?(m==='ECO'?'Eco':'Sport'):null,d.flags.stt?.[i]>0?'Stop&Start':null,['esp','abs','tcs'].filter(f=>d.flags[f]?.[i]>0).map(f=>f.toUpperCase()).join(' ')||null].filter(Boolean).join(' · ')||'—';}
          else if(l.kind==='multi'){t=l.series.filter(([k])=>L[k]).map(([k,name])=>`${name} ${num(L[k].mean[i],1)}`).join(' · ')+' °C';}
          else{const v=L[l.id].mean[i];t=fin(v)?`${num(v,l.d)} ${l.unit}`:'—';
            if(l.id==='speed'&&d.cats.limit?.[i]>0)t+=` · limite ${d.cats.limit[i]}`;
            if(l.id==='fuel'&&fin(d.l100?.[i]))t+=` · ${num(d.l100[i],1)} L/100 km`;}
        }
        if(box.val.textContent!==t)box.val.textContent=t;
      }
    }
    function cursor(){
      const d=B.d;if(!d?.ok||!svg.cross)return;const i=B.cursor,xs=B.xs();
      readout(i);
      if(i==null||xs[i]<B.view[0]||xs[i]>B.view[1]){svg.cross.setAttribute('visibility','hidden');svg.dots.replaceChildren();chip.hidden=true;return;}
      const px=X(xs[i]);svg.cross.setAttribute('x1',px);svg.cross.setAttribute('x2',px);svg.cross.setAttribute('visibility','visible');
      const dots=[];
      for(const box of layout){
        const l=box.lane;
        if(box.scale&&!l.kind){const v=d.lanes[l.id].mean[i];if(fin(v))dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.scale(v),r:4,style:`stroke:var(${l.color})`}));}
        if(l.kind==='mirror'&&box.y2v){const p=d.lanes.pedal?.mean[i],q=d.lanes.brake?.max[i];if(fin(p))dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.y2v.ped(p),r:4,style:'stroke:var(--chart-2)'}));if(fin(q)&&q>0)dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.y2v.brk(q),r:4,style:'stroke:var(--chart-4)'}));}
      }
      svg.dots.replaceChildren(...dots);
      const t=d.mid[i],km=d.km?.[i];
      chip.replaceChildren(H('strong',TM().clock(t)),km!=null?H('span',`${num(km,km<10?2:1)} km`):null,
        touchy?H('button.btn.btn--sm',{type:'button',onclick:e=>{e.stopPropagation();B.open(t);}},B.openButton):H('span.tc-chip__go',`clic: ${B.openLabel}`));
      chip.hidden=false;const cw=chip.offsetWidth;chip.style.left=`${clamp(px-cw/2,0,Math.max(0,W-cw))}px`;
    }
    // ---- puntatore ----------------------------------------------------------------------------------------------------------------------------
    const local=e=>{const r=svg.getBoundingClientRect();return [(e.clientX-r.left)*(W/(r.width||W)),e.clientY-r.top];};
    const idxAt=px=>TM().nearest(B.xs(),V(clamp(px,PAD_L,W-PAD_R)));
    stage.addEventListener('pointermove',e=>{
      if(!B.d?.ok)return;const [px]=local(e);touchy=e.pointerType!=='mouse';
      if(drag){const x0=Math.min(drag.x,px),x1=Math.max(drag.x,px);if(Math.abs(px-drag.x)>6){drag.moved=true;svg.brush.setAttribute('x',clamp(x0,PAD_L,W-PAD_R));svg.brush.setAttribute('width',clamp(x1,PAD_L,W-PAD_R)-clamp(x0,PAD_L,W-PAD_R));svg.brush.setAttribute('visibility','visible');}}
      B.point(idxAt(px),'tl');
    });
    stage.addEventListener('pointerdown',e=>{if(!B.d?.ok||e.button>0||e.target.closest?.('.tc-chip'))return;const [px]=local(e);touchy=e.pointerType!=='mouse';drag={x:px,moved:false,id:e.pointerId};if(e.pointerType==='mouse')capture(stage,e);});
    stage.addEventListener('pointerup',e=>{
      if(!drag)return;const [px]=local(e),dr=drag;drag=null;svg.brush?.setAttribute('visibility','hidden');
      if(dr.moved&&Math.abs(px-dr.x)>12){B.zoom(V(clamp(Math.min(dr.x,px),PAD_L,W-PAD_R)),V(clamp(Math.max(dr.x,px),PAD_L,W-PAD_R)));return;}
      const i=idxAt(px);B.point(i,'tl');
      if(e.pointerType!=='mouse'||i==null)return;
      // un clic apre il Replay dopo un attimo: il secondo clic di un doppio clic lo annulla (doppio clic = tutto il viaggio)
      if(clickT){clearTimeout(clickT);clickT=0;return;}
      const t=B.d.mid[i];clickT=setTimeout(()=>{clickT=0;B.open(t);},DBL_MS);
    });
    stage.addEventListener('pointercancel',()=>{drag=null;svg.brush?.setAttribute('visibility','hidden');});
    stage.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'&&!drag)B.point(null,'tl');});
    stage.addEventListener('dblclick',e=>{e.preventDefault();clearTimeout(clickT);clickT=0;B.reset();});
    stage.addEventListener('wheel',e=>{if(!(e.ctrlKey||e.metaKey)||!B.d?.ok)return;e.preventDefault();const [px]=local(e),c=V(px),k=e.deltaY>0?1.25:.8,w=(B.view[1]-B.view[0])*k;B.zoom(c-(c-B.view[0])*k,c-(c-B.view[0])*k+w,{animate:false});},{passive:false});
    stage.addEventListener('keydown',e=>{
      if(!B.d?.ok)return;const n=B.d.n;let i=B.cursor;
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();const st=e.shiftKey?10:1;i=clamp((i??TM().nearest(B.xs(),(B.view[0]+B.view[1])/2))+(e.key==='ArrowRight'?st:-st),0,n-1);
        const x=B.xs()[i];if(x<B.view[0]||x>B.view[1]){const w=B.view[1]-B.view[0];B.zoom(x-w/2,x+w/2);}B.point(i,'tl');}
      else if(e.key==='Enter'&&i!=null){e.preventDefault();B.open(B.d.mid[i]);}
      else if(e.key==='+'||e.key==='='){e.preventDefault();B.scale(1/1.8);}else if(e.key==='-'){e.preventDefault();B.scale(1.8);}else if(e.key==='0'){e.preventDefault();B.reset();}
    });
    // navigatore: trascina la finestra per spostarti, altrove per scegliere un tratto nuovo
    nav.addEventListener('pointerdown',e=>{
      if(!B.d?.ok||!nav.toV)return;const r=nav.getBoundingClientRect(),px=(e.clientX-r.left)*(W/(r.width||W)),v=nav.toV(px);
      dragFrom={v,view:[...B.view],inside:v>=B.view[0]&&v<=B.view[1]};capture(nav,e);
    });
    nav.addEventListener('pointermove',e=>{
      if(!dragFrom)return;const r=nav.getBoundingClientRect(),v=nav.toV((e.clientX-r.left)*(W/(r.width||W)));
      if(dragFrom.inside){const dv=v-dragFrom.v;B.zoom(dragFrom.view[0]+dv,dragFrom.view[1]+dv,{animate:false});}
      else if(Math.abs(v-dragFrom.v)>(B.full()[1]-B.full()[0])*.005)B.zoom(dragFrom.v,v,{animate:false});
    });
    nav.addEventListener('pointerup',e=>{
      if(!dragFrom)return;const r=nav.getBoundingClientRect(),v=nav.toV((e.clientX-r.left)*(W/(r.width||W))),f=dragFrom;dragFrom=null;
      if(!f.inside&&Math.abs(v-f.v)<=(B.full()[1]-B.full()[0])*.005){const w=B.view[1]-B.view[0];B.zoom(v-w/2,v+w/2);}else B.emit('range');
    });
    nav.addEventListener('dblclick',()=>B.reset());
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>{const w=Math.round(stage.clientWidth);if(w&&w!==W){W=w;draw();}}).observe(stage);
    B.listen(what=>{
      if(what==='data'){if(!B.d?.ok)return;W=Math.round(stage.clientWidth)||W;chips();build();
        hint.textContent=`Trascina sul grafico per ingrandire un tratto, doppio clic per tornare a tutto il viaggio. ${root.matchMedia?.('(pointer: coarse)').matches?`Tocca un punto e poi «${B.openButton}».`:`Un clic: ${B.openLabel} in quel punto.`} Le strisce oblique sono tratti senza dati.`;}
      else if(what==='view'||what==='axis')draw();
      else if(what==='cursor')cursor();
    });
    return {el,redraw(){const w=Math.round(stage.clientWidth);if(w){W=w;draw();}}};
  }

  // ============================ grafici congiunti: base comune ===========================================================================
  /** Grafico «svg.chart» che la griglia dimensiona (redraw(w, h)); `paint(svg, w, h, still)` disegna, ritorna il gestore del puntatore. */
  function sized(B,cls,paint,{w0=420,h0=240}={}){
    const svg=S('svg',{class:`chart tc-chart ${cls}`,role:'img'}),box=H('div.tc-wrap',svg),tip=tipFor(box);let size=[w0,h0],hover=null,real=false,animUntil=0;
    svg.setAttribute('data-grid-still','');
    const draw=(still)=>{const [w,hh]=size;svg.setAttribute('viewBox',`0 0 ${w} ${hh}`);svg.replaceChildren();if(!B.d?.ok){hover=null;return;}hover=paint(svg,w,hh,still||B.reduced())||null;};
    svg.redraw=(w,hh,{still=false}={})=>{
      if(real&&svg.drawn===`${w}x${hh}`)return;svg.drawn=`${w}x${hh}`;size=[w,hh];
      const now=performance.now();if(!real){real=true;animUntil=now+900;}
      draw(still&&now>animUntil);
    };
    const pos=e=>{const r=svg.getBoundingClientRect();return [(e.clientX-r.left)*(size[0]/(r.width||size[0])),(e.clientY-r.top)*(size[1]/(r.height||size[1])),e.clientX-box.getBoundingClientRect().left,e.clientY-box.getBoundingClientRect().top];};
    svg.addEventListener('pointermove',e=>{const h=hover?.(...pos(e));if(h)tip.show(h.x,h.y,h.lines);else tip.hide();});
    svg.addEventListener('pointerleave',()=>{tip.hide();hover?.(null);});
    svg.addEventListener('click',e=>{const h=hover?.(...pos(e));if(h?.t!=null)B.open(h.t);});
    return {svg,box,tip,refresh(){draw(!real);if(real){animUntil=performance.now()+600;svg.drawn=`${size[0]}x${size[1]}`;}},still(){svg.drawn='';draw(true);svg.drawn=`${size[0]}x${size[1]}`;}};
  }
  function axesXY(svg,{w,hh,pad,x,y,xr,yr,xf,yf,xt=5,yt=4}){
    for(const v of TM().ticks(yr[0],yr[1],yt)){if(v<yr[0]-1e-9||v>yr[1]+1e-9)continue;svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},yf(v)));}
    for(const v of TM().ticks(xr[0],xr[1],xt)){if(v<xr[0]-1e-9||v>xr[1]+1e-9)continue;svg.append(S('text',{x:x(v),y:hh-5,'text-anchor':'middle'},xf(v)));}
  }

  // ---- marce: giri × velocità -------------------------------------------------------------------------------------------------------------
  function gearsCard(B){
    const legend=H('div.tc-legend'),foot=H('p.b-foot');let pts=[],ratios=[],scale=null,hl=null;
    const c=sized(B,'tc-scatter',(svg,w,hh,still)=>{
      const s=B.samples().filter(r=>fin(r.speed)&&fin(r.rpm)&&r.rpm>=500);hl=null;
      svg.setAttribute('aria-label','Giri del motore rispetto alla velocità, un colore per marcia');
      if(s.length<10){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Pochi dati in questo tratto.'));pts=[];return null;}
      const pad={l:44,r:12,t:10,b:22},xmax=Math.max(60,...s.map(r=>r.speed))*1.04,ymax=Math.max(2500,...s.map(r=>r.rpm))*1.04;
      const x=v=>pad.l+v/xmax*(w-pad.l-pad.r),y=v=>hh-pad.b-v/ymax*(hh-pad.t-pad.b);scale={x,y};
      axesXY(svg,{w,hh,pad,x,y,xr:[0,xmax],yr:[0,ymax],xf:v=>`${num(v)} km/h`,yf:v=>num(v)});
      for(const r of ratios){const sp=Math.min(xmax,r.ratio*ymax/1000);svg.append(S('line',{class:'tc-ratio',x1:x(0),y1:y(0),x2:x(sp),y2:y(sp/r.ratio*1000),style:`stroke:${gearColor(r.gear)}`}));}
      const g=S('g',{class:still?'':'tc-pop'});
      pts=s.map((r,i)=>{const px=x(r.speed),py=y(r.rpm);g.append(S('circle',{cx:px.toFixed(1),cy:py.toFixed(1),r:2.6,class:'tc-pt',style:`fill:${fin(r.gear)?gearColor(r.gear):'var(--faint)'};--d:${(i/s.length*900).toFixed(0)}ms`}));return [px,py,r];});
      svg.append(g);hl=S('circle',{r:6,class:'tc-hl',cx:0,cy:0,visibility:'hidden'});svg.append(hl);
      return (px,py,bx,by)=>{
        if(px==null){B.point(null,'gears');return null;}
        let best=null,bd=18*18;for(const p of pts){const dd=(p[0]-px)**2+(p[1]-py)**2;if(dd<bd){bd=dd;best=p;}}
        if(!best){hl.setAttribute('visibility','hidden');return null;}
        hl.setAttribute('cx',best[0]);hl.setAttribute('cy',best[1]);hl.setAttribute('visibility','visible');B.pointAt(best[2].t,'gears');
        const r=best[2];return {x:bx,y:by,t:r.t,lines:[`${num(r.speed)} km/h · ${num(r.rpm)} giri`,fin(r.gear)?`${r.gear}ª marcia · ${TM().clock(r.t)}`:TM().clock(r.t),`clic: ${B.openLabel}`]};
      };
    });
    function legendDraw(){
      const s=B.samples();ratios=TM().gearRatios(s);const tot=ratios.reduce((a,r)=>a+r.s,0);
      legend.replaceChildren(...ratios.map(r=>H('span.tc-legend__i',H('i',{style:{background:gearColor(r.gear)}}),H('strong',`${r.gear}ª`),` ${num(r.ratio,1)} km/h ogni 1000 giri · ${pct(tot?r.s/tot:0)}`)));
      foot.textContent=`${rangeText(B)}. Ogni marcia è una retta: più è bassa, più la marcia è lunga. Marcia rilevata dalla centralina dal rapporto giri/velocità.`;
    }
    B.listen(what=>{
      if(what==='data'||what==='range'){legendDraw();c.refresh();}
      else if(what==='cursor'&&B.from!=='gears'&&scale&&pts.length){const t=B.cursor!=null?B.d.mid[B.cursor]:null;let best=null,bd=Infinity;if(t!=null)for(const p of pts){const dd=Math.abs(p[2].t-t);if(dd<bd){bd=dd;best=p;}}
        if(best&&bd<=Math.max(5000,B.d.bucket)){hl.setAttribute('cx',best[0]);hl.setAttribute('cy',best[1]);hl.setAttribute('visibility','visible');}else hl?.setAttribute('visibility','hidden');}
    });
    return {title:'Marce: giri e velocità',icon:'gauge',about:'Ogni punto è un secondo di guida, colorato per marcia: si vedono i rapporti del cambio',body:[c.box,legend,foot]};
  }

  // ---- mappa del motore ---------------------------------------------------------------------------------------------------------------------
  function engineCard(B){
    let mode='time';const foot=H('p.b-foot'),scaleBox=H('div.tc-ramp');
    const seg=B.seg([['time','Tempo'],['fuel','Consumo']],mode,v=>{mode=v;c.refresh();ramp();});
    let map=null;
    const c=sized(B,'tc-heat',(svg,w,hh,still)=>{
      map=TM().engineMap(B.samples());svg.setAttribute('aria-label','Mappa del motore: giri in orizzontale, coppia in verticale');
      if(!map){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Coppia non registrata in questo tratto.'));return null;}
      const pad={l:46,r:10,t:10,b:22},xr=map.rpm,yr=[Math.min(0,map.nm[0]),map.nm[1]];
      const x=v=>pad.l+(v-xr[0])/(xr[1]-xr[0])*(w-pad.l-pad.r),y=v=>hh-pad.b-(v-yr[0])/(yr[1]-yr[0])*(hh-pad.t-pad.b);
      axesXY(svg,{w,hh,pad,x,y,xr,yr,xf:v=>num(v),yf:v=>`${num(v)} Nm`});
      if(yr[0]<0)svg.append(S('line',{class:'zero',x1:pad.l,x2:w-pad.r,y1:y(0),y2:y(0)}));
      const cw=x(xr[0]+map.rpmStep)-x(xr[0]),ch=y(yr[0])-y(yr[0]+map.nmStep),g=S('g',{class:still?'':'tc-fade'});
      const cells=map.cells.map(cl=>{const k=mode==='time'?Math.sqrt(cl.s/map.maxS):cl.fuel!=null&&map.maxFuel?cl.fuel/map.maxFuel:0;const r=S('rect',{x:x(cl.rpm)+.5,y:y(cl.nm+map.nmStep)+.5,width:Math.max(1,cw-1),height:Math.max(1,ch-1),rx:2,class:'tc-cell',style:`fill:var(${mode==='time'?'--chart-1':'--chart-3'});fill-opacity:${(.12+.88*k).toFixed(2)}`});g.append(r);return [r,cl];});
      svg.append(g);
      return (px,py,bx,by)=>{
        if(px==null)return null;const hit=cells.find(([r])=>{const rx=+r.getAttribute('x'),ry=+r.getAttribute('y');return px>=rx&&px<=rx+cw&&py>=ry&&py<=ry+ch;});
        if(!hit)return null;const cl=hit[1];
        return {x:bx,y:by,lines:[`${num(cl.rpm)}–${num(cl.rpm+map.rpmStep)} giri · ${num(cl.nm)}–${num(cl.nm+map.nmStep)} Nm`,`${dur(cl.s)} in questa zona`,cl.fuel!=null?`consumo medio ${num(cl.fuel,1)} L/h`:'consumo non stimato']};
      };
    });
    function ramp(){scaleBox.replaceChildren(H('span',mode==='time'?'poco tempo':'consuma poco'),H('i',{class:mode==='time'?'is-time':'is-fuel'}),H('span',mode==='time'?'molto tempo':'consuma molto'));
      foot.textContent=`${rangeText(B)}. Dove lavora il motore: giri in orizzontale, coppia in verticale. Coppia dalla centralina (0x208), consumo stimato dal modello del viaggio.`;}
    B.listen(what=>{if(what==='data'||what==='range'){ramp();c.refresh();}});
    return {title:'Mappa del motore',icon:'gauge',about:'Giri × coppia: dove lavora il motore, per tempo o per consumo',body:[H('div.tc-row',seg),c.box,scaleBox,foot]};
  }

  // ---- consumo per fascia di velocità ------------------------------------------------------------------------------------------------------------
  function bandsCard(B){
    const foot=H('p.b-foot');
    const c=sized(B,'tc-bars',(svg,w,hh,still)=>{
      const bands=TM().speedBands(B.samples());svg.setAttribute('aria-label','Consumo medio per fascia di velocità');
      if(!bands.some(b=>b.l100!=null)){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Consumo non stimato in questo tratto.'));return null;}
      const pad={l:40,r:8,t:18,b:40},top=TM().extent([bands.map(b=>b.l100)],{zero:true})[1],plotH=hh-pad.t-pad.b,step=(w-pad.l-pad.r)/bands.length,bw=Math.min(46,step*.62);
      const y=v=>hh-pad.b-v/top*plotH;
      for(const v of TM().ticks(0,top,3))svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},num(v,top<10?1:0)));
      const rects=bands.map((b,i)=>{
        const bx=pad.l+i*step+(step-bw)/2,label=b.to===Infinity?`${b.from}+`:`${b.from}–${b.to}`;
        if(b.l100!=null){const bh=Math.max(1,b.l100/top*plotH);svg.append(S('rect',{class:`tc-bar${still?' is-still':''}`,x:bx,y:y(b.l100),width:bw,height:bh,rx:4,style:`--i:${i}`}),S('text',{class:'tc-val',x:bx+bw/2,y:y(b.l100)-5,'text-anchor':'middle'},num(b.l100,1)));}
        else svg.append(S('rect',{class:'tc-bar tc-bar--none',x:bx,y:hh-pad.b-2,width:bw,height:2,rx:1}));
        svg.append(S('rect',{class:'tc-share',x:bx,y:hh-pad.b+6,width:Math.max(1,bw*b.share/Math.max(...bands.map(q=>q.share),.01)),height:4,rx:2}),S('text',{x:bx+bw/2,y:hh-6,'text-anchor':'middle'},label));
        return [bx,b];
      });
      return (px,py,bx2,by)=>{if(px==null)return null;const hit=rects.find(([bx])=>px>=bx-4&&px<=bx+bw+4);if(!hit)return null;const b=hit[1];
        return {x:bx2,y:by,lines:[`${b.to===Infinity?`oltre ${b.from}`:`${b.from}–${b.to}`} km/h`,b.l100!=null?`${num(b.l100,1)} L/100 km`:'tratto troppo corto per il consumo',`${dur(b.s)} · ${num(b.km,1)} km · ${pct(b.share)} del tempo`]};};
    });
    B.listen(what=>{if(what==='data'||what==='range'){foot.textContent=`${rangeText(B)}. Barre: litri per 100 km in ogni fascia di velocità (km/h, sotto); la riga sottile è il tempo passato in quella fascia. Consumo stimato.`;c.refresh();}});
    return {title:'Consumo per velocità',icon:'fuel',about:'Litri per 100 km in ogni fascia di velocità, con il tempo passato lì',body:[c.box,foot]};
  }

  // ---- distribuzioni ------------------------------------------------------------------------------------------------------------------------------------
  const DIST={speed:['Velocità','km/h','--chart-1',0],rpm:['Giri','giri/min','--chart-5',0],pedal:['Acceleratore','%','--chart-2',0],brake:['Freno','bar','--chart-4',0],gear:['Marcia','','--chart-3',0]};
  function distCard(B){
    let key='speed';const foot=H('p.b-foot');
    const seg=B.seg(Object.entries(DIST).map(([k,v])=>[k,v[0]]),key,v=>{key=v;c.refresh();text();});
    const c=sized(B,'tc-bars',(svg,w,hh,still)=>{
      const s=B.samples(),[name,unit,color]=DIST[key],edges=TM().edgesFor(key,s),{bins,total}=TM().histogram(key==='brake'?s.filter(r=>fin(r.brake)&&r.brake>=2):s,key,edges);
      svg.setAttribute('aria-label',`Distribuzione del tempo per ${name.toLowerCase()}`);
      if(!total){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},`Nessun dato di ${name.toLowerCase()} qui.`));return null;}
      const pad={l:36,r:8,t:14,b:22},top=Math.max(...bins.map(b=>b.share))*1.12,step=(w-pad.l-pad.r)/bins.length,bw=Math.max(3,step-3),y=v=>hh-pad.b-v/top*(hh-pad.t-pad.b);
      for(const v of TM().ticks(0,top,3))svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},pct(v)));
      const every=Math.max(1,Math.ceil(bins.length/Math.max(2,Math.floor((w-pad.l)/48))));
      const lab=b=>key==='gear'?`${b.from}ª`:b.to>=399||b.to===100.01?`${num(b.from)}+`:num(b.from);
      bins.forEach((b,i)=>{const bx=pad.l+i*step+1.5,bh=Math.max(0,b.share/top*(hh-pad.t-pad.b));
        svg.append(S('rect',{class:`tc-bar${still?' is-still':''}`,x:bx,y:hh-pad.b-bh,width:bw,height:bh,rx:Math.min(4,bw/2),style:`--i:${i};fill:${key==='gear'?gearColor(b.from):`var(${color})`}`}));
        if(i%every===0)svg.append(S('text',{x:bx+(key==='gear'?bw/2:0),y:hh-6,'text-anchor':key==='gear'?'middle':'start'},lab(b)));});
      if(key!=='gear'){const med=TM().quantile(s,key,.5);if(fin(med)){const k=bins.findIndex(b=>med>=b.from&&med<b.to),f=k<0?1:(med-bins[k].from)/((bins[k].to-bins[k].from)||1),mx=pad.l+(k<0?bins.length:k+f)*step;
        svg.append(S('line',{class:'tc-med',x1:mx,x2:mx,y1:pad.t-6,y2:hh-pad.b}),S('text',{class:'tc-val',x:Math.min(w-pad.r,mx+4),y:pad.t,'text-anchor':mx>w*.7?'end':'start'},`metà del tempo sotto ${num(med,0)} ${unit}`));}}
      return (px,py,bx2,by)=>{if(px==null)return null;const i=Math.floor((px-pad.l)/step);const b=bins[i];if(!b)return null;
        return {x:bx2,y:by,lines:[key==='gear'?`${b.from}ª marcia`:`${lab(b)}${b.to<399&&b.to!==100.01?`–${num(b.to)}`:''} ${unit}`,`${pct(b.share)} del tempo · ${dur(b.s)}`]};};
    });
    function text(){const [name]=DIST[key];foot.textContent=`${rangeText(B)}. Quanto tempo a ogni ${key==='gear'?'marcia':`valore di ${name.toLowerCase()}`}${key==='brake'?' (solo mentre si frena)':''}.`;}
    B.listen(what=>{if(what==='data'||what==='range'){text();c.refresh();}});
    return {title:'Distribuzioni',icon:'chart',about:'Quanto tempo a ogni velocità, regime, pressione dei pedali e marcia',body:[H('div.tc-row',seg),c.box,foot]};
  }

  // ---- salite e consumo -----------------------------------------------------------------------------------------------------------------------------
  function climbCard(B){
    const foot=H('p.b-foot');let cross=null,xOf=null;
    const c=sized(B,'tc-climb',(svg,w,hh,still)=>{
      const d=B.d,alt=d.lanes.altitude?.mean,km=d.km;svg.setAttribute('aria-label','Profilo della quota lungo la strada, colorato dal consumo');
      if(!alt||!km){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Quota non registrata in questo viaggio.'));return null;}
      const r=B.range(),idx=[...alt.keys()].filter(i=>fin(alt[i])&&(!r||(d.mid[i]>=r[0]&&d.mid[i]<=r[1])));
      if(idx.length<3){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Pochi dati in questo tratto.'));return null;}
      const pad={l:44,r:10,t:10,b:22},xr=[km[idx[0]],Math.max(km[idx[idx.length-1]],km[idx[0]]+.01)],yr=TM().extent([idx.map(i=>alt[i])])||[0,1],fuel=d.lanes.fuel?.mean,fmax=Math.max(1,...idx.map(i=>fuel?.[i]).filter(fin));
      const x=v=>pad.l+(v-xr[0])/(xr[1]-xr[0])*(w-pad.l-pad.r),y=v=>hh-pad.b-(v-yr[0])/(yr[1]-yr[0])*(hh-pad.t-pad.b);xOf=i=>x(km[i]);
      axesXY(svg,{w,hh,pad,x,y,xr,yr,xf:v=>`${num(v,xr[1]-xr[0]<3?1:0)} km`,yf:v=>`${num(v)} m`});
      const g=S('g',{class:still?'':'tc-fade'});
      for(let k=1;k<idx.length;k++){const i0=idx[k-1],i1=idx[k];if(i1-i0>3)continue;const f=fuel?.[i1],o=fin(f)?.15+.85*f/fmax:.08;
        g.append(S('path',{d:`M${x(km[i0]).toFixed(1)} ${y(alt[i0]).toFixed(1)}L${x(km[i1]).toFixed(1)} ${y(alt[i1]).toFixed(1)}L${x(km[i1]).toFixed(1)} ${hh-pad.b}L${x(km[i0]).toFixed(1)} ${hh-pad.b}Z`,class:'tc-climb__f',style:`fill-opacity:${o.toFixed(2)}`}));}
      const segs=[];let cur=null,prev=null;for(const i of idx){if(prev==null||i-prev>3){cur=[];segs.push(cur);}cur.push([x(km[i]),y(alt[i])]);prev=i;}
      g.append(S('path',{class:'tc-climb__l',d:segs.filter(s=>s.length>1).map(path).join('')}));svg.append(g);
      cross=S('line',{class:'tc-cross',y1:pad.t,y2:hh-pad.b,x1:0,x2:0,visibility:'hidden'});svg.append(cross);
      return (px,py,bx,by)=>{
        if(px==null){B.point(null,'climb');cross.setAttribute('visibility','hidden');return null;}
        const v=xr[0]+(px-pad.l)/(w-pad.l-pad.r)*(xr[1]-xr[0]);let best=idx[0];for(const i of idx)if(Math.abs(km[i]-v)<Math.abs(km[best]-v))best=i;
        cross.setAttribute('x1',x(km[best]));cross.setAttribute('x2',x(km[best]));cross.setAttribute('visibility','visible');B.point(best,'climb');
        return {x:bx,y:by,t:d.mid[best],lines:[`${num(alt[best])} m · km ${num(km[best],1)}`,fin(fuel?.[best])?`${num(fuel[best],1)} L/h${fin(d.l100?.[best])?` · ${num(d.l100[best],1)} L/100 km`:''}`:'consumo non stimato',`${TM().clock(d.mid[best])} · clic: ${B.openLabel}`]};
      };
    });
    B.listen(what=>{
      if(what==='data'||what==='range'){foot.textContent=`${rangeText(B)}. Profilo della quota GPS lungo la strada; più è scuro sotto la linea, più il motore consumava in quel punto (stima).`;c.refresh();}
      else if(what==='cursor'&&B.from!=='climb'&&cross&&xOf){const i=B.cursor;const px=i!=null&&B.d.km&&fin(B.d.lanes.altitude?.mean[i])?xOf(i):null;if(px!=null){cross.setAttribute('x1',px);cross.setAttribute('x2',px);}cross.setAttribute('visibility',px!=null&&px>=0?'visible':'hidden');}
    });
    return {title:'Salite e consumo',icon:'route',about:'Profilo della quota lungo la strada, colorato da quanto consumava il motore',body:[c.box,foot]};
  }

  // ---- il tratto in numeri -------------------------------------------------------------------------------------------------------------------------
  function rangeCard(B){
    const list=H('dl.dl.kv.b-kv'),title=H('p.tc-range__t'),reset=H('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>B.reset()},'Tutto il viaggio');
    function draw(){
      const d=B.d;if(!d?.ok)return;const r=B.range()||[0,d.duration],ix=[...d.mid.keys()].filter(i=>d.mid[i]>=r[0]&&d.mid[i]<=r[1]),L=d.lanes;
      const mean=a=>{const v=ix.map(i=>a?.[i]).filter(fin);return v.length?v.reduce((x,y)=>x+y,0)/v.length:null;},max=a=>{const v=ix.map(i=>a?.[i]).filter(fin);return v.length?Math.max(...v):null;};
      const km=d.km&&ix.length?d.km[ix[ix.length-1]]-(ix[0]?d.km[ix[0]-1]:0):null,l=ix.reduce((a,i)=>a+(fin(L.fuel?.mean[i])?L.fuel.mean[i]*d.bucket/3.6e6:0),0);
      const over=(d.over||[]).reduce((a,o)=>a+ix.filter(i=>i>=o.from&&i<=o.to).length,0)*d.bucket/1000;
      const gears=TM().gearRatios(B.samples()),top=gears.reduce((a,g)=>!a||g.s>a.s?g:a,null);
      title.textContent=B.range()?`Dal minuto ${TM().clock(r[0])} al ${TM().clock(r[1])}`:'Tutto il viaggio: trascina sulla cronologia per scegliere un tratto';reset.hidden=!B.range();
      const rows=[['Durata',dur((r[1]-r[0])/1000)],['Distanza',km!=null?`${num(km,km<10?2:1)} km`:'—'],['Velocità media',L.speed?`${num(mean(L.speed.mean),0)} km/h`:'—'],['Velocità massima',L.speed?`${num(max(L.speed.max),0)} km/h`:'—'],
        ['Giri medi',L.rpm?num(mean(L.rpm.mean),0):'—'],['Consumo',km>.2&&l?`${num(l/km*100,1)} L/100 km`:'—'],['Litri (stima)',l?`${num(l,2)} L`:'—'],['Freno, picco',L.brake?`${num(max(L.brake.max),0)} bar`:'—'],
        ['Oltre il limite',d.over?dur(over):'—'],['Marcia più usata',top?`${top.gear}ª`:'—']];
      list.replaceChildren(...rows.map(([k,v])=>H('div',H('dt',k),H('dd',v))));
    }
    B.listen(what=>{if(what==='data'||what==='range')draw();});
    return {title:'Il tratto in numeri',icon:'list',about:'Durata, distanza, medie e consumo del tratto ingrandito',body:[H('div.tc-row.tc-range',title,reset),list]};
  }

  const CARDS={gears:gearsCard,engine:engineCard,bands:bandsCard,dist:distCard,climb:climbCard,range:rangeCard};
  /** Corpo di un grafico del tavolo: {title, icon, about, body:[nodi]} (la cronologia ha il suo `timeline`). */
  const card=(B,id)=>CARDS[id](B);
  const api={board,timeline,card,CARDS,LANES,DEFAULT_ON};
  root.WaveTripCharts=api;
})(globalThis);

/* WAVE Next — pagina aperta da un link condiviso (WI-149, ADR-0140): un viaggio passato o la Live in corso, e basta.
   Nessuna navigazione, nessun collegamento al sito, nessuna lettura fuori da /s/<token>. Il link finito toglie mappa e dati dallo schermo. */
(function(root){
  'use strict';
  const POLL_MS=2000,TRACK_MS=10000,JUMP_M=400;
  // ---- parte pura ---------------------------------------------------------------
  const REASONS={
    ended:['La diretta è finita','Il viaggio è concluso: questo link non mostra più nulla.'],
    revoked:['Link disattivato','Chi lo ha condiviso lo ha disattivato.'],
    expired:['Link scaduto','Il periodo di condivisione è terminato.'],
    removed:['Viaggio non più disponibile','Il viaggio condiviso non esiste più.'],
    unknown:['Link non valido','Controlla di aver aperto il link completo, così come ti è arrivato.']};
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const num=(v,d=0)=>finite(v)?v.toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  function duration(s){
    if(!finite(s))return '—';
    const m=Math.floor(s/60);return m>=60?`${Math.floor(m/60)} h ${String(m%60).padStart(2,'0')} min`:m?`${m} min`:`${Math.floor(s)} s`;
  }
  const elapsed=s=>`${Math.floor(s/3600)?`${Math.floor(s/3600)}:`:''}${String(Math.floor(s/60)%60).padStart(Math.floor(s/3600)?2:1,'0')}:${String(Math.floor(s)%60).padStart(2,'0')}`;
  function ago(ms){
    if(!finite(ms))return 'in attesa di dati';
    const s=Math.round(ms/1000);return s<5?'dati di adesso':s<60?`ultimo dato ${s} s fa`:`ultimo dato ${Math.round(s/60)} min fa`;
  }
  /** Campioni di tutti i tratti in fila, con l'indice del tratto: la ricerca per istante non attraversa mai un buco. */
  const flatten=paths=>paths.flatMap((p,k)=>p.map(([t,lat,lon,v])=>({t,k,v,at:lat==null||lon==null?null:[lat,lon]})));
  /** Campione all'istante `t`: posizione e velocità interpolate solo dentro un tratto; null nei buchi. */
  function sampleAt(rows,t){
    if(!rows.length)return null;
    let lo=0,hi=rows.length-1;
    if(t<=rows[0].t)return rows[0];if(t>=rows[hi].t)return rows[hi];
    while(hi-lo>1){const m=(lo+hi)>>1;if(rows[m].t<=t)lo=m;else hi=m;}
    const a=rows[lo],b=rows[hi];if(a.k!==b.k)return null;
    const f=(t-a.t)/(b.t-a.t||1),mix=(x,y)=>x+(y-x)*f;
    return {t,k:a.k,v:a.v==null||b.v==null?null:mix(a.v,b.v),at:a.at&&b.at?[mix(a.at[0],b.at[0]),mix(a.at[1],b.at[1])]:null};
  }
  const meters=(a,b)=>Math.hypot((a[0]-b[0])*111320,(a[1]-b[1])*111320*Math.cos(a[0]*Math.PI/180));
  if(typeof module!=='undefined'&&module.exports){module.exports={REASONS,num,duration,elapsed,ago,flatten,sampleAt,meters};return;}

  const W=root.WaveNext,{h,icon}=W,doc=document;
  const token=location.pathname.split('/')[2]||'',base=`/s/${token}`;
  const tok=(n,d)=>W.tokenColor(n,d);
  async function read(part){
    const r=await fetch(base+part,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});
    if(r.ok)return r.json();
    let b=null;try{b=await r.json();}catch{b=null;}
    throw Object.assign(Error(b?.error||`errore ${r.status}`),{status:r.status,code:b?.error});
  }
  const gone=e=>e.status===404||e.status===410;

  const brand=h('span.sh-brand',h('span.sh-brand__mark',icon('pulse')),'WAVE');
  const mapEl=h('div.sh-map',{role:'img','aria-label':'Mappa'}),panel=h('section.sh-panel',{'aria-live':'off'}),stage=h('main.sh',mapEl,h('header.sh-top',brand),panel);
  doc.body.append(stage);
  let stopAll=()=>{};
  /** Fine: via mappa e numeri, resta solo il motivo. */
  function end(code){
    stopAll();
    const [title,text]=REASONS[code]||REASONS.unknown;doc.title=`${title} · WAVE`;
    doc.body.replaceChildren(h('main.sh-end',brand,h('span.sh-end__icon',icon(code==='ended'?'check':'lock')),h('h1',title),h('p',text)));
  }
  function failed(retry){
    panel.replaceChildren(h('h1.sh-title','Il server non risponde'),h('p.sh-sub','Controlla la connessione e riprova.'),h('button.btn',{type:'button',onclick:retry},icon('refresh'),'Riprova'));
  }
  const fact=(label,value)=>{const v=h('dd',value);return {el:h('div',h('dt',label),v),set:t=>{if(v.textContent!==t)v.textContent=t;}};};
  const PIN=(L,kind)=>L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${kind}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});
  const map=async()=>{const m=await W.createMap(mapEl,{tiles:`${base}/tiles/{z}/{x}/{y}.png`,zoomControl:false});m.map.attributionControl.setPrefix(false);return m;};
  // spazio coperto dal pannello: il percorso si centra in quello che resta
  function padding(){
    const r=panel.getBoundingClientRect(),side=r.width<innerWidth*.6;
    return side?{paddingTopLeft:[r.right+28,40],paddingBottomRight:[40,40]}:{paddingTopLeft:[30,84],paddingBottomRight:[30,innerHeight-r.top+26]};
  }

  // ============================ viaggio passato ==================================================================================
  function trip(d){
    const title=d.title||'Viaggio condiviso',rows=flatten(d.paths),end=rows.length?rows[rows.length-1].t:0,top=Math.max(50,...rows.map(r=>r.v||0)),located=rows.some(r=>r.at);
    doc.title=`${title} · WAVE`;
    const facts=[['Distanza',d.distance_km==null?'—':`${num(d.distance_km,1)} km`],['Durata',duration(d.duration_s)],['Velocità media',d.speed_mean_kmh==null?'—':`${num(d.speed_mean_kmh)} km/h`],
      ['Velocità massima',d.speed_max_kmh==null?'—':`${num(d.speed_max_kmh)} km/h`],['Consumo stimato',d.l_per_100km==null?'—':`${num(d.l_per_100km,1)} L/100 km`]];
    const clock=h('strong','—'),speed=h('strong','—'),canvas=h('canvas',{'aria-hidden':'true'}),
      ribbon=h('div.sh-ribbon',{role:'slider',tabindex:0,'aria-label':'Momento del viaggio','aria-valuemin':0,'aria-valuemax':Math.round(end),'aria-valuenow':0},canvas,h('i.sh-ribbon__cur'));
    const day=d.start_ms?new Date(d.start_ms).toLocaleString('it-IT',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    panel.replaceChildren(h('h1.sh-title',title),day?h('p.sh-sub',day):'',h('dl.sh-facts',facts.map(([k,v])=>fact(k,v).el)),
      rows.length>1?h('div.sh-scrub',{dataset:{soft:'off'}},h('div.sh-read',h('span',icon('clock'),clock),h('span',icon('gauge'),speed)),ribbon):h('p.sh-sub','Nessun dato registrato lungo il percorso.'));
    panel.append(h('button.btn.btn--soft.sh-charts-btn',{type:'button',onclick:()=>charts(t=>{seek(t);})},icon('chart'),'Grafici del viaggio'));
    if(d.expires_at_ms)panel.append(h('p.sh-note',`Link valido fino al ${new Date(d.expires_at_ms).toLocaleString('it-IT',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})}`));
    if(!located)panel.append(h('p.sh-note','Nessuna posizione GPS registrata in questo viaggio.'));
    let pos=0,mark=null,drawRoute=()=>{};
    const when=t=>d.start_ms?new Date(d.start_ms+t*1000).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):elapsed(t);
    function paint(){
      const w=canvas.clientWidth,ht=canvas.clientHeight,dpr=devicePixelRatio||1;if(!w||!ht)return;
      canvas.width=w*dpr;canvas.height=ht*dpr;const g=canvas.getContext('2d');g.scale(dpr,dpr);g.clearRect(0,0,w,ht);
      const accent=tok('--accent','#0782a2'),x=t=>t/(end||1)*w,y=v=>ht-2-(v||0)/top*(ht-8);
      g.lineJoin='round';
      for(const p of d.paths){
        const pts=p.filter(q=>q[3]!=null);if(pts.length<2)continue;
        g.beginPath();g.moveTo(x(pts[0][0]),ht);for(const q of pts)g.lineTo(x(q[0]),y(q[3]));g.lineTo(x(pts[pts.length-1][0]),ht);g.closePath();g.globalAlpha=.16;g.fillStyle=accent;g.fill();
        g.beginPath();pts.forEach((q,i)=>i?g.lineTo(x(q[0]),y(q[3])):g.moveTo(x(q[0]),y(q[3])));g.globalAlpha=1;g.strokeStyle=accent;g.lineWidth=1.6;g.stroke();
      }
    }
    function seek(t){
      pos=Math.max(0,Math.min(end,t));const s=sampleAt(rows,pos);
      ribbon.style.setProperty('--x',`${end?pos/end*100:0}%`);clock.textContent=when(pos);speed.textContent=s?.v==null?'nessun dato':`${num(s.v)} km/h`;
      ribbon.setAttribute('aria-valuenow',String(Math.round(pos)));ribbon.setAttribute('aria-valuetext',`${clock.textContent}, ${speed.textContent}`);
      if(mark){if(s?.at){mark.setLatLng(s.at);mark.setOpacity(1);}else mark.setOpacity(0);}
    }
    const at=e=>{const r=ribbon.getBoundingClientRect();seek((e.clientX-r.left)/r.width*end);};
    ribbon.addEventListener('pointerdown',e=>{ribbon.setPointerCapture(e.pointerId);at(e);});
    ribbon.addEventListener('pointermove',e=>{if(e.buttons)at(e);});
    ribbon.addEventListener('keydown',e=>{const k={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1,PageUp:10,PageDown:-10}[e.key],t=e.key==='Home'?0:e.key==='End'?end:k?pos+k*end/100:null;if(t!=null){e.preventDefault();seek(t);}});
    new ResizeObserver(paint).observe(canvas);doc.addEventListener('wave:theme',()=>{paint();drawRoute();});
    seek(0);
    if(!located)return;
    map().then(({L,map:m,layer})=>{
      const lines=d.paths.map(p=>p.filter(q=>q[1]!=null&&q[2]!=null).map(q=>[q[1],q[2]])).filter(p=>p.length>1);
      const all=rows.filter(r=>r.at).map(r=>r.at);
      drawRoute=()=>{
        layer.clearLayers();
        L.polyline(lines,{color:tok('--surface','#fff'),weight:9,opacity:.9,lineJoin:'round',interactive:false}).addTo(layer);
        L.polyline(lines,{color:tok('--accent','#0782a2'),weight:5,lineJoin:'round',interactive:false}).addTo(layer);
        L.marker(all[0],{icon:PIN(L,'a'),interactive:false,keyboard:false}).addTo(layer);L.marker(all[all.length-1],{icon:PIN(L,'b'),interactive:false,keyboard:false}).addTo(layer);
        mark=L.marker(all[0],{icon:PIN(L,'now'),interactive:false,keyboard:false,zIndexOffset:500}).addTo(layer);seek(pos);
      };
      const fit=()=>{m.invalidateSize();m.fitBounds(L.latLngBounds(all),{...padding(),maxZoom:17,animate:false});};
      fit();drawRoute();
      let w=innerWidth;addEventListener('resize',()=>{if(innerWidth!==w){w=innerWidth;fit();}});
    }).catch(()=>{mapEl.hidden=true;panel.append(h('p.sh-note','Mappa non disponibile.'));});
  }

  // ============================ grafici del viaggio (GUI-100) =======================================================================
  // Un foglio sopra la mappa con la cronologia e i grafici congiunti (trip-charts.js); un clic su un punto chiude il foglio e porta lì il cursore del viaggio.
  let sheet=null;
  function charts(seekTo){
    if(sheet){sheet.hidden=false;sheet.focus();return;}
    const TC=root.WaveTripCharts,close=()=>{sheet.hidden=true;},grid=h('div.sh-charts__grid'),status=h('p.sh-sub','Preparo i grafici…');
    sheet=h('section.sh-charts',{role:'dialog','aria-modal':'true','aria-label':'Grafici del viaggio',tabindex:'-1'},
      h('div.sh-charts__bar',h('h2','Grafici del viaggio'),h('button.btn.btn--soft.btn--sm',{type:'button',onclick:close},'Chiudi')),status,grid);
    sheet.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.target.closest('.tc-tl__stage'))close();});
    doc.body.append(sheet);sheet.focus();
    const board=TC.board({openLabel:'mostra sulla mappa',openButton:'Mostra sulla mappa',openReplay:ms=>{close();seekTo(ms/1000);}});
    const box=(title,ic,wide,...body)=>h(`section.card${wide?'.is-wide':''}`,h('div.card__head',icon(ic),h('h2',title)),...body);
    const tl=TC.timeline(board);
    grid.append(box('Cronologia','chart',true,tl.el));
    for(const id of ['range','gears','engine','bands','dist','climb']){const c=TC.card(board,id);grid.append(box(c.title,c.icon,false,...c.body));}
    // i grafici si ridisegnano alla larghezza della loro scheda
    const ro=new ResizeObserver(list=>{for(const e of list){const svg=e.target.querySelector('svg.tc-chart');const w=Math.round(e.contentRect.width);if(svg&&w)svg.redraw(w,Math.max(200,Math.min(280,Math.round(w*.55))),{still:true});}});
    for(const w of grid.querySelectorAll('.tc-wrap'))ro.observe(w);
    let tries=0;
    (async function load(){
      try{const p=await read('/charts');board.set(p);if(!board.d.ok){status.textContent='Nessun valore registrato in questo viaggio.';grid.hidden=true;return;}status.hidden=true;tl.redraw();}
      catch(e){if(e.status>=502&&e.status<=504&&++tries<6){setTimeout(load,1500*tries);return;}status.textContent=gone(e)?'Il link non è più valido.':'Grafici non disponibili adesso: riprova tra poco.';grid.hidden=true;}
    })();
  }

  // ============================ Live ==================================================================================================
  function live(d){
    const title=d.title||'In viaggio adesso';doc.title=`${title} · WAVE`;
    const dot=h('span.sh-dot'),state=h('span','In collegamento…'),speed=h('strong','—'),dist=fact('Percorsi','—'),time=fact('Durata','—'),gear=fact('Marcia','—'),rpm=fact('Giri','—');
    const follow=h('button.sh-follow',{type:'button',hidden:true,onclick:()=>setFollow(true)},icon('follow'),'Segui l’auto');
    stage.append(follow);stage.classList.add('is-live');
    panel.replaceChildren(h('p.sh-state',dot,state),h('div.sh-live',h('div.sh-speed',speed,h('span','km/h')),h('div',h('h1.sh-title',title),h('dl.sh-facts',dist.el,time.el,gear.el,rpm.el))),
      h('p.sh-note','Il link vale solo per questo viaggio: si chiude da solo all’arrivo.'));
    let M=null,mark=null,line=null,tail=[],points=[],following=true,first=true,last=null,busy=false,base0=0,baseAt=0,timer=0,trackTimer=0,tickTimer=0,stopped=false,misses=0,mapDone=false;
    function setFollow(on){following=on;follow.hidden=on||!mark;if(on&&last)center(true);}
    function center(animate){
      const p=padding(),size=M.map.getSize(),a=p.paddingTopLeft,b=p.paddingBottomRight,z=Math.max(M.map.getZoom(),15),c=M.map.project(last,z);
      c.x+=((b[0])-(a[0]))/2;c.y+=((b[1])-(a[1]))/2;
      const to=M.map.unproject(c,z);if(size.x)M.map.setView(to,z,{animate:animate&&!W.reduced(),duration:.8});
    }
    const redraw=()=>{if(line)line.setLatLngs([...points,...tail]);};
    const glide=W.soft.drive(p=>{if(p&&mark)mark.setLatLng(p);},{far:(a,b)=>meters(a,b)>JUMP_M});
    function colors(){if(line)line.setStyle({color:tok('--accent','#0782a2')});}
    doc.addEventListener('wave:theme',colors);
    async function place(p){
      last=[p.lat,p.lon];
      if(!M){if(mapDone)return;mapDone=true;try{M=await map();}catch{mapEl.hidden=true;return;}if(stopped)return;M.map.on('dragstart zoomstart',e=>{if(e.type==='dragstart')setFollow(false);});}
      if(!mark){
        M.map.setView(last,15,{animate:false});line=M.L.polyline([],{color:tok('--accent','#0782a2'),weight:5,lineJoin:'round',interactive:false}).addTo(M.layer);
        mark=M.L.marker(last,{icon:PIN(M.L,'head'),interactive:false,keyboard:false}).addTo(M.layer);
      }
      glide(last);
      const end0=tail[tail.length-1]||points[points.length-1];if(!end0||meters(end0,last)>4){tail.push(last);if(tail.length>400)tail.shift();redraw();}
      if(following){center(!first);first=false;}
    }
    function paint(s){
      dot.classList.toggle('is-on',s.online);stage.classList.toggle('is-waiting',!s.online);
      state.textContent=s.online?`In diretta, ${ago(s.age_ms)}`:s.age_ms==null?'In attesa di dati dall’auto':`Segnale assente, ${ago(s.age_ms)}`;
      speed.textContent=num(s.speed);gear.set(s.gear==null?'—':s.gear>0?String(s.gear):'—');rpm.set(num(s.rpm));
      if(s.duration_s!=null){base0=s.duration_s;baseAt=s.online?Date.now():0;}else baseAt=0;
      tick();
    }
    function tick(){time.set(base0?duration(base0+(baseAt?(Date.now()-baseAt)/1000:0)):'—');}
    function stop(){stopped=true;clearTimeout(timer);clearTimeout(trackTimer);clearInterval(tickTimer);glide.stop?.();}
    async function poll(){
      clearTimeout(timer);if(stopped||busy)return;
      if(doc.hidden)return;
      busy=true;
      try{const s=await read('/live');misses=0;if(!stopped){paint(s);if(s.position)await place(s.position);}}
      catch(e){if(gone(e)){end(e.code);return;}if(++misses>=3){dot.classList.remove('is-on');state.textContent='Il server non risponde, riprovo…';}}
      finally{busy=false;}
      if(!stopped)timer=setTimeout(poll,POLL_MS);
    }
    async function track(){
      clearTimeout(trackTimer);if(stopped||doc.hidden)return;
      try{
        const t=await read('/track');if(stopped)return;
        points=t.points;dist.set(t.distance_km==null?'—':`${num(t.distance_km,1)} km`);
        // il percorso salvato arriva qualche secondo dopo: la coda tiene solo i punti più nuovi del suo ultimo
        const lastPoint=points[points.length-1];if(lastPoint&&tail.length){let k=0,best=Infinity;tail.forEach((p,i)=>{const m=meters(p,lastPoint);if(m<=best){best=m;k=i;}});if(best<150)tail=tail.slice(k+1);}
        redraw();
      }catch(e){if(gone(e)){end(e.code);return;}}
      if(!stopped)trackTimer=setTimeout(track,TRACK_MS);
    }
    const wake=()=>{if(!doc.hidden&&!stopped){poll();track();}};
    doc.addEventListener('visibilitychange',wake);stopAll=()=>{stop();doc.removeEventListener('visibilitychange',wake);};
    tickTimer=setInterval(tick,1000);poll();track();
  }

  async function open(){
    panel.replaceChildren(h('p.sh-sub','Apro il link…'));
    let d;try{d=await read('/data');}catch(e){if(gone(e))end(e.code);else failed(open);return;}
    d.kind==='live'?live(d):trip(d);
  }
  open();
})(globalThis);
