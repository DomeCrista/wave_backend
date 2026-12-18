/* WAVE Next — nucleo condiviso (ADR-0131): icone SVG, helper DOM, tema, rete, toast, fogli, numeri animati. Vale per /next e /next/app/. */
(function(root){
  'use strict';
  const doc=typeof document==='undefined'?null:document;
  // ---- icone: tracciati 24×24 (stroke), un solo file, nessun font ------------------------------------------------------
  const ICONS={
    home:'<path d="M3 11l9-8 9 8"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/>',
    car:'<path d="M3 16v-3.2l2.6-.9 2.8-3.9h6.6l3.3 3.8 2.6.6a1.4 1.4 0 011.1 1.4V16"/><path d="M3 16h2M9 16h6M19 16h2"/><circle cx="7" cy="16.3" r="2"/><circle cx="17" cy="16.3" r="2"/>',
    gauge:'<path d="M12 14l3.6-4.2"/><path d="M4 17.5a9 9 0 1116 0"/><path d="M12 6.5v1.2M6.6 9l.9.9M17.4 9l-.9.9"/>',
    route:'<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H15a3 3 0 000-6H9a3 3 0 010-6h6.8"/>',
    euro:'<path d="M18 6.8A7 7 0 107.2 17.7 7 7 0 0018 17.2"/><path d="M3.5 10.5h9M3.5 13.5h9"/>',
    chat:'<path d="M20.5 11.5a8 8 0 01-11.7 7.1L3.5 20l1.5-4.2a8 8 0 1115.5-4.3z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/>',
    bell:'<path d="M6 16.5V11a6 6 0 1112 0v5.5l1.8 2H4.2z"/><path d="M10 21.5h4"/>',
    palette:'<path d="M12 3.5a8.5 8.5 0 100 17c1.3 0 2-.8 2-1.7 0-1.2-1-1.5-1-2.6 0-.9.7-1.5 1.7-1.5H17a3.5 3.5 0 003.5-3.5C20.5 6.6 16.8 3.5 12 3.5z"/><path d="M7.5 11h.01M9.5 7.5h.01M14 7.5h.01"/>',
    sliders:'<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    moon:'<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
    auto:'<circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 7.5a4.5 4.5 0 010 9z" fill="currentColor"/>',
    fuel:'<path d="M4 21V5.5A2.5 2.5 0 016.5 3h5A2.5 2.5 0 0114 5.5V21"/><path d="M3 21h12M6.5 8h5"/><path d="M14 10h2a2 2 0 012 2v4.5a1.5 1.5 0 003 0V9l-3-3"/>',
    pin:'<path d="M12 21.5s7-6 7-12a7 7 0 10-14 0c0 6 7 12 7 12z"/><circle cx="12" cy="9.5" r="2.5"/>',
    wrench:'<path d="M14.6 5.4a4.2 4.2 0 005.3 5.3L21 9.6l-3.2-3.2L17 5.6zM13.5 9.5l-9.2 9.2a1.8 1.8 0 002.6 2.6l9.2-9.2"/>',
    right:'<path d="M9 5.5l6.5 6.5L9 18.5"/>', left:'<path d="M15 5.5L8.5 12l6.5 6.5"/>',
    up:'<path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/>', down:'<path d="M12 5v14M5.5 12.5L12 19l6.5-6.5"/>',
    check:'<path d="M4.5 12.5l5 5 10-11"/>', x:'<path d="M6 6l12 12M18 6L6 18"/>', plus:'<path d="M12 5v14M5 12h14"/>',minus:'<path d="M5 12h14"/>',layers:'<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12.5l8.5 4.5 8.5-4.5M3.5 16.5l8.5 4.5 8.5-4.5"/>',
    search:'<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    refresh:'<path d="M20 11.5A8 8 0 106.3 17.7M20 4.5v7h-7"/>',
    external:'<path d="M14 4h6v6M20 4l-9.5 9.5M18 14v5.5a.5.5 0 01-.5.5h-12a.5.5 0 01-.5-.5v-12a.5.5 0 01.5-.5H10"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.3 2"/>',
    leaf:'<path d="M5 19c0-9 5-14 14.5-14.5C19 14 14 19 5 19z"/><path d="M5 19l7-7"/>',
    bolt:'<path d="M13.5 3L5 14h6l-1 7 8.5-11h-6z"/>',
    smile:'<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1.9 2 5.1 2 7 0M9 9.5h.01M15 9.5h.01"/>',
    send:'<path d="M4 11.5L20 4l-5.5 16-3-6.5z"/><path d="M11.5 13.5L20 4"/>',
    spark:'<path d="M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6L10 16.5l-1.6-4.9-4.9-1.6 4.9-1.6z"/><path d="M18 14l.8 2.2 2.2.8-2.2.8L18 20l-.8-2.2-2.2-.8 2.2-.8z"/>',
    map:'<path d="M9 4L3.5 6v14L9 18l6 2 5.5-2V4L15 6z"/><path d="M9 4v14M15 6v14"/>',
    list:'<path d="M8.5 6.5h12M8.5 12h12M8.5 17.5h12M3.8 6.5h.01M3.8 12h.01M3.8 17.5h.01"/>',
    grid:'<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    calendar:'<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    pulse:'<path d="M3 12h4l2.8-7 4.4 14 2.8-7H21"/>',
    thermo:'<path d="M10 14.5V5a2 2 0 114 0v9.5a4 4 0 11-4 0z"/>',
    door:'<rect x="7" y="3" width="10" height="18" rx="3.5"/><path d="M7 9.5l-3.5 3M17 9.5l3.5 3M9.5 7h5M9.5 17h5"/>',
    belt:'<circle cx="12" cy="4.8" r="2"/><path d="M7.5 21v-7.5a4.5 4.5 0 019 0V21"/><path d="M8.2 10.2l8 7.3"/>',
    external2:'<path d="M5 12h14M13 6l6 6-6 6"/>',
    trash:'<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    trophy:'<path d="M7.5 4h9v4.5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6H4.5v1a3 3 0 0 0 3 3M16.5 6h3v1a3 3 0 0 1-3 3M12 13v3.5M8.5 20h7l-.8-3.5H9.3z"/>',
    star:'<path d="M12 3.5l2.6 5.6 6 .7-4.5 4.1 1.3 6L12 16.9 6.6 19.9l1.3-6L3.4 9.8l6-.7z"/>',
    desktop:'<rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M8.5 20h7M12 16v4"/>',
    phone:'<rect x="6.5" y="2.5" width="11" height="19" rx="3"/><path d="M11 18.5h2"/>',
    wifioff:'<path d="M3 3l18 18M8.5 16a5 5 0 017 0M5 12.6a10 10 0 014-2.6M19 12.6a10 10 0 00-5-2.9M12 20h.01"/>',
    play:'<path d="M7.5 4.8v14.4L19 12z"/>', pause:'<path d="M8.5 5v14M15.5 5v14"/>', skipnext:'<path d="M6 5.5v13l8.5-6.5zM18 5.5v13"/>', skipprev:'<path d="M18 5.5v13L9.5 12zM6 5.5v13"/>',
    lane:'<path d="M7 3.5L4 20.5M17 3.5l3 17"/><path d="M12 4v3M12 10.5v3M12 17v3"/>', steer:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/><path d="M3.8 11h6.3M13.9 11h6.3M12 14v6.3"/>',
    expand:'<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', shrink:'<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    follow:'<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.5"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>', frame:'<path d="M4 9V5.5A1.5 1.5 0 015.5 4H9M15 4h3.5A1.5 1.5 0 0120 5.5V9M20 15v3.5a1.5 1.5 0 01-1.5 1.5H15M9 20H5.5A1.5 1.5 0 014 18.5V15"/>',
    camera:'<rect x="3" y="7" width="18" height="12.5" rx="3"/><circle cx="12" cy="13.2" r="3.4"/><path d="M8.5 7l1.2-2.5h4.6L15.5 7"/>', widen:'<path d="M4 5v14M20 5v14M8 12h8M11 8.5L7.5 12l3.5 3.5M13 8.5l3.5 3.5-3.5 3.5"/>',
    share:'<circle cx="18" cy="5.5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><path d="M8.3 10.8l7.4-4.1M8.3 13.2l7.4 4.1"/>',
    link:'<path d="M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1"/>',
    copy:'<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0013 3.5H6A2.5 2.5 0 003.5 6v7A2.5 2.5 0 006 15.5h2.5"/>',
    download:'<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    menu:'<path d="M4 7h16M4 12h16M4 17h16"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0115 0"/>',
    lock:'<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 018 0v3"/>',
    shield:'<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z"/>',
    logout:'<path d="M14 4h4.5A1.5 1.5 0 0120 5.5v13a1.5 1.5 0 01-1.5 1.5H14"/><path d="M9.5 16.5L5 12l4.5-4.5M5 12h11"/>',
    eye:'<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff:'<path d="M3 3l18 18M10.6 5.6A9.6 9.6 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 01-2.9 3.6M6.4 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 004.2-1M9.9 9.9a3 3 0 004.2 4.2"/>',
    // Set rivisto (GUI-103): un'icona per significato; le spie dell'auto seguono il quadro strumenti
    server:'<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01M11 7.5h5.5M11 16.5h5.5"/>',
    signal:'<path d="M2.5 16h3.5V8h4v8h3V8h4v8h4.5"/>',
    chart:'<path d="M3.5 4v16h17"/><path d="M7 15l4-4.5 3 3L20 7"/>',
    gforce:'<circle cx="12" cy="12" r="8.5"/><path d="M12 5.5v1.5M12 17v1.5M5.5 12H7M17 12h1.5"/><circle cx="14.6" cy="9.4" r="2.2"/>',
    alert:'<path d="M12 4L2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2h.01"/>',
    bars:'<path d="M4 20h16"/><path d="M7 20v-6M12 20V6M17 20v-9"/>',
    speedo:'<path d="M3.5 16.5a8.5 8.5 0 1117 0"/><path d="M12 16l4.2-4.7"/><circle cx="12" cy="16.2" r="1.3"/><path d="M5.7 10.6l1.3.8M12 8v1.5M18.3 10.6l-1.3.8"/>',
    limit:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="6"/><path d="M10.6 9.8H8.4v1.9h1.1a1.25 1.25 0 010 2.5H8.3"/><rect x="12.4" y="9.8" width="3.2" height="4.4" rx="1.4"/>',
    tpms:'<path d="M7 19.5a8 8 0 01-2-5.5c0-2.5 1-4.5 2-6.5h10c1 2 2 4 2 6.5a8 8 0 01-2 5.5"/><path d="M12 10v4M12 16.8h.01M5 19.5h2.5M16.5 19.5H19"/>',
    mountain:'<path d="M2.5 19.5L9 8l4 6.5 2.5-3.5 6 8.5z"/>',
    knob:'<circle cx="12" cy="14" r="6"/><path d="M12 14l3-3"/><path d="M3.8 9.3l1.7.9M12 3.3v1.9M20.2 9.3l-1.7.9"/>',
    battery:'<rect x="3" y="7" width="16" height="10" rx="2.5"/><path d="M21.5 10.5v3M6.5 10.5v3M10 10.5v3"/>',
    rewind:'<path d="M3.5 12a8.5 8.5 0 108.5-8.5 8.6 8.6 0 00-6.2 2.7"/><path d="M5.5 2.8v3.7h3.7"/><path d="M10 9v6l5-3z"/>',
    pins:'<path d="M6 11s3.5-3 3.5-6a3.5 3.5 0 10-7 0c0 3 3.5 6 3.5 6zM18 21s3.5-3 3.5-6a3.5 3.5 0 10-7 0c0 3 3.5 6 3.5 6z"/><path d="M6 14v1.5A2.5 2.5 0 008.5 18H12" stroke-dasharray="1.5 2.5"/>',
    gear:'<circle cx="12" cy="12" r="3"/><path d="M10.3 3h3.4l.5 2.6 1.9.8 2.2-1.5 2.4 2.4-1.5 2.2.8 1.9 2.6.5v3.4l-2.6.5-.8 1.9 1.5 2.2-2.4 2.4-2.2-1.5-1.9.8-.5 2.6h-3.4l-.5-2.6-1.9-.8-2.2 1.5-2.4-2.4 1.5-2.2-.8-1.9L3 13.7v-3.4l2.6-.5.8-1.9-1.5-2.2 2.4-2.4 2.2 1.5 1.9-.8z"/>',
    funnel:'<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
    toggles:'<rect x="3" y="4.5" width="18" height="6" rx="3"/><circle cx="16" cy="7.5" r="1.4"/><rect x="3" y="13.5" width="18" height="6" rx="3"/><circle cx="8" cy="16.5" r="1.4"/>',
    abs:'<circle cx="12" cy="12" r="6"/><path d="M4.6 6.2a9.5 9.5 0 000 11.6M19.4 6.2a9.5 9.5 0 010 11.6"/><path d="M9.5 12h5"/>',
    antenna:'<rect x="3.5" y="12" width="17" height="8" rx="2.2"/><path d="M7.5 16h.01M10.5 16h.01M16.5 12V7"/><path d="M14 5.3a3.6 3.6 0 015 0M12.2 3.4a6.2 6.2 0 018.6 0"/>',
    ghost:'<path d="M5 20.5V11a7 7 0 0114 0v9.5l-2.3-1.8-2.4 1.8-2.3-1.8-2.3 1.8-2.4-1.8z"/><path d="M9.5 11h.01M14.5 11h.01"/>',
    engine:'<path d="M6.5 9.5h2v-2h5v2h3l2 2v-2h2v7h-2v-2l-2 2.5h-8l-2-2.5z"/><path d="M3.5 11v4M3.5 13h3"/>',
    xcircle:'<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>',
    leftright:'<path d="M3.5 12h17M7.5 8l-4 4 4 4M16.5 8l4 4-4 4"/>',
    help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 015 .9c0 1.7-2.5 2.2-2.5 3.8M12 17h.01"/>'
  };
  const NS='http://www.w3.org/2000/svg';
  function icon(name,cls){
    const s=doc.createElementNS(NS,'svg');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('class',`i${cls?' '+cls:''}`);s.setAttribute('aria-hidden','true');
    s.innerHTML=ICONS[name]||ICONS.pulse;return s;
  }
  // ---- DOM: h('div.card#id',{onclick,class,dataset,style,…},…figli) --------------------------------------------------
  function h(spec,attrs,...kids){
    const m=/^([a-z0-9]*)((?:[.#][\w-]+)*)$/i.exec(spec)||[spec,'div',''];
    const el=doc.createElement(m[1]||'div');
    for(const part of m[2].match(/[.#][\w-]+/g)||[])part[0]==='.'?el.classList.add(part.slice(1)):el.id=part.slice(1);
    if(attrs&&typeof attrs==='object'&&!(attrs instanceof Node)&&!Array.isArray(attrs)){
      for(const [k,v] of Object.entries(attrs)){
        if(v==null||v===false)continue;
        if(k.startsWith('on')&&typeof v==='function')el.addEventListener(k.slice(2),v);
        else if(k==='class')for(const c of String(v).split(/\s+/).filter(Boolean))el.classList.add(c);
        else if(k==='style'&&typeof v==='object'){for(const [p,val] of Object.entries(v))p.startsWith('--')?el.style.setProperty(p,val):el.style[p]=val;}
        else if(k==='dataset')Object.assign(el.dataset,v);
        else if(k in el&&k!=='list'&&typeof v!=='string'||k==='value'||k==='checked'||k==='disabled'||k==='hidden'||k==='href'||k==='type')el[k]=v;
        else el.setAttribute(k,v===true?'':v);
      }
    }else if(attrs!=null)kids.unshift(attrs);
    const add=k=>{if(k==null||k===false)return;if(Array.isArray(k))k.forEach(add);else el.append(k instanceof Node?k:doc.createTextNode(String(k)));};
    kids.forEach(add);return el;
  }
  const $=(sel,scope=doc)=>scope.querySelector(sel);
  const mount=(parent,...kids)=>{parent.replaceChildren(...kids.flat().filter(Boolean));return parent;};

  // ---- formattazione (stesse regole del sito: assente = «—», mai 0) -----------------------------------------------------
  const M=()=>root.WaveAppModel;
  const fmt={
    num:(v,d=1)=>M().num(v,d),eur:v=>M().eur(v),ago:(ms,now=Date.now())=>M().ago(ms,now),dur:min=>M().duration(min),clock:ms=>M().clock(ms),
    day:ms=>new Date(ms).toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long'}),
    short:ms=>new Date(ms).toLocaleDateString('it-IT',{day:'numeric',month:'short'}),
    full:ms=>new Date(ms).toLocaleString('it-IT',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})
  };

  // ---- tema: stessa chiave della UI classica, quindi la scelta vale per entrambe -----------------------------------------
  const THEME_KEY='wave-theme',MODES=['auto','light','dark'];
  const themeMode=()=>{try{const v=localStorage.getItem(THEME_KEY);return MODES.includes(v)?v:'auto';}catch{return 'auto';}};
  const resolveTheme=(mode,date=new Date())=>mode==='dark'||mode==='light'?mode:(date.getHours()>=19||date.getHours()<7?'dark':'light');
  // ---- stili dell'interfaccia (skin): palette, vetro e barra di navigazione. «next» è l'interfaccia attuale. Il modo chiaro/scuro di
  // uno stile con modo fisso vince su «Tema»; la chiave del tema condiviso con la UI classica non viene mai riscritta. ----------------
  const SKIN_KEY='wave-next-skin';
  const SKINS=[
    {key:'next',label:'Attuale',note:'Barra laterale, segue il tema',mode:null,sw:['#0782a2','#eff1f2','#12181d'],bar:null},
    {key:'c',label:'Vetro e dock',note:'Vetro smerigliato, dock in basso, corallo',mode:'dark',sw:['#ff6363','#0f0f11','#2a2a31'],bar:'#0f0f11'},
    {key:'e',label:'HUD mesh',note:'Nero puro, barra in alto, blu elettrico',mode:'dark',sw:['#3291ff','#000000','#161616'],bar:'#000000'},
    {key:'f',label:'Vetro chiaro',note:'Chiaro e luminoso, dock bianco, blu',mode:'light',sw:['#0071e3','#f5f5f7','#ffffff'],bar:'#f5f5f7'},
    {key:'g',label:'Mesh e vetro',note:'Bagliore blu-magenta e vetro, dock',mode:'dark',sw:['#4c9bff','#05050a','#3a2350'],bar:'#05050a'},
    {key:'j',label:'Aurora',note:'Verde-ciano del marchio, dock in alto',mode:'dark',sw:['#3fd0f0','#06100f','#123d3d'],bar:'#06100f'}];
  const skinKey=()=>{try{const v=localStorage.getItem(SKIN_KEY);return SKINS.some(s=>s.key===v)?v:'next';}catch{return 'next';}};
  const skinDef=key=>SKINS.find(s=>s.key===key)||SKINS[0];
  const Theme={
    modes:MODES,mode:themeMode,
    current:()=>doc.documentElement.dataset.theme==='dark'?'dark':'light',
    // modo imposto dallo stile attivo (null = segue «Tema»)
    locked:()=>skinDef(skinKey()).mode,
    apply(){
      const skin=skinDef(skinKey()),theme=skin.mode||resolveTheme(themeMode()),el=doc.documentElement,changed=el.dataset.theme!==theme;
      el.dataset.skin=skin.key;el.dataset.theme=theme;el.style.colorScheme=theme;
      const meta=doc.querySelector('meta[name="theme-color"]');if(meta)meta.content=skin.bar||(theme==='dark'?'#090c13':'#f3f4f8');
      if(changed)doc.dispatchEvent(new CustomEvent('wave:theme',{detail:{theme}}));
    },
    set(mode){if(!MODES.includes(mode))return;try{localStorage.setItem(THEME_KEY,mode);}catch{/* senza storage vale per la sessione */}Theme.apply();doc.dispatchEvent(new CustomEvent('wave:thememode',{detail:{mode}}));}
  };
  // valore di un token CSS dello stile attivo (per le scene 3D e le mappe, che non leggono il CSS da sole)
  const tokenColor=(name,fallback)=>{try{return getComputedStyle(doc.documentElement).getPropertyValue(name).trim()||fallback;}catch{return fallback;}};
  const Skin={list:SKINS,current:skinKey,def:skinDef,
    set(key){
      if(!SKINS.some(s=>s.key===key))return;
      try{localStorage.setItem(SKIN_KEY,key);}catch{/* vale per la sessione */}
      Theme.apply();
      // mappe e scena 3D rileggono i colori anche se il modo chiaro/scuro non è cambiato
      doc.dispatchEvent(new CustomEvent('wave:theme',{detail:{theme:Theme.current(),skin:key}}));doc.dispatchEvent(new CustomEvent('wave:skin',{detail:{key}}));
    }};

  // ---- font della scritta di stato (solo font di sistema: nessun download, funziona offline) ----------------------------
  const FONT_KEY='wave-hero-font';
  const FONTS=[['default','Predefinito',null,null],['light','Sottile','"Segoe UI Light","Helvetica Neue Light","Helvetica Neue",Helvetica,Arial,sans-serif','200'],
    ['round','Arrotondato','"Nunito","Avenir Next Rounded","Trebuchet MS",Verdana,sans-serif','700'],['geo','Geometrico','"Century Gothic","Avenir Next","Futura","Gill Sans",sans-serif','600'],
    ['serif','Elegante','Didot,"Bodoni MT",Georgia,"Times New Roman",serif','600'],['mono','Monospazio','"Cascadia Mono",Consolas,"SF Mono",Menlo,monospace','600'],
    ['bold','Impatto','Impact,"Haettenschweiler","Arial Narrow Bold","Arial Black",sans-serif','400']];
  const fontKey=()=>{try{const v=localStorage.getItem(FONT_KEY);return FONTS.some(f=>f[0]===v)?v:'default';}catch{return 'default';}};
  const Fonts={list:FONTS.map(f=>({key:f[0],label:f[1],family:f[2],weight:f[3]})),current:fontKey,
    apply(){const f=FONTS.find(x=>x[0]===fontKey()),st=doc.documentElement.style;if(f[2]){st.setProperty('--hero-font',f[2]);st.setProperty('--hero-weight',f[3]);}else{st.removeProperty('--hero-font');st.removeProperty('--hero-weight');}},
    set(key){if(!FONTS.some(f=>f[0]===key))return;try{localStorage.setItem(FONT_KEY,key);}catch{/* vale per la sessione */}Fonts.apply();doc.dispatchEvent(new CustomEvent('wave:fontchange',{detail:{key}}));}};

  // ---- rete: ogni lettura sa se arriva dalla cache offline del service worker ------------------------------------------
  // `activity`: chi la ascolta (il caricamento del riepilogo, GUI-074) riceve ogni lettura: start (prima della richiesta), head (lunghezza nota),
  // bytes (mentre arriva), end (ok o no). Senza ascoltatori la lettura è quella di sempre.
  const net={offline:false,listeners:new Set(),activity:new Set()};
  function setOffline(v){if(net.offline!==v){net.offline=v;net.listeners.forEach(f=>f(v));}}
  const tell=(kind,req)=>{for(const f of net.activity){try{f(kind,req);}catch(e){console.error(e);}}};
  async function get(url){
    const watch=net.activity.size>0,req={url,length:null,bytes:0,ok:false};
    if(watch)tell('start',req);
    try{
      const r=await fetch(url,{cache:'no-store'});
      setOffline(r.headers.get('X-Wave-Offline')==='1');
      if(!r.ok){let b=null;try{b=await r.json();}catch{b=null;}const e=Error(b?.message||b?.error||`errore ${r.status}`);e.status=r.status;throw e;}
      if(!watch||!r.body?.getReader||typeof TextDecoder!=='function'){const v=await r.json();req.ok=true;return v;}
      req.length=Number(r.headers.get('content-length'))||null;tell('head',req);
      const rd=r.body.getReader(),parts=[];
      for(;;){const {done,value}=await rd.read();if(done)break;parts.push(value);req.bytes+=value.length;tell('bytes',req);}
      const all=new Uint8Array(req.bytes);let o=0;for(const p of parts){all.set(p,o);o+=p.length;}
      const v=JSON.parse(new TextDecoder().decode(all));req.ok=true;return v;
    }finally{if(watch)tell('end',req);}
  }
  async function send(method,url,body){
    const r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
    let d=null;try{d=await r.json();}catch{d=null;}
    if(!r.ok){const e=Error(d?.message||d?.error||`errore ${r.status}`);e.status=r.status;throw e;}
    return d;
  }
  const settle=p=>p.then(value=>({ok:true,value}),error=>({ok:false,error}));

  // ---- toast, fogli e finestre ---------------------------------------------------------------------------------------------
  function toast(text,error){
    let box=$('.toasts');if(!box){box=h('div.toasts');doc.body.append(box);}
    const t=h(`div.toast${error?'.is-error':''}`,{role:error?'alert':'status'},text);box.append(t);
    requestAnimationFrame(()=>requestAnimationFrame(()=>t.classList.add('is-in')));
    setTimeout(()=>{t.classList.remove('is-in');setTimeout(()=>t.remove(),400);},error?4200:2600);
  }
  /** Foglio dal basso (telefono) o finestra centrata (desktop): `content` è un nodo; restituisce {close}. */
  function overlay(content,{sheet=false,onClose}={}){
    const scrim=h('div.scrim'),box=h(sheet?'div.sheet':'div.modal',{role:'dialog','aria-modal':'true'},sheet?h('div.sheet__grab'):null,content);
    const prev=doc.activeElement;
    const close=()=>{
      scrim.classList.remove('is-in');box.classList.remove('is-in');doc.removeEventListener('keydown',key);
      setTimeout(()=>{scrim.remove();box.remove();},sheet?520:350);if(prev&&prev.focus)prev.focus();if(onClose)onClose();
    };
    const key=e=>{if(e.key==='Escape')close();};
    scrim.addEventListener('click',close);doc.addEventListener('keydown',key);
    doc.body.append(scrim,box);requestAnimationFrame(()=>requestAnimationFrame(()=>{scrim.classList.add('is-in');box.classList.add('is-in');(box.querySelector('[autofocus],button,input')||box).focus?.({preventScroll:true});}));
    return {close,box};
  }

  // Scelta dello stile: una griglia di anteprime (tre colori) con nome e nota; usata in «Altro» e nel pannello della barra in alto.
  function skinPicker(onPick){
    const box=h('div.skins',{role:'group','aria-label':'Stile dell’interfaccia'});
    const draw=()=>box.replaceChildren(...SKINS.map(sk=>h('button.skin',{type:'button','aria-pressed':String(skinKey()===sk.key),dataset:{skin:sk.key},onclick(){Skin.set(sk.key);draw();if(onPick)onPick(sk);}},
      h('span.skin__sw',{style:{background:sk.sw[1]}},h('i',{style:{background:sk.sw[2]}}),h('b',{style:{background:sk.sw[0]}})),
      h('span.skin__txt',h('strong',sk.label),h('small',sk.note+(sk.mode?(sk.mode==='dark'?' · sempre scuro':' · sempre chiaro'):''))))));
    draw();doc.addEventListener('wave:skin',draw);
    return box;
  }

  // ---- animazioni -----------------------------------------------------------------------------------------------------------
  const reduced=()=>!!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const ease=t=>1-Math.pow(1-t,4);
  /** Numero che sale fino al valore (con le stesse regole di formato); senza valore mostra «—». */
  function countTo(el,value,{digits=0,suffix='',ms=900}={}){
    const show=v=>{el.textContent=`${fmt.num(v,digits)}${suffix}`;};
    if(value==null||!Number.isFinite(value)){el.textContent='—';el._v=null;return;}
    const from=Number.isFinite(el._v)?el._v:0;el._v=value;
    if(reduced()||from===value){show(value);return;}
    cancelAnimationFrame(el._raf);const t0=performance.now();
    const step=t=>{const k=Math.min(1,(t-t0)/ms);show(from+(value-from)*ease(k));if(k<1)el._raf=requestAnimationFrame(step);};
    el._raf=requestAnimationFrame(step);
  }
  /** Mette in `box` un controllo segmentato con indicatore scorrevole. */
  function segmented(items,current,onChange){
    const thumb=h('i.seg__thumb'),seg=h('div.seg',{role:'group'},thumb);
    const place=()=>{const on=seg.querySelector('[aria-pressed="true"]');if(on){thumb.style.left=`${on.offsetLeft}px`;thumb.style.width=`${on.offsetWidth}px`;}};
    for(const [value,label,ic] of items){
      seg.append(h('button',{type:'button','aria-pressed':String(value===current),onclick(){
        for(const b of seg.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===this));place();
        // se il selettore scorre (telefono), la scelta resta in vista
        if(seg.scrollWidth>seg.clientWidth)seg.scrollTo({left:Math.max(0,this.offsetLeft-(seg.clientWidth-this.offsetWidth)/2),behavior:'smooth'});
        onChange(value);}},ic?icon(ic):null,label));
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(place).observe(seg);requestAnimationFrame(place);
    return seg;
  }
  const rise=(nodes,start=0)=>{nodes.forEach((n,i)=>{if(n?.classList){n.classList.add('rise');n.style.setProperty('--i',String(start+i));}});return nodes;};
  const skel=(w='100%',hgt='1em')=>h('span.skel',{style:{display:'inline-block',width:w,height:hgt}});

  // ---- mappe (Leaflet dal sito, tile via /map/tiles; il tema scuro inverte i riquadri con CSS) -----------------------------
  let leafletLoading=null;
  function leaflet(){
    if(root.L)return Promise.resolve(root.L);
    return leafletLoading||(leafletLoading=new Promise((resolve,reject)=>{
      doc.head.append(h('link',{rel:'stylesheet',href:'/gui/vendor/leaflet/leaflet.css'}));
      const s=h('script',{src:'/gui/vendor/leaflet/leaflet.js'});s.onload=()=>resolve(root.L);s.onerror=()=>{leafletLoading=null;reject(Error('mappa non disponibile'));};doc.head.append(s);
    }));
  }
  async function createMap(el,{zoomControl=true,tiles='/map/tiles/{z}/{x}/{y}.png'}={}){
    const L=await leaflet();
    const map=L.map(el,{zoomControl:false,attributionControl:true,scrollWheelZoom:true,tap:true});
    L.tileLayer(tiles,{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);
    if(zoomControl)L.control.zoom({position:'bottomright'}).addTo(map);
    return {L,map,layer:L.layerGroup().addTo(map)};
  }

  const api={ICONS,icon,h,$,mount,fmt,Theme,Skin,tokenColor,skinPicker,Fonts,net,get,send,settle,toast,overlay,reduced,countTo,segmented,rise,skel,leaflet,createMap};
  if(typeof module!=='undefined'&&module.exports)module.exports={ICONS,resolveTheme,MODES,SKINS};
  root.WaveNext=Object.assign(root.WaveNext||{},api);
  if(doc){Fonts.apply();Theme.apply();setInterval(()=>{if(themeMode()==='auto')Theme.apply();},60000);doc.addEventListener('visibilitychange',()=>{if(!doc.hidden)Theme.apply();});}
})(globalThis);
