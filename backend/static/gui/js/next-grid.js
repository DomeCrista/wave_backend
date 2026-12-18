/* WAVE Next — griglia dinamica di schede (ADR-0131, ADR-0137; GUI-063, GUI-068). Larghezze a mezze celle: 16 colonne sopra 1100 px di larghezza utile, 12 sopra 700, 8 sul telefono; 12 px tra le schede.
   Nessuna scheda ha una dimensione scritta a mano: la griglia misura il contenuto e ogni scheda si adatta alla misura che riceve (`W.b.fitter`, blocks.js). Due modi per pagina, scelti dall'utente:
     Riempi (predefinito)  le schede, in ordine, formano file larghe quanto la pagina; una fila è alta quanto serve al contenuto e le sue colonne finiscono alla stessa altezza (niente buchi).
                           La divisione in file è quella di costo minimo; una scheda può spostarsi di 3 posti al massimo, mai dopo che l'utente ha scelto l'ordine. Trascinare cambia l'ordine.
     Libera                ogni scheda sta nel posto scelto dall'utente, con la misura esatta scelta: larga a mezze celle (minimo una cella), alta a righe fisse di 24 px (minimo 84 px su ogni schermo:
                           la cella cresce con la finestra, il testo no). Niente riempimento, niente allungamenti, buchi ammessi; una scheda posata su un'altra la sposta in basso. Ridimensionare una scheda porta la pagina qui.
   Schede senza larghezza naturale (3D, mappa, grafici, cruscotto, moduli) dichiarano un `kind`. La disposizione resta su questo dispositivo (localStorage, una per numero di colonne).
   API: W.grid({id, catalog, defaults, ctx, retire}) → {el, update(what), show(), hide(), relayout, each, widget, add, toggleEdit, editing}. «Personalizza» sta nella barra in alto (desktop.js, mobile.js) e agisce su
   W.grid.active(); in modifica compare in fondo una barra fissa (Riempi/Libera, Aggiungi, Ripristina, Fatto). Ogni cambio di stato manda l'evento `wave-grid`. */
