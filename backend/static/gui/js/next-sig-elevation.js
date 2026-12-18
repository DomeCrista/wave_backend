/* WAVE Next — profilo altimetrico del viaggio (WI-170, GUI-094): scheda «Altimetria» del riepilogo, dal segnale `elevation` della panoramica
   (quota GPS filtrata, dislivello, consumo in salita/piano/discesa; il profilo è già ≤ 300 punti). */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-elevation.test.cjs) ---------------------------------------------------------------------------
  const num=(v,d=0)=>v==null||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  /** Valori e etichette per il grafico a linea; il minimo è arrotondato ai 10 m sotto, così il profilo non parte da zero. */
  function prepare(profile){
    const pts=(profile||[]).filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
    if(pts.length<2)return null;
    const values=pts.map(p=>p[1]),lo=Math.min(...values),hi=Math.max(...values);
    return {values,labels:pts.map(p=>`${num(p[0],p[0]<10?1:0)} km`),min:Math.floor((lo-2)/10)*10,max:Math.ceil((hi+2)/10)*10};
  }
  /** Righe «In salita / In piano / In discesa»: km, consumo se misurabile. */
  function classRows(e){
    return [['climb','In salita'],['flat','In piano'],['descent','In discesa']].filter(([k])=>e?.[k]&&e[k].km>0).map(([k,label])=>
      [label,e[k].l_per_100km!=null?`${num(e[k].l_per_100km,1)} L/100 km`:'—',`${num(e[k].km,1)} km`]);
  }
  // ---- Live (GUI-099): quota e pendenza dal GPS della diretta, stima -----------------------------------------------------------------------
  const SLOPE_M=150,KEEP=60;
  const distM=(a,b)=>{const k=Math.cos((a.lat+b.lat)*Math.PI/360);return Math.hypot((b.lon-a.lon)*111195*k,(b.lat-a.lat)*111195);};
  /** Aggiunge un fix {lat, lon, alt} alla coda (km cumulati, fino a KEEP punti; un salto oltre 500 m la riparte) e restituisce la coda. */
  function pushFix(buf,f){
    if(!f||![f.lat,f.lon,f.alt].every(Number.isFinite))return buf;
    const last=buf[buf.length-1];if(last&&last.lat===f.lat&&last.lon===f.lon)return buf;
    const d=last?distM(last,f):0;if(d>500)buf.length=0;
    buf.push({...f,m:last&&d<=500?last.m+d:0});while(buf.length>KEEP)buf.shift();return buf;
  }
  /** Pendenza in % sugli ultimi SLOPE_M metri (null se l'auto ne ha fatti meno): quota GPS, quindi solo una stima. */
  function slopeOf(buf){
    const end=buf[buf.length-1];if(!end)return null;
    let i=buf.length-1;while(i>0&&end.m-buf[i].m<SLOPE_M)i--;
    const run=end.m-buf[i].m;return run>=SLOPE_M*.8?Math.round((end.alt-buf[i].alt)/run*1000)/10:null;
  }
  /** Punto del profilo [[km, m]] a `km`: {alt, slope (% sui 150 m prima), at (indice)} con interpolazione lineare; fuori dal profilo null. */
  function profileAt(profile,km){
    const p=profile||[];if(p.length<2||!Number.isFinite(km)||km<p[0][0]||km>p[p.length-1][0])return null;
    let i=1;while(i<p.length-1&&p[i][0]<km)i++;
    const [k0,a0]=p[i-1],[k1,a1]=p[i],f=k1>k0?(km-k0)/(k1-k0):0,alt=a0+(a1-a0)*f;
    let j=i-1;while(j>0&&km-p[j][0]<.15)j--;
    const run=(km-p[j][0])*1000;
    return {alt,slope:run>=100?Math.round((alt-p[j][1])/run*1000)/10:null,at:i-1+f};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={prepare,classRows,pushFix,slopeOf,profileAt};return;}
  // ---- scheda ----------------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,charts}=W,B=W.b;
  function card(ctx){
    const el=B.card({title:'Altimetria',icon:'mountain'});let token=0;
    async function load(){
      const tid=ctx.tripId();if(tid==null||!W.store.device){B.fill(el,B.empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await W.cards.tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,B.empty('wifioff',`Altimetria non disponibile: ${err||'nessuna risposta'}`));return;}
      const e=o.signals?.elevation,p=e?.status==='measured'?prepare(e.series?.profile):null;
      if(!e||!p){B.fill(el,B.empty('route','La quota GPS non è arrivata in questo viaggio.'));return;}
      B.fill(el,B.facts([['Salita',`+${num(e.gain_m)} m`,'dislivello positivo'],['Discesa',`−${num(e.loss_m)} m`,'dislivello negativo'],['Quota',`${num(e.min_m)}–${num(e.max_m)} m`,'minima e massima']]),
        B.chart(charts.lineChart({series:[{values:p.values,fill:true}],labels:p.labels,width:ctx.mode==='desktop'?640:340,height:190,min:p.min,max:p.max,unit:v=>num(v,0),valueLabel:v=>`${num(v,0)} m`})),
        classRows(e).length?B.facts(classRows(e)):null,
        B.foot('Quota del GPS, filtrata (variazioni sotto i 3 m ignorate). Pendenza su 150 m: oltre il 2,5 % è salita o discesa. Consumo: stima del tuo modello.'));
    }
    return {el,show:load,setTrip:load};
  }
  /** Tessera della Live «Quota e pendenza»: quota GPS (fix 3D valido) e pendenza sugli ultimi 150 m, sempre come stima. */
  function liveTile(){
    const store=W.store,el=B.tile({tile:'l-elev',icon:'mountain',label:'Quota e pendenza'}),buf=[];let on=false;
    function draw(){
      const s=store.live.snapshot,g=s?.publish?.gps,ok=!!s?.online&&g?.fix_valid&&!g.stale&&g.fix_mode===3&&Number.isFinite(g.altitude_m);
      if(ok)pushFix(buf,{lat:g.latitude,lon:g.longitude,alt:g.altitude_m});
      const slope=ok?slopeOf(buf):null;
      el.set(ok?`${num(g.altitude_m)} m`:'—',!ok?'quota non disponibile':slope==null?'pendenza: servono 150 m di strada':`pendenza ${slope>0?'+':''}${num(slope,1)} % (stima)`,null,ok&&slope!=null&&Math.abs(slope)>=6?'warn':null);
    }
    return {el,update(what){if(on&&['live','car'].includes(what))draw();},show(){on=true;store.startLive();draw();},hide(){on=false;store.stopLive();}};
  }
  /** Replay (GUI-099): il profilo del viaggio con la posizione al cursore. Il profilo è per km (panoramica); il Replay ha i km dalla velocità
   *  delle ruote (`S.odo`): la posizione è la stessa frazione della distanza, così le due misure arrivano insieme alla fine. */
  function replayCard(ctx,S){
    const val=h('span.rp-trend__val','—'),box=h('div.rp-trend'),head=h('i.rp-trend__head'),foot=B.foot();val.dataset.gridStill='';
    const el=B.card({title:'Altimetria al cursore',icon:'mountain',action:val},B.chart(box),foot);let on=false,prof=null,svg=null,loaded=null;
    async function load(){
      if(S.state!=='ready'||loaded===S.id)return;loaded=S.id;prof=null;svg=null;
      box.replaceChildren(B.skeleton(150));setText(foot,'');
      const id=S.id,{o,err}=await W.cards.tripData(id);if(id!==S.id)return;
      const e=o?.signals?.elevation,p=e?.status==='measured'?prepare(e.series?.profile):null;
      if(!o||!p){box.replaceChildren(B.empty('mountain',!o?`Altimetria non disponibile: ${err||'nessuna risposta'}`:'La quota GPS non è arrivata in questo viaggio.'));return;}
      prof=e.series.profile;
      svg=charts.lineChart({series:[{values:p.values,fill:true}],labels:p.labels,width:ctx.mode==='desktop'?640:340,height:170,min:p.min,max:p.max,unit:v=>num(v,0),valueLabel:v=>`${num(v,0)} m`});svg.still=true;
      box.replaceChildren(svg,head);setText(foot,`Salita +${num(e.gain_m)} m, discesa −${num(e.loss_m)} m. Quota GPS filtrata; pendenza sui 150 m prima del cursore (stima).`);tick();
    }
    const setText=(n,t)=>{if(n._t!==t){n._t=t;n.textContent=t;}};
    function kmNow(){const tot=S.odo?.(S.duration),now=S.odo?.(S.pos),last=prof?.[prof.length-1]?.[0];return Number.isFinite(tot)&&tot>0&&Number.isFinite(last)?now/tot*last:null;}
    function tick(){
      if(!on)return;if(S.state==='ready'&&loaded!==S.id)load();
      if(!prof||!svg){setText(val,'—');return;}
      const x=profileAt(prof,kmNow());setText(val,x?`${num(x.alt)} m${x.slope!=null?` · ${x.slope>0?'+':''}${num(x.slope,1)} %`:''}`:'—');
      const g=svg.querySelector('.grid');if(!g||!x)return;
      const vb=svg.viewBox.baseVal.width||1,r=svg.getBoundingClientRect().width/vb,x0=Number(g.getAttribute('x1'))*r,x1=Number(g.getAttribute('x2'))*r;
      head.style.transform=`translateX(${(x0+x.at/(prof.length-1)*(x1-x0)).toFixed(1)}px)`;
    }
    S.on({load(){loaded=null;if(S.state!=='ready'){prof=null;svg=null;box.replaceChildren(S.state==='loading'?B.skeleton(150):B.empty('route','Nessun viaggio aperto.'));}else if(on)load();},tick,frame:tick});
    return {el,show(){on=true;load();tick();},hide(){on=false;}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{elevation:{card,prepare,classRows,pushFix,slopeOf,profileAt,liveTile,replayCard}});
})(globalThis);
