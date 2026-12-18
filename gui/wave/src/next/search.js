/* WAVE Next — ricerca globale (GUI-072, ADR-0143): pagine e loro schede, tutti i viaggi per nome o data, glossario, assistente e comandi.
   La stessa finestra sul sito (pulsante «Cerca», Ctrl/⌘+K) e sul telefono (lente nella barra in alto). */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,store,Theme}=W,S=W.sections,M=root.WaveAppModel;
  // Tutti i viaggi, non solo il periodo scelto in Viaggi: un riepilogo di dieci anni, chiesto la prima volta che serve e tenuto cinque minuti.
  const YEARS_MS=3650*86400000,KEEP_MS=300000;
  let all=null,allAt=0,allP=null;
  function loadAll(){
    if(all&&Date.now()-allAt<KEEP_MS)return Promise.resolve(all);
    if(allP)return allP;
    const day=new Date();day.setHours(0,0,0,0);
    return allP=W.settle(W.get(`/api/costs/summary?from=${day.getTime()-YEARS_MS}&group=month`)).then(r=>{allP=null;if(r.ok){all=r.value.trips||[];allAt=Date.now();}return all;});
  }
  const tripSub=t=>[S.tripWhen(t.start_ms,t.duration_min),t.distance_km!=null&&M?M.tripRow(t).km:null].filter(Boolean).join(' · ');

  /** Comandi validi ovunque; la shell aggiunge i suoi (per esempio «Aggiorna i dati»). */
  function baseCommands(ctx,route){
    const out=[];
    const last=W.cards.lastTripId?.();
    if(route?.name==='trips'&&route.id!=null&&!route.tab)out.push({label:'Replay di questo viaggio',icon:'play',words:'riproduci',run:()=>ctx.go(`trips/${route.id}/replay`)});
    if(route?.name==='trips'&&route.id!=null&&route.tab!=='charts')out.push({label:'Grafici di questo viaggio',icon:'chart',words:'grafico andamenti velocità giri consumo marce motore',run:()=>ctx.go(`trips/${route.id}/charts`)});
    if(last!=null)out.push({label:'Replay dell’ultimo viaggio',icon:'play',words:'riproduci ultimo',run:()=>ctx.go(`trips/${last}/replay`)});
    out.push({label:'Tema automatico',icon:'auto',words:'aspetto',run:()=>Theme.set('auto')},{label:'Tema chiaro',icon:'sun',words:'aspetto luce giorno',run:()=>Theme.set('light')},{label:'Tema scuro',icon:'moon',words:'aspetto notte dark',run:()=>Theme.set('dark')},
      ...W.Skin.list.map(sk=>({label:`Stile: ${sk.label}`,icon:'palette',words:'aspetto skin',run:()=>W.Skin.set(sk.key)})),
      {label:'Esci (logout)',icon:'logout',words:'disconnetti',run:()=>W.auth.logout()},
      ...[['/live','Live'],['/trips','Storico viaggi'],['/trip','Replay con il mondo 3D, modifica ed esportazione'],['/driving','Driving Events'],['/guide','Glossario']].map(([href,label])=>({label:`${label} (sito classico)`,icon:'external',words:'classico vecchio',run:()=>{location.href=href;}})));
    return out;
  }

  /** Apre la ricerca. opts: {route, commands (della shell), views (per glossario e assistente)}. */
  function open(ctx,{route=null,commands=[],views={}}={}){
    const cmds=[...commands,...baseCommands(ctx,route)].map(c=>({...c,text:S.norm(`${c.label} ${c.words||''}`)}));
    const input=h('input.palette__input',{type:'search',enterkeyhint:'go',placeholder:'Cerca una pagina, un viaggio o una data…','aria-label':'Cerca','aria-controls':'palette-list',autocomplete:'off',spellcheck:false,autofocus:true});
    const list=h('div.palette__list#palette-list',{role:'listbox','aria-label':'Risultati'}),status=h('p.palette__status',{role:'status'});
    const ov=W.overlay(h('div',h('label.palette__field',icon('search'),input),list,status));ov.box.classList.add('palette');
    let items=[],sel=0,trips=null,loading=true;
    const run=it=>{ov.close();it.run();};
    function build(){
      const q=input.value.trim(),groups=[];
      const pages=S.findPages(q,S.pageEntries({wide:ctx.mode==='desktop'}));
      if(pages.length)groups.push(['Pagine',pages.slice(0,q?12:20).map(e=>({icon:e.icon,label:e.label,sub:e.about,run:()=>ctx.go(e.route)}))]);
      const found=S.findTrips(q,[...(trips||[]),...store.allTrips()],{limit:q?30:6});
      if(found.items.length)groups.push([q?(found.total>found.items.length?`Viaggi: i ${found.items.length} più recenti di ${found.total}`:'Viaggi'):'Viaggi recenti',
        found.items.map(t=>({icon:store.favorites.has(t.trip_id)?'star':'route',label:t.title||'Viaggio',sub:tripSub(t),run:()=>ctx.go(`trips/${t.trip_id}`)}))]);
      const qn=S.norm(q),cmd=q?cmds.filter(c=>S.matches(qn,c.text)):cmds;
      if(cmd.length)groups.push(['Comandi',cmd.map(c=>({icon:c.icon,label:c.label,run:c.run}))]);
      if(q)groups.push(['Altrove',[{icon:'help',label:`Cerca «${q}» nel glossario`,sub:'Glossario · il significato dei termini',run:()=>{ctx.go('help');views.help?.query?.(q);}},
        {icon:'spark',label:`Chiedi all’assistente: «${q}»`,sub:'Assistente · risponde con i tuoi dati',run:()=>{ctx.go('assistant/chiedi');views.assistant?.prefill?.(q);}}]]);
      items=groups.flatMap(g=>g[1]);sel=Math.min(sel,Math.max(0,items.length-1));
      let i=0;
      list.replaceChildren(...groups.flatMap(([title,its])=>[h('p.palette__group',{role:'presentation'},title),...its.map(it=>{const n=i++;return h('button',{type:'button',role:'option',id:`palette-${n}`,'aria-selected':String(n===sel),class:n===sel?'is-on':'',
        onclick:()=>run(it),onmousemove(){if(sel!==n)select(n);}},icon(it.icon),h('span.palette__txt',h('strong',it.label),it.sub?h('small',it.sub):null));})]));
      input.setAttribute('aria-activedescendant',items.length?`palette-${sel}`:'');
      status.textContent=loading&&q?'Cerco anche nei viaggi più vecchi…':q&&!found.total?'Nessun viaggio con questo nome o data.':'';
    }
    function select(n){
      sel=n;for(const b of list.querySelectorAll('[role=option]')){const on=b.id===`palette-${n}`;b.classList.toggle('is-on',on);b.setAttribute('aria-selected',String(on));}
      input.setAttribute('aria-activedescendant',`palette-${n}`);list.querySelector(`#palette-${n}`)?.scrollIntoView({block:'nearest'});
    }
    input.addEventListener('input',()=>{sel=0;build();list.scrollTop=0;});
    input.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'){e.preventDefault();select(Math.min(items.length-1,sel+1));}
      else if(e.key==='ArrowUp'){e.preventDefault();select(Math.max(0,sel-1));}
      else if(e.key==='Enter'&&items[sel]){e.preventDefault();run(items[sel]);}
    });
    build();setTimeout(()=>input.focus(),60);
    loadAll().then(t=>{trips=t;loading=false;if(document.contains(list))build();});
    return ov;
  }
  const isOpen=()=>!!document.querySelector('.palette');

  root.WaveNext=Object.assign(root.WaveNext||{},{search:{open,isOpen}});
})(globalThis);
