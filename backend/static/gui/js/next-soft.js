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
