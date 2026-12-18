/* WAVE Next — limiti di velocità letti dalla telecamera (WI-173, GUI-097, ADR-0159): la scheda «Limiti di velocità» del viaggio e il cartello
   rotondo dei cockpit (Replay e Live, montato da cluster.js con `sign()`). Il modulo espone WaveNext.speedlimit.
   Il limite è quello letto dalla telecamera dell'auto (0x5F2): non è detto che coincida con il quadro strumenti, quindi lo diciamo.
   Parte pura provata da test/frontend/speedlimit.test.cjs. */
(function(root){
  'use strict';
  // ---- parte pura ----------------------------------------------------------------------------------------------------------------------
  const BANDS=[['up_to_10','fino a +10 km/h'],['10_40','da +10 a +40 km/h'],['over_40','oltre +40 km/h']];
  const MAX_AGE_MS=10000;
  const dec=(v,d=0)=>Number(v).toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d});
  const fin=v=>v!=null&&Number.isFinite(Number(v));
  const duration=s=>!fin(s)?'—':s<90?`${Math.round(s)} s`:s<5400?`${dec(s/60,s<600?1:0)} min`:`${dec(s/3600,1)} h`;
  const pct=v=>fin(v)?`${dec(v*100,v<.1&&v>0?1:0)} %`:'—';
  /** Il cartello da disegnare per un limite {kmh, state}: {kind: limit|end|none|fault|off, text, label}. */
  function signOf(o){
    if(!o)return {kind:'off',text:'',label:''};
    if(o.state==='limit'&&fin(o.kmh))return {kind:'limit',text:String(o.kmh),label:`Limite ${o.kmh} km/h letto dalla telecamera`};
    if(o.state==='end')return {kind:'end',text:'',label:'Fine del limite letta dalla telecamera'};
    if(o.state==='fault')return {kind:'fault',text:'',label:'Telecamera dei cartelli non disponibile'};
    return {kind:'none',text:'',label:'Nessun cartello letto dalla telecamera'};
  }
  /** Limite al cursore del Replay dalle righe di /replay?vehicle=1 (in ordine di tempo, con `speed_limit` già tenuto dal server). */
  function at(rows,ms){
    if(!rows?.length)return null;
    let lo=0,hi=rows.length-1,i=-1;
    while(lo<=hi){const mid=(lo+hi)>>1;if(rows[mid].t_ms<=ms){i=mid;lo=mid+1;}else hi=mid-1;}
    for(;i>=0&&ms-rows[i].t_ms<=MAX_AGE_MS;i--)if(rows[i].speed_limit!==undefined)return rows[i].speed_limit;
    return null;
  }
  /** Fasce dell'eccesso, solo quelle con tempo: [{key,label,seconds,km,share}] (share sul tempo oltre il limite). */
  function bandRows(sl){
    const total=sl?.over_seconds||0;
    return BANDS.map(([k,label])=>({key:k,label,seconds:sl?.bands?.[k]?.seconds||0,km:sl?.bands?.[k]?.km||0})).filter(b=>b.seconds>0)
      .map(b=>({...b,share:total?b.seconds/total:0}));
  }
  /** Tempo per limite, dal più basso: [{kmh,seconds,km,over}]. */
  function limitRows(sl){
    return Object.entries(sl?.by_limit||{}).map(([k,v])=>({kmh:Number(k),seconds:v.seconds,km:v.km,over:v.over_seconds||0}))
      .filter(r=>r.seconds>0).sort((a,b)=>a.kmh-b.kmh);
  }
  /** Una frase sul viaggio, o null se il limite è stato letto per meno di un minuto. */
  function verdict(sl){
    if(!sl||sl.status!=='ok'||!(sl.known_seconds>=60))return null;
    if(!sl.over_seconds)return 'Sempre entro il limite letto dalla telecamera.';
    if((sl.over_share||0)<.05)return `Quasi sempre entro il limite: oltre per ${duration(sl.over_seconds)}.`;
    return `Oltre il limite per il ${pct(sl.over_share)} del tempo in cui era noto.`;
  }
  /** Una riga per un tratto oltre il limite: «Limite 50 · fino a 78 km/h · 12 s». Le coordinate non si mostrano. */
  function pointText(p){
    return [`Limite ${p.limit_kmh}`,fin(p.speed_kmh)?`fino a ${dec(p.speed_kmh)} km/h`:null,fin(p.seconds)?duration(p.seconds):null].filter(Boolean).join(' · ');
  }
  // ---- Live e Replay (GUI-099): margine, livelli, linea dei limiti, prossimo cambio, tratti oltre ------------------------------------------
  const TRUSTED=30;
  const tol=kmh=>Math.max(5,kmh*.05);
  /** Margine fra la velocità e il limite: {level, delta, text}. Livelli sobri: ok (nei limiti o nella tolleranza), warn (fino a +10 oltre la
   *  tolleranza), bad (oltre), doubt (10-20 km/h: limite incerto), none (nessun limite o velocità). Il testo usa il segno vero «−». */
  function margin(speed,o){
    if(!o||o.state!=='limit'||!fin(o.kmh))return {level:'none',delta:null,text:''};
    if(!fin(speed))return {level:'none',delta:null,text:'velocità non disponibile'};
    const d=Math.round(Number(speed)-o.kmh);
    if(o.kmh<TRUSTED)return {level:'doubt',delta:d,text:'limite incerto'};
    if(d<=0)return {level:'ok',delta:d,text:`${d<0?'−':''}${Math.abs(d)} km/h nei limiti`};
    if(d<=tol(o.kmh))return {level:'ok',delta:d,text:`+${d} km/h, nella tolleranza`};
    return {level:d<=tol(o.kmh)+10?'warn':'bad',delta:d,text:`+${d} km/h oltre`};
  }
  /** Distanza leggibile: «380 m», «1,2 km». `about` aggiunge «~» (stime). */
  function meters(m,about=false){
    if(!fin(m))return '';
    const t=m<1000?`${Math.max(10,Math.round(m/10)*10)} m`:`${dec(m/1000,1)} km`;
    return about?`~${t}`:t;
  }
  /** Righe di `/speed-limits` in ordine di tempo: [{t, kmh, state}]. */
  const timeline=items=>(items||[]).filter(i=>fin(i?.t_ms)).map(i=>({t:Number(i.t_ms),kmh:fin(i.kmh)?Number(i.kmh):null,state:i.state||'none'})).sort((a,b)=>a.t-b.t);
  /** Indice dell'ultimo cambio non dopo `ms` (−1 prima del primo). */
  function idx(tl,ms){let lo=0,hi=tl.length-1,i=-1;while(lo<=hi){const mid=(lo+hi)>>1;if(tl[mid].t<=ms){i=mid;lo=mid+1;}else hi=mid-1;}return i;}
  /** Limite in vigore a `ms` sulla linea del viaggio, o null. */
  const limitAt=(tl,ms)=>{const i=tl?.length?idx(tl,ms):-1;return i<0?null:tl[i];};
  /** Prossimo cambio dopo `ms` (un limite diverso o la fine del limite): {kmh, state, inMs, meters}. `odo(ms)` = km percorsi (Replay). */
  function nextChange(tl,ms,odo){
    if(!tl?.length)return null;
    const cur=limitAt(tl,ms);
    for(let j=idx(tl,ms)+1;j<tl.length;j++){
      const x=tl[j];if(x.state!=='limit'&&x.state!=='end')continue;
      if(cur&&x.state===cur.state&&x.kmh===cur.kmh)continue;
      const a=odo?.(ms),b=odo?.(x.t);
      return {kmh:x.kmh,state:x.state,inMs:x.t-ms,meters:fin(a)&&fin(b)?Math.max(0,(b-a)*1000):null};
    }
    return null;
  }
  /** «50 tra 380 m», «fine del limite tra 1,2 km»; senza metri il tempo. */
  function nextText(n){
    if(!n)return '';
    const what=n.state==='end'?'fine del limite':String(n.kmh),where=fin(n.meters)?meters(n.meters):fin(n.inMs)?duration(n.inMs/1000):'';
    return where?`${what} tra ${where}`:what;
  }
  /** Il limite appreso della Live (WI-176): «probabile 50 tra ~400 m (da 3 viaggi)», sempre come stima. */
  function learnedText(n){
    if(!n||!fin(n.kmh)||!fin(n.distance_m))return '';
    return `probabile ${n.kmh} tra ${meters(n.distance_m,true)}${fin(n.trips)?` (da ${n.trips} viaggi)`:''}`;
  }
  /** Forma corta per il chip del cockpit: «50 tra ~400 m». */
  const learnedShort=n=>!n||!fin(n.kmh)||!fin(n.distance_m)?'':`${n.kmh} tra ${meters(n.distance_m,true)}`;
  const bandOf=ex=>ex<=10?'up_to_10':ex<=40?'10_40':'over_40';
  /** Tratti oltre il limite (velocità > limite + tolleranza, limiti da 30 in su) da una serie {t:[], v:[]}: [{from, to, kmh, max, band}].
   *  Due campioni oltre a più di 2 s l'uno dall'altro sono due tratti. Senza la grazia dopo i cartelli e le regole del limite dubbio del backend. */
  function overRuns(tl,speed,gapMs=2000){
    const out=[];if(!tl?.length||!speed?.t?.length)return out;
    let run=null,j=-1;
    for(let i=0;i<speed.t.length;i++){
      const t=speed.t[i],v=speed.v[i];
      while(j+1<tl.length&&tl[j+1].t<=t)j++;
      const L=j>=0?tl[j]:null,over=v!=null&&L&&L.state==='limit'&&L.kmh>=TRUSTED&&v>L.kmh+tol(L.kmh);
      if(over&&run&&run.kmh===L.kmh&&t-run.to<=gapMs){run.to=t;if(v>run.max)run.max=v;continue;}
      if(run){run.band=bandOf(run.max-run.kmh);out.push(run);run=null;}
      if(over)run={from:t,to:t,kmh:L.kmh,max:v};
    }
    if(run){run.band=bandOf(run.max-run.kmh);out.push(run);}
    return out;
  }
  /** Limite per i grafici: n valori (km/h o null) al centro di n intervalli fra `from` e `to`. */
  function profile(tl,from,to,n){
    const w=(to-from)/n;return Array.from({length:n},(_,i)=>{const L=limitAt(tl,from+(i+.5)*w);return L&&L.state==='limit'?L.kmh:null;});
  }
  /** Riassunto della linea per la scheda «Limiti» del Replay: secondi con limite noto e oltre (stime al campione). */
  function totals(tl,runs,duration){
    let known=0;for(let i=0;i<(tl||[]).length;i++){if(tl[i].state!=='limit')continue;known+=Math.max(0,Math.min(duration,tl[i+1]?.t??duration)-tl[i].t);}
    return {knownMs:known,overMs:(runs||[]).reduce((a,r)=>a+Math.max(1000,r.to-r.from),0),runs:(runs||[]).length};
  }
  const pure={BANDS,signOf,at,bandRows,limitRows,verdict,pointText,duration,pct,tol,margin,meters,timeline,limitAt,nextChange,nextText,learnedText,learnedShort,overRuns,profile,totals};
  if(typeof module!=='undefined'&&module.exports){module.exports=pure;return;}

  // ---- cartello e scheda ---------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,icon}=W;
  const setText=(el,t)=>{if(el._t!==t){el._t=t;el.textContent=t;}};
  /** Cartello rotondo (bordo rosso, numero scuro) con la scritta «dalla telecamera»; `set({kmh, state})`, null lo nasconde.
   *  `size`: 'sm' (righe), 'lg' (scheda della Live). Con la didascalia, `info({margin, next})` mostra sotto il margine e il prossimo cambio (chip del cockpit, GUI-099). */
  function sign({small=false,size=small?'sm':'',caption=true,row=false}={}){
    const n=h('b.sl-sign__n',''),disc=h(`span.sl-sign${size?`.sl-sign--${size}`:''}`,{role:'img'},n);
    const mEl=h('span.sl-chip__m',{hidden:true}),nEl=h('span.sl-chip__n',{hidden:true}),cap=h('span.sl-sign__cap','dalla telecamera'),chip=h('span.sl-chip',mEl,nEl);
    // `row`: pillola orizzontale (cockpit, GUI-099): cartello a sinistra, didascalia e chip accanto
    const el=!caption?disc:row?h('span.sl-signbox.sl-signbox--row',{hidden:true},disc,h('span.sl-signbox__txt',cap,chip)):h('span.sl-signbox',{hidden:true},disc,cap,chip);
    function set(o){
      const s=signOf(o);
      el.hidden=s.kind==='off';
      if(disc.dataset.kind!==s.kind)disc.dataset.kind=s.kind;
      if(n.textContent!==s.text)n.textContent=s.text;
      if(disc.getAttribute('aria-label')!==s.label){disc.setAttribute('aria-label',s.label);disc.title=s.label;}
    }
    /** Chip compatto: margine solo quando conta (oltre o incerto), prossimo cambio se noto. */
    function info({margin:m=null,next=''}={}){
      const show=m&&(m.level==='warn'||m.level==='bad'||m.level==='doubt');
      mEl.hidden=!show;if(show){setText(mEl,m.level==='doubt'?'incerto':`+${m.delta} km/h`);if(mEl.dataset.level!==m.level)mEl.dataset.level=m.level;}
      nEl.hidden=!next;if(next)setText(nEl,`→ ${next}`);
    }
    return {el,set,info};
  }
  const mini=kmh=>{const s=sign({small:true,caption:false});s.set({kmh,state:'limit'});return s.el;};

  function card(ctx){
    const B=W.b,empty=B.empty,el=B.card({title:'Limiti di velocità',icon:'limit'});let token=0;
    const foot=()=>B.foot('Limite letto dalla telecamera dell’auto, un dato al secondo: può differire dal quadro strumenti. Tolleranza 5 km/h (5 % oltre i 100). Non entra nel punteggio.');
    async function load(){
      const tid=ctx.tripId();if(tid==null||!W.store.device){B.fill(el,empty('route','Scegli un viaggio.'));return;}
      const my=++token,{o,err}=await W.cards.tripData(tid);if(my!==token)return;
      if(!o){B.fill(el,empty('wifioff',`Limiti non disponibili: ${err||'nessuna risposta'}`));return;}
      const sl=o.signals?.speed_limit;
      if(!sl||sl.status!=='ok'){B.fill(el,empty('gauge','La telecamera dei cartelli non ha mandato dati in questo viaggio.'));return;}
      if(!(sl.known_seconds>0)){B.fill(el,empty('gauge','In questo viaggio la telecamera non ha letto nessun limite.'),foot());return;}
      // il tuo solito (GUI-099): dai riassunti, senza ricalcoli; se non arriva in tempo la scheda resta com'è
      const trend=W.trends?await Promise.race([W.trends.load(),new Promise(r=>setTimeout(r,1500,null))]):null;if(my!==token)return;
      const usualText=W.trends&&trend?W.trends.usualLimitText(sl.over_share,{...trend,items:trend.items.filter(r=>r.trip_id!==tid)}):null,usual=usualText?B.note(usualText):null;
      const bands=bandRows(sl),limits=limitRows(sl),pts=(sl.points||[]).filter(p=>p.kind!=='change').slice(0,5),v=verdict(sl);
      B.fill(el,
        B.facts([['Limite letto',pct(sl.known_share),`${dec(sl.known_km,1)} km in marcia`],
          ['Oltre il limite',duration(sl.over_seconds),sl.over_seconds?`${pct(sl.over_share)} del tempo · ${dec(sl.over_km,1)} km`:'mai'],
          sl.max_excess_kmh?['Eccesso massimo',`+${dec(sl.max_excess_kmh)} km/h`]:null]),
        v?B.note(v):null,usual,
        bands.length?[h('span.stackbar.sl-bands',{'aria-label':bands.map(b=>`${b.label}: ${duration(b.seconds)}`).join(', ')},
          bands.map(b=>h(`i.sl-band--${b.key}`,{style:{flex:String(b.share)}}))),
          h('span.legend',bands.map(b=>h('span',h(`i.sl-band--${b.key}`),`${b.label} · ${duration(b.seconds)}`)))]:null,
        limits.length?B.list(limits.map(r=>B.row({title:h('span.sl-row',mini(r.kmh),`${r.kmh} km/h`),sub:`${duration(r.seconds)} · ${dec(r.km,1)} km`,
          side:r.over?duration(r.over):'—',sideSub:r.over?'oltre il limite':'sempre entro'}))):null,
        sl.doubtful_seconds>=30?B.note(`${duration(sl.doubtful_seconds)} con un limite dubbio: un cartello più basso dopo cui non hai mai rallentato (di solito quello di una rampa, che la telecamera tiene finché non ne legge un altro) o un 10–20 km/h non ancora verificato. Non conta come eccesso.`):null,
        pts.length?B.list(pts.map(p=>B.row({icon:'pin',title:pointText(p),sub:(BANDS.find(b=>b[0]===p.band)||[0,''])[1]}))):null,
        foot());
    }
    return {el,show:load,setTrip:load};
  }

  // ---- Live: scheda «Limite corrente» (GUI-099) -----------------------------------------------------------------------------------------
  /** Il limite della Live dallo stato della diretta: quello del viaggio in corso, solo in linea (come il cartello del cockpit). */
  function live(store){
    const s=store.live.snapshot,v=store.liveView(),online=!!s?.online,ct=s?.current_trip;
    const same=!!ct&&String(ct.boot_id)===String(s.boot_id)&&ct.trip_number===s.trip_number;
    const limit=online&&same?ct.speed_limit??null:null,speed=online&&v.speedFresh?v.speed:null;
    return {snap:s,online,same,limit,speed,margin:margin(speed,limit),learned:online&&same?ct.next_limit??null:null};
  }
  /** Barra della velocità rispetto al limite: scala fino a una volta e mezza il limite, tacca sul limite, fascia della tolleranza. */
  function gauge(){
    const fill=h('i.sl-gauge__fill'),zone=h('i.sl-gauge__tol'),mark=h('i.sl-gauge__mark'),el=h('div.sl-gauge',{role:'img'},zone,fill,mark);
    let max=100;
    const draw=W.soft.drive(v=>{fill.style.setProperty('--w',`${(Math.max(0,Math.min(1,(v||0)/max))*100).toFixed(1)}%`);});
    function set(speed,kmh,level,label){
      const known=fin(kmh)&&kmh>0;
      max=known?Math.max(kmh*1.5,kmh+30,(speed||0)*1.05):Math.max(130,(speed||0)*1.1);
      el.classList.toggle('is-unknown',!known);
      if(known){mark.style.setProperty('--l',`${(kmh/max*100).toFixed(1)}%`);zone.style.setProperty('--l',`${(kmh/max*100).toFixed(1)}%`);zone.style.setProperty('--w',`${(tol(kmh)/max*100).toFixed(1)}%`);}
      if(el.dataset.level!==level)el.dataset.level=level;
      if(el.getAttribute('aria-label')!==label)el.setAttribute('aria-label',label);
      draw(fin(speed)?Number(speed):null);
    }
    return {el,set};
  }
  const STATE_TEXT={end:'Fine del limite: vale quello della strada.',none:'Nessun cartello letto in questo tratto.',fault:'La telecamera dei cartelli non è disponibile.'};
  function liveCard(ctx){
    const store=W.store,B=W.b;
    const big=sign({size:'lg',caption:false}),speedV=h('strong.sl-live__v','—'),mText=h('span.sl-live__m',''),msg=h('p.sl-live__msg',{hidden:true});
    const g=gauge(),nextSign=sign({small:true,caption:false}),nextT=h('span',''),next=h('div.sl-live__next',{hidden:true},icon('route'),nextSign.el,h('span.sl-live__nt',nextT,h('small','stima dai tuoi viaggi')));
    const body=h('div.sl-live',{dataset:{level:'none'}},h('div.sl-live__main',big.el,h('div.sl-live__now',h('span.sl-live__k','Velocità'),h('span.sl-live__vv',speedV,h('span.sl-live__u','km/h')),mText)),g.el,msg,next);
    const el=B.card({title:'Limite corrente',icon:'limit'},body,B.foot('Letto dalla telecamera dell’auto: può differire dal quadro strumenti. Tolleranza 5 km/h (5 % oltre i 100). Non entra nel punteggio.'));
    let on=false;
    function draw(){
      const L=live(store),lim=L.limit,s=signOf(lim),m=L.margin,known=s.kind==='limit';
      big.set(lim||{state:'none'});body.dataset.level=known?m.level:'none';
      setText(speedV,fin(L.speed)?String(Math.round(L.speed)):'—');setText(mText,known?m.text:'');if(mText.dataset.level!==m.level)mText.dataset.level=m.level;
      const why=!L.snap?(store.device?'In attesa dei dati dall’auto…':'Nessuna auto collegata.'):!L.online?'Il limite compare quando l’auto è in viaggio.':!lim?'Nessun cartello letto finora in questo viaggio.':
        known?(m.level==='doubt'?'Limite incerto: 10 e 20 km/h la telecamera li legge in poche zone e li tiene a lungo.':''):STATE_TEXT[lim.state]||STATE_TEXT.none;
      msg.hidden=!why;setText(msg,why);
      g.set(L.speed,known?lim.kmh:null,known?m.level:'none',known&&fin(L.speed)?`${Math.round(L.speed)} km/h con il limite a ${lim.kmh}`:'Velocità senza limite noto');
      const n=L.learned,txt=learnedText(n);next.hidden=!txt;
      if(txt){nextSign.set({kmh:n.kmh,state:'limit'});setText(nextT,txt[0].toUpperCase()+txt.slice(1));}
    }
    return {el,update(what){if(on&&['live','live-tick','car'].includes(what))draw();},show(){on=true;store.startLive();draw();},hide(){on=false;store.stopLive();}};
  }

  // ---- Replay: scheda «Limiti» (GUI-099) -----------------------------------------------------------------------------------------------
  /** Limite e prossimo cambio al cursore del Replay, da `S.limits` (linea del viaggio, `/speed-limits`) o, finché non c'è, dalle righe dell'auto. */
  function replayNow(S){
    if(S.state!=='ready')return {limit:null,next:null,margin:margin(null,null),speed:null};
    const tl=S.limits?.tl,L=tl?limitAt(tl,S.pos):null,limit=L?{kmh:L.kmh,state:L.state}:tl?null:at(S.vehicle?.()?.rows,S.pos);
    const speed=S.value('speed'),next=tl?nextChange(tl,S.pos,S.odo):null;
    return {limit,next,speed,margin:margin(speed,limit)};
  }
  function replayCard(ctx,S){
    const B=W.b,big=sign({size:'lg',caption:false}),speedV=h('strong.sl-live__v','—'),mText=h('span.sl-live__m',''),msg=h('p.sl-live__msg',{hidden:true});
    const g=gauge(),nextSign=sign({small:true,caption:false}),nextT=h('span',''),next=h('div.sl-live__next',{hidden:true},icon('route'),nextSign.el,h('span.sl-live__nt',nextT,h('small','prossimo cartello letto in questo viaggio')));
    const strip=h('div.sl-strip',{role:'img','aria-label':'Limiti lungo il viaggio'}),head=h('i.sl-strip__head'),stripBox=h('div.sl-stripbox',strip,head);
    const facts=B.slot(),body=h('div.sl-live',{dataset:{level:'none'}},h('div.sl-live__main',big.el,h('div.sl-live__now',h('span.sl-live__k','Velocità'),h('span.sl-live__vv',speedV,h('span.sl-live__u','km/h')),mText)),g.el,msg,next,stripBox,facts);
    const el=B.card({title:'Limiti',icon:'limit'},body,B.foot('Limite letto dalla telecamera; oltre = sopra il limite più la tolleranza, al secondo. La scheda del riepilogo applica anche le regole sul limite dubbio.'));
    // zone che cambiano a ogni tick a misura fissa: non fanno rimisurare la scheda (la striscia e i numeri del viaggio sì, quando arrivano)
    for(const x of [body.firstChild,g.el,next.querySelector('.sl-live__nt'),head])x.dataset.gridStill='';
    let on=false,sig='';
    function strips(){
      const k=[S.id,S.state,S.limits?.tl?.length??-1,S.limits?.runs?.length??-1].join('|');if(k===sig)return;sig=k;
      const tl=S.limits?.tl;stripBox.hidden=!(S.state==='ready'&&tl?.length);facts.replaceChildren();
      if(stripBox.hidden)return;
      // una striscia sola: un tratto per limite (grigio dove non c'è), e sopra i tratti oltre
      const D=S.duration||1,parts=[];
      for(let i=0;i<tl.length;i++){const a=tl[i].t,b=Math.min(D,tl[i+1]?.t??D);if(b<=a)continue;
        parts.push(h(`i.sl-strip__seg${tl[i].state==='limit'?'':'.is-none'}`,{style:{left:`${(a/D*100).toFixed(2)}%`,width:`${((b-a)/D*100).toFixed(2)}%`},title:tl[i].state==='limit'?`Limite ${tl[i].kmh}`:'Nessun limite letto'},tl[i].state==='limit'&&(b-a)/D>.06?String(tl[i].kmh):''));}
      for(const r of S.limits.runs||[])parts.push(h(`i.sl-strip__over.sl-band--${r.band}`,{style:{left:`${(r.from/D*100).toFixed(2)}%`,width:`${(Math.max(1000,r.to-r.from)/D*100).toFixed(2)}%`}}));
      strip.replaceChildren(...parts);
      const t=totals(tl,S.limits.runs,D);
      facts.append(B.facts([['Limite letto',pct(t.knownMs/D),'del viaggio'],['Oltre il limite',duration(t.overMs/1000),t.runs?`${t.runs} ${t.runs===1?'tratto':'tratti'}`:'mai']]));
    }
    function tick(){
      if(!on)return;strips();
      const r=replayNow(S),lim=r.limit,s=signOf(lim),known=s.kind==='limit',m=r.margin;
      big.set(S.state==='ready'?lim||{state:'none'}:null);body.dataset.level=known?m.level:'none';
      setText(speedV,fin(r.speed)?String(Math.round(r.speed)):'—');setText(mText,known?m.text:'');if(mText.dataset.level!==m.level)mText.dataset.level=m.level;
      const why=S.state==='loading'?'Carico il viaggio…':S.state!=='ready'?'Apri un viaggio per vedere i limiti.':S.limits?.error?`Linea dei limiti non disponibile: ${S.limits.error}`:
        S.limits?.tl&&!S.limits.tl.length?'In questo viaggio la telecamera non ha letto nessun limite.':!lim?'Nessun cartello letto fin qui.':known?(m.level==='doubt'?'Limite incerto (10–20 km/h).':''):STATE_TEXT[lim.state]||STATE_TEXT.none;
      msg.hidden=!why;setText(msg,why);
      g.set(r.speed,known?lim.kmh:null,known?m.level:'none',known&&fin(r.speed)?`${Math.round(r.speed)} km/h con il limite a ${lim.kmh}`:'Velocità senza limite noto');
      const nt=nextText(r.next);next.hidden=!nt;if(nt){nextSign.set(r.next.state==='end'?{state:'end'}:{kmh:r.next.kmh,state:'limit'});setText(nextT,`Prossimo: ${nt}`);}
      move();
    }
    function move(){if(on&&!stripBox.hidden&&S.duration)head.style.left=`${(S.pos/S.duration*100).toFixed(2)}%`;}
    strip.addEventListener('click',e=>{if(S.state!=='ready')return;const r=strip.getBoundingClientRect();S.seek((e.clientX-r.left)/Math.max(1,r.width)*S.duration);});
    S.on({load:tick,data:tick,tick,frame:move});
    return {el,show(){on=true;sig='';tick();},hide(){on=false;}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{speedlimit:{...pure,sign,card,live,liveCard,replayNow,replayCard}});
})(globalThis);
