/* WAVE Next — pagina aperta da un link condiviso (WI-149, ADR-0140): un viaggio passato o la Live in corso, e basta.
   Nessuna navigazione, nessun collegamento al sito, nessuna lettura fuori da /s/<token>. Il link finito toglie mappa e dati dallo schermo. */
(function(root){
  'use strict';
  const POLL_MS=2000,TRACK_MS=10000,JUMP_M=400;
  // ---- parte pura ---------------------------------------------------------------
  const REASONS={
    ended:['La diretta è finita','Il viaggio è concluso: questo link non mostra più nulla.'],
    revoked:['Link disattivato','Chi lo ha condiviso lo ha disattivato.'],
    expired:['Link scaduto','Il periodo di condivisione è terminato.'],
    removed:['Viaggio non più disponibile','Il viaggio condiviso non esiste più.'],
    unknown:['Link non valido','Controlla di aver aperto il link completo, così come ti è arrivato.']};
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const num=(v,d=0)=>finite(v)?v.toLocaleString('it-IT',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  function duration(s){
    if(!finite(s))return '—';
    const m=Math.floor(s/60);return m>=60?`${Math.floor(m/60)} h ${String(m%60).padStart(2,'0')} min`:m?`${m} min`:`${Math.floor(s)} s`;
  }
  const elapsed=s=>`${Math.floor(s/3600)?`${Math.floor(s/3600)}:`:''}${String(Math.floor(s/60)%60).padStart(Math.floor(s/3600)?2:1,'0')}:${String(Math.floor(s)%60).padStart(2,'0')}`;
  function ago(ms){
    if(!finite(ms))return 'in attesa di dati';
    const s=Math.round(ms/1000);return s<5?'dati di adesso':s<60?`ultimo dato ${s} s fa`:`ultimo dato ${Math.round(s/60)} min fa`;
  }
  /** Campioni di tutti i tratti in fila, con l'indice del tratto: la ricerca per istante non attraversa mai un buco. */
  const flatten=paths=>paths.flatMap((p,k)=>p.map(([t,lat,lon,v])=>({t,k,v,at:lat==null||lon==null?null:[lat,lon]})));
  /** Campione all'istante `t`: posizione e velocità interpolate solo dentro un tratto; null nei buchi. */
  function sampleAt(rows,t){
    if(!rows.length)return null;
    let lo=0,hi=rows.length-1;
    if(t<=rows[0].t)return rows[0];if(t>=rows[hi].t)return rows[hi];
    while(hi-lo>1){const m=(lo+hi)>>1;if(rows[m].t<=t)lo=m;else hi=m;}
    const a=rows[lo],b=rows[hi];if(a.k!==b.k)return null;
    const f=(t-a.t)/(b.t-a.t||1),mix=(x,y)=>x+(y-x)*f;
    return {t,k:a.k,v:a.v==null||b.v==null?null:mix(a.v,b.v),at:a.at&&b.at?[mix(a.at[0],b.at[0]),mix(a.at[1],b.at[1])]:null};
  }
  const meters=(a,b)=>Math.hypot((a[0]-b[0])*111320,(a[1]-b[1])*111320*Math.cos(a[0]*Math.PI/180));
  if(typeof module!=='undefined'&&module.exports){module.exports={REASONS,num,duration,elapsed,ago,flatten,sampleAt,meters};return;}

  const W=root.WaveNext,{h,icon}=W,doc=document;
  const token=location.pathname.split('/')[2]||'',base=`/s/${token}`;
  const tok=(n,d)=>W.tokenColor(n,d);
  async function read(part){
    const r=await fetch(base+part,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});
    if(r.ok)return r.json();
    let b=null;try{b=await r.json();}catch{b=null;}
    throw Object.assign(Error(b?.error||`errore ${r.status}`),{status:r.status,code:b?.error});
  }
  const gone=e=>e.status===404||e.status===410;

  const brand=h('span.sh-brand',h('span.sh-brand__mark',icon('pulse')),'WAVE');
  const mapEl=h('div.sh-map',{role:'img','aria-label':'Mappa'}),panel=h('section.sh-panel',{'aria-live':'off'}),stage=h('main.sh',mapEl,h('header.sh-top',brand),panel);
  doc.body.append(stage);
  let stopAll=()=>{};
  /** Fine: via mappa e numeri, resta solo il motivo. */
  function end(code){
    stopAll();
    const [title,text]=REASONS[code]||REASONS.unknown;doc.title=`${title} · WAVE`;
    doc.body.replaceChildren(h('main.sh-end',brand,h('span.sh-end__icon',icon(code==='ended'?'check':'lock')),h('h1',title),h('p',text)));
  }
  function failed(retry){
    panel.replaceChildren(h('h1.sh-title','Il server non risponde'),h('p.sh-sub','Controlla la connessione e riprova.'),h('button.btn',{type:'button',onclick:retry},icon('refresh'),'Riprova'));
  }
  const fact=(label,value)=>{const v=h('dd',value);return {el:h('div',h('dt',label),v),set:t=>{if(v.textContent!==t)v.textContent=t;}};};
  const PIN=(L,kind)=>L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${kind}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});
  const map=async()=>{const m=await W.createMap(mapEl,{tiles:`${base}/tiles/{z}/{x}/{y}.png`,zoomControl:false});m.map.attributionControl.setPrefix(false);return m;};
  // spazio coperto dal pannello: il percorso si centra in quello che resta
  function padding(){
    const r=panel.getBoundingClientRect(),side=r.width<innerWidth*.6;
    return side?{paddingTopLeft:[r.right+28,40],paddingBottomRight:[40,40]}:{paddingTopLeft:[30,84],paddingBottomRight:[30,innerHeight-r.top+26]};
  }

  // ============================ viaggio passato ==================================================================================
  function trip(d){
    const title=d.title||'Viaggio condiviso',rows=flatten(d.paths),end=rows.length?rows[rows.length-1].t:0,top=Math.max(50,...rows.map(r=>r.v||0)),located=rows.some(r=>r.at);
    doc.title=`${title} · WAVE`;
    const facts=[['Distanza',d.distance_km==null?'—':`${num(d.distance_km,1)} km`],['Durata',duration(d.duration_s)],['Velocità media',d.speed_mean_kmh==null?'—':`${num(d.speed_mean_kmh)} km/h`],
      ['Velocità massima',d.speed_max_kmh==null?'—':`${num(d.speed_max_kmh)} km/h`],['Consumo stimato',d.l_per_100km==null?'—':`${num(d.l_per_100km,1)} L/100 km`]];
    const clock=h('strong','—'),speed=h('strong','—'),canvas=h('canvas',{'aria-hidden':'true'}),
      ribbon=h('div.sh-ribbon',{role:'slider',tabindex:0,'aria-label':'Momento del viaggio','aria-valuemin':0,'aria-valuemax':Math.round(end),'aria-valuenow':0},canvas,h('i.sh-ribbon__cur'));
    const day=d.start_ms?new Date(d.start_ms).toLocaleString('it-IT',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    panel.replaceChildren(h('h1.sh-title',title),day?h('p.sh-sub',day):'',h('dl.sh-facts',facts.map(([k,v])=>fact(k,v).el)),
      rows.length>1?h('div.sh-scrub',{dataset:{soft:'off'}},h('div.sh-read',h('span',icon('clock'),clock),h('span',icon('gauge'),speed)),ribbon):h('p.sh-sub','Nessun dato registrato lungo il percorso.'));
    panel.append(h('button.btn.btn--soft.sh-charts-btn',{type:'button',onclick:()=>charts(t=>{seek(t);})},icon('chart'),'Grafici del viaggio'));
    if(d.expires_at_ms)panel.append(h('p.sh-note',`Link valido fino al ${new Date(d.expires_at_ms).toLocaleString('it-IT',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})}`));
    if(!located)panel.append(h('p.sh-note','Nessuna posizione GPS registrata in questo viaggio.'));
    let pos=0,mark=null,drawRoute=()=>{};
    const when=t=>d.start_ms?new Date(d.start_ms+t*1000).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):elapsed(t);
    function paint(){
      const w=canvas.clientWidth,ht=canvas.clientHeight,dpr=devicePixelRatio||1;if(!w||!ht)return;
      canvas.width=w*dpr;canvas.height=ht*dpr;const g=canvas.getContext('2d');g.scale(dpr,dpr);g.clearRect(0,0,w,ht);
      const accent=tok('--accent','#0782a2'),x=t=>t/(end||1)*w,y=v=>ht-2-(v||0)/top*(ht-8);
      g.lineJoin='round';
      for(const p of d.paths){
        const pts=p.filter(q=>q[3]!=null);if(pts.length<2)continue;
        g.beginPath();g.moveTo(x(pts[0][0]),ht);for(const q of pts)g.lineTo(x(q[0]),y(q[3]));g.lineTo(x(pts[pts.length-1][0]),ht);g.closePath();g.globalAlpha=.16;g.fillStyle=accent;g.fill();
        g.beginPath();pts.forEach((q,i)=>i?g.lineTo(x(q[0]),y(q[3])):g.moveTo(x(q[0]),y(q[3])));g.globalAlpha=1;g.strokeStyle=accent;g.lineWidth=1.6;g.stroke();
      }
    }
    function seek(t){
      pos=Math.max(0,Math.min(end,t));const s=sampleAt(rows,pos);
      ribbon.style.setProperty('--x',`${end?pos/end*100:0}%`);clock.textContent=when(pos);speed.textContent=s?.v==null?'nessun dato':`${num(s.v)} km/h`;
      ribbon.setAttribute('aria-valuenow',String(Math.round(pos)));ribbon.setAttribute('aria-valuetext',`${clock.textContent}, ${speed.textContent}`);
      if(mark){if(s?.at){mark.setLatLng(s.at);mark.setOpacity(1);}else mark.setOpacity(0);}
    }
    const at=e=>{const r=ribbon.getBoundingClientRect();seek((e.clientX-r.left)/r.width*end);};
    ribbon.addEventListener('pointerdown',e=>{ribbon.setPointerCapture(e.pointerId);at(e);});
    ribbon.addEventListener('pointermove',e=>{if(e.buttons)at(e);});
    ribbon.addEventListener('keydown',e=>{const k={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1,PageUp:10,PageDown:-10}[e.key],t=e.key==='Home'?0:e.key==='End'?end:k?pos+k*end/100:null;if(t!=null){e.preventDefault();seek(t);}});
    new ResizeObserver(paint).observe(canvas);doc.addEventListener('wave:theme',()=>{paint();drawRoute();});
    seek(0);
    if(!located)return;
    map().then(({L,map:m,layer})=>{
      const lines=d.paths.map(p=>p.filter(q=>q[1]!=null&&q[2]!=null).map(q=>[q[1],q[2]])).filter(p=>p.length>1);
      const all=rows.filter(r=>r.at).map(r=>r.at);
      drawRoute=()=>{
        layer.clearLayers();
        L.polyline(lines,{color:tok('--surface','#fff'),weight:9,opacity:.9,lineJoin:'round',interactive:false}).addTo(layer);
        L.polyline(lines,{color:tok('--accent','#0782a2'),weight:5,lineJoin:'round',interactive:false}).addTo(layer);
        L.marker(all[0],{icon:PIN(L,'a'),interactive:false,keyboard:false}).addTo(layer);L.marker(all[all.length-1],{icon:PIN(L,'b'),interactive:false,keyboard:false}).addTo(layer);
        mark=L.marker(all[0],{icon:PIN(L,'now'),interactive:false,keyboard:false,zIndexOffset:500}).addTo(layer);seek(pos);
      };
      const fit=()=>{m.invalidateSize();m.fitBounds(L.latLngBounds(all),{...padding(),maxZoom:17,animate:false});};
      fit();drawRoute();
      let w=innerWidth;addEventListener('resize',()=>{if(innerWidth!==w){w=innerWidth;fit();}});
    }).catch(()=>{mapEl.hidden=true;panel.append(h('p.sh-note','Mappa non disponibile.'));});
  }

  // ============================ grafici del viaggio (GUI-100) =======================================================================
  // Un foglio sopra la mappa con la cronologia e i grafici congiunti (trip-charts.js); un clic su un punto chiude il foglio e porta lì il cursore del viaggio.
  let sheet=null;
  function charts(seekTo){
    if(sheet){sheet.hidden=false;sheet.focus();return;}
    const TC=root.WaveTripCharts,close=()=>{sheet.hidden=true;},grid=h('div.sh-charts__grid'),status=h('p.sh-sub','Preparo i grafici…');
    sheet=h('section.sh-charts',{role:'dialog','aria-modal':'true','aria-label':'Grafici del viaggio',tabindex:'-1'},
      h('div.sh-charts__bar',h('h2','Grafici del viaggio'),h('button.btn.btn--soft.btn--sm',{type:'button',onclick:close},'Chiudi')),status,grid);
    sheet.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.target.closest('.tc-tl__stage'))close();});
    doc.body.append(sheet);sheet.focus();
    const board=TC.board({openLabel:'mostra sulla mappa',openButton:'Mostra sulla mappa',openReplay:ms=>{close();seekTo(ms/1000);}});
    const box=(title,ic,wide,...body)=>h(`section.card${wide?'.is-wide':''}`,h('div.card__head',icon(ic),h('h2',title)),...body);
    const tl=TC.timeline(board);
    grid.append(box('Cronologia','chart',true,tl.el));
    for(const id of ['range','gears','engine','bands','dist','climb']){const c=TC.card(board,id);grid.append(box(c.title,c.icon,false,...c.body));}
    // i grafici si ridisegnano alla larghezza della loro scheda
    const ro=new ResizeObserver(list=>{for(const e of list){const svg=e.target.querySelector('svg.tc-chart');const w=Math.round(e.contentRect.width);if(svg&&w)svg.redraw(w,Math.max(200,Math.min(280,Math.round(w*.55))),{still:true});}});
    for(const w of grid.querySelectorAll('.tc-wrap'))ro.observe(w);
    let tries=0;
    (async function load(){
      try{const p=await read('/charts');board.set(p);if(!board.d.ok){status.textContent='Nessun valore registrato in questo viaggio.';grid.hidden=true;return;}status.hidden=true;tl.redraw();}
      catch(e){if(e.status>=502&&e.status<=504&&++tries<6){setTimeout(load,1500*tries);return;}status.textContent=gone(e)?'Il link non è più valido.':'Grafici non disponibili adesso: riprova tra poco.';grid.hidden=true;}
    })();
  }

  // ============================ Live ==================================================================================================
  function live(d){
    const title=d.title||'In viaggio adesso';doc.title=`${title} · WAVE`;
    const dot=h('span.sh-dot'),state=h('span','In collegamento…'),speed=h('strong','—'),dist=fact('Percorsi','—'),time=fact('Durata','—'),gear=fact('Marcia','—'),rpm=fact('Giri','—');
    const follow=h('button.sh-follow',{type:'button',hidden:true,onclick:()=>setFollow(true)},icon('follow'),'Segui l’auto');
    stage.append(follow);stage.classList.add('is-live');
    panel.replaceChildren(h('p.sh-state',dot,state),h('div.sh-live',h('div.sh-speed',speed,h('span','km/h')),h('div',h('h1.sh-title',title),h('dl.sh-facts',dist.el,time.el,gear.el,rpm.el))),
      h('p.sh-note','Il link vale solo per questo viaggio: si chiude da solo all’arrivo.'));
    let M=null,mark=null,line=null,tail=[],points=[],following=true,first=true,last=null,busy=false,base0=0,baseAt=0,timer=0,trackTimer=0,tickTimer=0,stopped=false,misses=0,mapDone=false;
    function setFollow(on){following=on;follow.hidden=on||!mark;if(on&&last)center(true);}
    function center(animate){
      const p=padding(),size=M.map.getSize(),a=p.paddingTopLeft,b=p.paddingBottomRight,z=Math.max(M.map.getZoom(),15),c=M.map.project(last,z);
      c.x+=((b[0])-(a[0]))/2;c.y+=((b[1])-(a[1]))/2;
      const to=M.map.unproject(c,z);if(size.x)M.map.setView(to,z,{animate:animate&&!W.reduced(),duration:.8});
    }
    const redraw=()=>{if(line)line.setLatLngs([...points,...tail]);};
    const glide=W.soft.drive(p=>{if(p&&mark)mark.setLatLng(p);},{far:(a,b)=>meters(a,b)>JUMP_M});
    function colors(){if(line)line.setStyle({color:tok('--accent','#0782a2')});}
    doc.addEventListener('wave:theme',colors);
    async function place(p){
      last=[p.lat,p.lon];
      if(!M){if(mapDone)return;mapDone=true;try{M=await map();}catch{mapEl.hidden=true;return;}if(stopped)return;M.map.on('dragstart zoomstart',e=>{if(e.type==='dragstart')setFollow(false);});}
      if(!mark){
        M.map.setView(last,15,{animate:false});line=M.L.polyline([],{color:tok('--accent','#0782a2'),weight:5,lineJoin:'round',interactive:false}).addTo(M.layer);
        mark=M.L.marker(last,{icon:PIN(M.L,'head'),interactive:false,keyboard:false}).addTo(M.layer);
      }
      glide(last);
      const end0=tail[tail.length-1]||points[points.length-1];if(!end0||meters(end0,last)>4){tail.push(last);if(tail.length>400)tail.shift();redraw();}
      if(following){center(!first);first=false;}
    }
    function paint(s){
      dot.classList.toggle('is-on',s.online);stage.classList.toggle('is-waiting',!s.online);
      state.textContent=s.online?`In diretta, ${ago(s.age_ms)}`:s.age_ms==null?'In attesa di dati dall’auto':`Segnale assente, ${ago(s.age_ms)}`;
      speed.textContent=num(s.speed);gear.set(s.gear==null?'—':s.gear>0?String(s.gear):'—');rpm.set(num(s.rpm));
      if(s.duration_s!=null){base0=s.duration_s;baseAt=s.online?Date.now():0;}else baseAt=0;
      tick();
    }
    function tick(){time.set(base0?duration(base0+(baseAt?(Date.now()-baseAt)/1000:0)):'—');}
    function stop(){stopped=true;clearTimeout(timer);clearTimeout(trackTimer);clearInterval(tickTimer);glide.stop?.();}
    async function poll(){
      clearTimeout(timer);if(stopped||busy)return;
      if(doc.hidden)return;
      busy=true;
      try{const s=await read('/live');misses=0;if(!stopped){paint(s);if(s.position)await place(s.position);}}
      catch(e){if(gone(e)){end(e.code);return;}if(++misses>=3){dot.classList.remove('is-on');state.textContent='Il server non risponde, riprovo…';}}
      finally{busy=false;}
      if(!stopped)timer=setTimeout(poll,POLL_MS);
    }
    async function track(){
      clearTimeout(trackTimer);if(stopped||doc.hidden)return;
      try{
        const t=await read('/track');if(stopped)return;
        points=t.points;dist.set(t.distance_km==null?'—':`${num(t.distance_km,1)} km`);
        // il percorso salvato arriva qualche secondo dopo: la coda tiene solo i punti più nuovi del suo ultimo
        const lastPoint=points[points.length-1];if(lastPoint&&tail.length){let k=0,best=Infinity;tail.forEach((p,i)=>{const m=meters(p,lastPoint);if(m<=best){best=m;k=i;}});if(best<150)tail=tail.slice(k+1);}
        redraw();
      }catch(e){if(gone(e)){end(e.code);return;}}
      if(!stopped)trackTimer=setTimeout(track,TRACK_MS);
    }
    const wake=()=>{if(!doc.hidden&&!stopped){poll();track();}};
    doc.addEventListener('visibilitychange',wake);stopAll=()=>{stop();doc.removeEventListener('visibilitychange',wake);};
    tickTimer=setInterval(tick,1000);poll();track();
  }

  async function open(){
    panel.replaceChildren(h('p.sh-sub','Apro il link…'));
    let d;try{d=await read('/data');}catch(e){if(gone(e))end(e.code);else failed(open);return;}
    d.kind==='live'?live(d):trip(d);
  }
  open();
})(globalThis);
