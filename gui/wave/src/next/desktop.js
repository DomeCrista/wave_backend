/* WAVE Next — shell del sito desktop/tablet (/next): sidebar, barra in alto, rotte a #/nome, comandi da tastiera (Ctrl/⌘+K). ADR-0131. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,store,Theme,toast}=W,V=W.views,S=W.sections;
  // Sezioni dal registro unico (sections.js): in alto quelle dei gruppi auto/analisi/servizi, in fondo Altro e Aiuto (il profilo è l'avatar).
  const NAV_SECS=S.SECTIONS.filter(s=>s.group!=='account'),NAV=NAV_SECS.map(s=>[s.key,s.label,s.icon]);
  const FOOT=['more','help'].map(k=>S.section(k)).map(s=>[s.key,S.labelOf(s,true),s.icon]);
  const TITLES=Object.fromEntries(S.SECTIONS.map(s=>[s.key,S.labelOf(s,true)]));
  const parse=S.parseRoute;
  let route=parse(location.hash);
  const ctx={mode:'desktop',href:r=>`#/${r}`,go:r=>{location.hash=`#/${r}`;}};

  // ---- viste ---------------------------------------------------------------------------------------------------------------
  const tripDetail=V.tripDetail(ctx);
  const tripsList=V.trips(ctx,{onpick:id=>ctx.go(`trips/${id}${route.tab?`/${route.tab}`:''}`),selected:()=>route.id});
  const back=h('a.btn.btn--ghost.btn--sm.only-narrow',{href:'#/trips',style:{alignSelf:'flex-start',marginBottom:'12px'}},icon('left'),'Viaggi');
  const split=h('div.split',h('div.split__list',tripsList.el),h('div.split__detail',back,tripDetail.el));
  const tripsView={el:split,update(what){tripsList.update(what);tripDetail.update(what);},show(){tripsList.show();syncTrip();},hide(){tripDetail.hide();}};
  // lista dei viaggi nascosta: il viaggio aperto prende tutta la larghezza (scelta ricordata su questo browser)
  const WIDE_KEY='wave.next-trip-wide.v1';let wideTrip=false;try{wideTrip=localStorage.getItem(WIDE_KEY)==='1';}catch{/* senza storage vale per la sessione */}
  const wideBtn=h('button.icon-btn.wide-btn',{type:'button',onclick(){wideTrip=!wideTrip;try{localStorage.setItem(WIDE_KEY,wideTrip?'1':'0');}catch{/* vale per la sessione */}syncWide();}},icon('widen'));
  function syncWide(){
    const t=wideTrip?'Mostra la lista dei viaggi':'Nascondi la lista dei viaggi';
    split.classList.toggle('is-wide',wideTrip&&route.id!=null);wideBtn.setAttribute('aria-pressed',String(wideTrip));wideBtn.title=t;wideBtn.setAttribute('aria-label',t);
  }
  tripDetail.tools.append(wideBtn);
  function syncTrip(){split.classList.toggle('has-detail',route.id!=null);syncWide();tripDetail.show(route.id,route);tripsList.refresh();}
  const P=W.pages;
  const views={home:W.dash.home(ctx),live:W.dash.live(ctx),trips:tripsView,guida:P.guida(ctx),traguardi:W.trophies.page(ctx),calendario:W.calendar.page(ctx),spese:P.spese(ctx),notifications:P.notifications(ctx),assistant:P.assistantHub(ctx),system:P.system(ctx),
    more:V.more(ctx,{otherUi:['/app','App del telefono (classica)','phone']}),help:P.help(ctx),profile:P.profile(ctx)};

  // ---- struttura ------------------------------------------------------------------------------------------------------------
  const title=h('h1','Auto'),bellBadge=h('span.badge',{hidden:true});
  const themeBtn=h('button.icon-btn',{type:'button','aria-label':'Cambia tema',onclick(){if(Theme.locked()){toast(`Lo stile «${W.Skin.def(W.Skin.current()).label}» usa sempre il tema ${Theme.locked()==='dark'?'scuro':'chiaro'}`);return;}const m=Theme.mode(),next=m==='auto'?'light':m==='light'?'dark':'auto';Theme.set(next);toast(next==='auto'?'Tema automatico':next==='light'?'Tema chiaro':'Tema scuro');}});
  const skinBtn=h('button.icon-btn',{type:'button','aria-label':'Cambia stile',title:'Stile dell’interfaccia',onclick:skinPanel},icon('palette'));
  const refreshBtn=h('button.icon-btn',{type:'button','aria-label':'Aggiorna i dati',onclick:()=>reload(true)},icon('refresh'));
  // «Personalizza» della pagina aperta (grid.js): visibile solo dove c'è una griglia, acceso mentre la si modifica
  const editBtn=h('button.icon-btn.edit-btn',{type:'button','aria-label':'Personalizza la pagina',title:'Personalizza la pagina','aria-pressed':'false',hidden:true,onclick:()=>W.grid.active()?.toggleEdit()},icon('sliders'));
  const syncEdit=()=>{const g=W.grid.active(),on=!!g&&g.editing();editBtn.hidden=!g;editBtn.setAttribute('aria-pressed',String(on));};
  document.addEventListener('wave-grid',()=>requestAnimationFrame(syncEdit));

  // un filetto tra i gruppi (auto, analisi, servizi); il numero delle notifiche non lette sta su Notifiche
  const nav=h('nav.nav',{'aria-label':'Sezioni'},NAV_SECS.flatMap((s,i)=>[i&&NAV_SECS[i-1].group!==s.group?h('hr.nav__sep',{'aria-hidden':'true'}):null,
    h('a',{href:`#/${s.key}`,dataset:{route:s.key},title:s.label},icon(s.icon),h('span',s.label),s.key==='notifications'?bellBadge:null)]));
  // utente collegato (WI-146): in fondo alla sidebar e, con la barra in basso, come avatar nella barra in alto
  const who=h('span.side__who',h('strong','Profilo'),h('small',''));
  W.auth.listeners.add(u=>{if(u){who.firstChild.textContent=W.auth.name(u);who.lastChild.textContent=W.auth.role(u);}});
  const userLink=h('a.side__user',{href:'#/profile',dataset:{route:'profile'},title:'Profilo'},W.avatar(),who);
  const userBtn=h('a.icon-btn.user-btn',{href:'#/profile','aria-label':'Profilo'},W.avatar());
  const foot=h('div.side__foot',FOOT.map(([name,label,ic])=>h('a',{href:`#/${name}`,dataset:{route:name},title:label},icon(ic),h('span',label))),h('a',{href:'/'},icon('desktop'),h('span','Versione classica')),userLink);
  const side=h('aside.side',h('div.brand',h('span.brand__mark',icon('pulse')),h('span','WAVE')),nav,
    foot);
  const content=h('div.content');
  for(const name of Object.keys(views)){const v=views[name];v.el.hidden=true;v.el.dataset.view=name;content.append(v.el);}
  const top=h('header.top',title,h('span.pill.pill--warn.offline-pill',icon('wifioff'),'Offline'),
    h('button.cmd-btn',{type:'button',onclick:()=>palette(),'aria-label':'Cerca e comandi'},icon('search'),h('span','Cerca'),h('kbd','Ctrl K')),editBtn,refreshBtn,skinBtn,themeBtn,userBtn);
  document.body.append(h('div.shell',side,h('div.main',top,h('main#main.content-wrap',content))));
  // la scheda aperta può essere cambiata senza hashchange (replaceState): si rilegge l'indirizzo
  const pet=P.pet(ctx,()=>route.name==='trips'&&route.id!=null?'trip':S.petOf(S.parseRoute(location.hash)));
  document.body.append(pet.fab,pet.panel);
  const themeIcon=()=>{const m=Theme.mode();themeBtn.replaceChildren(icon(m==='auto'?'auto':m==='light'?'sun':'moon'));};
  themeIcon();document.addEventListener('wave:thememode',themeIcon);

  function skinPanel(){
    const box=h('div',h('div.card__head',h('h2','Stile dell’interfaccia')),W.skinPicker(),h('p.muted.small',{style:{marginTop:'12px'}},'Vale anche per la webapp del telefono. «Tema» si cambia dal pulsante accanto quando lo stile lo consente.'));
    W.overlay(box);
  }
  // ---- rotte ---------------------------------------------------------------------------------------------------------------
  let active=null;
  function show(){
    const prev=route;route=parse(location.hash);
    title.textContent=route.name==='trips'&&route.id!=null?(store.trip(route.id)?.title||`Viaggio ${route.id}`):TITLES[route.name];
    document.title=`WAVE · ${TITLES[route.name]}`;
    for(const a of [...nav.querySelectorAll('[data-route]'),...foot.querySelectorAll('[data-route]')]){const on=a.dataset.route===route.name;on?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current');}
    if(active&&active!==route.name){views[active].hide();views[active].el.hidden=true;}
    const v=views[route.name];
    if(active!==route.name){v.el.hidden=false;v.el.classList.remove('screen-in');void v.el.offsetWidth;v.el.classList.add('screen-in');v.show();window.scrollTo(0,0);}
    else if(route.name==='trips'&&(prev.id!==route.id||prev.tab!==route.tab||route.sec!=null))syncTrip();
    if(route.sub)v.open?.(route.sub,route.item);
    active=route.name;
    pet.fab.hidden=route.name==='assistant';if(route.name==='assistant')pet.toggle(false);
    requestAnimationFrame(syncEdit);
  }
  addEventListener('hashchange',show);

  store.on(what=>{
    for(const v of Object.values(views))v.update?.(what);
    if(what==='notes'){const n=store.data.notes?.unread_count||0;bellBadge.hidden=!n;bellBadge.textContent=n>99?'99+':String(n);}
    if(what==='summary'&&route.name==='trips'&&route.id!=null)title.textContent=store.trip(route.id)?.title||title.textContent;
  });
  W.net.listeners.add(off=>document.body.classList.toggle('is-offline',off));

  let loading=null;
  function reload(manual){
    if(loading)return loading;
    refreshBtn.firstChild.classList.add('spin');
    views[active]?.reload?.();
    return loading=store.load().then(ok=>{if(manual)toast(ok?'Dati aggiornati':'Nessuna risposta dal server',!ok);}).finally(()=>{loading=null;refreshBtn.firstChild.classList.remove('spin');});
  }

  // ---- ricerca e comandi (Ctrl/⌘+K): search.js, la stessa del telefono ---------------------------------------------------------------
  const palette=()=>W.search.open(ctx,{route,views,commands:[{label:'Aggiorna i dati',icon:'refresh',words:'ricarica',run:()=>reload(true)}]});
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(!W.search.isOpen())palette();return;}
    if(e.target.closest?.('input,textarea,select,[contenteditable]')||e.ctrlKey||e.metaKey||e.altKey)return;
    const n=Number(e.key);if(n>=1&&n<=NAV.length)ctx.go(NAV[n-1][0]);
  });

  // ---- avvio ---------------------------------------------------------------------------------------------------------------
  show();reload();store.loadFavorites();W.auth.check();
  setInterval(()=>{if(!document.hidden)reload();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){reload();W.auth.check();}});
  // tocco su una notifica push con il sito già aperto (sw.js)
  navigator.serviceWorker?.addEventListener('message',e=>{if(e.data?.type==='wave-open'){ctx.go(e.data.route);reload();}});
  addEventListener('online',()=>reload());addEventListener('offline',()=>W.net.listeners.forEach(f=>f(true)));
})(globalThis);
