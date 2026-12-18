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
