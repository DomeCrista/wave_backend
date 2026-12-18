/* WAVE Next — cockpit (GUI-076, integrato in GUI-078, rifatto come schermo di bordo in GUI-080): un quadro strumenti uguale nel Replay e nella Live.
   È un oggetto solo, scuro in ogni tema: niente intestazione di scheda (il titolo resta per i lettori di schermo e in «Personalizza»).
   In alto la riga di stato (In diretta / Replay e tempo), la spia delle corsie e lo schermo intero; poi tachimetro (con il consumo) e contagiri
   (con la marcia), freno e acceleratore accanto agli strumenti, volante sotto l'auto; sotto, la mappa a fascia che sfuma nella scena, con un solo
   gruppo di controlli (stile, segui, 2D/3D, zoom). Una sola unità di misura (--u) per testi, pedali e volante.
   Qui solo disposizione, strumenti, stile della mappa e schermo intero: 3D, mappa e valori li porta la pagina.
   W.cluster({title, about}) → {el, view (dove montare il 3D), map (dove montare la mappa), transport, needles(v, giri), set(valori), setNote(testo),
   setLanes({left, right}), setLimit({kmh, state} | null, {margin, next}?) (cartello letto dalla telecamera, GUI-097; margine e prossimo cambio, GUI-099;
   dentro il tachimetro, GUI-101), setWind(WaveCarAtmos.windRel(...) | null) (vento rispetto all'auto, GUI-101), setStatus({tone, label, detail}), setState(nodo | null),
   bindMap({setFollow, follow, onFollow, heading, resize, zoom}),
   onResize(f), close(), isFull()}.
   Schermo intero: il pannello passa in un livello sopra la pagina (le celle della griglia sono trasformate: `position: fixed` resterebbe dentro);
   dove il browser lo permette anche a schermo intero vero. Esc o il pulsante lo chiudono; i controlli spariscono dopo 3 s senza movimenti.
   Finché è aperto lo schermo resta acceso (Wake Lock); sul telefono in orizzontale gli strumenti stanno ai lati e strada e mappa in mezzo (GUI-102, solo CSS). */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt}=W;
  const num=(v,d=0)=>v==null||!Number.isFinite(v)?'—':fmt.num(v,d);
  const txt=(el,t)=>{if(el._t!==t){el._t=t;el.textContent=t;}};
  const RPM_MAX=6000,SPEED_MAX=200,IDLE_MS=3000;
  const NS='http://www.w3.org/2000/svg';
  const svg=(n,a={})=>{const e=document.createElementNS(NS,n);for(const k in a)e.setAttribute(k,a[k]);return e;};
  const polar=(cx,cy,r,a)=>[cx+r*Math.cos(a*Math.PI/180),cy+r*Math.sin(a*Math.PI/180)];
  const arc=(cx,cy,r,a0,a1)=>{const [x0,y0]=polar(cx,cy,r,a0),[x1,y1]=polar(cx,cy,r,a1);return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${Math.abs(a1-a0)>180?1:0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;};

  // ---- stile della mappa: una scelta sola per i cockpit del Replay e della Live, salvata nel browser --------------------------------------------
  const MAP_KEY='wave-next-cockpit-map',MAP_EVENT='wave:cockpit-map';
  const MAP_STYLES=[
    {key:'theme',label:'A tema',note:'Scura, con i colori dello stile'},
    {key:'minimal',label:'Minimale',note:'Strade appena accennate, come in auto'},
    {key:'classic',label:'Classica',note:'Come le altre mappe del sito'}];
  const mapStyle=()=>{try{const v=localStorage.getItem(MAP_KEY);return MAP_STYLES.some(s=>s.key===v)?v:'theme';}catch{return 'theme';}};
  function setMapStyle(k){
    try{localStorage.setItem(MAP_KEY,k);}catch{/* resta solo in questa pagina */}
    document.dispatchEvent(new CustomEvent(MAP_EVENT,{detail:k}));
  }
  // vista della mappa (GUI-079): «2d» dall'alto, «3d» inclinata e girata nel senso di marcia; anche questa uguale per Replay e Live
  const VIEW_KEY='wave-next-cockpit-map-view',VIEW_EVENT='wave:cockpit-map-view';
  const mapView=()=>{try{return localStorage.getItem(VIEW_KEY)==='3d'?'3d':'2d';}catch{return '2d';}};
  function setMapView(k){
    try{localStorage.setItem(VIEW_KEY,k);}catch{/* resta solo in questa pagina */}
    document.dispatchEvent(new CustomEvent(VIEW_EVENT,{detail:k}));
  }

  /** Strumento ad arco: numero e unità al centro, una riga sotto (consumo nel tachimetro, marcia nel contagiri). */
  function dial(arcEl,unit,sub,cls){
    const n=h('strong.cl-dial__n','—');
    return {n,el:h(`div.cl-dial${cls}`,arcEl,h('div.cl-dial__in',n,h('span.cl-dial__u',unit)),h('div.cl-dial__sub',sub))};
  }
  /** Pedale: barra verticale, sotto il valore e il nome (come numero e unità negli strumenti). */
  function pedal(label,short,cls){
    const fill=h('i'),bar=h('div.cl-pedal__bar',fill),v=h('strong.cl-pedal__v','—'),s=h('span.cl-pedal__s','');
    const k=h('span.cl-pedal__k',h('span.cl-long',label),h('span.cl-short',{'aria-hidden':'true'},short));
    return {fill,bar,v,s,el:h(`div.cl-pedal${cls}`,bar,h('div.cl-pedal__txt',v,s,k))};
  }
  const tool=(ic,label,extra={})=>h('button.cl-tool',{type:'button','aria-label':label,title:label,...extra},typeof ic==='string'?icon(ic):ic);

  function create({title='Cockpit',about='Quadro strumenti',extra=null}={}){
    const speedArc=W.dash.speedArc({limit:true}),rpmArc=W.dash.speedArc({max:RPM_MAX,step:1000,label:k=>String(k/1000),zones:[.78,.9]});
    // consumo ora (stima) dentro il tachimetro, marcia dentro il contagiri
    const fuelV=h('strong','—'),fuelU=h('span.cl-stat__u','L/100 km'),gear=h('strong.cl-gear__n','—');
    // marcia consigliata accanto alla marcia (GUI-099): freccia e numero, solo quando è diversa da quella inserita
    const gearK=h('span.cl-stat__s','marcia'),advN=h('b',''),advIc=h('span.cl-gear__ic'),adv=h('span.cl-gear__adv',{hidden:true,role:'img'},advIc,advN);
    // limite letto dalla telecamera (WI-173) dentro il tachimetro (GUI-101): tacca sull'arco al valore del limite e tratto oltre colorato col margine;
    // il cartello in alto nel quadrante (con il segno della telecamera) e sotto il prossimo cambio; il margine accanto a «km/h». Nascosto senza dato.
    const speed=dial(speedArc,'km/h',h('div.cl-stat',h('div.cl-stat__v',fuelV,fuelU),h('span.cl-stat__s','consumo stimato')),'.cl-dial--speed');
    const rpm=dial(rpmArc,'giri/min',h('div.cl-gear',h('div.cl-gear__row',gear,adv),gearK),'.cl-dial--rpm');
    const limit=W.speedlimit?.sign?W.speedlimit.sign({row:true}):null;
    const limitSlot=limit?h('div.cl-limit',{hidden:true},h('span.cl-limit__disc',limit.el.querySelector('.sl-sign'),h('i.cl-limit__cam',{'aria-hidden':'true'},icon('camera'))),limit.el.querySelector('.sl-chip__n')):null;
    if(limitSlot){speed.el.append(limitSlot);const u=speed.el.querySelector('.cl-dial__u'),row=h('div.cl-dial__urow');u.replaceWith(row);row.append(u,limit.el.querySelector('.sl-chip__m'));}
    const brake=pedal('Freno','Freno','.cl-pedal--brake'),gas=pedal('Acceleratore','Acc.','.cl-pedal--gas');
    // spia delle corsie (come quella dell'assistenza al mantenimento): due linee che si accendono quando la telecamera le vede, e la nota
    const laneL=svg('path',{d:'M8 22 11 2',class:'cl-lane__l'}),laneR=svg('path',{d:'M24 22 21 2',class:'cl-lane__r'});
    const laneIc=svg('svg',{viewBox:'0 0 32 24',class:'cl-lane__ic','aria-hidden':'true'});laneIc.append(laneL,laneR);
    const note=h('span.cl-lane__t'),lane=h('div.cl-lane.is-empty',laneIc,note);
    // volante: arco con il segno spostato verso il lato della sterzata
    const sTrack=svg('path',{class:'cl-steer__track',d:arc(100,78,70,200,340)}),sVal=svg('path',{class:'cl-steer__val',d:''}),sDot=svg('circle',{class:'cl-steer__dot',r:6,cx:100,cy:8});
    const sSvg=svg('svg',{viewBox:'0 0 200 62',class:'cl-steer__arc','aria-hidden':'true'});sSvg.append(sTrack,svg('path',{class:'cl-steer__mid',d:'M100 2v10'}),sVal,sDot);
    const wheel=h('span.cl-wheel',icon('steer')),steerV=h('strong','—'),steer=h('div.cl-steer',sSvg,h('div.cl-steer__v',wheel,steerV));

    // riga di stato: In diretta / Replay (con il tempo) a sinistra, schermo intero a destra; la spia delle corsie sta in mezzo
    const stLabel=h('strong',''),stDetail=h('span',''),status=h('div.cl-status',{dataset:{tone:'off'}},h('i.cl-status__dot',{'aria-hidden':'true'}),stLabel,stDetail);
    const fullBtn=h('button.cl-tool.cl-fs',{type:'button','aria-label':'Cockpit a schermo intero',title:'Schermo intero','aria-pressed':'false',onclick:()=>full?closeFull():openFull()},icon('expand'));
    // vento (GUI-101): accanto allo schermo intero, freccia verso dove va l'aria rispetto al muso (in su = spinge avanti), velocità e a parole
    const windIc=svg('svg',{viewBox:'0 0 24 24',class:'cl-wind__ic','aria-hidden':'true'}),windV=h('strong',''),windW=h('span.cl-wind__w','');
    const wind=h('div.cl-wind',{hidden:true,role:'img'},windIc,windV,h('span.cl-wind__u','km/h'),windW);
    const bar=h('div.cl-bar',status,h('div.cl-bar__end',wind,extra,fullBtn));

    const view=h('div.cl-view__3d'),viewBox=h('div.cl-view',view),msg=h('div.cl-msg',{hidden:true,role:'status'});
    const top=h('div.cl-top',viewBox,bar,lane,speed.el,brake.el,steer,gas.el,rpm.el,msg);
    const map=h('div.cl-map',{dataset:{map:mapStyle()}}),transport=h('div.cl-transport',{hidden:true});

    // ---- controlli della mappa: un gruppo solo (stile, segui, 2D/3D, zoom), anche a schermo intero ------------------------------------------
    const msBtn=tool('layers','Stile della mappa',{'aria-haspopup':'dialog','aria-expanded':'false'});
    const msOpts=MAP_STYLES.map(s=>h('button.cl-ms__opt',{type:'button','aria-pressed':'false',dataset:{style:s.key},onclick:()=>{setMapStyle(s.key);openMs(false);msBtn.focus();}},
      h('span.cl-ms__sw',{dataset:{style:s.key}},h('i'),h('b')),h('span.cl-ms__txt',h('strong',s.label),h('small',s.note))));
    const msPanel=h('div.cl-ms__panel',{hidden:true,role:'dialog','aria-label':'Stile della mappa'},
      h('div.cl-ms__head',h('strong','Stile della mappa'),h('button.icon-btn',{type:'button','aria-label':'Chiudi',onclick:()=>{openMs(false);msBtn.focus();}},icon('x'))),...msOpts);
    // «Segui» (la mappa resta sull'auto; trascinarla lo spegne), «3D» e zoom: ci sono solo quando la pagina collega la mappa
    const followBtn=tool('follow','Segui l’auto',{'aria-pressed':'false',hidden:true});
    const viewBtn=tool(h('b.cl-tool__3d','3D'),'Mappa in prospettiva 3D',{'aria-pressed':'false',hidden:true});
    const zIn=tool('plus','Avvicina'),zOut=tool('minus','Allontana');
    const zoomBox=h('span.cl-tools__zoom',{hidden:true},zIn,zOut);
    const tools=h('div.cl-tools',h('div.cl-tools__row',{role:'toolbar','aria-label':'Mappa del cockpit'},msBtn,followBtn,viewBtn,zoomBox),msPanel);
    function openMs(on){msPanel.hidden=!on;msBtn.setAttribute('aria-expanded',String(on));if(on)(msPanel.querySelector('[aria-pressed="true"]')||msOpts[0]).focus();}
    msBtn.addEventListener('click',()=>openMs(msPanel.hidden));
    msPanel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();openMs(false);msBtn.focus();}});
    document.addEventListener('pointerdown',e=>{if(!msPanel.hidden&&!tools.contains(e.target))openMs(false);});
    const paintMs=k=>{map.dataset.map=k;for(const b of msOpts)b.setAttribute('aria-pressed',String(b.dataset.style===k));};
    paintMs(mapStyle());document.addEventListener(MAP_EVENT,e=>paintMs(e.detail));

    // ---- mappa collegata: segui, vista 3D e zoom ----------------------------------------------------------------------------------------------
    // api della pagina: {setFollow(on), follow(), onFollow(f), heading() (gradi da nord, o null), resize(), zoom(passi)?}
    let api=null,hd=null,raf=0,seen=true;
    const paintFollow=on=>followBtn.setAttribute('aria-pressed',String(!!on));
    function spin(){
      raf=0;if(!api||map.dataset.view!=='3d'||!seen||document.hidden)return;
      const t=api.heading();
      if(t!=null&&Number.isFinite(t)){hd=hd===null?t:hd+(((t-hd+540)%360)-180)*.12;map.style.setProperty('--cl-hd',`${(-hd).toFixed(1)}deg`);}
      raf=requestAnimationFrame(spin);
    }
    const run=()=>{if(!raf)raf=requestAnimationFrame(spin);};
    function paintView(k){
      if(map.dataset.view===k)return;map.dataset.view=k;viewBtn.setAttribute('aria-pressed',String(k==='3d'));
      // in 3D la mappa si guarda e basta: segue sempre l'auto (trascinare e zoomare tornano in 2D)
      followBtn.hidden=!api||k==='3d';zoomBox.hidden=!api?.zoom||k==='3d';
      if(api){if(k==='3d')api.setFollow(true);requestAnimationFrame(()=>{api.resize();for(const f of resizers)f();});}
      if(k==='3d')run();
    }
    followBtn.addEventListener('click',()=>api?.setFollow(!api.follow()));
    viewBtn.addEventListener('click',()=>setMapView(map.dataset.view==='3d'?'2d':'3d'));
    zIn.addEventListener('click',()=>api?.zoom?.(1));zOut.addEventListener('click',()=>api?.zoom?.(-1));
    document.addEventListener(VIEW_EVENT,e=>paintView(e.detail));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)run();});
    function bindMap(a){
      api=a;viewBtn.hidden=false;a.onFollow(paintFollow);paintFollow(a.follow());
      map.dataset.view='';paintView(mapView());
    }

    const stage=h('div.cl',{dataset:{gridStill:''}},top,map,tools,transport);
    const el=W.b.card({title,icon:'speedo',cls:'.cl-card',attrs:{'aria-label':about}},stage);el.body.dataset.gridStill='';

    const resizers=[];const resized=()=>requestAnimationFrame(()=>{for(const f of resizers)f();});
    // ---- schermo intero ----------------------------------------------------------------------------------------------------------------------
    let full=null,idleT=0;
    // a schermo intero i controlli spariscono dopo un po' senza movimenti (restano finché il pannello degli stili è aperto o il fuoco è su un comando)
    function wake(){
      if(!full)return;full.box.classList.remove('is-idle');clearTimeout(idleT);
      idleT=setTimeout(()=>{if(full&&msPanel.hidden&&!tools.contains(document.activeElement)&&!transport.contains(document.activeElement))full.box.classList.add('is-idle');},IDLE_MS);
    }
    // a schermo intero lo schermo resta acceso (in auto il telefono altrimenti si spegne); il sistema lo rilascia quando la pagina si nasconde: si richiede al ritorno
    let lock=null;
    async function keepAwake(){
      if(!full||lock||document.hidden||!navigator.wakeLock?.request)return;
      try{lock=await navigator.wakeLock.request('screen');lock.addEventListener?.('release',()=>{lock=null;});if(!full)release();}catch{lock=null;/* non permesso: lo schermo si spegne come sempre */}
    }
    function release(){const l=lock;lock=null;l?.release?.().catch?.(()=>{});}
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)keepAwake();});
    function openFull(){
      if(full)return;
      const ph=h('div.cl-ph',{style:{height:`${stage.offsetHeight}px`}});
      const box=h('div.cl-full',{role:'dialog','aria-modal':'true','aria-label':title});
      stage.replaceWith(ph);box.append(stage);document.body.append(box);document.documentElement.classList.add('cl-locked');
      full={ph,box,back:document.activeElement};fullBtn.setAttribute('aria-pressed','true');fullBtn.replaceChildren(icon('shrink'));
      fullBtn.setAttribute('aria-label','Esci da schermo intero');fullBtn.title='Esci (Esc)';fullBtn.focus();
      for(const ev of ['pointermove','pointerdown','keydown'])box.addEventListener(ev,wake,{passive:true});wake();
      const go=box.requestFullscreen||box.webkitRequestFullscreen;
      try{const p=go?.call(box);p?.catch?.(()=>{});}catch{/* solo il livello sopra la pagina (iPhone: Safari non lo permette fuori dai video) */}
      keepAwake();resized();
    }
    function closeFull(){
      if(!full)return;const f=full;full=null;openMs(false);clearTimeout(idleT);release();
      const fe=document.fullscreenElement||document.webkitFullscreenElement;
      if(fe===f.box)try{(document.exitFullscreen||document.webkitExitFullscreen)?.call(document)?.catch?.(()=>{});}catch{/* già uscito */}
      f.ph.replaceWith(stage);f.box.remove();document.documentElement.classList.remove('cl-locked');
      fullBtn.setAttribute('aria-pressed','false');fullBtn.replaceChildren(icon('expand'));fullBtn.setAttribute('aria-label','Cockpit a schermo intero');fullBtn.title='Schermo intero';
      if(f.back?.isConnected)f.back.focus?.({preventScroll:true});
      resized();
    }
    document.addEventListener('keydown',e=>{if(full&&e.key==='Escape'&&msPanel.hidden){e.preventDefault();e.stopPropagation();closeFull();}},true);
    for(const ev of ['fullscreenchange','webkitfullscreenchange'])document.addEventListener(ev,()=>{if(full&&!(document.fullscreenElement||document.webkitFullscreenElement))closeFull();});

    // ---- valori ------------------------------------------------------------------------------------------------------------------------------
    // la prima volta che il cockpit si vede le lancette fanno il giro completo e tornano al valore (solo gli archi: i numeri restano veri)
    let last=[null,null],sweepAt=0,swept=false;
    const SWEEP_MS=1100;
    function sweep(now){
      const t=(now-sweepAt)/SWEEP_MS;
      if(t>=1){sweepAt=0;speedArc.set(last[0]);rpmArc.set(last[1]);return;}
      const up=t<.5?1-Math.pow(1-t*2,3):1,down=t<.5?0:1-Math.pow(1-(t-.5)*2,3);
      const at=(max,v)=>t<.5?max*up:max+((v||0)-max)*down;
      speedArc.set(at(SPEED_MAX,last[0]));rpmArc.set(at(RPM_MAX,last[1]));requestAnimationFrame(sweep);
    }
    function startSweep(){if(swept||W.reduced?.())return;swept=true;sweepAt=performance.now();requestAnimationFrame(sweep);}
    if(typeof IntersectionObserver==='function')new IntersectionObserver(([e])=>{seen=e.isIntersecting;if(seen){run();startSweep();}}).observe(stage);
    /** Velocità e giri: a ogni fotogramma. */
    function needles(v,r){
      last=[v,r];
      txt(speed.n,num(v==null?null:Math.round(v)));txt(rpm.n,num(r==null?null:Math.round(r/10)*10));
      if(!sweepAt){speedArc.set(v);rpmArc.set(r);}
    }
    const level=(meter,lv)=>{if(meter.dataset.level!==lv){meter.dataset.level=lv;meter.classList.toggle('is-warn',lv==='firm');meter.classList.toggle('is-bad',lv==='hard');}};
    /** Tutto il resto: marcia, consumo {value, unit}, freno {percent, bar, level} o {text}, acceleratore %, volante (gradi, + sinistra), stale.
        Si aggiorna solo quello che si passa (la Live fa scorrere freno, acceleratore e volante fra due dati e li passa a parte). */
    function set(o={}){
      const has=k=>Object.prototype.hasOwnProperty.call(o,k),{gear:g=null,fuel=null,brake:b=null,pedal:p=null,steer:s=null}=o;
      if(has('stale'))stage.classList.toggle('is-stale',!!o.stale);
      if(has('gear'))txt(gear,g===null||g<1||g>8?'—':String(Math.round(g)));
      if(has('advice'))setAdvice(o.advice);
      if(has('fuel')){txt(fuelV,fuel?num(fuel.value,1):'—');txt(fuelU,'L/100 km');}
      if(has('brake'))setBrake(b);if(has('pedal'))setPedal(p);if(has('steer'))setSteer(s);
    }
    /** Marcia consigliata {arrow: 'up'|'down', advised}: dedotta da giri e velocità (LiveModel.gearAdvice), la freccia del quadro non è raccolta. */
    let advKey='';
    function setAdvice(a){
      const on=!!a?.arrow&&Number.isFinite(a.advised),k=on?`${a.arrow}${a.advised}`:'';if(k===advKey)return;advKey=k;adv.hidden=!on;txt(gearK,on?'marcia · consigliata':'marcia');if(!on)return;
      advIc.replaceChildren(icon(a.arrow==='up'?'up':'down'));txt(advN,String(a.advised));adv.dataset.dir=a.arrow;
      const label=`Marcia consigliata ${a.advised} (stima da giri e velocità)`;adv.setAttribute('aria-label',label);adv.title=label;
    }
    function setBrake(b){
      // freno: percentuale e pressione; senza pressione solo le luci di stop (barra piena e tenue se premuto, valore a parole)
      if(b?.percent!=null){txt(brake.v,`${b.percent} %`);txt(brake.s,b.bar!=null?`${num(b.bar,b.bar<10?1:0)} bar`:'');brake.fill.style.setProperty('--h',`${b.percent}%`);brake.bar.classList.remove('is-lamp');brake.v.classList.remove('is-word');}
      else{txt(brake.v,b?.text||'—');txt(brake.s,'');const on=b?.text==='Premuto';brake.fill.style.setProperty('--h',on?'100%':'0%');brake.bar.classList.toggle('is-lamp',on);brake.v.classList.toggle('is-word',!!b?.text);}
      level(brake.bar,b?.level||'none');
    }
    function setPedal(p){
      txt(gas.v,p==null?'—':`${num(p)} %`);gas.fill.style.setProperty('--h',`${Math.max(0,Math.min(100,p||0)).toFixed(1)}%`);
    }
    function setSteer(s){
      // volante: ±180° sono i 70° dell'arco; a sinistra il segno va a sinistra
      txt(steerV,s==null?'—':Math.abs(s)<1?'Dritto':`${num(Math.abs(s))}° ${s>0?'sx':'dx'}`);
      wheel.style.transform=`rotate(${s==null?0:-s}deg)`;steer.classList.toggle('is-off',s==null);
      const a=270-Math.max(-180,Math.min(180,s||0))*70/180,[x,y]=polar(100,78,70,a);
      sDot.setAttribute('cx',x.toFixed(1));sDot.setAttribute('cy',y.toFixed(1));sVal.setAttribute('d',Math.abs(a-270)<.5?'':arc(100,78,70,Math.min(a,270),Math.max(a,270)));
    }
    /** Linee viste dalla telecamera: la spia accende la sinistra e la destra. */
    function setLanes({left=false,right=false}={}){laneL.classList.toggle('is-on',!!left);laneR.classList.toggle('is-on',!!right);}
    /** Limite: cartello e prossimo cambio nel quadrante, tacca e tratto oltre sull'arco, margine accanto a «km/h». */
    function setLimit(o,info={}){
      if(!limit)return;limit.set(o??null);limit.info(info||{});
      const on=!!o;if(limitSlot.hidden===on)limitSlot.hidden=!on;
      const lv=o?.state==='limit'?info?.margin?.level||'none':'none';limitSlot.dataset.level=lv;
      speedArc.limit(o?.state==='limit'?o.kmh:null,lv);
    }
    const WIND_PATHS={dir:['M12 20V5','M6.5 10.5 12 5l5.5 5.5'],calm:['M3 8.5h10.5a2.5 2.5 0 1 0-2.5-2.5','M3 12.5h15a2.5 2.5 0 1 1-2.5 2.5','M3 16.5h7']};
    /** Vento rispetto all'auto (WaveCarAtmos.windRel): null lo nasconde; senza direzione di marcia solo la velocità. */
    function setWind(o){
      if(wind.hidden===!!o)wind.hidden=!o;if(!o)return;
      const strong=(o.gust??o.kmh)>=50||o.kmh>=35,dir=o.rel!==null&&o.rel!==undefined;
      txt(windV,o.gust!==null&&o.gust!==undefined&&o.gust>=o.kmh+5?`${o.kmh}–${o.gust}`:String(o.kmh));txt(windW,o.word&&o.word!=='calma'?o.word:o.word||'');
      const key=dir?'dir':'calm';if(windIc.dataset.k!==key){windIc.dataset.k=key;windIc.replaceChildren(...WIND_PATHS[key].map(d=>svg('path',{d})));windIc.style.transform='';windIc._r=null;}
      if(dir){const r=Math.round(o.rel/3)*3;if(windIc._r!==r){windIc._r=r;windIc.style.transform=`rotate(${r}deg)`;}}
      wind.classList.toggle('is-strong',strong);
      const A=root.WaveCarAtmos,from=A?.compass?` da ${A.compass(o.from)}`:'',gust=o.gust!==null&&o.gust!==undefined&&o.gust>=o.kmh+5?`, raffiche fino a ${o.gust} km/h`:'';
      const label=o.word==='calma'?`Vento calmo (${o.kmh} km/h)`:`Vento ${o.kmh} km/h${from}${gust}${dir?`: ${o.word}${o.side?` ${o.side}`:''}`:''}`;
      if(wind.getAttribute('aria-label')!==label){wind.setAttribute('aria-label',label);wind.title=label;}
    }
    /** Riga di stato: tone «live» (in diretta), «play» / «pause» (replay), «off» (niente dati); label in grassetto, detail accanto. */
    function setStatus({tone='off',label='',detail=''}={}){if(status.dataset.tone!==tone)status.dataset.tone=tone;txt(stLabel,label);txt(stDetail,detail);}
    /** Messaggio al centro della scena (viaggio senza dati, errore con «Riprova»); null lo toglie. */
    function setState(node){if(!node){if(!msg.hidden){msg.hidden=true;msg.replaceChildren();}return;}msg.replaceChildren(node);msg.hidden=false;}
    const out={el,view,map,transport,needles,set,setLanes,setStatus,setState,bindMap,setLimit,setWind,
      setNote:t=>{txt(note,t||'');lane.classList.toggle('is-empty',!t);},onResize:f=>resizers.push(f),close:closeFull,isFull:()=>!!full};
    stage.__cluster=out;return out;   // aggancio per le prove nel browser, come `__scene` della scena
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{cluster:create});
})(globalThis);