(function(root){
  'use strict';
  const W=root.WaveNext||(root.WaveNext={}),{h,icon,toast}=W;
  // Larghezze: l'unità è mezza cella, una scheda misura sempre almeno 1 cella (2 unità). Altezze in posizione libera: righe di 24 px (spazio compreso), almeno 4 (84 px, etichetta e valore).
  const GAP=12,KEY='wave-next-grid6',OLD_KEY='wave-next-grid5',MIN=2,ROW=24,MIN_H=4;
  const colsFor=width=>width>=1100?16:width>=700?12:8;
  /** Larghezza automatica minima più grande: metà riga su desktop e tablet, la riga intera sul telefono. */
  const capFor=cols=>cols>=12?cols/2:cols;
  /** Minimi per tipo (px). `w:'full'` = riga intera; `h` può dipendere dalla cella. */
  const KINDS={
    hero:{w:'full',h:cell=>Math.max(440,cell*4)},
    full:{w:'full'},
    map:{w:340,h:300},
    scene:{w:460,h:360},
    chart:{w:300,h:200}};
  /** Larghezza oltre la quale una scheda è più larga di quanto le serve, larghezza ideale, e costo dell'altezza in più (grafici e mappe la usano, le tessere no). */
  const MAXW={tile:330,stat:380,kv:500,list:640,facts:620,text:640,donut:520,chart:900,map:1200,scene:900};
  const IDEALW={chart:360,map:480,scene:520,donut:340,list:360};
  const STRETCH={tile:.75,stat:.6,kv:.55,list:.55,facts:.6,text:.8,donut:.35,chart:.3,map:.03,scene:.05};
  const ROWS_PREF=6,ROWS_MIN=3,MORE_H=40,MAX_BAND=9,MAX_STACK=4,MOVE=3;
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const sum=list=>list.reduce((a,b)=>a+b,0);
  const read=k=>{try{return JSON.parse(localStorage.getItem(k));}catch{return null;}};
  const write=(k,v)=>{try{v===null?localStorage.removeItem(k):localStorage.setItem(k,JSON.stringify(v));}catch{/* vale per la sessione */}};
  const ALL=[];let shownSeq=0;
  const notify=()=>document.dispatchEvent(new CustomEvent('wave-grid'));

  // ============================ posizione libera (funzioni pure; x e w in mezze celle, y e h in righe) ==================================================================
  const hit=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
  /** Nessuna scheda si sovrappone: `first` tiene il suo posto, chi ne è coperto scende quanto basta. Niente compattazione: i buchi voluti restano. */
  function resolve(items,first){
    const placed=[],order=[...items].sort((a,b)=>a.id===first?-1:b.id===first?1:a.y-b.y||a.x-b.x);
    for(const it of order){
      for(let again=true;again;){again=false;for(const p of placed)if(hit(p,it)){it.y=p.y+p.h;again=true;}}
      placed.push(it);
    }
    return items;
  }
  /** Primo posto libero (riga più alta, poi più a sinistra) per una scheda w×h. */
  function slot(items,w,hh,cols){
    for(let y=0;;y++)for(let x=0;x+w<=cols;x++){const c={x,y,w,h:hh};if(!items.some(p=>hit(p,c)))return {x,y};}
  }
  /** Disposizioni salvate quando anche l'altezza era a mezze celle (`step` px): stessi posti in righe. I bordi allineati restano allineati e nessuna scheda scende sotto il minimo. */
  function toRows(items,step){
    const row=v=>step<MIN_H*ROW/MIN?v*MIN_H/MIN:Math.round(v*step/ROW);
    return items.map(i=>({...i,y:row(i.y),h:row(i.y+i.h)-row(i.y)}));
  }
  /** Dalle file (altezze in px, spazio compreso) ai posti liberi: stesse colonne, altezze arrotondate alla riga, colonne di una fila ancora pari. */
  function toFree(bands){
    const out=[];let y=0;
    for(const b of bands){
      const hs=b.cols.map(c=>c.hs.map(v=>Math.max(MIN_H,Math.ceil(v/ROW-.01)))),H=Math.max(...hs.map(sum));
      let x=0;
      b.cols.forEach((c,i)=>{
        let yy=y;hs[i][hs[i].length-1]+=H-sum(hs[i]);
        c.ids.forEach((id,k)=>{out.push({id,x,y:yy,w:c.w,h:hs[i][k]});yy+=hs[i][k];});x+=c.w;
      });
      y+=H;
    }
    return out;
  }

  // ============================ file piene (funzioni pure) ============================================================================================
  // Una scheda è {type, lo, ideal, max, h:{larghezza:{min,pref,max}}}: larghezze in unità, altezze in px con lo spazio sotto compreso.
  /** Gruppi di colonne vicine con lo stesso numero di schede (almeno 2) che rispettano la condizione: [[inizio, fine)]. */
  function runs(list,ok){
    const out=[],good=c=>c.length>1&&ok(c);let s=0;
    while(s<list.length){let e=s+1;if(good(list[s])){while(e<list.length&&list[e].length===list[s].length&&good(list[e]))e++;if(e-s>1)out.push([s,e]);}s=e;}
    return out;
  }
  /** Pile di tessere vicine: le righe hanno la stessa altezza in tutte le colonne. */
  const aligned=(types,R)=>runs(types,c=>c.every(t=>t==='tile')).map(([s,e])=>{const rows=R[s].map((_,k)=>Math.max(...R.slice(s,e).map(c=>c[k].pref)));return {s,e,rows,sum:sum(rows)};});
  function rowsFor(al,c,H){
    const a=al.find(x=>c>=x.s&&c<x.e&&x.sum<=H);if(!a)return null;
    const add=Math.floor((H-a.sum)/a.rows.length),hs=a.rows.map(x=>x+add);hs[hs.length-1]+=H-a.sum-add*hs.length;return hs;
  }
  /** Divide l'altezza della colonna fra le schede impilate: uguale se sono dello stesso tipo e ci stanno, altrimenti l'avanzo va a chi lo usa meglio. */
  function spread(types,R,H){
    const n=R.length;if(n===1)return [H];
    const each=Math.floor(H/n);
    if(types.every(t=>t===types[0])&&R.every(x=>x.min<=each)){const hs=R.map(()=>each);hs[n-1]+=H-each*n;return hs;}
    const hs=R.map(x=>x.min);let left=H-sum(hs);
    for(const lim of ['pref','max']){
      const room=R.map((x,i)=>Math.max(0,x[lim]-hs[i])),tot=sum(room);if(!tot||left<=0)continue;
      const give=Math.min(left,tot);let used=0;
      room.forEach((q,i)=>{const g=Math.floor(give*q/tot);hs[i]+=g;used+=g;});
      for(let i=0;used<give&&i<n*4;i++){const j=i%n;if(hs[j]<R[j][lim]){hs[j]++;used++;}}
      left-=used;
    }
    if(left>0){const wt=types.map(t=>1/(STRETCH[t]||.6)),tw=sum(wt);let used=0;wt.forEach((q,i)=>{const g=Math.floor(left*q/tw);hs[i]+=g;used+=g;});hs[wt.indexOf(Math.max(...wt))]+=left-used;}
    return hs;
  }
  /** La fila migliore per le schede `seq` (nell'ordine dato): tutte le divisioni in colonne consecutive, pile di al massimo 4 schede. null se non ci sta. */
  function solveBand(seq,cards,cols,step){
    const ms=seq.map(id=>cards[id]),n=seq.length;
    if(n===1&&ms[0].lo===cols){const p=ms[0].h[cols].pref;return {cost:.4,H:p,seq,cols:[{w:cols,ids:[...seq],hs:[p]}]};}
    if(ms.some(m=>m.lo===cols))return null;
    let best=null;const toU=1/step;
    for(let mask=0;mask<(1<<(n-1));mask++){
      const colz=[];let cur=[0],ok=true;
      for(let i=1;i<n;i++){if(mask>>(i-1)&1){colz.push(cur);cur=[i];}else{cur.push(i);if(cur.length>MAX_STACK){ok=false;break;}}}
      if(!ok)continue;colz.push(cur);
      if(colz.length===1&&n>1)continue;
      // pile di tessere vicine: si leggono per riga
      for(const [s,e] of runs(colz,c=>c.every(i=>ms[i].type==='tile'))){const C=e-s,flat=colz.slice(s,e).flat();for(let c=0;c<C;c++)colz[s+c]=colz[s+c].map((_,k)=>flat[k*C+c]);}
      const w=colz.map(c=>Math.max(...c.map(i=>ms[i].lo)));let left=cols-sum(w);if(left<0)continue;
      const ideal=colz.map(c=>Math.max(...c.map(i=>ms[i].ideal))),mx=colz.map(c=>Math.max(...c.map(i=>ms[i].max)));
      for(;left>0;left--){
        let bi=0,bv=Infinity;
        for(let c=0;c<w.length;c++){const v=(w[c]+1)/ideal[c]+(w[c]>=mx[c]?3:0);if(v<bv-1e-9){bv=v;bi=c;}}
        w[bi]++;
      }
      const R=colz.map((c,ci)=>c.map(i=>ms[i].h[w[ci]]));if(R.some(c=>c.some(x=>!x)))continue;
      const types=colz.map(c=>c.map(i=>ms[i].type)),al=aligned(types,R),pref=R.map(c=>sum(c.map(x=>x.pref)));
      const floor=Math.max(...R.map(c=>sum(c.map(x=>x.min))),...al.map(a=>a.sum));
      for(const H of new Set([floor,...pref].filter(v=>v>=floor))){
        let cost=.5+H*toU*cols*.035;const out=[];
        for(let c=0;c<colz.length;c++){
          const hs=rowsFor(al,c,H)||spread(types[c],R[c],H);out.push({w:w[c],ids:colz[c].map(i=>seq[i]),hs});
          colz[c].forEach((i,k)=>{
            const m=ms[i],r=R[c][k],hh=hs[k];
            if(hh<r.pref)cost+=(r.pref-hh)*toU*w[c]*.35;
            if(hh>r.max)cost+=(hh-r.max)*toU*w[c]*(STRETCH[m.type]||.6)*(m.type==='tile'&&hh-r.max<26?.35:1);
            if(w[c]<m.ideal)cost+=(m.ideal-w[c])*.7*Math.min(3,hh*toU);
            else if(w[c]>m.max)cost+=(w[c]-m.max)*.9*hh*toU;
            else cost+=(w[c]-m.ideal)*.05*hh*toU;
          });
        }
        // tessere della stessa fila: larghezze simili
        const tw=out.filter((c,i)=>types[i].every(t=>t==='tile')).map(c=>c.w);
        if(tw.length>1){const a=sum(tw)/tw.length;cost+=sum(tw.map(v=>Math.abs(v-a)))*.35;}
        if(!best||cost<best.cost-1e-9)best={cost,H,seq,cols:out};
      }
    }
    return best;
  }
  /** Divide la pagina in file. `strict` = l'ordine non si tocca (scelto dall'utente); altrimenti una scheda può spostarsi di al massimo 3 posti se la pagina migliora davvero. */
  function fill(order,cards,cols,step,strict=false){
    const memo=new Map();
    const band=seq=>{const k=seq.join('|');if(!memo.has(k))memo.set(k,solveBand(seq,cards,cols,step));return memo.get(k);};
    const compose=list=>{
      const n=list.length,best=Array(n+1).fill(null);best[0]={cost:0};
      for(let j=1;j<=n;j++)for(let i=j-1;i>=0&&j-i<=MAX_BAND;i--){
        if(!best[i])continue;const b=band(list.slice(i,j));
        if(b&&(!best[j]||best[i].cost+b.cost<best[j].cost-1e-9))best[j]={cost:best[i].cost+b.cost,i,b};
      }
      if(!best[n])return null;
      const bands=[];for(let j=n;j>0;j=best[j].i)bands.unshift(best[j].b);
      return {cost:best[n].cost,bands};
    };
    let cur=compose(order);
    if(!cur)return {order,bands:order.map(id=>{const m=cards[id],p=(m.h[cols]||Object.values(m.h)[0]).pref;return {cost:0,H:p,seq:[id],cols:[{w:cols,ids:[id],hs:[p]}]};})};
    if(!strict){
      let budget=200;const base=new Map(order.map((id,i)=>[id,i]));
      for(let pass=0;pass<2;pass++){
        let better=false;
        for(let i=0;i<order.length&&budget>0;i++)for(const d of [1,-1,2,-2,3,-3]){
          const j=i+d,id=order[i];if(cards[id].lo===cols)break;
          if(j<0||j>=order.length||budget<=0)continue;
          if(order.slice(Math.min(i,j),Math.max(i,j)+1).some(x=>cards[x].lo===cols))continue;
          const next=[...order];next.splice(i,1);next.splice(j,0,id);
          if(next.some((x,k)=>Math.abs(k-base.get(x))>MOVE))continue;
          budget--;const t=compose(next);
          if(t&&t.cost+Math.abs(d)*.5<cur.cost){order=next;cur=t;better=true;break;}
        }
        if(!better)break;
      }
    }
    return {order,bands:cur.bands};
  }

  // ---- testi su una riga: «…» se avanza poco testo, scorrimento lento se ne avanza molto (il carattere non si rimpicciolisce mai) --------------------
  const FIT='.kpi__value,.b-value,.b-stat__t>strong,.b-stat__t>span,.card__head h2,.item__main>strong,.item__main>span,.kv dt,.kv dd',MQ_RATIO=1/3;
  const reduceMotion=()=>!!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function fitText(scope){
    for(const el of scope.querySelectorAll(FIT)){
      const span=el.childNodes.length===1&&el.firstElementChild?.classList.contains('mq')?el.firstElementChild:null;
      const full=span?span.offsetWidth:el.scrollWidth,vis=el.clientWidth,hidden=full-vis;
      if(vis>0&&hidden>2&&hidden>=full*MQ_RATIO&&!reduceMotion()){
        if(!span){const s=document.createElement('span');s.className='mq';s.style.verticalAlign='top';s.append(...el.childNodes);el.append(s);}
        const d=hidden+18;el.classList.add('mq-on');el.style.setProperty('--mq-d',`${-d}px`);el.style.setProperty('--mq-t',`${Math.max(5,3+d/30).toFixed(1)}s`);
      }else{
        if(span)el.replaceChildren(...span.childNodes);
        el.classList.remove('mq-on');
      }
    }
  }

  function create({id,catalog,defaults,ctx,note=null,retire=[]}){
    const inst=new Map();              // wid → {def, wg, card, api, fit, F (fitter), m (misure), box}
    let cols=16,cell=59,ids=[],mode='fill',userOrder=false,free=null,halfRows=false,bands=[],visible=false,editing=false,ready=false;
    // alla prima apertura la griglia resta nascosta finché le misure si fermano (i dati arrivano dopo il primo disegno): compare già nella forma definitiva
    let settled=false,lastChange=0,shownAt=0,settleTimer=0,shownAt_=0;
    const dirty=new Set();
    const keyOf=c=>`${KEY}:${id}:${c}`;
    const tools=h('div.grid-tools'),canvas=h('div.grid'),ghost=h('div.grid__ghost',{hidden:true});
    canvas.append(ghost);
    const el=h('div.grid-wrap',canvas,tools);
    let animT=0;const animate=()=>{canvas.classList.add('is-animating');clearTimeout(animT);animT=setTimeout(()=>canvas.classList.remove('is-animating'),450);};
    const step=()=>cell+GAP,span=n=>n*cell+(n-1)*GAP,units=px=>Math.max(MIN,Math.ceil((px+GAP-.5)/step())),rows=px=>Math.max(MIN_H,Math.ceil((px+GAP-.5)/ROW));
    const kindOf=wid=>KINDS[catalog[wid]?.kind]||null,wide=wid=>kindOf(wid)?.w==='full';
    const kindH=wid=>{const v=kindOf(wid)?.h;return typeof v==='function'?v(cell):v||0;};

    // ---- stato -----------------------------------------------------------------------------------------------------------------
    function load(){
      const s=read(keyOf(cols)),old=s?null:read(`${OLD_KEY}:${id}:${cols}`);
      const valid=list=>list.filter(i=>catalog[i?.id]&&[i.x,i.y,i.w,i.h].every(Number.isFinite)).map(i=>{const w=clamp(i.w,MIN,cols);return {id:i.id,x:clamp(i.x,0,cols-w),y:Math.max(0,i.y),w,h:Math.max(halfRows?MIN:MIN_H,i.h)};});
      const known=list=>[...new Set(list)].filter(w=>catalog[w]);
      mode='fill';userOrder=false;free=null;bands=[];halfRows=s?.row!==ROW;
      if(Array.isArray(s?.ids)){ids=known(s.ids);userOrder=!!s.user;if(Array.isArray(s.free))free=valid(s.free);mode=s.mode==='free'&&free?'free':'fill';}
      // disposizioni salvate dalla griglia di prima: quelle scelte dall'utente restano dove sono (posizione libera), le altre tengono le schede presenti
      else if(Array.isArray(old?.items)){ids=known(old.items.map(i=>i?.id));if(old.custom){free=valid(old.items);mode='free';}}
      else ids=known(defaults);
      if(free){free=free.filter(i=>ids.includes(i.id));resolve(free);}
      // schede nuove (`fresh` nel catalogo, GUI-076): entrano una volta nelle disposizioni salvate prima di loro, al posto che hanno fra quelle predefinite
      if(s||old){
        const seen=new Set(Array.isArray(s?.seen)?s.seen:[]),add=defaults.filter(w=>catalog[w]?.fresh&&!ids.includes(w)&&!seen.has(w));
        for(const w of add){
          ids.splice(Math.min(defaults.indexOf(w),ids.length),0,w);
          if(free){free.push({id:w,x:0,y:Math.min(...free.map(i=>i.y),0),w:cols,h:MIN_H});resolve(free,w);}
        }
        // schede tolte dalle predefinite (`retire`, GUI-080): escono una volta dalle disposizioni salvate; se l'utente le rimette restano
        const gone=new Set(Array.isArray(s?.retired)?s.retired:[]),drop=retire.filter(w=>!gone.has(w)&&ids.includes(w));
        if(drop.length){ids=ids.filter(w=>!drop.includes(w));if(free)free=free.filter(i=>!drop.includes(i.id));}
        if(add.length||drop.length||retire.some(w=>!gone.has(w)))save();
      }
    }
    const save=()=>write(keyOf(cols),{mode,user:userOrder,ids,row:ROW,seen:Object.keys(catalog),retired:retire,free:free?free.map(({id:i,x,y,w,h:hh})=>({id:i,x,y,w,h:hh})):null});

    // ---- schede ---------------------------------------------------------------------------------------------------------------
    function instance(wid){
      if(inst.has(wid))return inst.get(wid);
      const def=catalog[wid],api=def.build(ctx)||{},card=api.el||api;
      const wg=h('div.wg',{dataset:{wid,kind:def.kind||'text'}});
      const grip=h('button.wg__btn.wg__grip',{type:'button','aria-label':`Sposta «${def.title}»`,title:'Trascina per spostare (frecce: sposta, Maiusc+frecce: ridimensiona)'},icon('grid'));
      const fit=h('button.wg__btn',{type:'button','aria-label':`Adatta «${def.title}» al contenuto`,title:'Adatta al contenuto',onclick:()=>fitOne(wid)},icon('refresh'));
      const hide=h('button.wg__btn',{type:'button','aria-label':`Togli «${def.title}»`,title:'Togli dalla pagina',onclick:()=>remove(wid)},icon('x'));
      const bar=h('div.wg__bar',h('span.wg__name',def.title),h('span.grow'),fit,hide,grip);
      const handles=['e','s','se'].map(k=>h(`span.wg__rs.wg__rs--${k}`,{dataset:{k}}));
      wg.append(card,bar,...handles);
      const rec={wid,def,wg,card,api,fit,F:W.b.fitter(card),m:null,box:null,sig:'',need:0,key:''};
      grip.addEventListener('pointerdown',e=>startDrag(e,wid,'move'));
      handles.forEach(hd=>hd.addEventListener('pointerdown',e=>startDrag(e,wid,hd.dataset.k)));
      grip.addEventListener('keydown',e=>keyMove(e,wid));
      // il contenuto cambia (dati nuovi, stato, testo): si riadatta subito alla misura che ha, poi si rimisura solo questa scheda
      rec.quiet=()=>rec.mo?.takeRecords();
      // `data-grid-still`: zone che si aggiornano di continuo a misura fissa (mappa, cruscotto e testi del replay): i loro cambi non fanno rimisurare la scheda
      const counts=list=>list.some(x=>!(x.target.nodeType===1?x.target:x.target.parentElement)?.closest('[data-grid-still]'));
      rec.absorb=()=>{if(counts(rec.mo?.takeRecords()||[])){rec.key='';dirty.add(wid);}};
      if(typeof MutationObserver==='function'){
        rec.mo=new MutationObserver(list=>{if(!counts(list))return;rec.key='';dirty.add(wid);if(settled&&visible&&rec.box)adapt(wid,true);schedule();});
        rec.mo.observe(card,{childList:true,subtree:true,characterData:true});
      }
      inst.set(wid,rec);return rec;
    }
    function remove(wid){
      const i=ids.indexOf(wid);if(i<0)return;ids.splice(i,1);if(free)free=free.filter(x=>x.id!==wid);
      const r=inst.get(wid);r?.api.hide?.();r?.wg.remove();animate();layout(true);save();tools.update();
    }
    function add(wid){
      if(ids.includes(wid))return;
      const r=instance(wid);canvas.append(r.wg);if(visible)r.api.show?.();ids.push(wid);
      if(free){const n=natural(wid);free.push({id:wid,...slot(free,n.w,n.h,cols),...n});}
      animate();layout(true);save();tools.update();
    }

    // ---- misura ----------------------------------------------------------------------------------------------------------------
    const heightAt=(r,w)=>{r.wg.classList.add('is-measuring-h');r.wg.style.width=`${w}px`;const t=r.card.offsetHeight;r.wg.classList.remove('is-measuring-h');return t;};
    function prepare(r,w){
      r.F.flow(span(w));const hh=W.b.chartHeight(span(w)-34);
      for(const s of r.F.charts())s.style.height=`${hh}px`;
      r.wg.classList.add('is-measuring-h');r.wg.style.width=`${span(w)}px`;
    }
    const unprepare=r=>{r.wg.classList.remove('is-measuring-h');for(const s of r.F.charts())s.style.height='';};
    /** Altezze ammesse (px con lo spazio sotto) per una scheda alta `full` px a quella larghezza: minima, giusta, massima utile. */
    function range(wid,r,w,full,li){
      const kh=kindH(wid),px=span(w),n=r.F.charts().length;let min=full,pref=full,max=full;
      if(n){min=full-n*(W.b.chartHeight(px-34)-W.b.CHART_MIN);max=full+n*Math.round(clamp(px*.14,30,90));}
      if(li&&!r.F.open){
        if(li.scroll){min=full-li.shown+3*li.rh;pref=full-li.shown+Math.min(5,li.n)*li.rh;}
        else if(li.lines>ROWS_PREF){pref=full-(li.lines-ROWS_PREF)*li.rh+MORE_H;min=full-(li.lines-ROWS_MIN)*li.rh+MORE_H;}
        else if(li.lines>ROWS_MIN+1)min=full-(li.lines-ROWS_MIN)*li.rh+MORE_H;
      }else if(li&&r.F.open&&!li.scroll)min=pref=max=full+MORE_H;
      if(r.type==='map'||r.type==='scene')max=Math.max(full,kh)+220;
      min=Math.max(min,kh?Math.min(kh,full):0);pref=Math.max(pref,min,r.type==='chart'?0:kh);
      if(wide(wid))min=pref=max=Math.max(full,kh);
      const v=x=>Math.ceil(x+GAP-.01);
      return {min:v(min),pref:v(pref),max:v(Math.max(max,pref))};
    }
    /** Larghezza naturale (max-content) di una lista di schede, in px, e larghezza «comoda» (sottotitoli degli elenchi su una riga intera). */
    function naturals(recs){
      for(const r of recs){r.F.clear();r.F.flow(0);r.wg.classList.add('is-measuring');}
      const nat=recs.map(r=>r.card.offsetWidth);
      for(const r of recs)r.F.kvNat=Math.max(0,...r.F.kvs().flatMap(kv=>[...kv.children].map(c=>c.offsetWidth)));
      const subs=recs.flatMap(r=>[...r.card.querySelectorAll('.b-list .item__main > span')]);
      for(const s of subs)s.style.contain='none';
      const comfort=recs.map(r=>r.card.offsetWidth);
      for(const r of recs)r.F.rowNat=Math.max(0,...[...r.card.querySelectorAll('.b-list > .item')].map(i=>i.offsetWidth));
      for(const s of subs)s.style.contain='';
      for(const r of recs)r.wg.classList.remove('is-measuring');
      return recs.map((r,i)=>({nat:nat[i],comfort:Math.min(560,comfort[i])}));
    }
    /** Per ogni scheda: larghezza minima, ideale e massima (unità) e le altezze ammesse per ogni larghezza. Letture raggruppate per larghezza. */
    function measureAll(list){
      const key=r=>`${cols}:${cell.toFixed(2)}:${r.F.open}:${Math.round(r.need)}`;
      const recs=list.map(wid=>inst.get(wid)).filter(r=>!r.m||r.key!==key(r));if(!recs.length)return new Set();
      for(const r of recs)r.key=key(r);
      for(const r of recs){r.F.clear();r.type=r.F.type(r.def.kind);}
      const open=recs.filter(r=>!kindOf(r.wid)),nat=naturals(open);
      open.forEach((r,i)=>{r.nat=nat[i];});
      for(const r of recs){
        const k=kindOf(r.wid),m={type:r.type,h:{}};r.m=m;
        if(k?.w==='full'){m.lo=m.ideal=m.max=cols;continue;}
        if(k){
          // il minimo del tipo, ma mai più stretto dell'intestazione (titolo e azione su una riga)
          const hd=r.card.querySelector(':scope > .card__head');let hw=0;
          if(hd){hd.style.width='max-content';hw=hd.offsetWidth+34;hd.style.width='';}
          m.lo=Math.min(cols,Math.max(units(k.w),units(hw)));m.ideal=clamp(Math.round(((IDEALW[r.type]||360)+GAP)/step()),m.lo,cols);
        }else{
          m.lo=Math.min(capFor(cols),units(Math.max(r.nat.nat,r.need)));
          m.ideal=clamp(units(Math.max(r.nat.comfort,IDEALW[r.type]||0)),m.lo,cols);
        }
        let px=MAXW[r.type]||640;
        if(r.F.kvs().some(kv=>kv.children.length>=4))px=Math.max(px,2*r.F.kvNat+240);
        if(r.F.lists().some(l=>r.F.rows(l).length>=3&&!l.classList.contains('signals')))px=Math.max(px,1000);
        m.max=clamp(Math.floor((px+GAP)/step()),m.ideal,cols);
      }
      for(let w=MIN;w<=cols;w++){
        const at=recs.filter(r=>r.m.lo<=w&&(r.m.lo<cols||w===cols));if(!at.length)continue;
        for(const r of at)prepare(r,w);
        const tall=at.map(r=>r.card.offsetHeight),li=at.map(r=>r.F.list());
        for(const r of at)unprepare(r);
        at.forEach((r,i)=>{r.m.h[w]=range(r.wid,r,w,tall[i],li[i]);});
      }
      return new Set(recs.map(r=>r.wid));
    }
    /** Misura naturale di una scheda: mezze celle × righe (posizione libera: «Adatta», «Aggiungi»). */
    function natural(wid){
      const r=inst.get(wid);measureAll([wid]);const w=Math.min(cols,wide(wid)?cols:r.m.ideal);
      return {w,h:Math.max(MIN_H,Math.ceil((r.m.h[w]||r.m.h[cols]).pref/ROW-.01))};
    }

    // ---- disposizione ----------------------------------------------------------------------------------------------------------
    let schedId=0,fitTimer=0,sizeTimer=0,wideTimer=0,lastWide=0;const fitLater=new Set();
    function schedule(){if(schedId)return;schedId=requestAnimationFrame(()=>{schedId=0;layout(false);});}
    let curW=0,prevW=0,flipAt=0;
    function widthNow(){
      let width=canvas.clientWidth;if(!width)return 0;
      // la barra di scorrimento che compare e scompare non deve far oscillare la pagina
      if(width!==curW){const now=performance.now();if(width===prevW&&now-flipAt<1200&&Math.abs(width-curW)<=20)width=Math.min(width,curW);else{prevW=curW;curW=width;flipAt=now;}}
      return width;
    }
    function layout(force){
      if(!ready)return;const width=widthNow();if(!width)return;
      for(const r of inst.values())r.absorb();
      const c=colsFor(width),cl=(width-(c-1)*GAP)/c,other=c!==cols,resized=other||Math.abs(cl-cell)>.05;cell=cl;
      if(other){cols=c;load();for(const wid of ids){const r=instance(wid);if(!r.wg.isConnected)canvas.append(r.wg);}for(const [wid,r] of inst)if(!ids.includes(wid))r.wg.remove();tools.update();}
      if(halfRows){halfRows=false;if(free){free=toRows(free,step());save();}}
      for(const wid of ids){const r=inst.get(wid);r.wg.classList.toggle('is-manual',mode==='free');r.fit.hidden=mode!=='free';}
      const touched=[...dirty].filter(wid=>ids.includes(wid));dirty.clear();
      if(mode==='free'){placeFree(force||resized?ids:touched,force||resized);}
      else if(resized&&!other&&!force&&settled&&bands.length){
        // mentre si ridimensiona la finestra le file seguono la larghezza; si ricompongono quando si ferma
        placeFill();clearTimeout(sizeTimer);sizeTimer=setTimeout(()=>layout(true),140);
      }
      else if(force||resized||!settled||!bands.length)compose();
      else if(touched.length)refresh(touched);
      later(force||resized?ids:touched);
      for(const r of inst.values())r.quiet();
    }
    function later(list){
      // i testi si controllano a dimensione finale (dopo l'animazione della cella)
      for(const wid of list)fitLater.add(wid);
      clearTimeout(fitTimer);fitTimer=setTimeout(()=>{for(const wid of fitLater){const r=inst.get(wid);if(r){r.absorb();fitText(r.card);r.quiet();}}fitLater.clear();},360);
    }
    function compose(){
      const before=bands.map(b=>b.H).join();
      const done=measureAll(ids);
      const cards=Object.fromEntries(ids.map(wid=>[wid,inst.get(wid).m])),r=fill(ids,cards,cols,step(),userOrder);
      bands=r.bands;placeFill();
      for(const wid of ids)adapt(wid,done.has(wid));
      if(before!==bands.map(b=>b.H).join())lastChange=performance.now();
    }
    /** Dati nuovi: le schede restano dove sono. Se una non entra più cresce la sua fila; la pagina si ricompone solo se una scheda non entra più in larghezza (al massimo ogni 10 s). */
    function refresh(wids){
      const open=wids.map(wid=>inst.get(wid)).filter(r=>r.box&&!kindOf(r.wid)),nat=naturals(open);let wider=false;
      open.forEach((r,i)=>{const u=Math.min(capFor(cols),units(nat[i].nat));if(u>r.box.w){r.need=Math.max(r.need,nat[i].nat);wider=true;}});
      if(wider){
        const now=performance.now(),wait=now-shownAt<10000?0:lastWide+10000-now;
        if(wait<=0){lastWide=now;compose();return;}
        if(!wideTimer)wideTimer=setTimeout(()=>{wideTimer=0;lastWide=performance.now();layout(true);},wait);
      }
      let grow=false;
      for(const wid of wids){
        const r=inst.get(wid),b=r.box;if(!b)continue;
        r.F.clear();r.type=r.F.type(r.def.kind);prepare(r,b.w);const full=r.card.offsetHeight,li=r.F.list();unprepare(r);
        const g=range(wid,r,b.w,full,li),cur=b.ph+GAP;r.m.h[b.w]=g;
        if(g.min>cur+1||cur-g.max>110)grow=true;
      }
      if(grow){for(const b of bands)fixBand(b);placeFill();for(const wid of ids)adapt(wid,wids.includes(wid));}
      else for(const wid of wids)adapt(wid,true);
    }
    function fixBand(b){
      const R=b.cols.map(c=>c.ids.map(x=>inst.get(x).m.h[c.w])),types=b.cols.map(c=>c.ids.map(x=>inst.get(x).m.type)),al=aligned(types,R);
      const floor=Math.max(...R.map(c=>sum(c.map(x=>x.min))),...al.map(a=>a.sum));
      b.H=Math.max(floor,Math.min(b.H,Math.max(...R.map(c=>sum(c.map(x=>x.max))))));
      b.cols.forEach((c,i)=>{c.hs=rowsFor(al,i,b.H)||spread(types[i],R[i],b.H);});
    }
    function put(wid,box,except){
      const r=inst.get(wid);r.box=box;
      if(wid!==except)Object.assign(r.wg.style,{width:`${box.pw}px`,height:`${box.ph}px`,transform:`translate(${box.px}px,${box.py}px)`});
    }
    function finish(bottom){
      canvas.style.height=`${Math.max(0,bottom-GAP)}px`;
      canvas.style.setProperty('--cell',`${cell}px`);canvas.style.setProperty('--gap',`${GAP}px`);
      canvas.dataset.cols=String(cols);canvas.dataset.mode=mode;
      if(settled)canvas.classList.add('is-ready');
    }
    function placeFill(except){
      let y=0;
      for(const b of bands){
        let x=0;
        for(const c of b.cols){
          let yy=y;
          c.ids.forEach((wid,k)=>{put(wid,{x,w:c.w,px:x*step(),py:yy,pw:span(c.w),ph:c.hs[k]-GAP},except);yy+=c.hs[k];});
          x+=c.w;
        }
        y+=b.H;
      }
      finish(y);
    }
    /** Posizione libera: ogni scheda nella sua cella. Cruscotto, 3D principale e moduli crescono col contenuto; un elenco aperto con «Altri N» si allunga finché non si richiude. */
    function placeFree(list,all,first=null,except=null){
      const shown=free.map(i=>({...i}));
      if(all)naturals(ids.map(i=>inst.get(i)).filter(r=>!kindOf(r.wid)));
      for(const it of shown){
        const r=inst.get(it.id);r.type=r.type||r.F.type(r.def.kind);
        if(wide(it.id)){r.F.clear();r.F.flow(span(it.w));it.h=Math.max(it.h,rows(Math.max(heightAt(r,span(it.w)),kindH(it.id))));}
        else if(r.F.open){r.F.clear();r.F.flow(span(it.w));it.h=Math.max(it.h,rows(heightAt(r,span(it.w))+MORE_H));}
      }
      resolve(shown,first);
      let bottom=0;
      for(const it of shown){bottom=Math.max(bottom,it.y+it.h);put(it.id,{x:it.x,w:it.w,px:it.x*step(),py:it.y*ROW,pw:span(it.w),ph:it.h*ROW-GAP},except);}
      finish((bottom+(editing?10:0))*ROW);
      for(const wid of ids)adapt(wid,all||list.includes(wid));
    }
    // ---- il contenuto si adatta alla misura ricevuta ----------------------------------------------------------------------------
    function adapt(wid,force){
      const r=inst.get(wid),b=r?.box;if(!b)return;
      const sig=`${Math.round(b.pw)}x${Math.round(b.ph)}:${r.F.open}`;if(!force&&r.sig===sig)return;r.sig=sig;
      r.F.fit(b.pw,b.ph,()=>heightAt(r,b.pw),()=>toggleList(wid));
      r.quiet();
    }

    /** «Altri N» / «Mostra meno»: la fila dell'elenco si allunga (o torna com'era), le altre schede restano al loro posto. */
    function toggleList(wid){
      const r=inst.get(wid),b=bands.find(x=>x.seq.includes(wid));r.F.open=!r.F.open;animate();
      if(mode!=='fill'||!settled||!b){layout(true);return;}
      if(r.F.open)b.closed=b.closed??b.H;else if(!b.seq.some(x=>inst.get(x).F.open)&&b.closed){b.H=b.closed;b.closed=null;}
      const w=r.box.w;r.key='';r.F.clear();prepare(r,w);const full=r.card.offsetHeight,li=r.F.list();unprepare(r);
      r.m.h[w]=range(wid,r,w,full,li);fixBand(b);placeFill();
      for(const x of ids)adapt(x,x===wid);
      later([wid]);
    }

    // ---- i due modi ------------------------------------------------------------------------------------------------------------
    function setMode(next,{fresh=false}={}){
      if(next===mode&&!fresh)return;
      if(next==='free'){
        if(fresh||!free)free=toFree(bands);
        else{
          free=free.filter(i=>ids.includes(i.id));
          for(const wid of ids)if(!free.some(i=>i.id===wid)){const n=natural(wid);free.push({id:wid,...slot(free,n.w,n.h,cols),...n});}
        }
      }
      mode=next;animate();layout(true);save();tools.update();
    }
    /** Le file come si vedono ora diventano posizioni libere: da qui decide l'utente. */
    function goFree(){if(mode==='free')return;setMode('free',{fresh:true});toast('Posizione libera: ogni scheda resta dove la metti');}
    function fitOne(wid){
      const it=free?.find(x=>x.id===wid);if(!it||mode!=='free')return;
      const n=natural(wid);it.w=n.w;it.h=n.h;it.x=Math.min(it.x,cols-it.w);resolve(free,wid);animate();layout(true);save();
    }
    /** Larghezza minima in posizione libera: 1 cella; cruscotto, 3D principale e moduli almeno mezza pagina. */
    const minW=wid=>wide(wid)?Math.min(cols,Math.max(6,cols/2)):MIN;

    // ---- trascinare e ridimensionare --------------------------------------------------------------------------------------------
    function startDrag(e,wid,how){
      if(e.button!==undefined&&e.button!==0)return;e.preventDefault();
      const r=inst.get(wid),target=e.currentTarget;try{target.setPointerCapture(e.pointerId);}catch{/* non supportato */}
      if(how!=='move')goFree();
      const o={...r.box},sx=e.clientX,sy=e.clientY,top0=canvas.getBoundingClientRect().top,S=step(),base=free?.map(i=>({...i})),order0=bands.flatMap(b=>b.seq);
      canvas.classList.add('is-dragging');r.wg.classList.add('is-active');ghost.hidden=false;
      const outline=()=>Object.assign(ghost.style,{width:`${r.box.pw}px`,height:`${r.box.ph}px`,transform:`translate(${r.box.px}px,${r.box.py}px)`});
      outline();let last='';
      if(mode==='fill'&&how==='move'){ids=order0;userOrder=true;}
      const moveFree=(dx,dy)=>{
        const start=base.find(i=>i.id===wid);
        const it={...start};
        if(how==='move'){it.x=clamp(Math.round((o.px+dx)/S),0,cols-it.w);it.y=Math.max(0,Math.round((o.py+dy)/ROW));r.wg.style.transform=`translate(${o.px+dx}px,${o.py+dy}px)`;}
        else{
          if(how!=='s')it.w=clamp(Math.round((o.pw+dx+GAP)/S),minW(wid),cols-it.x);
          if(how!=='e')it.h=Math.max(MIN_H,Math.round((o.ph+dy+GAP)/ROW));
        }
        const key=[it.x,it.y,it.w,it.h].join();if(key===last)return;last=key;
        free=resolve(base.map(i=>i.id===wid?it:{...i}),wid);
        placeFree([],false,wid,how==='move'?wid:null);
      };
      const moveFill=(dx,dy,ev,cr)=>{
        r.wg.style.transform=`translate(${o.px+dx}px,${o.py+dy}px)`;
        const px=ev.clientX-cr.left,py=ev.clientY-cr.top;
        const over=ids.map(i=>inst.get(i)).find(q=>q!==r&&px>=q.box.px&&px<=q.box.px+q.box.pw&&py>=q.box.py&&py<=q.box.py+q.box.ph);if(!over)return;
        const b=over.box,after=b.pw>b.ph*1.1?px>b.px+b.pw/2:py>b.py+b.ph/2,key=over.wid+after;if(key===last)return;last=key;
        const next=ids.filter(i=>i!==wid);next.splice(next.indexOf(over.wid)+(after?1:0),0,wid);
        if(next.join()===ids.join())return;
        ids=next;bands=fill(ids,Object.fromEntries(ids.map(i=>[i,inst.get(i).m])),cols,S,true).bands;
        placeFill(wid);for(const i of ids)if(i!==wid)adapt(i,false);
      };
      const onMove=ev=>{
        const cr=canvas.getBoundingClientRect(),dx=ev.clientX-sx,dy=ev.clientY-sy-(cr.top-top0);
        if(mode==='free')moveFree(dx,dy);else moveFill(dx,dy,ev,cr);
        outline();
        if(ev.clientY>innerHeight-70)scrollBy(0,16);else if(ev.clientY<70)scrollBy(0,-16);
      };
      const end=()=>{
        target.removeEventListener('pointermove',onMove);target.removeEventListener('pointerup',end);target.removeEventListener('pointercancel',end);
        canvas.classList.remove('is-dragging');r.wg.classList.remove('is-active');ghost.hidden=true;
        animate();layout(true);save();r.api.resize?.();
      };
      target.addEventListener('pointermove',onMove);target.addEventListener('pointerup',end);target.addEventListener('pointercancel',end);
    }
    function keyMove(e,wid){
      const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!d)return;e.preventDefault();
      if(mode==='fill'&&e.shiftKey)goFree();
      if(mode==='free'){
        const it=free.find(x=>x.id===wid);
        if(e.shiftKey){it.w=clamp(it.w+d[0],minW(wid),cols-it.x);it.h=Math.max(MIN_H,it.h+d[1]);}
        else{it.x=clamp(it.x+d[0],0,cols-it.w);it.y=Math.max(0,it.y+d[1]);}
        resolve(free,wid);
      }else{
        ids=bands.flatMap(b=>b.seq);userOrder=true;
        const i=ids.indexOf(wid),j=clamp(i+(d[0]||d[1]),0,ids.length-1);ids.splice(i,1);ids.splice(j,0,wid);
      }
      animate();layout(true);save();inst.get(wid).api.resize?.();
    }

    // ---- barra degli strumenti -------------------------------------------------------------------------------------------------
    // sul telefono la barra sta su una riga: Aggiungi e Ripristina sono icone
    const small=ctx.mode!=='desktop',label=text=>small?null:text;
    const doneBtn=h('button.btn.btn--sm.grid-tools__done',{type:'button',onclick:()=>setEditing(false)},small?null:icon('check'),'Fatto');
    const addBtn=h('button.btn.btn--soft.btn--sm.grid-tools__add',{type:'button','aria-label':'Aggiungi una scheda',title:'Aggiungi una scheda',onclick:picker},icon('plus'),label('Aggiungi'));
    const resetBtn=h('button.btn.btn--ghost.btn--sm',{type:'button','aria-label':'Ripristina la disposizione',title:'Ripristina la disposizione',onclick(){
      if(!confirm('Ripristinare la disposizione predefinita di questa pagina?'))return;
      for(const c of [16,12,8]){write(keyOf(c),null);write(`${OLD_KEY}:${id}:${c}`,null);}
      for(const r of inst.values()){r.api.hide?.();r.wg.remove();r.mo?.disconnect();}inst.clear();load();
      for(const wid of ids)canvas.append(instance(wid).wg);if(visible)for(const r of inst.values())r.api.show?.();layout(true);tools.update();toast('Disposizione ripristinata');}},small?icon('refresh'):'Ripristina');
    const hint=h('span.muted.small.grid-tools__hint'),modeBox=h('span');let modeShown='';
    tools.hidden=true;tools.setAttribute('role','toolbar');tools.setAttribute('aria-label','Modifica della pagina');
    tools.append(modeBox,hint,h('span.grow'),addBtn,resetBtn,doneBtn);
    tools.update=()=>{
      tools.hidden=!editing;
      addBtn.disabled=Object.keys(catalog).every(w=>ids.includes(w));
      if(!editing||modeShown===mode)return;modeShown=mode;
      modeBox.replaceChildren(W.segmented([['fill','Riempi'],['free','Libera']],mode,v=>setMode(v)));
      hint.textContent=mode==='free'?'Metti ogni scheda nella cella che vuoi: gli spazi vuoti restano.':'Le file si chiudono da sole: trascina per cambiare l’ordine, ridimensiona per passare a Libera.';
    };
    function setEditing(on){
      if(editing===on)return;editing=on;canvas.classList.toggle('is-editing',on);modeShown='';tools.update();if(!on)save();
      if(mode==='free'&&ready&&visible)layout(true);
      document.body.classList.toggle('is-grid-editing',on);notify();
      if(on)requestAnimationFrame(()=>doneBtn.focus({preventScroll:true}));
    }
    function picker(){
      // Le schede da aggiungere, a gruppi e con ricerca: sono molte (come quelle del sito classico).
      const search=h('input.field',{type:'search',placeholder:'Cerca una scheda',autocomplete:'off','aria-label':'Cerca una scheda',oninput:()=>paint()}),list=h('div.picker__list');
      const box=h('div.picker',h('h2',{style:{marginBottom:'6px'}},'Aggiungi una scheda'),note?h('p.muted',{style:{marginBottom:'10px'}},note):null,search,list,
        h('div.row',{style:{marginTop:'14px'}},h('button.btn.grow',{type:'button',onclick:()=>ov.close()},'Fatto')));
      const paint=()=>{
        const term=search.value.trim().toLowerCase(),groups=new Map();
        for(const [wid,d] of Object.entries(catalog)){
          if(ids.includes(wid))continue;
          if(term&&!`${d.title} ${d.about||''} ${d.group||''}`.toLowerCase().includes(term))continue;
          const g=d.group||'Altre schede';if(!groups.has(g))groups.set(g,[]);
          groups.get(g).push(h('button.item',{type:'button',onclick(){add(wid);paint();}},h('span.item__icon',icon(d.icon||'grid')),h('span.item__main',h('strong',d.title),h('span',d.about||'')),icon('plus','item__go')));
        }
        list.replaceChildren(...(groups.size?[...groups].flatMap(([g,rows])=>[h('h3.group-title',g),h('div.list',rows)]):[h('div.empty',icon('check'),term?'Nessuna scheda corrisponde.':'Ci sono già tutte le schede.')]));
        tools.update();
      };
      const ov=W.overlay(box,{sheet:!(ctx.mode==='desktop')});paint();
    }

    // ---- ciclo di vita -------------------------------------------------------------------------------------------------------
    function boot(){
      if(ready)return;ready=true;
      const width=canvas.clientWidth||1200;cols=colsFor(width);cell=0;
      load();for(const wid of ids)canvas.append(instance(wid).wg);
    }
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>{if(visible)schedule();}).observe(canvas);
    addEventListener('resize',()=>{if(visible)schedule();});
    // i caratteri arrivano dopo il primo disegno, e ogni stile ha i suoi: le larghezze naturali cambiano
    const refit=()=>{for(const r of inst.values()){r.key='';r.sig='';}if(ready&&visible)layout(true);};
    document.fonts?.ready?.then(refit);
    // un altro stile cambia bordi, caratteri e barra: ogni scheda si rimisura e si riadatta anche se la cella resta uguale (prima un cruscotto nascosto restava vuoto)
    document.addEventListener('wave:skin',()=>{for(const r of inst.values())r.need=0;requestAnimationFrame(refit);document.fonts?.ready?.then(refit);});
    tools.update();
    const api={el,
      toggleEdit:()=>setEditing(!editing),editing:()=>editing,shownAt:()=>shownAt_,rendered:()=>canvas.getClientRects().length>0,
      update(what){for(const r of inst.values())r.api.update?.(what);},
      show(){visible=true;shownAt_=++shownSeq;boot();notify();shownAt=performance.now();
        if(!settled&&!settleTimer){lastChange=shownAt;settleTimer=setInterval(()=>{const now=performance.now();if(now-lastChange>600||now-shownAt>3000){settled=true;clearInterval(settleTimer);settleTimer=0;layout(true);canvas.classList.add('is-ready');}},150);}
        for(const r of inst.values())r.api.show?.();requestAnimationFrame(()=>{layout(true);schedule();});},
      hide(){visible=false;setEditing(false);for(const r of inst.values())r.api.hide?.();notify();},
      relayout:()=>layout(true),
      each:fn=>{for(const r of inst.values())fn(r.api);},
      widget:wid=>inst.get(wid)?.api,add:wid=>{if(catalog[wid])add(wid);}};
    ALL.push(api);return api;
  }
  /** Griglia da schede già costruite: of(id, ctx, [[id, titolo, icona, tipo|null, elemento, nuova?]]) (nuova = `fresh`, GUI-099). Il tipo serve solo per 3D, mappe, grafici e schede a riga intera. */
  create.of=(id,ctx,list)=>{
    const catalog={};
    for(const [wid,title,ic,kind,el,fresh] of list){el.classList.add('wcard');catalog[wid]={title,icon:ic,kind:typeof kind==='string'?kind:undefined,fresh:!!fresh,build:()=>el};}
    return create({id,catalog,defaults:list.map(x=>x[0]),ctx});
  };
  /** La griglia della pagina aperta: la mostrata per ultima tra quelle visibili (o null). */
  create.active=()=>ALL.filter(g=>g.rendered()).sort((a,b)=>b.shownAt()-a.shownAt())[0]||null;
  Object.assign(create,{resolve,slot,toFree,toRows,fill,spread,colsFor,KINDS});
  root.WaveNext=Object.assign(root.WaveNext||{},{grid:create});
  if(typeof module!=='undefined'&&module.exports)module.exports={resolve,slot,toFree,toRows,fill,spread,colsFor};
})(globalThis);
