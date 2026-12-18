/* WAVE Next — webapp per il telefono (/next/app/): tab bar, schermate a pila, pull-to-refresh, tastiera iPhone, PWA offline. ADR-0131. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,store,Theme,toast}=W,V=W.views,S=W.sections;
  // Sezioni dal registro unico (sections.js): cinque in basso, le altre in «Altro» a gruppi, nello stesso ordine della barra del sito.
  const TABS=S.SECTIONS.filter(s=>s.tab).map(s=>[s.key,s.label,s.icon]);
  const TITLES=Object.fromEntries(S.SECTIONS.map(s=>[s.key,s.label]));
  const HUB=S.SECTIONS.filter(s=>!s.tab).map(s=>[s.key,s.label,s.icon,s.about,s.group]);
  const SUB=new Set(HUB.map(x=>x[0]));
  const TAB_OF=Object.fromEntries([...SUB].map(n=>[n,'more']));
  const parse=S.parseRoute;
  let route=parse(location.hash),from='home';
  const ctx={mode:'mobile',href:r=>`#${r}`,go:r=>{location.hash=`#${r}`;},hub:HUB};

  const tripDetail=V.tripDetail(ctx);
  const tripsList=V.trips(ctx,{selected:()=>route.id});
  const P=W.pages;
  const views={home:W.dash.home(ctx),live:W.dash.live(ctx),trips:tripsList,spese:P.spese(ctx),more:V.more(ctx,{otherUi:['/app','App del telefono (classica)','phone']}),
    guida:P.guida(ctx),traguardi:W.trophies.page(ctx),calendario:W.calendar.page(ctx),notifications:P.notifications(ctx),assistant:P.assistantHub(ctx),system:P.system(ctx),help:P.help(ctx),profile:P.profile(ctx)};
  const detailEl=h('div.stack',{hidden:true},h('div.stack__bar',h('button.icon-btn',{type:'button','aria-label':'Indietro',onclick:()=>history.length>1?history.back():ctx.go('trips')},icon('left')),h('strong','Viaggio')),tripDetail.el);
  detailEl.classList.add('view-stack');

  // ---- struttura ---------------------------------------------------------------------------------------------------------------
  const title=h('h1','Auto'),bell=h('span.badge',{hidden:true}),offline=h('div.offline',{role:'status',hidden:true},icon('wifioff'),h('span','Sei offline: questi sono gli ultimi dati salvati'));
  const askBtn=h('a.icon-btn',{href:'#assistant','aria-label':"Chiedi all'assistente"},icon('spark'));
  // ricerca globale (search.js): pagine, schede, viaggi per nome o data, comandi
  const searchBtn=h('button.icon-btn.search-btn',{type:'button','aria-label':'Cerca',title:'Cerca',onclick:()=>{if(!W.search.isOpen())W.search.open(ctx,{route,views});}},icon('search'));
  const back=h('button.icon-btn.bar__back',{type:'button',hidden:true,'aria-label':'Indietro',onclick:()=>history.length>1?history.back():ctx.go('more')},icon('left'));
  // «Personalizza» della pagina aperta (grid.js): visibile solo dove c'è una griglia, acceso mentre la si modifica
  const editBtn=h('button.icon-btn.edit-btn',{type:'button','aria-label':'Personalizza la pagina',title:'Personalizza la pagina','aria-pressed':'false',hidden:true,onclick:()=>W.grid.active()?.toggleEdit()},icon('sliders'));
  const syncEdit=()=>{const g=W.grid.active(),on=!!g&&g.editing();editBtn.hidden=!g;editBtn.setAttribute('aria-pressed',String(on));};
  document.addEventListener('wave-grid',()=>requestAnimationFrame(syncEdit));
  const userBtn=h('a.icon-btn.user-btn',{href:'#profile','aria-label':'Profilo'},W.avatar());
  const header=h('header.bar',h('div.bar__in',back,title,h('span.grow'),editBtn,searchBtn,askBtn,userBtn));
  const pull=h('div.pull',{'aria-hidden':'true'},icon('refresh'));
  const content=h('main.content#wapp-main');
  for(const name of Object.keys(views)){const v=views[name];v.el.hidden=true;v.el.dataset.view=name;content.append(v.el);}
  content.append(detailEl);
  const tabbar=h('nav.tabbar',{'aria-label':'Sezioni'},TABS.map(([name,label,ic])=>h('a.tab',{href:`#${name}`,dataset:{tab:name}},h('span.tab__ic',icon(ic),name==='more'?bell:null),h('span',label))));
  const pet=P.pet(ctx,()=>route.name==='trips'&&route.id!=null?'trip':S.petOf(S.parseRoute(location.hash)));
  askBtn.hidden=true;
  document.body.append(offline,pull,header,content,tabbar,pet.fab,pet.panel);

  // ---- rotte -------------------------------------------------------------------------------------------------------------------
  let active=null,activeDetail=false;
  function show(){
    const prev=route;route=parse(location.hash);
    if(route.name==='assistant'&&prev.name!=='assistant')from=prev.name==='trips'&&prev.id!=null?'trips':prev.name;
    const detail=route.name==='trips'&&route.id!=null,tab=TAB_OF[route.name]||route.name;
    document.body.dataset.route=detail?'trip':route.name;
    title.textContent=detail?(store.trip(route.id)?.title||'Viaggio'):TITLES[route.name];
    document.title=`WAVE · ${TITLES[route.name]}`;
    for(const t of tabbar.querySelectorAll('.tab')){const on=t.dataset.tab===tab;t.classList.toggle('is-on',on);on?t.setAttribute('aria-current','page'):t.removeAttribute('aria-current');}
    const same=active===route.name;
    if(!same){
      if(active){views[active].hide();views[active].el.hidden=true;}
      const v=views[route.name];v.el.hidden=false;v.el.classList.remove('screen-in');void v.el.offsetWidth;v.el.classList.add('screen-in');v.show();window.scrollTo(0,0);
    }
    if(route.sub)views[route.name].open?.(route.sub,route.item);
    if(detail){
      detailEl.hidden=false;views.trips.el.hidden=true;
      if(!activeDetail||prev.id!==route.id){detailEl.classList.remove('slide-in');void detailEl.offsetWidth;detailEl.classList.add('slide-in');tripDetail.show(route.id,route);window.scrollTo(0,0);}
      else if(prev.tab!==route.tab||route.sec!=null){tripDetail.show(route.id,route);window.scrollTo(0,0);}
    }else if(activeDetail){detailEl.hidden=true;tripDetail.hide();if(route.name==='trips'){views.trips.el.hidden=false;views.trips.show();}}
    activeDetail=detail;active=route.name;
    for(const [name,v] of Object.entries(views))if(name!==active&&!v.el.hidden)v.el.hidden=true;
    back.hidden=!SUB.has(route.name);userBtn.hidden=route.name==='profile';pet.fab.hidden=route.name==='assistant';if(route.name==='assistant')pet.toggle(false);
    requestAnimationFrame(syncEdit);
  }
  addEventListener('hashchange',show);

  store.on(what=>{
    for(const v of Object.values(views))v.update?.(what);tripDetail.update(what);
    if(what==='notes'){const n=store.data.notes?.unread_count||0;bell.hidden=!n;bell.textContent=n>99?'99+':String(n);
      if(navigator.setAppBadge){try{n?navigator.setAppBadge(n):navigator.clearAppBadge();}catch{/* il badge è facoltativo */}}}
    if(what==='summary'&&route.name==='trips'&&route.id!=null)title.textContent=store.trip(route.id)?.title||title.textContent;
  });
  W.net.listeners.add(off=>{offline.hidden=!off;document.body.classList.toggle('is-offline',off);if(off)offline.querySelector('span').textContent=navigator.onLine===false?'Sei offline: questi sono gli ultimi dati salvati':'Connessione lenta: questi sono gli ultimi dati salvati';});

  let loading=null;
  // l'aggiornamento (trascinando in giù) ricarica anche i dati propri della pagina aperta (per esempio Sistema)
  const reload=()=>loading||(views[active]?.reload?.(),loading=store.load().finally(()=>{loading=null;}));

  // ---- tira per aggiornare -----------------------------------------------------------------------------------------------------
  {
    let startY=null,dist=0;
    const reset=()=>{pull.classList.remove('is-pulling','is-ready');pull.style.transform='';};
    document.addEventListener('touchstart',e=>{startY=window.scrollY<=0&&route.name!=='assistant'&&!e.target.closest?.('canvas,.map,.leaflet-container,.chat-log,.sheet,.modal,.palette')?e.touches[0].clientY:null;dist=0;},{passive:true});
    document.addEventListener('touchmove',e=>{
      if(startY==null)return;dist=Math.max(0,e.touches[0].clientY-startY);
      pull.classList.toggle('is-pulling',dist>12);pull.style.transform=`translate(-50%, ${Math.min(dist,90)-54}px) rotate(${dist*3}deg)`;pull.classList.toggle('is-ready',dist>70);
    },{passive:true});
    document.addEventListener('touchend',()=>{
      if(startY!=null&&dist>70){pull.classList.add('is-spinning');reload().then(()=>toast('Aggiornato')).finally(()=>{pull.classList.remove('is-spinning');reset();});}else reset();
      startY=null;
    });
  }
  // ---- tastiera dell'iPhone: la chat segue l'area visibile, la tab bar si nasconde mentre si scrive --------------------------------
  {
    const vv=root.visualViewport,html=document.documentElement,body=document.body;
    const sync=()=>{if(body.classList.contains('is-typing')&&vv){html.style.setProperty('--vvh',`${Math.round(vv.height)}px`);}else html.style.removeProperty('--vvh');};
    const reset=()=>{body.classList.remove('is-typing');sync();window.scrollTo(0,0);};
    if(vv){vv.addEventListener('resize',sync);vv.addEventListener('scroll',()=>{if(body.classList.contains('is-typing'))window.scrollTo(0,0);});}
    document.addEventListener('focusin',e=>{if(e.target.matches?.('input,textarea')&&(route.name==='assistant'||e.target.closest('.pet-panel,.palette'))){body.classList.add('is-typing');sync();setTimeout(()=>{window.scrollTo(0,0);sync();},300);}});
    document.addEventListener('focusout',()=>setTimeout(()=>{if(!document.activeElement?.matches?.('input,textarea'))reset();},120));
    for(const [t,n] of [[root,'pageshow'],[root,'orientationchange']])t.addEventListener(n,reset);
  }

  // ---- avvio e PWA -----------------------------------------------------------------------------------------------------------------
  if(location.pathname==='/next/app')history.replaceState(null,'','/next/app/'+location.search+location.hash);
  show();reload();store.loadFavorites();W.auth.check();
  setInterval(()=>{if(!document.hidden)reload();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){reload();W.auth.check();}});
  addEventListener('online',()=>reload());addEventListener('offline',()=>W.net.listeners.forEach(f=>f(true)));
  // Aggiornamento dell'app: il service worker serve subito la copia salvata e scarica la nuova in background, quindi la pagina aperta resta quella vecchia.
  // Quando il nuovo service worker prende il controllo la pagina si ricarica da sola (mai mentre si scrive o si modifica); su iPhone l'app resta sospesa in
  // memoria, per questo si cerca una versione nuova anche a ogni ritorno in primo piano.
  if('serviceWorker' in navigator){
    const hadController=!!navigator.serviceWorker.controller;let reloading=false;
    const busy=()=>document.body.classList.contains('is-typing')||document.body.classList.contains('is-grid-editing');
    const reloadWhenIdle=()=>{if(busy()){setTimeout(reloadWhenIdle,3000);return;}location.reload();};
    navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!hadController||reloading)return;reloading=true;toast('Nuova versione: aggiorno…');setTimeout(reloadWhenIdle,900);});
    // tocco su una notifica push con l'app già aperta (sw.js)
    navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='wave-open'){ctx.go(e.data.route);reload();}});
    navigator.serviceWorker.register('/next/app/sw.js',{scope:'/next/app/'}).then(reg=>{
      const check=()=>reg.update().catch(()=>{});
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)check();});setInterval(check,30*60000);
    }).catch(()=>{/* senza service worker l'app funziona lo stesso, solo online */});
  }
})(globalThis);
