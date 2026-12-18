/* WAVE Next — tendenze dei segnali, viaggio per viaggio (GUI-099): quota di tempo oltre il limite (Coach), clima e temperatura esterna (Coach),
   consumo in salita, piano e discesa (Spese → Carburante), e il «solito» per la scheda dei limiti del viaggio.
   Dati: GET /api/insights/devices/{id}/signal-trends (dai riassunti salvati, al massimo 60 viaggi, senza posizioni), tenuto 5 minuti.
   Parte pura provata da test/frontend/sig-trends.test.cjs. Dato assente = «non disponibile», mai 0. */
(function(root){
  'use strict';
  // ---- parte pura ----------------------------------------------------------------------------------------------------------------------
  const fin=v=>v!=null&&Number.isFinite(Number(v));
  const dec=(v,d=0)=>Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  /** Viaggi con il limite noto per almeno un minuto: {values (% oltre), starts, usual (%), last (%)}; meno di 3 viaggi → null. */
  function limitSeries(d){
    const rows=(d?.items||[]).filter(r=>fin(r.limit_over_share));
    if(rows.length<3)return null;
    return {values:rows.map(r=>Math.round(r.limit_over_share*1000)/10),starts:rows.map(r=>r.start_ms),usual:fin(d.usual?.limit_over_share)?Math.round(d.usual.limit_over_share*1000)/10:null,
      last:Math.round(rows[rows.length-1].limit_over_share*1000)/10,trips:rows.length};
  }
  const BANDS=[[-Infinity,10,'sotto 10 °C'],[10,18,'10–18 °C'],[18,24,'18–24 °C'],[24,30,'24–30 °C'],[30,Infinity,'30 °C e oltre']];
  /** Quota media col clima acceso per fascia di temperatura esterna: [{label, ac (0-100), trips}], solo le fasce con viaggi. */
  function climateBands(d){
    const rows=(d?.items||[]).filter(r=>fin(r.ac_percent)&&fin(r.ambient_c));
    return BANDS.map(([a,b,label])=>{const t=rows.filter(r=>r.ambient_c>=a&&r.ambient_c<b);return {label,trips:t.length,ac:t.length?t.reduce((s,r)=>s+Number(r.ac_percent),0)/t.length:null};}).filter(x=>x.trips);
  }
  const SLOPES=[['climb_l100','In salita','up'],['flat_l100','In piano','route'],['descent_l100','In discesa','down']];
  /** Consumo di solito per pendenza (mediane dei viaggi): [{key, label, icon, l100}] e quanto costa la salita rispetto al piano. */
  function slopeRows(d){
    const rows=SLOPES.map(([k,label,ic])=>({key:k,label,icon:ic,l100:fin(d?.usual?.[k])?Number(d.usual[k]):null,trips:(d?.items||[]).filter(r=>fin(r[k])).length}));
    const up=rows[0].l100,flat=rows[1].l100;
    return {rows,climbExtra:fin(up)&&fin(flat)&&flat>0?Math.round((up/flat-1)*100):null};
  }
  /** Una frase sul viaggio rispetto al solito: «Di solito oltre il limite il 6 % del tempo: questa volta di meno.» */
  function usualLimitText(share,d){
    const u=d?.usual?.limit_over_share,n=(d?.items||[]).filter(r=>fin(r.limit_over_share)).length;
    if(!fin(u)||n<3||!fin(share))return null;
    const pctU=Math.round(u*100),diff=share-u;
    const how=Math.abs(diff)<.02?'in linea con il solito':diff<0?'meno del solito':'più del solito';
    return `Di solito oltre il limite il ${pctU} % del tempo (${n} viaggi): questa volta ${how}.`;
  }
  const pure={limitSeries,climateBands,slopeRows,usualLimitText};
  if(typeof module!=='undefined'&&module.exports){module.exports=pure;return;}

  // ---- dati e schede ---------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,store,charts}=W,B=W.b,m=W.m;
  const KEEP_MS=300000;let cache=null,cacheAt=0,cacheDev=null,pending=null;
  /** Il dispositivo può arrivare dopo l'apertura della pagina (pagina aperta da un link): si aspetta fino a 10 s. */
  async function device(){for(let i=0;i<40&&!store.device;i++)await new Promise(r=>setTimeout(r,250));return store.device;}
  async function load(){
    if(!await device())return null;
    if(cache&&cacheDev===store.device&&Date.now()-cacheAt<KEEP_MS)return Promise.resolve(cache);
    if(pending)return pending;
    const dev=store.device;
    return pending=W.settle(W.get(`/api/insights/devices/${encodeURIComponent(dev)}/signal-trends`)).then(r=>{pending=null;if(r.ok){cache=r.value;cacheAt=Date.now();cacheDev=dev;return cache;}return null;});
  }
  const wide=ctx=>ctx.mode==='desktop';
  function limitCard(ctx){
    const el=B.card({title:'Oltre il limite, viaggio per viaggio',icon:'limit'},B.skeleton(120));
    async function show(){
      const d=await load(),s=limitSeries(d);
      if(!d){B.fill(el,B.empty('wifioff','Tendenza non disponibile in questo momento.'));return;}
      if(!s){B.fill(el,B.empty('gauge','Servono almeno tre viaggi con il limite letto dalla telecamera.'));return;}
      const series=[{values:s.values,fill:true}];if(fin(s.usual))series.unshift({values:s.values.map(()=>s.usual),proj:true,color:'var(--faint)'});
      B.fill(el,B.chart(charts.lineChart({series,labels:s.starts.map(t=>m.dayMonth(t)),width:wide(ctx)?520:320,height:wide(ctx)?200:170,min:0,unit:v=>`${dec(v)} %`,valueLabel:v=>`${dec(v,1)} % del tempo`})),
        h('div.legend',h('span',h('i'),'Quota di tempo oltre il limite'),fin(s.usual)?h('span',h('i.proj'),`Il tuo solito · ${dec(s.usual,1)} %`):null),
        B.foot(`${s.trips} viaggi con il limite letto dalla telecamera. Oltre = sopra il limite più la tolleranza; i tratti dubbi non contano. Non entra nel punteggio.`));
    }
    return {el,show};
  }
  function climateCard(){
    const el=B.card({title:'Clima e temperatura esterna',icon:'thermo'},B.skeleton(110));
    async function show(){
      const d=await load(),rows=climateBands(d);
      if(!d){B.fill(el,B.empty('wifioff','Tendenza non disponibile in questo momento.'));return;}
      if(!rows.length){B.fill(el,B.empty('thermo','Nessun viaggio con clima e temperatura esterna registrati.'));return;}
      B.fill(el,B.list(rows.map(r=>B.row({title:r.label,sub:h('span.stackbar',{'aria-label':`${Math.round(r.ac)} % col clima acceso`},h('i.stackbar__ac',{style:{flex:String(r.ac/100)}}),h('i',{style:{flex:String(1-r.ac/100)}})),
        side:`${Math.round(r.ac)} %`,sideSub:`${r.trips} ${r.trips===1?'viaggio':'viaggi'}`}))),
        B.foot('Quota del tempo a motore acceso col compressore del clima in funzione, in media per fascia di temperatura esterna. «Clima acceso» è dedotto dall’evaporatore freddo.'));
    }
    return {el,show};
  }
  function slopeCard(){
    const el=B.card({title:'Consumo in salita e in discesa',icon:'route'},B.skeleton(100));
    async function show(){
      const d=await load();
      if(!d){B.fill(el,B.empty('wifioff','Consumi per pendenza non disponibili in questo momento.'));return;}
      const s=slopeRows(d);
      if(!s.rows.some(r=>fin(r.l100))){B.fill(el,B.empty('route','Servono viaggi con la quota GPS per dividere il consumo per pendenza.'));return;}
      B.fill(el,B.facts(s.rows.map(r=>[r.label,fin(r.l100)?`${dec(r.l100,1)} L/100 km`:'non disponibile',r.trips?`${r.trips} viaggi`:null])),
        fin(s.climbExtra)?B.note(`In salita consumi di solito il ${Math.abs(s.climbExtra)} % ${s.climbExtra>=0?'in più':'in meno'} che in piano.`):null,
        B.foot('Mediane degli ultimi viaggi; pendenza dalla quota GPS filtrata, consumo stimato dal modello.'));
    }
    return {el,show};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{trends:{...pure,load,limitCard,climateCard,slopeCard}});
})(globalThis);
