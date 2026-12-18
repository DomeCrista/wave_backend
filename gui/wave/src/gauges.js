/* Card KPI a indicatore (tachimetro e contagiri) per la Live. Sei stili SVG commutabili per card; lo stile scelto è
   salvato solo nel browser. Valore assente = «—» e lancetta spenta (mai zero); valore non fresco = card attenuata.
   La lancetta si muove con un'animazione breve; la cifra mostra sempre il valore ricevuto, non quello animato. */
(function(root){
  'use strict';
  // Scale di presentazione [D]: zona rossa contagiri e soglia 130 km/h non vengono dall'auto né dal DBC.
  const PRESETS={
    speed:{min:0,max:220,major:20,minor:10,warn:130,red:null,unit:'km/h',scaleUnit:'km/h',short:'SPD',digits:3,labelDiv:1},
    rpm:{min:0,max:7000,major:1000,minor:500,warn:5000,red:6000,unit:'giri/min',scaleUnit:'×1000 giri/min',short:'RPM',digits:4,labelDiv:1000,shift:{from:4500,to:6000}}};
  const STYLES=[
    {id:'classic',label:'Classico'},{id:'cockpit',label:'Cockpit'},{id:'neon',label:'Neon'},
    {id:'racing',label:'Racing'},{id:'hud',label:'HUD'},{id:'ring',label:'Anello'}];
  const DEFAULT_STYLE={speed:'cockpit',rpm:'neon'};
  const between=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const fraction=(v,p)=>finite(v)?between((v-p.min)/(p.max-p.min),0,1):null;
  const zoneOf=(v,p)=>!finite(v)?'none':p.red!==null&&v>=p.red?'red':p.warn!==null&&v>=p.warn?'warn':'normal';
  // Spie di cambiata: quante delle n accese tra shift.from e shift.to; tutte (e lampeggianti) oltre la soglia.
  function shiftLights(v,p,n=7){
    if(!p.shift||!finite(v)||v<p.shift.from)return {lit:0,flash:false};
    if(v>=p.shift.to)return {lit:n,flash:true};
    return {lit:Math.max(1,Math.ceil((v-p.shift.from)/(p.shift.to-p.shift.from)*n)),flash:false};
  }
  function ticks(p){
    const out=[];
    for(let v=p.min;v<=p.max+1e-9;v+=p.minor){const major=Math.abs((v-p.min)/p.major-Math.round((v-p.min)/p.major))<1e-9;out.push({value:v,major,f:(v-p.min)/(p.max-p.min),label:major?String(Math.round(v/p.labelDiv)):null});}
    return out;
  }
  // Angoli in gradi: 0 = ore 12, positivi in senso orario.
  const polar=(cx,cy,r,deg)=>{const a=deg*Math.PI/180;return [+(cx+r*Math.sin(a)).toFixed(2),+(cy-r*Math.cos(a)).toFixed(2)];};
  function arcPath(cx,cy,r,a0,a1){
    if(Math.abs(a1-a0)<0.01)a1=a0+0.01*Math.sign(a1-a0||1);
    const [x0,y0]=polar(cx,cy,r,a0),[x1,y1]=polar(cx,cy,r,a1);
    return `M${x0} ${y0}A${r} ${r} 0 ${Math.abs(a1-a0)>180?1:0} ${a1>a0?1:0} ${x1} ${y1}`;
  }
  const readout=(v,p)=>finite(v)?String(Math.round(v)):'—';
  const api={PRESETS,STYLES,DEFAULT_STYLE,fraction,zoneOf,shiftLights,ticks,polar,arcPath,readout};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const NS='http://www.w3.org/2000/svg',VIEW_H={classic:190,ring:184};
  let uid=0;
  const svg=(tag,attrs={},parent)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent?.append(n);return n;};
  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const icon=glyph=>{const i=node('i','fa-solid '+glyph);i.setAttribute('aria-hidden','true');return i;};
  const gradient=(defs,id,stops,attrs={x1:0,y1:0,x2:1,y2:0})=>{const g=svg('linearGradient',{id,...attrs},defs);for(const [o,c,a=1] of stops)svg('stop',{offset:o,'stop-color':c,'stop-opacity':a},g);return g;};
  const glow=(defs,id,dev=2.2)=>{const f=svg('filter',{id,x:'-50%',y:'-50%',width:'200%',height:'200%'},defs);svg('feGaussianBlur',{stdDeviation:dev,result:'b'},f);const m=svg('feMerge',{},f);svg('feMergeNode',{in:'b'},m);svg('feMergeNode',{in:'SourceGraphic'},m);return `url(#${id})`;};
  const label=(parent,x,y,text,cls,attrs={})=>{const t=svg('text',{x,y,class:cls,'text-anchor':'middle',...attrs},parent);t.textContent=text;return t;};

  /* Ogni stile costruisce il proprio SVG e restituisce update({f,value,zone,lights}); f = frazione animata (null = assente). */
  const RENDER={
    classic(s,p){
      const k=++uid,defs=svg('defs',{},s),cx=100,cy=96,A0=-135,A1=135,ang=f=>A0+(A1-A0)*f;
      svg('radialGradient',{id:`gc-face${k}`},defs).append(svg('stop',{offset:0,class:'g-face-in'}),svg('stop',{offset:1,class:'g-face-out'}));
      gradient(defs,`gc-bezel${k}`,[[0,'#f8fafc'],[.5,'#94a3b8'],[1,'#e2e8f0']],{x1:0,y1:0,x2:0,y2:1});
      svg('circle',{cx,cy,r:90,fill:`url(#gc-bezel${k})`},s);svg('circle',{cx,cy,r:85,fill:`url(#gc-face${k})`},s);
      if(p.red!==null)svg('path',{d:arcPath(cx,cy,76,ang(fraction(p.red,p)),A1),class:'g-redzone','stroke-width':6,fill:'none'},s);
      else if(p.warn!==null)svg('path',{d:arcPath(cx,cy,76,ang(fraction(p.warn,p)),A1),class:'g-warnzone','stroke-width':3,fill:'none'},s);
      for(const t of ticks(p)){const [x0,y0]=polar(cx,cy,t.major?68:73,ang(t.f)),[x1,y1]=polar(cx,cy,80,ang(t.f));
        svg('line',{x1:x0,y1:y0,x2:x1,y2:y1,class:t.major?'g-tick g-tick--major':'g-tick'},s);
        if(t.label!==null){const [lx,ly]=polar(cx,cy,56,ang(t.f));label(s,lx,ly+3.5,t.label,'g-scale');}}
      label(s,cx,cy+26,p.scaleUnit,'g-caption');
      const box=svg('rect',{x:cx-24,y:cy+34,width:48,height:20,rx:4,class:'g-lcd'},s),val=label(s,cx,cy+49,'—','g-lcd-text');
      const needle=svg('g',{class:'g-needle'},s);
      svg('path',{d:`M${cx-3.2} ${cy}L${cx-.8} ${cy-78}L${cx+.8} ${cy-78}L${cx+3.2} ${cy}L${cx} ${cy+14}Z`,class:'g-needle-body'},needle);
      svg('circle',{cx,cy,r:8,class:'g-hub'},s);svg('circle',{cx,cy,r:3,class:'g-hub-cap'},s);
      void box;
      return ({f,value})=>{needle.setAttribute('transform',`rotate(${ang(f??0)} ${cx} ${cy})`);needle.classList.toggle('is-off',f===null);val.textContent=readout(value,p);};
    },
    cockpit(s,p,kind){
      // Lettura rovesciata per il contagiri: la scala cresce in senso antiorario, come nei cruscotti digitali «a specchio».
      const k=++uid,defs=svg('defs',{},s),cx=100,cy=100,mirror=kind==='rpm',A0=mirror?120:-120,A1=mirror?-120:120,ang=f=>A0+(A1-A0)*f;
      gradient(defs,`gk-trail${k}`,[[0,'#4272d7',0],[.6,'#5b8cff',.7],[1,'#e0ecff']],{x1:mirror?1:0,y1:0,x2:mirror?0:1,y2:0});
      const g=glow(defs,`gk-glow${k}`,2);
      svg('rect',{x:4,y:4,width:192,height:162,rx:22,class:'g-screen'},s);
      for(const t of ticks(p)){const [x0,y0]=polar(cx,cy,t.major?74:78,ang(t.f)),[x1,y1]=polar(cx,cy,82,ang(t.f));
        svg('line',{x1:x0,y1:y0,x2:x1,y2:y1,class:'g-tick g-tick--light'+(p.red!==null&&t.value>=p.red?' is-red':'')},s);
        if(t.label!==null){const [lx,ly]=polar(cx,cy,92,ang(t.f));label(s,lx,ly+3,t.label,'g-scale g-scale--light');}}
      svg('path',{d:arcPath(cx,cy,66,A0,A1),class:'g-track-dark','stroke-width':5,fill:'none'},s);
      const trail=svg('path',{stroke:`url(#gk-trail${k})`,'stroke-width':5,fill:'none','stroke-linecap':'round'},s);
      const pointer=svg('line',{class:'g-pointer',filter:g},s);
      const val=label(s,cx,cy+12,'—','g-big g-big--light');label(s,cx,cy+30,p.unit,'g-caption g-caption--light');
      const zone=label(s,cx,cy-30,'','g-chip');
      return ({f,value,zone:z})=>{
        const a=ang(f??0);trail.setAttribute('d',f===null?'':arcPath(cx,cy,66,A0,a));
        const [x0,y0]=polar(cx,cy,56,a),[x1,y1]=polar(cx,cy,86,a);
        Object.entries({x1:x0,y1:y0,x2:x1,y2:y1}).forEach(([n,v])=>pointer.setAttribute(n,v));
        pointer.classList.toggle('is-off',f===null);pointer.classList.toggle('is-red',z==='red');
        val.textContent=readout(value,p);zone.textContent=z==='red'?'LIMITE':z==='warn'?(kind==='rpm'?'ALTO':'>'+p.warn):'';};
    },
    neon(s,p,kind){
      const k=++uid,defs=svg('defs',{},s),cx=100,cy=102,A0=-130,A1=130,N=44,step=(A1-A0)/N,ang=f=>A0+(A1-A0)*f;
      const g=glow(defs,`gn-glow${k}`,2.6),gt=glow(defs,`gn-text${k}`,1.6);
      svg('rect',{x:2,y:2,width:196,height:166,rx:14,class:'g-void'},s);
      const segs=[];
      for(let i=0;i<N;i++){const f=(i+.5)/N,v=p.min+f*(p.max-p.min),hue=p.red!==null&&v>=p.red?350:p.warn!==null&&v>=p.warn?300:between(190+f*110,190,300);
        segs.push(svg('path',{d:arcPath(cx,cy,74,A0+i*step+.9,A0+(i+1)*step-.9),'stroke-width':14,fill:'none',stroke:`hsl(${hue} 100% 60%)`,class:'g-seg'},s));}
      svg('path',{d:arcPath(cx,cy,60,A0,A1),class:'g-neon-inner',fill:'none'},s);
      const val=label(s,cx,cy+8,'—','g-mono',{filter:gt});label(s,cx,cy+26,p.unit.toUpperCase(),'g-neon-unit');
      const lights=[];
      if(p.shift)for(let i=0;i<7;i++)lights.push(svg('circle',{cx:70+i*10,cy:cy-34,r:3.2,class:'g-led',filter:g,'data-i':i},s));
      else label(s,cx,cy-30,p.short,'g-neon-unit');
      return ({f,value,lights:l})=>{const lit=f===null?0:Math.round(f*N);segs.forEach((n,i)=>n.classList.toggle('is-lit',i<lit));
        segs.forEach(n=>n.removeAttribute('filter'));if(lit)segs[lit-1].setAttribute('filter',g);
        val.textContent=readout(value,p);lights.forEach((n,i)=>{n.classList.toggle('is-lit',i<l.lit);n.classList.toggle('is-flash',l.flash);n.classList.toggle('is-red',i>=5);});};
    },
    racing(s,p){
      const N=30,x0=12,w=176,gap=1.4,bw=(w-gap*(N-1))/N;
      svg('rect',{x:2,y:2,width:196,height:166,rx:10,class:'g-carbon'},s);
      const bars=[];
      for(let i=0;i<N;i++){const f=(i+1)/N,v=p.min+f*(p.max-p.min),h=10+f*22,c=p.red!==null&&v>p.red?'is-r':p.warn!==null&&v>p.warn?'is-y':'is-g';
        bars.push(svg('rect',{x:+(x0+i*(bw+gap)).toFixed(2),y:50-h,width:+bw.toFixed(2),height:h,rx:1,class:'g-bar '+c},s));}
      for(const t of ticks(p))if(t.label!==null&&(p.labelDiv>1||t.value%40===0))label(s,x0+t.f*w,62,t.label,'g-scale g-scale--light');
      const ghost=label(s,100,128,'8'.repeat(p.digits),'g-seven g-seven--ghost'),val=label(s,100,128,'—','g-seven');
      label(s,100,160,p.unit.toUpperCase(),'g-caption g-caption--light');
      const flag=svg('rect',{x:12,y:140,width:176,height:3,rx:1.5,class:'g-limiter'},s);
      void ghost;
      return ({f,value,zone})=>{const lit=f===null?0:Math.ceil(f*N);bars.forEach((n,i)=>n.classList.toggle('is-lit',i<lit));
        val.textContent=readout(value,p);flag.classList.toggle('is-on',zone==='red');};
    },
    hud(s,p){
      const k=++uid,defs=svg('defs',{},s),cx=100,cy=86,A0=-150,A1=150,ang=f=>A0+(A1-A0)*f,g=glow(defs,`gh-glow${k}`,1.8);
      svg('rect',{x:2,y:2,width:196,height:166,rx:6,class:'g-hud-bg'},s);
      for(let y=8;y<168;y+=4)svg('line',{x1:2,x2:198,y1:y,y2:y,class:'g-scan'},s);
      const spin=svg('g',{class:'g-spin'},s);svg('circle',{cx,cy,r:76,class:'g-hud-ring g-hud-ring--dash'},spin);
      const spin2=svg('g',{class:'g-spin g-spin--rev'},s);svg('circle',{cx,cy,r:68,class:'g-hud-ring g-hud-ring--dots'},spin2);
      svg('path',{d:arcPath(cx,cy,58,A0,A1),class:'g-hud-track',fill:'none'},s);
      const arc=svg('path',{class:'g-hud-arc',fill:'none',filter:g},s);
      for(const t of ticks(p))if(t.major){const [a,b]=polar(cx,cy,48,ang(t.f)),[c,d]=polar(cx,cy,51,ang(t.f));svg('line',{x1:a,y1:b,x2:c,y2:d,class:'g-hud-tick'},s);}
      const marker=svg('circle',{r:3,class:'g-hud-marker',filter:g},s);
      for(const [x,y,sx,sy] of [[8,8,1,1],[192,8,-1,1],[8,162,1,-1],[192,162,-1,-1]])svg('path',{d:`M${x} ${y+10*sy}V${y}H${x+10*sx}`,class:'g-hud-corner',fill:'none'},s);
      label(s,cx,cy-14,p.short,'g-hud-label');
      const val=label(s,cx,cy+12,'—','g-hud-value',{filter:g});
      label(s,cx,cy+28,p.unit,'g-hud-label');
      const bar=label(s,cx,156,'','g-hud-label g-hud-status');
      return ({f,value,zone})=>{const a=ang(f??0);arc.setAttribute('d',f===null?'':arcPath(cx,cy,58,A0,a));const [mx,my]=polar(cx,cy,58,a);
        marker.setAttribute('cx',mx);marker.setAttribute('cy',my);marker.classList.toggle('is-off',f===null);
        s.style.setProperty('--g-spin',`${between(14-(f??0)*12,2,14).toFixed(1)}s`);
        val.textContent=finite(value)?`[ ${String(Math.round(value)).padStart(p.digits,'0')} ]`:'[ — ]';
        bar.textContent=f===null?'NO SIGNAL':zone==='red'?'▲ LIMIT':zone==='warn'?'△ HIGH':'● NOMINAL';s.classList.toggle('is-alert',zone==='red');};
    },
    ring(s,p){
      const cx=100,cy=92,A0=-150,A1=150,ang=f=>A0+(A1-A0)*f;
      svg('path',{d:arcPath(cx,cy,70,A0,A1),class:'g-ring-track','stroke-width':14,fill:'none','stroke-linecap':'round'},s);
      const arc=svg('path',{class:'g-ring-arc','stroke-width':14,fill:'none','stroke-linecap':'round'},s);
      const val=label(s,cx,cy+10,'—','g-big');label(s,cx,cy+30,p.unit,'g-caption');
      const [ax,ay]=polar(cx,cy,70,A0),[bx,by]=polar(cx,cy,70,A1);
      label(s,ax,ay+22,String(p.min),'g-scale');label(s,bx,by+22,String(p.max),'g-scale');
      return ({f,value,zone})=>{arc.setAttribute('d',f===null?'':arcPath(cx,cy,70,A0,ang(f)));arc.dataset.zone=zone;val.textContent=readout(value,p);};
    }};

  const reduced=()=>{try{return root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};
  class Gauge{
    /* kind: 'speed' | 'rpm'. La card è un article.stat-card da inserire nella griglia di pagina. */
    constructor({kind,id,label:title,glyph,color='c1'}){
      this.kind=kind;this.p=PRESETS[kind];this.key='wave.gauge.'+kind;this.target=null;this.shown=null;this.value=null;this.zone='none';this.frame=0;
      const card=node('article','stat-card gauge-card'),head=node('div','stat-card__head'),ic=node('span',`stat-card__icon stat-card__icon--${color}`);
      card.id=id;ic.setAttribute('aria-hidden','true');ic.append(icon(glyph));
      const switcher=node('div','gauge-style'),prev=node('button','icon-btn gauge-style__btn'),next=node('button','icon-btn gauge-style__btn');
      this.name=node('span','gauge-style__name');
      for(const [b,g,t,d] of [[prev,'fa-chevron-left','Stile precedente',-1],[next,'fa-chevron-right','Stile successivo',1]]){
        b.type='button';b.title=`${t} · ${title}`;b.setAttribute('aria-label',b.title);b.append(icon(g));b.addEventListener('click',()=>this.cycle(d));}
      switcher.append(prev,this.name,next);
      const left=node('p','stat-card__label',title);head.append(left,switcher,ic);
      this.face=node('div','gauge-card__face');this.face.setAttribute('role','img');
      card.append(head,this.face);this.card=card;this.title=title;
      let saved=null;try{saved=root.localStorage?.getItem(this.key);}catch{}
      this.setStyle(STYLES.some(x=>x.id===saved)?saved:DEFAULT_STYLE[kind]);
    }
    cycle(d){const i=STYLES.findIndex(x=>x.id===this.style);this.setStyle(STYLES[(i+d+STYLES.length)%STYLES.length].id,true);}
    setStyle(id,save=false){
      this.style=id;if(save)try{root.localStorage?.setItem(this.key,id);}catch{}
      const s=svg('svg',{viewBox:`0 0 200 ${VIEW_H[id]||170}`,class:`gauge gauge--${id}`,'aria-hidden':'true',focusable:'false'});
      this.draw=RENDER[id](s,this.p,this.kind);this.face.replaceChildren(s);this.svg=s;
      this.name.textContent=STYLES.find(x=>x.id===id).label;this.paint();
    }
    // value: numero o null; stale: valore non fresco (card attenuata). Nessun testo sotto l'indicatore.
    set({value,stale=false}){
      this.value=finite(value)?value:null;this.target=fraction(this.value,this.p);this.zone=zoneOf(this.value,this.p);
      this.card.classList.toggle('is-stale',!!stale);this.card.dataset.zone=this.zone;
      const out=this.value!==null&&(this.value>this.p.max||this.value<this.p.min);
      this.face.setAttribute('aria-label',`${this.title}: ${this.value===null?'non disponibile':Math.round(this.value)+' '+this.p.unit}${out?' (fuori scala)':''}${stale?' · non aggiornato':''}`);
      if(this.target===null||this.shown===null||reduced()||document.hidden){if(this.frame)cancelAnimationFrame(this.frame);this.frame=0;this.shown=this.target;this.paint();return;}
      if(!this.frame){let last=performance.now();const tick=now=>{const k=1-Math.exp(-(now-last)/90);last=now;
        this.shown+=(this.target-this.shown)*k;if(Math.abs(this.target-this.shown)<0.001)this.shown=this.target;
        this.paint();this.frame=this.shown===this.target?0:requestAnimationFrame(tick);};this.frame=requestAnimationFrame(tick);}
    }
    paint(){this.draw({f:this.shown,value:this.value,zone:this.zone,lights:shiftLights(this.value,this.p)});}
  }
  root.WaveGauges={...api,Gauge};
})(globalThis);
