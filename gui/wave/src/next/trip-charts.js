/* WAVE Next — scheda «Grafici» del viaggio (GUI-100, ADR-0162): il motore dei grafici, senza dipendenze dal resto di Next, così lo usa anche
   la pagina dei link condivisi (share.js). Dati da /charts già preparati da WaveTripChartsModel.
   Un «tavolo» (board) tiene dati, asse (tempo o distanza), tratto visibile e cursore; ogni grafico lo ascolta:
   - Cronologia: corsie una sotto l'altra sulla stessa ascissa, ciascuna col suo asse; cursore comune, trascinare = ingrandire, navigatore sotto;
   - grafici congiunti (marce, mappa del motore, consumo per velocità, distribuzioni, salite, tratto) calcolati sul tratto ingrandito.
   Un clic (o «Apri il Replay» al tocco) porta il Replay a quell'istante. Movimento solo su azione o al primo disegno, mai con «riduci movimento». */
(function(root){
  'use strict';
  const NS='http://www.w3.org/2000/svg';
  const TM=()=>root.WaveTripChartsModel;
  const fin=v=>typeof v==='number'&&Number.isFinite(v);
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const S=(tag,attrs={},...kids)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))if(v!=null)n.setAttribute(k,v);for(const k of kids)if(k!=null)n.append(k);return n;};
  /** Elemento HTML: 'div.a.b' con attributi (class, dataset, on…) e figli. */
  function H(sel,attrs={},...kids){
    if(attrs==null||typeof attrs!=='object'||attrs instanceof Node||Array.isArray(attrs)){kids.unshift(attrs);attrs={};}
    const [tag,...cls]=sel.split('.'),n=document.createElement(tag||'div');if(cls.length)n.className=cls.join(' ');
    for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else if(k==='dataset')Object.assign(n.dataset,v);else if(k==='style')Object.assign(n.style,v);else n.setAttribute(k,v);}
    for(const k of kids.flat(Infinity))if(k!=null&&k!==false)n.append(k instanceof Node?k:String(k));
    return n;
  }
  const num=(v,d=0)=>TM().num(v,d);
  const ease=k=>1-Math.pow(1-k,3);
  const path=pts=>pts.map((p,i)=>`${i?'L':'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
  const GEAR_COLORS=['--chart-1','--chart-2','--chart-3','--chart-5','--chart-7','--chart-6','--chart-8'];
  const gearColor=g=>`var(${GEAR_COLORS[(g-1)%GEAR_COLORS.length]})`;
  const dur=s=>{if(!fin(s))return '—';s=Math.round(s);return s>=3600?`${Math.floor(s/3600)} h ${String(Math.floor(s/60)%60).padStart(2,'0')} min`:s>=60?`${Math.floor(s/60)} min ${String(s%60).padStart(2,'0')} s`:`${s} s`;};
  /** Cattura del puntatore: un puntatore che non c'è più (o sintetico) non deve fermare il trascinamento. */
  const capture=(el,e)=>{try{el.setPointerCapture?.(e.pointerId);}catch{/* niente cattura: il trascinamento resta dentro l'elemento */}};
  const DBL_MS=260;   // attesa del secondo clic prima di aprire il Replay
  const pct=v=>`${num(v*100,v<.1&&v>0?1:0)}%`;

  // ============================ corsie della cronologia ==============================================================================
  const LANES=[
    {id:'speed',title:'Velocità',unit:'km/h',d:0,color:'--chart-1',h:116,zero:true,band:true},
    {id:'rpm',title:'Giri motore',unit:'giri/min',d:0,color:'--chart-5',h:96,zero:true,band:true},
    {id:'gear',title:'Marcia',kind:'gear',h:30},
    {id:'pedals',title:'Acceleratore e freno',kind:'mirror',h:112},
    {id:'fuel',title:'Consumo',unit:'L/h',d:1,color:'--chart-3',h:88,zero:true,area:true},
    {id:'altitude',title:'Quota',unit:'m',d:0,color:'--chart-8',h:84,area:true},
    {id:'accel',title:'Accelerazione',unit:'m/s²',d:1,color:'--chart-6',h:84,signed:true},
    {id:'steer',title:'Volante',unit:'°',d:0,color:'--chart-7',h:84,signed:true},
    {id:'temps',title:'Temperature',unit:'°C',d:1,kind:'multi',h:84,series:[['ambient','esterna','--chart-7'],['evap','evaporatore','--chart-6'],['intake','aria al clima','--chart-8']]},
    {id:'tank',title:'Serbatoio',unit:'L',d:1,color:'--chart-3',h:72},
    {id:'events',title:'Eventi',kind:'events'}];
  const DEFAULT_ON=['speed','rpm','gear','pedals','fuel','altitude','events'];
  const EVENT_ROWS=[['mode','Modalità'],['stt','Stop&Start'],['grip','ESP · ABS · trazione'],['over','Oltre il limite']];
  const LANE_KEY='wave-next-charts-lanes';
  const readLanes=()=>{try{const v=JSON.parse(localStorage.getItem(LANE_KEY));return Array.isArray(v)?v:null;}catch{return null;}};
  const writeLanes=v=>{try{localStorage.setItem(LANE_KEY,JSON.stringify(v));}catch{/* vale per la sessione */}};

  function available(d,lane){
    const L=d.lanes;
    switch(lane.id){
      case 'gear':return !!d.cats.gear;
      case 'pedals':return !!(L.pedal||L.brake);
      case 'temps':return lane.series.some(([k])=>L[k]);
      case 'events':return eventRows(d).length>0;
      default:return !!L[lane.id];
    }
  }
  function eventRows(d){
    return EVENT_ROWS.filter(([k])=>k==='mode'?d.cats.mode?.some(v=>v&&v!=='NORMAL'):k==='stt'?d.flags.stt?.some(v=>v>0):k==='grip'?['esp','abs','tcs'].some(f=>d.flags[f]?.some(v=>v>0)):k==='over'?d.over?.length:false);
  }

  // ============================ tavolo =================================================================================================
  /** opts: {openReplay(ms), reduced(), segmented(items, current, onChange)?}. */
  function board(opts={}){
    const subs=new Set(),reduced=()=>!!(opts.reduced?.()??root.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const B={d:null,axis:'t',view:null,cursor:null,from:null,
      on(fn){subs.add(fn);return ()=>subs.delete(fn);},
      /** Come `on`, e se i dati ci sono già il grafico li riceve subito (schede create dopo il caricamento). */
      listen(fn){subs.add(fn);if(B.d?.ok)fn('data');return ()=>subs.delete(fn);},
      emit(what,arg){for(const fn of subs){try{fn(what,arg);}catch(e){console.error(e);}}},
      reduced,open:ms=>opts.openReplay?.(ms),openLabel:opts.openLabel||'apri il Replay',openButton:opts.openButton||'Apri il Replay',seg:(items,cur,fn)=>(opts.segmented||segFallback)(items,cur,fn)};
    let anim=0;
    B.set=payload=>{B.d=TM().prepare(payload);B.view=B.d.ok?full():null;B.cursor=null;B.emit('data');B.emit('range');};
    B.xs=()=>B.d?.ok?TM().xs(B.d,B.axis):[];
    const full=()=>{const xs=B.xs();return B.axis==='km'?[0,Math.max(xs[xs.length-1]||0,1e-3)]:[0,B.d.duration];};
    B.full=full;
    B.setAxis=a=>{if(a===B.axis||!B.d?.ok)return;const r=B.range();B.axis=a;B.view=r?viewOf(r):full();B.emit('axis');B.emit('view');};
    /** Tratto visibile in tempo [ms, ms] (per i grafici congiunti); null = tutto il viaggio. */
    B.range=()=>{
      if(!B.d?.ok||!B.view)return null;const f=full();if(B.view[0]<=f[0]+1e-9&&B.view[1]>=f[1]-1e-9)return null;
      if(B.axis==='t')return [B.view[0],B.view[1]];
      const xs=B.xs(),i=Math.max(0,TM().floor(xs,B.view[0])),j=clamp(TM().floor(xs,B.view[1])+1,0,xs.length-1);return [B.d.t[i],B.d.t[j]+B.d.bucket];
    };
    function viewOf([a,b]){
      if(B.axis==='t')return [a,b];
      const xs=B.xs(),i=clamp(TM().nearest(B.d.mid,a),0,xs.length-1),j=clamp(TM().nearest(B.d.mid,b),0,xs.length-1);return j>i?[xs[i],xs[j]]:full();
    }
    /** Porta il tratto visibile a [a, b] (unità dell'asse), con un passaggio morbido se il movimento è ammesso. */
    B.zoom=(a,b,{animate=true}={})=>{
      const f=full(),min=B.axis==='t'?Math.max(B.d.bucket*6,20000):.05;
      let lo=Math.min(a,b),hi=Math.max(a,b);if(hi-lo<min){const c=(lo+hi)/2;lo=c-min/2;hi=c+min/2;}
      if(lo<f[0]){hi+=f[0]-lo;lo=f[0];}if(hi>f[1]){lo-=hi-f[1];hi=f[1];}lo=Math.max(f[0],lo);
      const from=[...B.view],to=[lo,hi],my=++anim;
      if(!animate||B.reduced()){B.view=to;B.emit('view');B.emit('range');return;}
      const t0=performance.now(),T=420;
      const step=now=>{if(my!==anim)return;const k=ease(Math.min(1,(now-t0)/T));B.view=[from[0]+(to[0]-from[0])*k,from[1]+(to[1]-from[1])*k];B.emit('view');if(k<1)requestAnimationFrame(step);else B.emit('range');};
      requestAnimationFrame(step);
    };
    B.reset=()=>{if(B.d?.ok)B.zoom(...full());};
    B.scale=k=>{if(!B.view)return;const c=B.cursor!=null?B.xs()[B.cursor]:(B.view[0]+B.view[1])/2,w=(B.view[1]-B.view[0])*k;B.zoom(c-(c-B.view[0])*k,c-(c-B.view[0])*k+w);};
    /** Cursore su un intervallo (indice), `from` = chi lo muove (il grafico non ridisegna se stesso due volte). */
    B.point=(i,from=null)=>{if(i===B.cursor&&from===B.from)return;B.cursor=i;B.from=from;B.emit('cursor');};
    /** Cursore sull'istante `ms` (dai grafici congiunti). */
    B.pointAt=(ms,from)=>B.point(ms==null||!B.d?.ok?null:TM().nearest(B.d.mid,ms),from);
    /** Campioni grezzi dentro il tratto visibile. */
    B.samples=()=>{const r=B.range(),s=B.d?.ok?B.d.samples:[];return r?s.filter(x=>x.t>=r[0]&&x.t<=r[1]):s;};
    return B;
  }
  function segFallback(items,current,onChange){
    const seg=H('div.seg',{role:'group'});
    for(const [value,label] of items)seg.append(H('button',{type:'button','aria-pressed':String(value===current),onclick(){for(const b of seg.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===this));onChange(value);}},label));
    return seg;
  }
  /** Didascalia del tratto: «Tutto il viaggio» o «dal minuto … al …». */
  function rangeText(B){
    const r=B.range();if(!r)return 'Tutto il viaggio';
    return `Tratto ${TM().clock(r[0])}–${TM().clock(r[1])}`;
  }

  // ============================ tooltip =================================================================================================
  function tipFor(box){
    const tip=H('div.tc-tip',{role:'status','aria-live':'polite'});tip.hidden=true;box.append(tip);
    return {show(x,y,lines){
      tip.replaceChildren(...lines.map((l,i)=>H(i?'span':'strong',l)));tip.hidden=false;
      const bw=box.clientWidth,tw=tip.offsetWidth,th=tip.offsetHeight;
      tip.style.left=`${clamp(x-tw/2,0,Math.max(0,bw-tw))}px`;tip.style.top=`${Math.max(0,y-th-12)}px`;
    },hide(){tip.hidden=true;}};
  }

  // ============================ cronologia ==============================================================================================
  function timeline(B){
    const PAD_R=46,PAD_L=8,AXIS_H=20,GAP=10,NAV_H=46;
    const svg=S('svg',{class:'tc-tl__svg',role:'img','aria-label':'Cronologia del viaggio: corsie sincronizzate'}),nav=S('svg',{class:'tc-nav',role:'img','aria-label':'Navigatore: tutto il viaggio con il tratto visibile'});
    const labels=H('div.tc-tl__labels'),chip=H('div.tc-chip'),stage=H('div.tc-tl__stage',{tabindex:'0','aria-label':'Cronologia. Frecce per spostare il cursore, Invio per aprire il Replay, + e − per ingrandire, 0 per tutto il viaggio.'},svg,labels,chip);
    chip.hidden=true;
    const lanesMenu=H('div.tc-chips',{role:'group','aria-label':'Corsie visibili'}),hint=H('p.tc-hint');
    const zoomBtns=H('div.tc-zoom',
      H('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Riduci',title:'Riduci (−)',onclick:()=>B.scale(1.8)},'−'),
      H('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Ingrandisci',title:'Ingrandisci (+)',onclick:()=>B.scale(1/1.8)},'+'),
      H('button.btn.btn--soft.btn--sm.tc-all',{type:'button',onclick:()=>B.reset()},'Tutto'));
    const axisSeg=B.seg([['t','Tempo'],['km','Distanza']],B.axis,v=>B.setAxis(v));
    const el=H('div.tc-tl',H('div.tc-tl__bar',axisSeg,zoomBtns),lanesMenu,stage,H('div.tc-tl__nav',nav),hint);
    let on=(readLanes()||DEFAULT_ON).slice(),shown=[],W=0,layout=[],revealed=false,drag=null,dragFrom=null,touchy=false,clickT=0;
    const plotW=()=>W-PAD_L-PAD_R;
    const X=v=>PAD_L+(v-B.view[0])/(B.view[1]-B.view[0]||1)*plotW();
    const V=px=>B.view[0]+(px-PAD_L)/plotW()*(B.view[1]-B.view[0]);
    function chips(){
      const d=B.d;lanesMenu.replaceChildren(...LANES.filter(l=>available(d,l)).map(l=>H('button.chip',{type:'button','aria-pressed':String(on.includes(l.id)),onclick(){
        on=on.includes(l.id)?on.filter(x=>x!==l.id):[...on,l.id];if(!on.some(x=>LANES.find(q=>q.id===x&&available(d,q))))on=[l.id];writeLanes(on);chips();build();}},l.title)));
    }
    /** Posizioni delle corsie visibili. */
    function build(){
      const d=B.d;if(!d?.ok)return;
      shown=LANES.filter(l=>on.includes(l.id)&&available(d,l));let y=8;
      layout=shown.map(l=>{const hh=l.kind==='events'?eventRows(d).length*16+8:l.h,box={lane:l,y,h:hh};y+=hh+GAP;return box;});
      svg.dataset.h=String(y+AXIS_H);svg.style.height=`${y+AXIS_H}px`;
      labels.replaceChildren(...layout.map(b=>{const val=H('b.tc-lab__v'),lab=H('div.tc-lab',{style:{top:`${b.y}px`}},H('span',b.lane.title),val);b.val=val;return lab;}));
      revealed=false;draw();
    }
    // ---- disegno ------------------------------------------------------------------------------------------------------------------------------------
    function visibleIdx(xs){const a=Math.max(0,TM().floor(xs,B.view[0])-1),b=Math.min(xs.length-1,TM().floor(xs,B.view[1])+2);return [a,b];}
    function line(xs,vals,a,b,y){const segs=[];let cur=null;for(let i=a;i<=b;i++){const v=vals[i];if(!fin(v)){cur=null;continue;}if(!cur){cur=[];segs.push(cur);}cur.push([X(xs[i]),y(v)]);}return segs;}
    function areaD(segs,base){return segs.filter(s=>s.length>1).map(s=>`${path(s)}L${s[s.length-1][0].toFixed(1)} ${base.toFixed(1)}L${s[0][0].toFixed(1)} ${base.toFixed(1)}Z`).join('');}
    function bandD(xs,lo,hi,a,b,y){
      let out='',cur=[];const flush=()=>{if(cur.length>1){out+=`${path(cur.map(i=>[X(xs[i]),y(hi[i])]))}L${[...cur].reverse().map(i=>`${X(xs[i]).toFixed(1)} ${y(lo[i]).toFixed(1)}`).join('L')}Z`;}cur=[];};
      for(let i=a;i<=b;i++){if(fin(lo[i])&&fin(hi[i]))cur.push(i);else flush();}flush();return out;
    }
    /** Bordo di un intervallo: a metà strada dal vicino (dir -1 sinistra, 1 destra). */
    function edge(xs,i,dir){const j=i+dir,o=xs[j]??(xs[i]+(xs[i]-(xs[i-dir]??xs[i]))*1);return xs[i]+(o-xs[i])/2;}
    function yScale(box,lo,hi){const top=box.y+6,bot=box.y+box.h-2;return v=>bot-(v-lo)/((hi-lo)||1)*(bot-top);}
    function yTicks(g,box,lo,hi,y,fmt){
      for(const v of TM().ticks(lo,hi,box.h<90?2:3)){if(v<lo-1e-9||v>hi+1e-9)continue;const py=y(v);g.append(S('line',{class:'grid',x1:PAD_L,x2:W-PAD_R,y1:py,y2:py}),S('text',{x:W-PAD_R+6,y:py+3},fmt(v)));}
    }
    function draw(){
      const d=B.d;if(!d?.ok||!W||!B.view)return;
      const xs=B.xs(),[a,b]=visibleIdx(xs),total=Number(svg.dataset.h)||200;
      svg.setAttribute('viewBox',`0 0 ${W} ${total}`);
      const clipId='tc-clip',g=S('g',{'clip-path':`url(#${clipId})`}),axes=S('g',{class:'tc-axes'});
      const clip=S('rect',{x:PAD_L,y:0,width:plotW(),height:total});
      const defs=S('defs',{},S('clipPath',{id:clipId},clip),S('pattern',{id:'tc-hatch',width:6,height:6,patternUnits:'userSpaceOnUse',patternTransform:'rotate(45)'},S('line',{x1:0,y1:0,x2:0,y2:6,class:'tc-hatch'})));
      // buchi di registrazione (solo sull'asse del tempo: sulla distanza un buco non avanza)
      if(B.axis==='t')for(const [ga,gb] of d.gaps){if(gb<B.view[0]||ga>B.view[1])continue;const x1=X(ga),x2=X(gb);g.append(S('rect',{x:x1,y:0,width:Math.max(1,x2-x1),height:total-AXIS_H,fill:'url(#tc-hatch)',class:'tc-gap'},S('title',{},`Nessun dato registrato per ${dur((gb-ga)/1000)}`)));}
      for(const box of layout){
        const l=box.lane,L=d.lanes;
        if(l.kind==='gear'){
          for(const r of TM().runs(d.cats.gear)){if(r.to<a||r.from>b)continue;const x1=X(edge(xs,r.from,-1)),x2=X(edge(xs,r.to,1));
            g.append(S('rect',{x:x1,y:box.y+12,width:Math.max(1,x2-x1-1),height:box.h-12,rx:3,class:'tc-gear',style:`fill:${gearColor(r.v)}`}));
            if(x2-x1>16)g.append(S('text',{x:(x1+x2)/2,y:box.y+box.h-5,'text-anchor':'middle',class:'tc-gear__n'},String(r.v)));}
          continue;
        }
        if(l.kind==='events'){
          eventRows(d).forEach(([k,name],row)=>{
            const yy=box.y+row*16+14;
            axes.append(S('text',{x:W-PAD_R+6,y:yy+3,class:'tc-evlab'},name.split(' ')[0]));
            const put=(x1,x2,cls,title)=>{if(x2<PAD_L||x1>W-PAD_R)return;g.append(S('rect',{x:x1,y:yy-4,width:Math.max(2,x2-x1),height:8,rx:2,class:`tc-ev ${cls}`},S('title',{},title)));};
            const span=r=>[X(edge(xs,r.from,-1)),X(edge(xs,r.to,1))];
            if(k==='mode')for(const r of TM().runs(d.cats.mode)){if(r.v==='NORMAL')continue;const [x1,x2]=span(r);put(x1,x2,r.v==='ECO'?'is-eco':'is-sport',r.v==='ECO'?'Modalità Eco':'Modalità Sport');}
            if(k==='stt')for(const r of TM().runs(d.flags.stt.map(v=>v>0?1:null))){const [x1,x2]=span(r);put(x1,x2,'is-stt','Motore fermato dallo Stop&Start');}
            if(k==='grip'){const any=d.flags.esp?.map((_,i)=>['esp','abs','tcs'].filter(f=>d.flags[f]?.[i]>0).join(' ')||null)||[];for(const r of TM().runs(any)){const [x1,x2]=span(r);put(x1,x2,'is-grip',`Intervento: ${r.v.toUpperCase().replace(/ /g,', ')}`);}}
            if(k==='over')for(const r of d.over){const [x1,x2]=span(r);put(x1,x2,'is-over','Oltre il limite letto dalla telecamera');}
          });
          continue;
        }
        if(l.kind==='mirror'){
          const ped=L.pedal?.mean,brk=L.brake?.max,mid=box.y+box.h*.52,topH=mid-box.y-4,botH=box.y+box.h-mid-2;
          const bmax=Math.max(10,...(brk||[]).slice(a,b+1).filter(fin))*1.08;
          const yp=v=>mid-v/100*topH,yb=v=>mid+Math.max(0,v)/bmax*botH;
          axes.append(S('line',{class:'zero',x1:PAD_L,x2:W-PAD_R,y1:mid,y2:mid}),S('text',{x:W-PAD_R+6,y:box.y+12},'100%'),S('text',{x:W-PAD_R+6,y:box.y+box.h-2},`${num(bmax,0)} bar`));
          if(ped){const s=line(xs,ped,a,b,yp);g.append(S('path',{d:areaD(s,mid),class:'tc-area',style:'fill:var(--chart-2)'}),S('path',{d:s.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:'stroke:var(--chart-2)'}));}
          if(brk){const s=line(xs,brk,a,b,yb);g.append(S('path',{d:areaD(s,mid),class:'tc-area',style:'fill:var(--chart-4)'}),S('path',{d:s.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:'stroke:var(--chart-4)'}));}
          box.y2v={ped:yp,brk:yb};continue;
        }
        const series=l.kind==='multi'?l.series.filter(([k])=>L[k]).map(([k,,c])=>({k,c,v:L[k].mean})):[{k:l.id,c:l.color,v:L[l.id].mean,lo:L[l.id].min,hi:L[l.id].max}];
        const vis=series.flatMap(s=>[s.v.slice(a,b+1),l.band?s.hi.slice(a,b+1):[]]);
        if(l.id==='speed'&&d.cats.limit)vis.push(d.cats.limit.slice(a,b+1).map(v=>v>0?v:null));
        const ext=TM().extent(vis,{zero:l.zero})||[0,1],y=yScale(box,ext[0],ext[1]);box.scale=y;
        yTicks(axes,box,ext[0],ext[1],y,v=>num(v,Math.abs(ext[1]-ext[0])<5?1:0));
        if(l.signed&&ext[0]<0&&ext[1]>0)axes.append(S('line',{class:'zero',x1:PAD_L,x2:W-PAD_R,y1:y(0),y2:y(0)}));
        if(l.id==='speed'&&d.over)for(const r of d.over){if(r.to<a||r.from>b)continue;const x1=X(xs[r.from]),x2=X(xs[r.to]);g.append(S('rect',{x:x1-1,y:box.y,width:Math.max(2,x2-x1+2),height:box.h,class:'tc-over'}));}
        for(const s of series){
          if(l.band&&s.lo)g.append(S('path',{d:bandD(xs,s.lo,s.hi,a,b,y),class:'tc-band',style:`fill:var(${s.c})`}));
          const segs=line(xs,s.v,a,b,y);
          if(l.area)g.append(S('path',{d:areaD(segs,y(Math.max(ext[0],0))),class:'tc-area',style:`fill:var(${s.c})`}));
          g.append(S('path',{d:segs.filter(q=>q.length>1).map(path).join(''),class:'tc-line',style:`stroke:var(${s.c})`}));
        }
        if(l.id==='speed'&&d.cats.limit){
          // limite letto: linea a gradini, si interrompe dove il cartello dice «fine limite» o non c'è
          let dd='',prev=null;for(let i=a;i<=b;i++){const v=d.cats.limit[i];if(!(v>0)){prev=null;continue;}const x1=X(xs[i]-(i?xs[i]-xs[i-1]:0)/2),yy=y(v);dd+=prev===null?`M${x1.toFixed(1)} ${yy.toFixed(1)}`:`L${x1.toFixed(1)} ${y(prev).toFixed(1)}L${x1.toFixed(1)} ${yy.toFixed(1)}`;dd+=`L${X(xs[i]).toFixed(1)} ${yy.toFixed(1)}`;prev=v;}
          g.append(S('path',{d:dd,class:'tc-limit'}));
        }
      }
      // asse orizzontale
      const ay=total-AXIS_H+2;axes.append(S('line',{class:'tc-baseline',x1:PAD_L,x2:W-PAD_R,y1:ay,y2:ay}));
      const step=B.axis==='t'?timeStep(B.view[1]-B.view[0],plotW()):null;
      const tk=B.axis==='t'?range(Math.ceil(B.view[0]/step)*step,B.view[1],step):TM().ticks(B.view[0],B.view[1],Math.max(2,Math.floor(plotW()/90)));
      for(const v of tk){const px=X(v);if(px<PAD_L+12||px>W-PAD_R-12)continue;axes.append(S('line',{class:'grid',x1:px,x2:px,y1:4,y2:ay}),S('text',{x:px,y:total-4,'text-anchor':'middle'},B.axis==='t'?TM().clock(v):`${num(v,step==null&&(tk[1]-tk[0])<1?1:0)} km`));}
      const cross=S('line',{class:'tc-cross',y1:0,y2:ay,x1:0,x2:0,visibility:'hidden'}),dots=S('g',{class:'tc-dots'}),brush=S('rect',{class:'tc-brush',x:0,y:0,width:0,height:ay,visibility:'hidden'});
      svg.replaceChildren(defs,axes,g,brush,cross,dots);svg.cross=cross;svg.dots=dots;svg.brush=brush;
      if(!revealed&&!B.reduced()){revealed=true;clip.setAttribute('width','0');const t0=performance.now();const grow=now=>{const k=ease(Math.min(1,(now-t0)/1100));clip.setAttribute('width',String(plotW()*k));if(k<1)requestAnimationFrame(grow);};requestAnimationFrame(grow);}
      revealed=true;
      drawNav();cursor();
    }
    const range=(a,b,s)=>{const o=[];for(let v=a;v<=b+1e-9&&o.length<60;v+=s)o.push(v);return o;};
    function timeStep(span,px){const want=span/Math.max(2,px/90),steps=[1e3,5e3,1e4,15e3,3e4,6e4,12e4,3e5,6e5,9e5,18e5,36e5,72e5];return steps.find(s=>s>=want)||steps[steps.length-1];}
    function drawNav(){
      const d=B.d,xs=B.xs(),f=B.full(),w=W,hh=NAV_H,sp=d.lanes.speed?.mean||d.lanes.rpm?.mean;if(!sp)return;
      const x=v=>PAD_L+(v-f[0])/(f[1]-f[0]||1)*(w-PAD_L-PAD_R),mx=Math.max(1,...sp.filter(fin)),y=v=>hh-4-v/mx*(hh-10);
      const segs=[];let cur=null;sp.forEach((v,i)=>{if(!fin(v)){cur=null;return;}if(!cur){cur=[];segs.push(cur);}cur.push([x(xs[i]),y(v)]);});
      const x1=x(B.view[0]),x2=x(B.view[1]);
      nav.setAttribute('viewBox',`0 0 ${w} ${hh}`);
      nav.replaceChildren(S('path',{class:'tc-nav__area',d:segs.filter(s=>s.length>1).map(s=>`${path(s)}L${s[s.length-1][0].toFixed(1)} ${hh-2}L${s[0][0].toFixed(1)} ${hh-2}Z`).join('')}),
        S('rect',{class:'tc-nav__dim',x:PAD_L,y:0,width:Math.max(0,x1-PAD_L),height:hh}),S('rect',{class:'tc-nav__dim',x:x2,y:0,width:Math.max(0,w-PAD_R-x2),height:hh}),
        S('rect',{class:'tc-nav__win',x:x1,y:1,width:Math.max(4,x2-x1),height:hh-2,rx:5}));
      nav.toV=px=>f[0]+(px-PAD_L)/(w-PAD_L-PAD_R)*(f[1]-f[0]);
    }
    // ---- cursore ---------------------------------------------------------------------------------------------------------------------------------
    function readout(i){
      const d=B.d,L=d.lanes;
      for(const box of layout){
        const l=box.lane;let t='';
        if(i!=null){
          if(l.kind==='gear'){const g=d.cats.gear[i];t=g?`${g}ª`:'—';}
          else if(l.kind==='mirror'){t=[L.pedal?`${num(L.pedal.mean[i],0)}%`:null,L.brake?`${num(L.brake.max[i],0)} bar`:null].filter(Boolean).join(' · ');}
          else if(l.kind==='events'){const m=d.cats.mode?.[i];t=[m&&m!=='NORMAL'?(m==='ECO'?'Eco':'Sport'):null,d.flags.stt?.[i]>0?'Stop&Start':null,['esp','abs','tcs'].filter(f=>d.flags[f]?.[i]>0).map(f=>f.toUpperCase()).join(' ')||null].filter(Boolean).join(' · ')||'—';}
          else if(l.kind==='multi'){t=l.series.filter(([k])=>L[k]).map(([k,name])=>`${name} ${num(L[k].mean[i],1)}`).join(' · ')+' °C';}
          else{const v=L[l.id].mean[i];t=fin(v)?`${num(v,l.d)} ${l.unit}`:'—';
            if(l.id==='speed'&&d.cats.limit?.[i]>0)t+=` · limite ${d.cats.limit[i]}`;
            if(l.id==='fuel'&&fin(d.l100?.[i]))t+=` · ${num(d.l100[i],1)} L/100 km`;}
        }
        if(box.val.textContent!==t)box.val.textContent=t;
      }
    }
    function cursor(){
      const d=B.d;if(!d?.ok||!svg.cross)return;const i=B.cursor,xs=B.xs();
      readout(i);
      if(i==null||xs[i]<B.view[0]||xs[i]>B.view[1]){svg.cross.setAttribute('visibility','hidden');svg.dots.replaceChildren();chip.hidden=true;return;}
      const px=X(xs[i]);svg.cross.setAttribute('x1',px);svg.cross.setAttribute('x2',px);svg.cross.setAttribute('visibility','visible');
      const dots=[];
      for(const box of layout){
        const l=box.lane;
        if(box.scale&&!l.kind){const v=d.lanes[l.id].mean[i];if(fin(v))dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.scale(v),r:4,style:`stroke:var(${l.color})`}));}
        if(l.kind==='mirror'&&box.y2v){const p=d.lanes.pedal?.mean[i],q=d.lanes.brake?.max[i];if(fin(p))dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.y2v.ped(p),r:4,style:'stroke:var(--chart-2)'}));if(fin(q)&&q>0)dots.push(S('circle',{class:'tc-dot',cx:px,cy:box.y2v.brk(q),r:4,style:'stroke:var(--chart-4)'}));}
      }
      svg.dots.replaceChildren(...dots);
      const t=d.mid[i],km=d.km?.[i];
      chip.replaceChildren(H('strong',TM().clock(t)),km!=null?H('span',`${num(km,km<10?2:1)} km`):null,
        touchy?H('button.btn.btn--sm',{type:'button',onclick:e=>{e.stopPropagation();B.open(t);}},B.openButton):H('span.tc-chip__go',`clic: ${B.openLabel}`));
      chip.hidden=false;const cw=chip.offsetWidth;chip.style.left=`${clamp(px-cw/2,0,Math.max(0,W-cw))}px`;
    }
    // ---- puntatore ----------------------------------------------------------------------------------------------------------------------------
    const local=e=>{const r=svg.getBoundingClientRect();return [(e.clientX-r.left)*(W/(r.width||W)),e.clientY-r.top];};
    const idxAt=px=>TM().nearest(B.xs(),V(clamp(px,PAD_L,W-PAD_R)));
    stage.addEventListener('pointermove',e=>{
      if(!B.d?.ok)return;const [px]=local(e);touchy=e.pointerType!=='mouse';
      if(drag){const x0=Math.min(drag.x,px),x1=Math.max(drag.x,px);if(Math.abs(px-drag.x)>6){drag.moved=true;svg.brush.setAttribute('x',clamp(x0,PAD_L,W-PAD_R));svg.brush.setAttribute('width',clamp(x1,PAD_L,W-PAD_R)-clamp(x0,PAD_L,W-PAD_R));svg.brush.setAttribute('visibility','visible');}}
      B.point(idxAt(px),'tl');
    });
    stage.addEventListener('pointerdown',e=>{if(!B.d?.ok||e.button>0||e.target.closest?.('.tc-chip'))return;const [px]=local(e);touchy=e.pointerType!=='mouse';drag={x:px,moved:false,id:e.pointerId};if(e.pointerType==='mouse')capture(stage,e);});
    stage.addEventListener('pointerup',e=>{
      if(!drag)return;const [px]=local(e),dr=drag;drag=null;svg.brush?.setAttribute('visibility','hidden');
      if(dr.moved&&Math.abs(px-dr.x)>12){B.zoom(V(clamp(Math.min(dr.x,px),PAD_L,W-PAD_R)),V(clamp(Math.max(dr.x,px),PAD_L,W-PAD_R)));return;}
      const i=idxAt(px);B.point(i,'tl');
      if(e.pointerType!=='mouse'||i==null)return;
      // un clic apre il Replay dopo un attimo: il secondo clic di un doppio clic lo annulla (doppio clic = tutto il viaggio)
      if(clickT){clearTimeout(clickT);clickT=0;return;}
      const t=B.d.mid[i];clickT=setTimeout(()=>{clickT=0;B.open(t);},DBL_MS);
    });
    stage.addEventListener('pointercancel',()=>{drag=null;svg.brush?.setAttribute('visibility','hidden');});
    stage.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'&&!drag)B.point(null,'tl');});
    stage.addEventListener('dblclick',e=>{e.preventDefault();clearTimeout(clickT);clickT=0;B.reset();});
    stage.addEventListener('wheel',e=>{if(!(e.ctrlKey||e.metaKey)||!B.d?.ok)return;e.preventDefault();const [px]=local(e),c=V(px),k=e.deltaY>0?1.25:.8,w=(B.view[1]-B.view[0])*k;B.zoom(c-(c-B.view[0])*k,c-(c-B.view[0])*k+w,{animate:false});},{passive:false});
    stage.addEventListener('keydown',e=>{
      if(!B.d?.ok)return;const n=B.d.n;let i=B.cursor;
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();const st=e.shiftKey?10:1;i=clamp((i??TM().nearest(B.xs(),(B.view[0]+B.view[1])/2))+(e.key==='ArrowRight'?st:-st),0,n-1);
        const x=B.xs()[i];if(x<B.view[0]||x>B.view[1]){const w=B.view[1]-B.view[0];B.zoom(x-w/2,x+w/2);}B.point(i,'tl');}
      else if(e.key==='Enter'&&i!=null){e.preventDefault();B.open(B.d.mid[i]);}
      else if(e.key==='+'||e.key==='='){e.preventDefault();B.scale(1/1.8);}else if(e.key==='-'){e.preventDefault();B.scale(1.8);}else if(e.key==='0'){e.preventDefault();B.reset();}
    });
    // navigatore: trascina la finestra per spostarti, altrove per scegliere un tratto nuovo
    nav.addEventListener('pointerdown',e=>{
      if(!B.d?.ok||!nav.toV)return;const r=nav.getBoundingClientRect(),px=(e.clientX-r.left)*(W/(r.width||W)),v=nav.toV(px);
      dragFrom={v,view:[...B.view],inside:v>=B.view[0]&&v<=B.view[1]};capture(nav,e);
    });
    nav.addEventListener('pointermove',e=>{
      if(!dragFrom)return;const r=nav.getBoundingClientRect(),v=nav.toV((e.clientX-r.left)*(W/(r.width||W)));
      if(dragFrom.inside){const dv=v-dragFrom.v;B.zoom(dragFrom.view[0]+dv,dragFrom.view[1]+dv,{animate:false});}
      else if(Math.abs(v-dragFrom.v)>(B.full()[1]-B.full()[0])*.005)B.zoom(dragFrom.v,v,{animate:false});
    });
    nav.addEventListener('pointerup',e=>{
      if(!dragFrom)return;const r=nav.getBoundingClientRect(),v=nav.toV((e.clientX-r.left)*(W/(r.width||W))),f=dragFrom;dragFrom=null;
      if(!f.inside&&Math.abs(v-f.v)<=(B.full()[1]-B.full()[0])*.005){const w=B.view[1]-B.view[0];B.zoom(v-w/2,v+w/2);}else B.emit('range');
    });
    nav.addEventListener('dblclick',()=>B.reset());
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>{const w=Math.round(stage.clientWidth);if(w&&w!==W){W=w;draw();}}).observe(stage);
    B.listen(what=>{
      if(what==='data'){if(!B.d?.ok)return;W=Math.round(stage.clientWidth)||W;chips();build();
        hint.textContent=`Trascina sul grafico per ingrandire un tratto, doppio clic per tornare a tutto il viaggio. ${root.matchMedia?.('(pointer: coarse)').matches?`Tocca un punto e poi «${B.openButton}».`:`Un clic: ${B.openLabel} in quel punto.`} Le strisce oblique sono tratti senza dati.`;}
      else if(what==='view'||what==='axis')draw();
      else if(what==='cursor')cursor();
    });
    return {el,redraw(){const w=Math.round(stage.clientWidth);if(w){W=w;draw();}}};
  }

  // ============================ grafici congiunti: base comune ===========================================================================
  /** Grafico «svg.chart» che la griglia dimensiona (redraw(w, h)); `paint(svg, w, h, still)` disegna, ritorna il gestore del puntatore. */
  function sized(B,cls,paint,{w0=420,h0=240}={}){
    const svg=S('svg',{class:`chart tc-chart ${cls}`,role:'img'}),box=H('div.tc-wrap',svg),tip=tipFor(box);let size=[w0,h0],hover=null,real=false,animUntil=0;
    svg.setAttribute('data-grid-still','');
    const draw=(still)=>{const [w,hh]=size;svg.setAttribute('viewBox',`0 0 ${w} ${hh}`);svg.replaceChildren();if(!B.d?.ok){hover=null;return;}hover=paint(svg,w,hh,still||B.reduced())||null;};
    svg.redraw=(w,hh,{still=false}={})=>{
      if(real&&svg.drawn===`${w}x${hh}`)return;svg.drawn=`${w}x${hh}`;size=[w,hh];
      const now=performance.now();if(!real){real=true;animUntil=now+900;}
      draw(still&&now>animUntil);
    };
    const pos=e=>{const r=svg.getBoundingClientRect();return [(e.clientX-r.left)*(size[0]/(r.width||size[0])),(e.clientY-r.top)*(size[1]/(r.height||size[1])),e.clientX-box.getBoundingClientRect().left,e.clientY-box.getBoundingClientRect().top];};
    svg.addEventListener('pointermove',e=>{const h=hover?.(...pos(e));if(h)tip.show(h.x,h.y,h.lines);else tip.hide();});
    svg.addEventListener('pointerleave',()=>{tip.hide();hover?.(null);});
    svg.addEventListener('click',e=>{const h=hover?.(...pos(e));if(h?.t!=null)B.open(h.t);});
    return {svg,box,tip,refresh(){draw(!real);if(real){animUntil=performance.now()+600;svg.drawn=`${size[0]}x${size[1]}`;}},still(){svg.drawn='';draw(true);svg.drawn=`${size[0]}x${size[1]}`;}};
  }
  function axesXY(svg,{w,hh,pad,x,y,xr,yr,xf,yf,xt=5,yt=4}){
    for(const v of TM().ticks(yr[0],yr[1],yt)){if(v<yr[0]-1e-9||v>yr[1]+1e-9)continue;svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},yf(v)));}
    for(const v of TM().ticks(xr[0],xr[1],xt)){if(v<xr[0]-1e-9||v>xr[1]+1e-9)continue;svg.append(S('text',{x:x(v),y:hh-5,'text-anchor':'middle'},xf(v)));}
  }

  // ---- marce: giri × velocità -------------------------------------------------------------------------------------------------------------
  function gearsCard(B){
    const legend=H('div.tc-legend'),foot=H('p.b-foot');let pts=[],ratios=[],scale=null,hl=null;
    const c=sized(B,'tc-scatter',(svg,w,hh,still)=>{
      const s=B.samples().filter(r=>fin(r.speed)&&fin(r.rpm)&&r.rpm>=500);hl=null;
      svg.setAttribute('aria-label','Giri del motore rispetto alla velocità, un colore per marcia');
      if(s.length<10){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Pochi dati in questo tratto.'));pts=[];return null;}
      const pad={l:44,r:12,t:10,b:22},xmax=Math.max(60,...s.map(r=>r.speed))*1.04,ymax=Math.max(2500,...s.map(r=>r.rpm))*1.04;
      const x=v=>pad.l+v/xmax*(w-pad.l-pad.r),y=v=>hh-pad.b-v/ymax*(hh-pad.t-pad.b);scale={x,y};
      axesXY(svg,{w,hh,pad,x,y,xr:[0,xmax],yr:[0,ymax],xf:v=>`${num(v)} km/h`,yf:v=>num(v)});
      for(const r of ratios){const sp=Math.min(xmax,r.ratio*ymax/1000);svg.append(S('line',{class:'tc-ratio',x1:x(0),y1:y(0),x2:x(sp),y2:y(sp/r.ratio*1000),style:`stroke:${gearColor(r.gear)}`}));}
      const g=S('g',{class:still?'':'tc-pop'});
      pts=s.map((r,i)=>{const px=x(r.speed),py=y(r.rpm);g.append(S('circle',{cx:px.toFixed(1),cy:py.toFixed(1),r:2.6,class:'tc-pt',style:`fill:${fin(r.gear)?gearColor(r.gear):'var(--faint)'};--d:${(i/s.length*900).toFixed(0)}ms`}));return [px,py,r];});
      svg.append(g);hl=S('circle',{r:6,class:'tc-hl',cx:0,cy:0,visibility:'hidden'});svg.append(hl);
      return (px,py,bx,by)=>{
        if(px==null){B.point(null,'gears');return null;}
        let best=null,bd=18*18;for(const p of pts){const dd=(p[0]-px)**2+(p[1]-py)**2;if(dd<bd){bd=dd;best=p;}}
        if(!best){hl.setAttribute('visibility','hidden');return null;}
        hl.setAttribute('cx',best[0]);hl.setAttribute('cy',best[1]);hl.setAttribute('visibility','visible');B.pointAt(best[2].t,'gears');
        const r=best[2];return {x:bx,y:by,t:r.t,lines:[`${num(r.speed)} km/h · ${num(r.rpm)} giri`,fin(r.gear)?`${r.gear}ª marcia · ${TM().clock(r.t)}`:TM().clock(r.t),`clic: ${B.openLabel}`]};
      };
    });
    function legendDraw(){
      const s=B.samples();ratios=TM().gearRatios(s);const tot=ratios.reduce((a,r)=>a+r.s,0);
      legend.replaceChildren(...ratios.map(r=>H('span.tc-legend__i',H('i',{style:{background:gearColor(r.gear)}}),H('strong',`${r.gear}ª`),` ${num(r.ratio,1)} km/h ogni 1000 giri · ${pct(tot?r.s/tot:0)}`)));
      foot.textContent=`${rangeText(B)}. Ogni marcia è una retta: più è bassa, più la marcia è lunga. Marcia rilevata dalla centralina dal rapporto giri/velocità.`;
    }
    B.listen(what=>{
      if(what==='data'||what==='range'){legendDraw();c.refresh();}
      else if(what==='cursor'&&B.from!=='gears'&&scale&&pts.length){const t=B.cursor!=null?B.d.mid[B.cursor]:null;let best=null,bd=Infinity;if(t!=null)for(const p of pts){const dd=Math.abs(p[2].t-t);if(dd<bd){bd=dd;best=p;}}
        if(best&&bd<=Math.max(5000,B.d.bucket)){hl.setAttribute('cx',best[0]);hl.setAttribute('cy',best[1]);hl.setAttribute('visibility','visible');}else hl?.setAttribute('visibility','hidden');}
    });
    return {title:'Marce: giri e velocità',icon:'gauge',about:'Ogni punto è un secondo di guida, colorato per marcia: si vedono i rapporti del cambio',body:[c.box,legend,foot]};
  }

  // ---- mappa del motore ---------------------------------------------------------------------------------------------------------------------
  function engineCard(B){
    let mode='time';const foot=H('p.b-foot'),scaleBox=H('div.tc-ramp');
    const seg=B.seg([['time','Tempo'],['fuel','Consumo']],mode,v=>{mode=v;c.refresh();ramp();});
    let map=null;
    const c=sized(B,'tc-heat',(svg,w,hh,still)=>{
      map=TM().engineMap(B.samples());svg.setAttribute('aria-label','Mappa del motore: giri in orizzontale, coppia in verticale');
      if(!map){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Coppia non registrata in questo tratto.'));return null;}
      const pad={l:46,r:10,t:10,b:22},xr=map.rpm,yr=[Math.min(0,map.nm[0]),map.nm[1]];
      const x=v=>pad.l+(v-xr[0])/(xr[1]-xr[0])*(w-pad.l-pad.r),y=v=>hh-pad.b-(v-yr[0])/(yr[1]-yr[0])*(hh-pad.t-pad.b);
      axesXY(svg,{w,hh,pad,x,y,xr,yr,xf:v=>num(v),yf:v=>`${num(v)} Nm`});
      if(yr[0]<0)svg.append(S('line',{class:'zero',x1:pad.l,x2:w-pad.r,y1:y(0),y2:y(0)}));
      const cw=x(xr[0]+map.rpmStep)-x(xr[0]),ch=y(yr[0])-y(yr[0]+map.nmStep),g=S('g',{class:still?'':'tc-fade'});
      const cells=map.cells.map(cl=>{const k=mode==='time'?Math.sqrt(cl.s/map.maxS):cl.fuel!=null&&map.maxFuel?cl.fuel/map.maxFuel:0;const r=S('rect',{x:x(cl.rpm)+.5,y:y(cl.nm+map.nmStep)+.5,width:Math.max(1,cw-1),height:Math.max(1,ch-1),rx:2,class:'tc-cell',style:`fill:var(${mode==='time'?'--chart-1':'--chart-3'});fill-opacity:${(.12+.88*k).toFixed(2)}`});g.append(r);return [r,cl];});
      svg.append(g);
      return (px,py,bx,by)=>{
        if(px==null)return null;const hit=cells.find(([r])=>{const rx=+r.getAttribute('x'),ry=+r.getAttribute('y');return px>=rx&&px<=rx+cw&&py>=ry&&py<=ry+ch;});
        if(!hit)return null;const cl=hit[1];
        return {x:bx,y:by,lines:[`${num(cl.rpm)}–${num(cl.rpm+map.rpmStep)} giri · ${num(cl.nm)}–${num(cl.nm+map.nmStep)} Nm`,`${dur(cl.s)} in questa zona`,cl.fuel!=null?`consumo medio ${num(cl.fuel,1)} L/h`:'consumo non stimato']};
      };
    });
    function ramp(){scaleBox.replaceChildren(H('span',mode==='time'?'poco tempo':'consuma poco'),H('i',{class:mode==='time'?'is-time':'is-fuel'}),H('span',mode==='time'?'molto tempo':'consuma molto'));
      foot.textContent=`${rangeText(B)}. Dove lavora il motore: giri in orizzontale, coppia in verticale. Coppia dalla centralina (0x208), consumo stimato dal modello del viaggio.`;}
    B.listen(what=>{if(what==='data'||what==='range'){ramp();c.refresh();}});
    return {title:'Mappa del motore',icon:'gauge',about:'Giri × coppia: dove lavora il motore, per tempo o per consumo',body:[H('div.tc-row',seg),c.box,scaleBox,foot]};
  }

  // ---- consumo per fascia di velocità ------------------------------------------------------------------------------------------------------------
  function bandsCard(B){
    const foot=H('p.b-foot');
    const c=sized(B,'tc-bars',(svg,w,hh,still)=>{
      const bands=TM().speedBands(B.samples());svg.setAttribute('aria-label','Consumo medio per fascia di velocità');
      if(!bands.some(b=>b.l100!=null)){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Consumo non stimato in questo tratto.'));return null;}
      const pad={l:40,r:8,t:18,b:40},top=TM().extent([bands.map(b=>b.l100)],{zero:true})[1],plotH=hh-pad.t-pad.b,step=(w-pad.l-pad.r)/bands.length,bw=Math.min(46,step*.62);
      const y=v=>hh-pad.b-v/top*plotH;
      for(const v of TM().ticks(0,top,3))svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},num(v,top<10?1:0)));
      const rects=bands.map((b,i)=>{
        const bx=pad.l+i*step+(step-bw)/2,label=b.to===Infinity?`${b.from}+`:`${b.from}–${b.to}`;
        if(b.l100!=null){const bh=Math.max(1,b.l100/top*plotH);svg.append(S('rect',{class:`tc-bar${still?' is-still':''}`,x:bx,y:y(b.l100),width:bw,height:bh,rx:4,style:`--i:${i}`}),S('text',{class:'tc-val',x:bx+bw/2,y:y(b.l100)-5,'text-anchor':'middle'},num(b.l100,1)));}
        else svg.append(S('rect',{class:'tc-bar tc-bar--none',x:bx,y:hh-pad.b-2,width:bw,height:2,rx:1}));
        svg.append(S('rect',{class:'tc-share',x:bx,y:hh-pad.b+6,width:Math.max(1,bw*b.share/Math.max(...bands.map(q=>q.share),.01)),height:4,rx:2}),S('text',{x:bx+bw/2,y:hh-6,'text-anchor':'middle'},label));
        return [bx,b];
      });
      return (px,py,bx2,by)=>{if(px==null)return null;const hit=rects.find(([bx])=>px>=bx-4&&px<=bx+bw+4);if(!hit)return null;const b=hit[1];
        return {x:bx2,y:by,lines:[`${b.to===Infinity?`oltre ${b.from}`:`${b.from}–${b.to}`} km/h`,b.l100!=null?`${num(b.l100,1)} L/100 km`:'tratto troppo corto per il consumo',`${dur(b.s)} · ${num(b.km,1)} km · ${pct(b.share)} del tempo`]};};
    });
    B.listen(what=>{if(what==='data'||what==='range'){foot.textContent=`${rangeText(B)}. Barre: litri per 100 km in ogni fascia di velocità (km/h, sotto); la riga sottile è il tempo passato in quella fascia. Consumo stimato.`;c.refresh();}});
    return {title:'Consumo per velocità',icon:'fuel',about:'Litri per 100 km in ogni fascia di velocità, con il tempo passato lì',body:[c.box,foot]};
  }

  // ---- distribuzioni ------------------------------------------------------------------------------------------------------------------------------------
  const DIST={speed:['Velocità','km/h','--chart-1',0],rpm:['Giri','giri/min','--chart-5',0],pedal:['Acceleratore','%','--chart-2',0],brake:['Freno','bar','--chart-4',0],gear:['Marcia','','--chart-3',0]};
  function distCard(B){
    let key='speed';const foot=H('p.b-foot');
    const seg=B.seg(Object.entries(DIST).map(([k,v])=>[k,v[0]]),key,v=>{key=v;c.refresh();text();});
    const c=sized(B,'tc-bars',(svg,w,hh,still)=>{
      const s=B.samples(),[name,unit,color]=DIST[key],edges=TM().edgesFor(key,s),{bins,total}=TM().histogram(key==='brake'?s.filter(r=>fin(r.brake)&&r.brake>=2):s,key,edges);
      svg.setAttribute('aria-label',`Distribuzione del tempo per ${name.toLowerCase()}`);
      if(!total){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},`Nessun dato di ${name.toLowerCase()} qui.`));return null;}
      const pad={l:36,r:8,t:14,b:22},top=Math.max(...bins.map(b=>b.share))*1.12,step=(w-pad.l-pad.r)/bins.length,bw=Math.max(3,step-3),y=v=>hh-pad.b-v/top*(hh-pad.t-pad.b);
      for(const v of TM().ticks(0,top,3))svg.append(S('line',{class:'grid',x1:pad.l,x2:w-pad.r,y1:y(v),y2:y(v)}),S('text',{x:pad.l-6,y:y(v)+3,'text-anchor':'end'},pct(v)));
      const every=Math.max(1,Math.ceil(bins.length/Math.max(2,Math.floor((w-pad.l)/48))));
      const lab=b=>key==='gear'?`${b.from}ª`:b.to>=399||b.to===100.01?`${num(b.from)}+`:num(b.from);
      bins.forEach((b,i)=>{const bx=pad.l+i*step+1.5,bh=Math.max(0,b.share/top*(hh-pad.t-pad.b));
        svg.append(S('rect',{class:`tc-bar${still?' is-still':''}`,x:bx,y:hh-pad.b-bh,width:bw,height:bh,rx:Math.min(4,bw/2),style:`--i:${i};fill:${key==='gear'?gearColor(b.from):`var(${color})`}`}));
        if(i%every===0)svg.append(S('text',{x:bx+(key==='gear'?bw/2:0),y:hh-6,'text-anchor':key==='gear'?'middle':'start'},lab(b)));});
      if(key!=='gear'){const med=TM().quantile(s,key,.5);if(fin(med)){const k=bins.findIndex(b=>med>=b.from&&med<b.to),f=k<0?1:(med-bins[k].from)/((bins[k].to-bins[k].from)||1),mx=pad.l+(k<0?bins.length:k+f)*step;
        svg.append(S('line',{class:'tc-med',x1:mx,x2:mx,y1:pad.t-6,y2:hh-pad.b}),S('text',{class:'tc-val',x:Math.min(w-pad.r,mx+4),y:pad.t,'text-anchor':mx>w*.7?'end':'start'},`metà del tempo sotto ${num(med,0)} ${unit}`));}}
      return (px,py,bx2,by)=>{if(px==null)return null;const i=Math.floor((px-pad.l)/step);const b=bins[i];if(!b)return null;
        return {x:bx2,y:by,lines:[key==='gear'?`${b.from}ª marcia`:`${lab(b)}${b.to<399&&b.to!==100.01?`–${num(b.to)}`:''} ${unit}`,`${pct(b.share)} del tempo · ${dur(b.s)}`]};};
    });
    function text(){const [name]=DIST[key];foot.textContent=`${rangeText(B)}. Quanto tempo a ogni ${key==='gear'?'marcia':`valore di ${name.toLowerCase()}`}${key==='brake'?' (solo mentre si frena)':''}.`;}
    B.listen(what=>{if(what==='data'||what==='range'){text();c.refresh();}});
    return {title:'Distribuzioni',icon:'chart',about:'Quanto tempo a ogni velocità, regime, pressione dei pedali e marcia',body:[H('div.tc-row',seg),c.box,foot]};
  }

  // ---- salite e consumo -----------------------------------------------------------------------------------------------------------------------------
  function climbCard(B){
    const foot=H('p.b-foot');let cross=null,xOf=null;
    const c=sized(B,'tc-climb',(svg,w,hh,still)=>{
      const d=B.d,alt=d.lanes.altitude?.mean,km=d.km;svg.setAttribute('aria-label','Profilo della quota lungo la strada, colorato dal consumo');
      if(!alt||!km){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Quota non registrata in questo viaggio.'));return null;}
      const r=B.range(),idx=[...alt.keys()].filter(i=>fin(alt[i])&&(!r||(d.mid[i]>=r[0]&&d.mid[i]<=r[1])));
      if(idx.length<3){svg.append(S('text',{x:w/2,y:hh/2,'text-anchor':'middle'},'Pochi dati in questo tratto.'));return null;}
      const pad={l:44,r:10,t:10,b:22},xr=[km[idx[0]],Math.max(km[idx[idx.length-1]],km[idx[0]]+.01)],yr=TM().extent([idx.map(i=>alt[i])])||[0,1],fuel=d.lanes.fuel?.mean,fmax=Math.max(1,...idx.map(i=>fuel?.[i]).filter(fin));
      const x=v=>pad.l+(v-xr[0])/(xr[1]-xr[0])*(w-pad.l-pad.r),y=v=>hh-pad.b-(v-yr[0])/(yr[1]-yr[0])*(hh-pad.t-pad.b);xOf=i=>x(km[i]);
      axesXY(svg,{w,hh,pad,x,y,xr,yr,xf:v=>`${num(v,xr[1]-xr[0]<3?1:0)} km`,yf:v=>`${num(v)} m`});
      const g=S('g',{class:still?'':'tc-fade'});
      for(let k=1;k<idx.length;k++){const i0=idx[k-1],i1=idx[k];if(i1-i0>3)continue;const f=fuel?.[i1],o=fin(f)?.15+.85*f/fmax:.08;
        g.append(S('path',{d:`M${x(km[i0]).toFixed(1)} ${y(alt[i0]).toFixed(1)}L${x(km[i1]).toFixed(1)} ${y(alt[i1]).toFixed(1)}L${x(km[i1]).toFixed(1)} ${hh-pad.b}L${x(km[i0]).toFixed(1)} ${hh-pad.b}Z`,class:'tc-climb__f',style:`fill-opacity:${o.toFixed(2)}`}));}
      const segs=[];let cur=null,prev=null;for(const i of idx){if(prev==null||i-prev>3){cur=[];segs.push(cur);}cur.push([x(km[i]),y(alt[i])]);prev=i;}
      g.append(S('path',{class:'tc-climb__l',d:segs.filter(s=>s.length>1).map(path).join('')}));svg.append(g);
      cross=S('line',{class:'tc-cross',y1:pad.t,y2:hh-pad.b,x1:0,x2:0,visibility:'hidden'});svg.append(cross);
      return (px,py,bx,by)=>{
        if(px==null){B.point(null,'climb');cross.setAttribute('visibility','hidden');return null;}
        const v=xr[0]+(px-pad.l)/(w-pad.l-pad.r)*(xr[1]-xr[0]);let best=idx[0];for(const i of idx)if(Math.abs(km[i]-v)<Math.abs(km[best]-v))best=i;
        cross.setAttribute('x1',x(km[best]));cross.setAttribute('x2',x(km[best]));cross.setAttribute('visibility','visible');B.point(best,'climb');
        return {x:bx,y:by,t:d.mid[best],lines:[`${num(alt[best])} m · km ${num(km[best],1)}`,fin(fuel?.[best])?`${num(fuel[best],1)} L/h${fin(d.l100?.[best])?` · ${num(d.l100[best],1)} L/100 km`:''}`:'consumo non stimato',`${TM().clock(d.mid[best])} · clic: ${B.openLabel}`]};
      };
    });
    B.listen(what=>{
      if(what==='data'||what==='range'){foot.textContent=`${rangeText(B)}. Profilo della quota GPS lungo la strada; più è scuro sotto la linea, più il motore consumava in quel punto (stima).`;c.refresh();}
      else if(what==='cursor'&&B.from!=='climb'&&cross&&xOf){const i=B.cursor;const px=i!=null&&B.d.km&&fin(B.d.lanes.altitude?.mean[i])?xOf(i):null;if(px!=null){cross.setAttribute('x1',px);cross.setAttribute('x2',px);}cross.setAttribute('visibility',px!=null&&px>=0?'visible':'hidden');}
    });
    return {title:'Salite e consumo',icon:'route',about:'Profilo della quota lungo la strada, colorato da quanto consumava il motore',body:[c.box,foot]};
  }

  // ---- il tratto in numeri -------------------------------------------------------------------------------------------------------------------------
  function rangeCard(B){
    const list=H('dl.dl.kv.b-kv'),title=H('p.tc-range__t'),reset=H('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>B.reset()},'Tutto il viaggio');
    function draw(){
      const d=B.d;if(!d?.ok)return;const r=B.range()||[0,d.duration],ix=[...d.mid.keys()].filter(i=>d.mid[i]>=r[0]&&d.mid[i]<=r[1]),L=d.lanes;
      const mean=a=>{const v=ix.map(i=>a?.[i]).filter(fin);return v.length?v.reduce((x,y)=>x+y,0)/v.length:null;},max=a=>{const v=ix.map(i=>a?.[i]).filter(fin);return v.length?Math.max(...v):null;};
      const km=d.km&&ix.length?d.km[ix[ix.length-1]]-(ix[0]?d.km[ix[0]-1]:0):null,l=ix.reduce((a,i)=>a+(fin(L.fuel?.mean[i])?L.fuel.mean[i]*d.bucket/3.6e6:0),0);
      const over=(d.over||[]).reduce((a,o)=>a+ix.filter(i=>i>=o.from&&i<=o.to).length,0)*d.bucket/1000;
      const gears=TM().gearRatios(B.samples()),top=gears.reduce((a,g)=>!a||g.s>a.s?g:a,null);
      title.textContent=B.range()?`Dal minuto ${TM().clock(r[0])} al ${TM().clock(r[1])}`:'Tutto il viaggio: trascina sulla cronologia per scegliere un tratto';reset.hidden=!B.range();
      const rows=[['Durata',dur((r[1]-r[0])/1000)],['Distanza',km!=null?`${num(km,km<10?2:1)} km`:'—'],['Velocità media',L.speed?`${num(mean(L.speed.mean),0)} km/h`:'—'],['Velocità massima',L.speed?`${num(max(L.speed.max),0)} km/h`:'—'],
        ['Giri medi',L.rpm?num(mean(L.rpm.mean),0):'—'],['Consumo',km>.2&&l?`${num(l/km*100,1)} L/100 km`:'—'],['Litri (stima)',l?`${num(l,2)} L`:'—'],['Freno, picco',L.brake?`${num(max(L.brake.max),0)} bar`:'—'],
        ['Oltre il limite',d.over?dur(over):'—'],['Marcia più usata',top?`${top.gear}ª`:'—']];
      list.replaceChildren(...rows.map(([k,v])=>H('div',H('dt',k),H('dd',v))));
    }
    B.listen(what=>{if(what==='data'||what==='range')draw();});
    return {title:'Il tratto in numeri',icon:'list',about:'Durata, distanza, medie e consumo del tratto ingrandito',body:[H('div.tc-row.tc-range',title,reset),list]};
  }

  const CARDS={gears:gearsCard,engine:engineCard,bands:bandsCard,dist:distCard,climb:climbCard,range:rangeCard};
  /** Corpo di un grafico del tavolo: {title, icon, about, body:[nodi]} (la cronologia ha il suo `timeline`). */
  const card=(B,id)=>CARDS[id](B);
  const api={board,timeline,card,CARDS,LANES,DEFAULT_ON};
  root.WaveTripCharts=api;
})(globalThis);
