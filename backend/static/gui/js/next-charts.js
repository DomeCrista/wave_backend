/* WAVE Next — grafici SVG senza librerie: linee/aree, barre, anello, quadrante (tachimetro/contagiri), percorso. Il colore viene dai token CSS.
   Linee, barre e storico scorrevole si ridisegnano alla misura vera della scheda con svg.redraw(larghezza, altezza) (GUI-068): il testo resta sempre a 10 px. */
(function(root){
  'use strict';
  const NS='http://www.w3.org/2000/svg';
  const el=(tag,attrs={},...kids)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))if(v!=null)n.setAttribute(k,v);for(const k of kids)if(k)n.append(k);return n;};
  const N=()=>root.WaveNext;
  /** Valori «belli» per l'asse: massimo arrotondato e 3-4 tacche. */
  function niceMax(max){
    if(!(max>0))return 1;const p=Math.pow(10,Math.floor(Math.log10(max))),f=max/p;
    return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p;
  }
  /** Passo «bello» (1, 2, 2,5, 5, 10 × 10^n) per dividere un intervallo in circa `ticks` parti. */
  function niceStep(raw){
    if(!(raw>0))return 1;const p=Math.pow(10,Math.floor(Math.log10(raw))),f=raw/p;
    return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p;
  }
  /** Linee e area su più serie con vuoti (null). La scala segue i dati: parte da 0 se sono tutti positivi, altrimenti include i valori negativi
   *  con la riga dello zero in evidenza. Passando il puntatore sopra il grafico compare un cursore con il valore. series:[{values,proj,fill,color,dot}] */
  function lineChart({series,labels=[],height=150,width=320,unit=(v)=>String(Math.round(v)),max,min,tick=4,xEvery,pad={l:34,r:6,t:8,b:20},hover=true,valueLabel}){
    const all=series.flatMap(s=>s.values).filter(v=>v!=null);
    const lo=all.length?Math.min(...all):0,hi=all.length?Math.max(...all):1;
    let top,bot;
    if(min==null&&lo>=0){bot=0;top=max??niceMax(hi*1.05);}
    else{
      const base=min!=null?min:lo,span=Math.max((max??hi)-base,1e-9),step=niceStep(span*1.08/tick);
      bot=min!=null?min:Math.floor(base/step)*step;top=max??Math.max(Math.ceil(hi/step)*step,bot+step*tick);
      if(hi<=0&&max==null)top=0;
    }
    if(top===bot)top=bot+1;
    pad={...pad,l:Math.max(pad.l,Math.max(String(unit(top)).length,String(unit(bot)).length)*5.4+10)};
    const w=width-pad.l-pad.r,hh=height-pad.t-pad.b,n=Math.max(...series.map(s=>s.values.length),1);
    const x=i=>pad.l+(n===1?w/2:i*(w/(n-1))),y=v=>pad.t+hh-((v-bot)/(top-bot))*hh;
    const svg=el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',role:'img','aria-label':'Grafico'});
    for(let k=0;k<=tick;k++){const v=bot+(top-bot)*k/tick,py=y(v);svg.append(el('line',{class:'grid',x1:pad.l,x2:width-pad.r,y1:py,y2:py}),el('text',{x:pad.l-6,y:py+3,'text-anchor':'end'},unit(Math.abs(v)<(top-bot)*1e-9?0:v)));}
    if(bot<0&&top>0)svg.append(el('line',{class:'zero',x1:pad.l,x2:width-pad.r,y1:y(0),y2:y(0)}));
    const every=xEvery||Math.max(1,Math.ceil(n/6));
    labels.forEach((t,i)=>{if(i%every===0||i===n-1)svg.append(el('text',{x:x(i),y:height-5,'text-anchor':i===0?'start':i===n-1?'end':'middle'},t));});
    const grad=`g${Math.random().toString(36).slice(2,8)}`,base0=y(Math.max(bot,Math.min(0,top)));
    svg.append(el('defs',{},el('linearGradient',{id:grad,x1:0,x2:0,y1:0,y2:1},el('stop',{offset:'0','stop-color':'var(--chart-1)','stop-opacity':'.28'}),el('stop',{offset:'1','stop-color':'var(--chart-1)','stop-opacity':'0'}))));
    for(const s of series){
      let seg=[];const segs=[seg];
      s.values.forEach((v,i)=>{if(v==null){if(seg.length){seg=[];segs.push(seg);}}else seg.push([x(i),y(v)]);});
      for(const pts of segs.filter(q=>q.length>1)){
        const d=pts.map((q,i)=>`${i?'L':'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('');
        if(s.fill)svg.append(el('path',{class:'area',d:`${d}L${pts[pts.length-1][0].toFixed(1)} ${base0.toFixed(1)}L${pts[0][0].toFixed(1)} ${base0.toFixed(1)}Z`,fill:s.color?s.color:`url(#${grad})`,'fill-opacity':s.color?.14:1}));
        const len=Math.ceil(pts.reduce((a,q,i)=>i?a+Math.hypot(q[0]-pts[i-1][0],q[1]-pts[i-1][1]):0,0))+4;
        svg.append(el('path',{class:`line${s.proj?' line--proj':''}`,d,style:`--len:${len}${s.color?`;stroke:${s.color}`:''}`}));
      }
      if(s.dot!=null&&s.values[s.dot]!=null)svg.append(el('circle',{class:'pt',cx:x(s.dot),cy:y(s.values[s.dot]),r:4.5,style:s.color?`stroke:${s.color}`:''}));
    }
    if(hover&&n>1){
      const g=el('g',{class:'hover',style:'display:none;pointer-events:none'}),vl=el('line',{y1:pad.t,y2:pad.t+hh,class:'cross'}),dots=series.map(s=>el('circle',{r:4,class:'hdot',style:s.color?`stroke:${s.color}`:''})),
        box=el('rect',{class:'hbox',rx:6,height:20}),txt=el('text',{class:'htxt'});
      g.append(vl,...dots,box,txt);svg.append(g);
      const hit=el('rect',{x:pad.l,y:pad.t,width:w,height:hh,fill:'transparent',style:'cursor:crosshair;touch-action:pan-y'});svg.append(hit);
      const move=e=>{
        const r=hit.ownerSVGElement.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*width,i=Math.max(0,Math.min(n-1,Math.round((px-pad.l)/(w/(n-1)))));
        const main=series.findIndex(s=>!s.proj&&s.values[i]!=null);if(main<0){g.style.display='none';return;}
        g.style.display='';vl.setAttribute('x1',x(i));vl.setAttribute('x2',x(i));
        series.forEach((s,k)=>{if(s.values[i]==null)dots[k].style.display='none';else{dots[k].style.display='';dots[k].setAttribute('cx',x(i));dots[k].setAttribute('cy',y(s.values[i]));}});
        const v=series[main].values[i],t=`${labels[i]!=null?labels[i]+' · ':''}${valueLabel?valueLabel(v):unit(v)}`,tw=t.length*5.6+14,bx=Math.max(pad.l,Math.min(width-pad.r-tw,x(i)-tw/2));
        box.setAttribute('x',bx);box.setAttribute('y',pad.t+2);box.setAttribute('width',tw);txt.setAttribute('x',bx+7);txt.setAttribute('y',pad.t+16);txt.textContent=t;
      };
      hit.addEventListener('pointermove',move);hit.addEventListener('pointerdown',move);hit.addEventListener('pointerleave',()=>{g.style.display='none';});
    }
    return svg;
  }
  /** Barre verticali: bars:[{label,value,proj,hot}] */
  function barChart({bars,height=150,width=320,unit=(v)=>String(Math.round(v)),tick=4,pad={l:34,r:4,t:8,b:20},every}){
    const top=niceMax(Math.max(...bars.map(b=>b.value||0),0)*1.05),w=width-pad.l-pad.r,hh=height-pad.t-pad.b,step=w/Math.max(bars.length,1),bw=Math.max(3,Math.min(26,step*.62));
    const svg=el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',role:'img','aria-label':'Grafico a barre'});
    for(let k=0;k<=tick;k++){const v=top*k/tick,py=pad.t+hh-(v/top)*hh;svg.append(el('line',{class:'grid',x1:pad.l,x2:width-pad.r,y1:py,y2:py}),el('text',{x:pad.l-6,y:py+3,'text-anchor':'end'},unit(v)));}
    const ev=every||Math.max(1,Math.ceil(bars.length/7));
    bars.forEach((b,i)=>{
      const bh=Math.max(0,(b.value||0)/top*hh),bx=pad.l+i*step+(step-bw)/2;
      const r=el('rect',{class:`bar${b.proj?' bar--proj':''}${b.hot?' bar--hot':''}`,x:bx,y:pad.t+hh-bh,width:bw,height:bh,rx:Math.min(4,bw/2),style:`--i:${i}`});
      r.append(el('title',{},`${b.label}: ${unit(b.value||0)}`));svg.append(r);
      if(i%ev===0)svg.append(el('text',{x:bx+bw/2,y:height-5,'text-anchor':'middle'},b.label));
    });
    return svg;
  }
  /** Anello di avanzamento: percent 0-100, il colore arriva dalla classe/var. */
  function ring({percent,size=84,stroke=9,color='var(--accent)',label}){
    const r=(size-stroke)/2,c=2*Math.PI*r,p=Math.max(0,Math.min(100,percent??0));
    const svg=el('svg',{viewBox:`0 0 ${size} ${size}`,class:'chart',width:size,height:size,role:'img','aria-label':label||'Avanzamento'},
      el('circle',{class:'ring-bg',cx:size/2,cy:size/2,r,'stroke-width':stroke}),
      el('circle',{class:'ring',cx:size/2,cy:size/2,r,'stroke-width':stroke,stroke:color,'stroke-dasharray':c,'stroke-dashoffset':c,transform:`rotate(-90 ${size/2} ${size/2})`}));
    const arc=svg.querySelector('.ring');requestAnimationFrame(()=>requestAnimationFrame(()=>arc.setAttribute('stroke-dashoffset',c*(1-p/100))));
    svg.setPercent=v=>arc.setAttribute('stroke-dashoffset',c*(1-Math.max(0,Math.min(100,v??0))/100));
    return svg;
  }
  /** Quadrante da cruscotto (270°): arco di fondo, arco del valore con scorrimento fluido, tacche e numeri.
   *  Il valore si aggiorna con svg.set(v); senza dato (null) l'arco si spegne e il numero diventa «—». */
  function dial({max=240,ticks=[0,40,80,120,160,200,240],unit='km/h',size=240,warnFrom,label,big=true,format=v=>String(Math.round(v)),tickLabel=t=>String(t)}){
    const cx=size/2,cy=size/2,r=size*.40,start=225,sweep=270,len=2*Math.PI*r*(sweep/360);
    const pol=(deg,rad)=>{const a=(deg-90)*Math.PI/180;return [cx+rad*Math.cos(a),cy+rad*Math.sin(a)];};
    const arcPath=(from,to,rad)=>{const [x1,y1]=pol(from,rad),[x2,y2]=pol(to,rad);return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${rad} ${rad} 0 ${to-from>180?1:0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;};
    const svg=el('svg',{viewBox:`0 0 ${size} ${size}`,class:'chart dial',role:'img','aria-label':label||'Quadrante'});
    svg.append(el('path',{d:arcPath(start,start+sweep,r),fill:'none',stroke:'var(--surface-3)','stroke-width':size*.055,'stroke-linecap':'round'}));
    if(warnFrom!=null)svg.append(el('path',{d:arcPath(start+sweep*warnFrom/max,start+sweep,r),fill:'none',stroke:'var(--bad)','stroke-width':size*.055,'stroke-linecap':'round',opacity:.35}));
    const val=el('path',{d:arcPath(start,start+sweep,r),fill:'none',stroke:'var(--accent)','stroke-width':size*.055,'stroke-linecap':'round','stroke-dasharray':`${len} ${len*2}`,'stroke-dashoffset':len,style:'transition:stroke-dashoffset .6s cubic-bezier(.22,1,.36,1),stroke .3s'});
    svg.append(val);
    for(const t of ticks){const a=start+sweep*t/max,[x1,y1]=pol(a,r+size*.065),[x2,y2]=pol(a,r+size*.095),[tx,ty]=pol(a,r+size*.145);
      svg.append(el('line',{x1,y1,x2,y2,stroke:'var(--faint)','stroke-width':1.5,'stroke-linecap':'round'}),el('text',{x:tx,y:ty+3,'text-anchor':'middle'},tickLabel(t)));}
    const num=el('text',{x:cx,y:cy+size*.06,'text-anchor':'middle',style:`font:600 ${size*(big?.30:.22)}px var(--display);fill:var(--text);font-variant-numeric:tabular-nums`},'—');
    const cap=el('text',{x:cx,y:cy+size*.17,'text-anchor':'middle',style:`font:600 ${size*.06}px var(--font);fill:var(--muted)`},unit);
    svg.append(num,cap);
    svg.set=(v,{fresh=true}={})=>{
      const ok=v!=null&&Number.isFinite(v);
      num.textContent=ok?format(v):'—';num.style.opacity=ok&&fresh?'1':'.45';
      val.setAttribute('stroke-dashoffset',ok?len*(1-Math.max(0,Math.min(1,v/max))):len);
      val.setAttribute('stroke',warnFrom!=null&&ok&&v>=warnFrom?'var(--bad)':'var(--accent)');
    };
    return svg;
  }
  /** Percorso GPS adattato in w×h con partenza e arrivo (ripiego quando la mappa non c'è). */
  function routeSvg(paths,{width=320,height=200}={}){
    const shape=root.WaveAppModel.routePath(paths,width,height,16);if(!shape)return null;
    const svg=el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',role:'img','aria-label':'Percorso del viaggio'});
    svg.append(el('path',{d:shape.d,class:'route-line',style:'--len:4000',pathLength:4000}),el('circle',{class:'route-dot--a',cx:shape.start[0],cy:shape.start[1],r:6}),el('circle',{class:'route-dot--b',cx:shape.end[0],cy:shape.end[1],r:6}));
    return svg;
  }
  /** Mini traccia senza assi (per le righe): values con vuoti. */
  function spark(values,{width=96,height=28}={}){
    const all=values.filter(v=>v!=null);if(all.length<2)return el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',width,height});
    const lo=Math.min(...all),hi=Math.max(...all),span=hi-lo||1,n=values.length;
    const pts=values.map((v,i)=>v==null?null:[i*(width/(n-1)),height-3-((v-lo)/span)*(height-6)]).filter(Boolean);
    const d=pts.map((p,i)=>`${i?'L':'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
    return el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',width,height,'aria-hidden':'true'},el('path',{class:'line',d,style:'--len:400;stroke-width:2'}));
  }

  const PALETTE=['var(--chart-1)','var(--chart-2)','var(--chart-3)','var(--chart-4)','var(--chart-5)','var(--chart-6)','var(--chart-7)','var(--chart-8)'];
  const colorOf=i=>PALETTE[i%PALETTE.length];
  /** Barre impilate (una colonna per etichetta). sets:[{label,values,color?}] */
  function stackChart({labels,sets,height=150,width=320,unit=(v)=>String(Math.round(v)),tick=4,pad={l:34,r:4,t:8,b:20},every}){
    const totals=labels.map((_,i)=>sets.reduce((a,s)=>a+(s.values[i]||0),0)),top=niceMax(Math.max(...totals,0)*1.05);
    pad={...pad,l:Math.max(pad.l,String(unit(top)).length*5.4+10)};
    const w=width-pad.l-pad.r,hh=height-pad.t-pad.b,step=w/Math.max(labels.length,1),bw=Math.max(3,Math.min(26,step*.62));
    const svg=el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',role:'img','aria-label':'Grafico a barre impilate'});
    for(let k=0;k<=tick;k++){const v=top*k/tick,py=pad.t+hh-(v/top)*hh;svg.append(el('line',{class:'grid',x1:pad.l,x2:width-pad.r,y1:py,y2:py}),el('text',{x:pad.l-6,y:py+3,'text-anchor':'end'},unit(v)));}
    const ev=every||Math.max(1,Math.ceil(labels.length/7));
    labels.forEach((lab,i)=>{
      let acc=0;const bx=pad.l+i*step+(step-bw)/2;
      sets.forEach((set,si)=>{
        const v=set.values[i]||0;if(!v)return;
        const bh=v/top*hh,r=el('rect',{class:'bar',x:bx,y:pad.t+hh-(acc+v)/top*hh,width:bw,height:bh,rx:1.5,style:`--i:${i};fill:${set.color||colorOf(si)}`});
        r.append(el('title',{},`${lab} · ${set.label}: ${unit(v)}`));svg.append(r);acc+=v;
      });
      if(i%ev===0)svg.append(el('text',{x:bx+bw/2,y:height-5,'text-anchor':'middle'},lab));
    });
    return svg;
  }
  /** Barre affiancate (una per serie in ogni gruppo). sets:[{label,values,color?}] */
  function groupChart({labels,sets,height=150,width=320,unit=(v)=>String(Math.round(v)),tick=4,pad={l:34,r:4,t:8,b:20},every}){
    const top=niceMax(Math.max(...sets.flatMap(q=>q.values.map(v=>v||0)),0)*1.05);
    pad={...pad,l:Math.max(pad.l,String(unit(top)).length*5.4+10)};
    const w=width-pad.l-pad.r,hh=height-pad.t-pad.b,step=w/Math.max(labels.length,1),bw=Math.max(3,Math.min(22,(step*.78)/sets.length));
    const svg=el('svg',{viewBox:`0 0 ${width} ${height}`,class:'chart',role:'img','aria-label':'Grafico a barre affiancate'});
    for(let k=0;k<=tick;k++){const v=top*k/tick,py=pad.t+hh-(v/top)*hh;svg.append(el('line',{class:'grid',x1:pad.l,x2:width-pad.r,y1:py,y2:py}),el('text',{x:pad.l-6,y:py+3,'text-anchor':'end'},unit(v)));}
    const ev=every||Math.max(1,Math.ceil(labels.length/7));
    labels.forEach((lab,i)=>{
      const gx=pad.l+i*step+(step-bw*sets.length)/2;
      sets.forEach((set,si)=>{
        const v=set.values[i]||0,bh=v/top*hh;if(!v)return;
        const r=el('rect',{class:'bar',x:gx+si*bw,y:pad.t+hh-bh,width:bw-2,height:bh,rx:Math.min(4,bw/2),style:`--i:${i};fill:${set.color||colorOf(si)}`});
        r.append(el('title',{},`${lab} · ${set.label}: ${unit(v)}`));svg.append(r);
      });
      if(i%ev===0)svg.append(el('text',{x:gx+bw*sets.length/2,y:height-5,'text-anchor':'middle'},lab));
    });
    return svg;
  }
  /** Ciambella: parts:[{label,value,color?}] con il totale al centro. */
  function donut({parts,size=140,stroke=22,center}){
    const total=parts.reduce((a,p)=>a+(p.value||0),0),r=(size-stroke)/2,c=2*Math.PI*r;
    const svg=el('svg',{viewBox:`0 0 ${size} ${size}`,class:'chart donut',width:size,height:size,role:'img','aria-label':'Ripartizione'});
    svg.append(el('circle',{class:'ring-bg',cx:size/2,cy:size/2,r,'stroke-width':stroke}));
    let off=0;
    parts.forEach((p,i)=>{
      if(!p.value||!total)return;
      const len=p.value/total*c,arc=el('circle',{class:'ring',cx:size/2,cy:size/2,r,'stroke-width':stroke,stroke:p.color||colorOf(i),'stroke-dasharray':`0 ${c}`,'stroke-dashoffset':-off,transform:`rotate(-90 ${size/2} ${size/2})`,'stroke-linecap':'butt'});
      arc.append(el('title',{},`${p.label}: ${p.value}`));svg.append(arc);
      requestAnimationFrame(()=>requestAnimationFrame(()=>arc.setAttribute('stroke-dasharray',`${Math.max(0,len-1.5)} ${c}`)));off+=len;
    });
    if(center!=null)svg.append(el('text',{x:size/2,y:size/2+6,'text-anchor':'middle',style:`font:600 ${size*.2}px var(--display);fill:var(--text)`},String(center)));
    return svg;
  }
  /** Barre orizzontali impilate per riga (abitudini): rows:[{label,parts:[{value,color}]}] come elementi HTML sottili. */
  function legend(items){
    const box=document.createElement('div');box.className='legend';
    items.forEach(([label,color],i)=>{const s=document.createElement('span'),b=document.createElement('i');b.style.background=color||colorOf(i);s.append(b,label);box.append(s);});
    return box;
  }

  /** Storico scorrevole degli ultimi secondi (Live): ogni serie sul proprio massimo, oppure (`axis` = formato dei valori, una serie sola) con l'asse che segue i dati.
   *  push(valori) aggiunge un campione; tick(ora) disegna la finestra che finisce a `ora`. Ai bordi la linea si taglia fra due campioni; oltre 4 s senza dati si interrompe. */
  const STREAM_GAP_MS=4000;
  function streamChart({width=320,height=130,seconds=60,series,axis=null}){
    const pad={l:axis?40:6,r:6,t:8,b:18},svg=el('svg',{class:'chart stream',role:'img','aria-label':`Ultimi ${seconds} secondi`}),data=[];
    // testi dell'asse e tracciati cambiano di continuo a misura fissa: la griglia non rimisura la scheda
    svg.setAttribute('data-grid-still','');
    let w,hh,paths=[],ticks=[],lo=0,hi=1,known=false;
    const build=(width,height)=>{
      w=width-pad.l-pad.r;hh=height-pad.t-pad.b;svg.setAttribute('viewBox',`0 0 ${width} ${height}`);svg.replaceChildren();ticks=[];
      for(let k=0;k<=3;k++){const py=pad.t+hh*k/3;svg.append(el('line',{class:'grid',x1:pad.l,x2:width-pad.r,y1:py,y2:py}));if(axis){const t=el('text',{x:pad.l-6,y:py+3,'text-anchor':'end'});svg.append(t);ticks.push([t,1-k/3]);}}
      [[0,`-${seconds} s`,'start'],[.5,`-${seconds/2} s`,'middle'],[1,'ora','end']].forEach(([f,t,a])=>svg.append(el('text',{x:pad.l+w*f,y:height-4,'text-anchor':a},t)));
      paths=series.map(s=>{const area=el('path',{fill:s.color,'fill-opacity':.12,stroke:'none'}),line=el('path',{fill:'none',stroke:s.color,'stroke-width':2.2,'stroke-linejoin':'round','stroke-linecap':'round'});svg.append(area,line);return {area,line,s};});
    };
    build(width,height);
    /** Limiti dell'asse: numeri tondi intorno ai dati; si spostano piano. */
    function bounds(from,to,snap){
      const v=data.filter(p=>p.t>=from-STREAM_GAP_MS&&p.t<=to+STREAM_GAP_MS&&p.v[0]!=null).map(p=>p.v[0]);if(!v.length)return;
      const a=Math.min(...v),b=Math.max(...v),step=niceStep(Math.max((b-a)*1.1,Math.abs(b)*.02,1e-6)/3),l=a>=0&&a<step*3?0:Math.floor(a/step)*step,u=l+3*step*Math.max(1,Math.ceil((b-l)/(3*step)-1e-9));
      const k=snap||!known?1:.12;known=true;lo+=(l-lo)*k;hi+=(u-hi)*k;if(Math.abs(hi-u)+Math.abs(lo-l)<(u-l)*.004){lo=l;hi=u;}
      for(const [t,f] of ticks){const s=axis(lo+(hi-lo)*f);if(t.textContent!==s)t.textContent=s;}
    }
    const render=(now,snap=false)=>{
      const from=now-seconds*1000;while(data.length>1&&data[1].t<from-STREAM_GAP_MS)data.shift();
      if(axis)bounds(from,now,snap);
      const xOf=t=>pad.l+(t-from)/(seconds*1000)*w;
      for(const [k,p] of paths.entries()){
        const yOf=v=>pad.t+hh-Math.max(0,Math.min(1,axis?(v-lo)/(hi-lo||1):v/p.s.max))*hh;
        let line='',area='',seg=[];
        const flush=()=>{if(seg.length>1){const d=seg.map((q,i)=>`${i?'L':'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('');line+=d;area+=`${d}L${seg[seg.length-1][0].toFixed(1)} ${pad.t+hh}L${seg[0][0].toFixed(1)} ${pad.t+hh}Z`;}seg=[];};
        let prev=null;
        for(const pt of data){
          const v=pt.v[k];if(v==null||!Number.isFinite(v)){flush();prev=null;continue;}
          if(prev&&pt.t-prev.t>STREAM_GAP_MS){flush();prev=null;}
          const cut=t=>[xOf(t),yOf(prev.v+(v-prev.v)*(t-prev.t)/(pt.t-prev.t||1))];
          if(prev&&prev.t<from&&pt.t>from)seg.push(cut(from));
          if(pt.t>=from&&pt.t<=now)seg.push([xOf(pt.t),yOf(v)]);
          else if(pt.t>now){if(prev&&prev.t<now)seg.push(cut(now));break;}
          prev={t:pt.t,v};
        }
        flush();p.line.setAttribute('d',line);p.area.setAttribute('d',area);
      }
    };
    let last=Date.now();
    svg.push=(values,now=Date.now())=>{data.push({t:now,v:values});};
    svg.tick=(now=Date.now())=>{last=now;render(now);};
    svg.size=()=>data.length;svg.lastAt=()=>data.length?data[data.length-1].t:null;
    svg.reset=()=>{data.length=0;known=false;};
    svg.redraw=(nw,nh)=>{if(svg.drawn===`${nw}x${nh}`)return;svg.drawn=`${nw}x${nh}`;build(nw,nh);render(last,true);};
    return svg;
  }
  /** Scorrimento continuo di uno storico: la finestra finisce un attimo prima di adesso (l'intervallo fra due dati), così il bordo destro ha sempre un dato vero da una parte e dall'altra
   *  e la linea avanza senza scatti. Si ferma quando non arriva più nulla; con «riduci movimento» si aggiorna solo all'arrivo dei dati. */
  function flow(svg){
    let on=false,raf=0,lastDraw=0,lag=1100,prev=null;
    const step=now=>{
      raf=0;if(!on)return;
      if(now-lastDraw>=33){lastDraw=now;svg.tick(Date.now()-lag);}
      const at=svg.lastAt();if(at!==null&&Date.now()-at<65000)raf=requestAnimationFrame(step);
    };
    const go=()=>{if(on&&!raf)raf=requestAnimationFrame(step);};
    return {start(){on=true;go();},stop(){on=false;cancelAnimationFrame(raf);raf=0;},
      tick(){
        const at=svg.lastAt();if(at!==null&&at!==prev){if(prev!==null&&at-prev<3000)lag+=(Math.max(300,Math.min(2200,(at-prev)*1.15))-lag)*.3;prev=at;}
        if(N().reduced()||document.hidden)svg.tick(Date.now());else go();
      }};
  }
  /** Schema dall'alto dell'auto: porte, bagagliaio e cinture colorati dallo stato (open/closed/unknown; on/off/unknown). */
  function carDiagram(){
    const svg=el('svg',{viewBox:'0 0 120 220',class:'chart car-diagram',role:'img','aria-label':"Porte e cinture"});
    svg.append(el('path',{class:'cd-body',d:'M34 22 Q60 6 86 22 L92 60 L92 168 L88 200 Q60 214 32 200 L28 168 L28 60 Z'}),
      el('path',{class:'cd-glass',d:'M38 70 L82 70 L86 110 L34 110 Z'}),el('path',{class:'cd-glass',d:'M36 150 L84 150 L82 176 L38 176 Z'}),el('path',{class:'cd-hood',d:'M38 26 Q60 14 82 26 L86 58 L34 58 Z'}));
    const part=(key,attrs)=>{const r=el('rect',{class:'cd-part',rx:4,'data-key':key,...attrs});svg.append(r);return r;};
    const parts={driver:part('driver',{x:94,y:74,width:8,height:38}),passenger:part('passenger',{x:18,y:74,width:8,height:38}),rearLeft:part('rearLeft',{x:94,y:116,width:8,height:34}),rearRight:part('rearRight',{x:18,y:116,width:8,height:34}),trunk:part('trunk',{x:42,y:202,width:36,height:8})};
    const belt=(key,cx)=>{const c=el('circle',{class:'cd-belt',cx,cy:96,r:6});c.dataset.key=key;svg.append(c);return c;};
    const belts={driver:belt('driver',76),passenger:belt('passenger',44)};
    svg.set=(doors={},bl={})=>{
      for(const [k,r] of Object.entries(parts))r.setAttribute('data-state',doors[k]||'unknown');
      for(const [k,c] of Object.entries(belts))c.setAttribute('data-state',bl[k]||'unknown');
    };
    return svg;
  }
  /** Quante etichette stanno su un asse largo `width` px (una ogni 64 px): passo fra le etichette per `n` punti. */
  const labelEvery=(n,width)=>Math.max(1,Math.ceil(n/Math.max(2,Math.floor((width-40)/64))));
  /** Linee delle tacche secondo l'altezza: 2 sotto 110 px, 3 sotto 150, altrimenti quelle chieste. */
  const ticksFor=(height,tick=4)=>height<110?2:height<150?3:tick;
  /** Aggiunge `redraw(larghezza, altezza, {still})`: ridisegna nello stesso elemento alla misura vera; `still` = senza animazione (un ridisegno, non un dato nuovo). */
  const sized=(fn,line)=>o=>{
    const svg=fn(o),n=line?Math.max(...o.series.map(s=>s.values.length),1):(o.bars||o.labels||[]).length;
    svg.redraw=(width,height,{still=false}={})=>{
      if(svg.drawn===`${width}x${height}`)return;svg.drawn=`${width}x${height}`;
      const every=labelEvery(n,width),f=fn({...o,width,height,tick:ticksFor(height,o.tick),...(line?{xEvery:every}:{every})});
      // l'ultima etichetta non deve toccare la penultima
      const xs=line?[...f.querySelectorAll('text')].filter(t=>Number(t.getAttribute('y'))===height-5):[];
      if(xs.length>2&&Number(xs[xs.length-1].getAttribute('x'))-Number(xs[xs.length-2].getAttribute('x'))<40)xs[xs.length-2].remove();
      if(still||svg.still){
        for(const l of f.querySelectorAll('.line:not(.line--proj)'))Object.assign(l.style,{animation:'none',strokeDasharray:'none',strokeDashoffset:'0'});
        for(const l of f.querySelectorAll('.bar,.pt,.area,.line--proj'))l.style.animation='none';
        for(const l of f.querySelectorAll('.area'))l.style.opacity='1';
      }
      svg.setAttribute('viewBox',`0 0 ${width} ${height}`);svg.replaceChildren(...f.childNodes);
    };
    return svg;
  };
  const api={streamChart,flow,carDiagram,niceMax,niceStep,labelEvery,ticksFor,lineChart:sized(lineChart,true),barChart:sized(barChart),groupChart:sized(groupChart),stackChart:sized(stackChart),donut,legend,ring,dial,routeSvg,spark,PALETTE,colorOf};
  if(typeof module!=='undefined'&&module.exports)module.exports={niceMax,labelEvery,ticksFor};
  root.WaveNext=Object.assign(root.WaveNext||{},{charts:api});
})(globalThis);
