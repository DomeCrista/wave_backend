/* WAVE Next — blocchi standard delle schede (ADR-0131, GUI-063 consegna 8, passo 2).
   Ogni scheda di testo si compone solo di questi pezzi, così spazi e distribuzione (cards.scss) valgono per costruzione e non per riconoscimento della struttura:
     card    intestazione standard (icona, titolo, azione a destra) + corpo `.b-body`
     stat    il dato principale (barre facoltative, titolo, sottotitolo): sta al centro
     value   un valore grande con unità: sta al centro
     list    elenco di `row`: le righe si dividono l'altezza
     kv      coppie etichetta/valore con stato colorato: le righe si dividono l'altezza
     facts   griglia di valori (etichetta, valore grande, nota)
     chart   grafici e disegni: prendono lo spazio e stanno al centro
     note    una frase in alto · foot  il piede, in basso · empty  stato vuoto · slot  contenitore che si riempie dopo
     text    un testo che va a capo (messaggio, consiglio) · acts  le azioni di una riga (nel lato destro)
     kpi / meter / tile   le tessere (etichetta, valore, dettaglio, barra)
   Le azioni di una scheda (link, «Apri», «Tutti») stanno nell'intestazione, mai in fondo al corpo.
   In fondo al file: `W.b.fitter(card)`, la scheda che si adatta alla misura ricevuta dalla griglia (GUI-068, ADR-0137), uguale per ogni scheda fatta di blocchi. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon}=W;
  const STATE_OK=/^(Chiuso|Inserita|Accesi|Valido|Attivo)/,STATE_BAD=/^(Aperto|Aperte|Non inserita|Non allacciata)/,STATE_OFF=/Non disponibile|n\.d\./;
  /** Stato di una coppia dal testo del valore, quando non è dato: ok, bad, off o nessuno. */
  const stateOf=text=>STATE_BAD.test(text||'')?'bad':STATE_OK.test(text||'')?'ok':STATE_OFF.test(text||'')?'off':null;
  const clean=k=>k.flat(Infinity).filter(x=>x!=null&&x!==false&&x!=='');

  const B={stateOf};
  /** Scheda: {title, icon, action, cls, attrs}, poi i blocchi del corpo. Il corpo si riempie di nuovo con `B.fill(card, ...)`. */
  B.card=({title,icon:ic=null,action=null,cls='',attrs={}}={},...body)=>{
    const b=h('div.b-body',...clean(body)),el=h(`section.card.wcard.b-card${cls}`,attrs,h('div.card__head',ic?icon(ic):null,h('h2',title),action),b);
    el.body=b;return el;
  };
  B.fill=(card,...k)=>{(card.body||card).replaceChildren(...clean(k));return card;};
  B.slot=(...k)=>h('div.b-slot',...clean(k));
  B.bars=(level,max=5)=>h('span.sigbars',{role:'img','aria-label':`${level} su ${max}`},Array.from({length:max},(_,i)=>h(`i${i<level?'.on':''}`)));
  B.stat=({level=null,title,sub=null})=>h('div.b-stat',level!=null?B.bars(level):null,h('div.b-stat__t',h('strong',title),sub?h('span',sub):null));
  B.value=(v,unit=null)=>h('strong.b-value',v,unit?h('small',unit):null);
  B.list=(...rows)=>h('div.list.b-list',...clean(rows));
  /** Riga di elenco: {icon, tone, title, sub, side, sideSub, go, href, onclick, attrs, cls}. `side`/`sideSub` accettano testo o nodi. */
  B.row=({icon:ic=null,tone=null,title,sub=null,side=null,sideSub=null,go=null,href=null,onclick=null,attrs={},cls=''})=>{
    const tag=href?`a.item${cls}`:onclick?`button.item${cls}`:`div.item${cls}`;
    return h(tag,{...(href?{href}:{}),...(onclick&&!href?{type:'button'}:{}),...(onclick?{onclick}:{}),...attrs},
      ic?h('span.item__icon',{class:tone?`is-${tone}`:''},icon(ic)):null,
      h('span.item__main',h('strong',title),sub!=null&&sub!==''?h('span',sub):null),
      side!=null||sideSub!=null?h('span.item__side',side!=null?(side instanceof Node?side:h('strong',side)):null,sideSub!=null?(sideSub instanceof Node?sideSub:h('span',sideSub)):null):null,
      go?icon(go,'item__go'):null);
  };
  /** Coppie [etichetta, valore, stato?]: valore vuoto = «—»; stato non dato = dedotto dal testo. */
  B.kv=rows=>h('dl.dl.kv.b-kv',rows.filter(Boolean).map(([k,v,s])=>{const st=s===undefined?stateOf(v):s;return h('div',h('dt',k),h('dd',{dataset:st?{state:st}:{}},v==null||v===''?'—':v));}));
  B.facts=rows=>h('dl.dl.b-facts',rows.filter(Boolean).map(([k,v,note])=>h('div',h('dt',k),h('dd',v),note?h('small',note):null)));
  B.chart=(...k)=>h('div.b-chart',...clean(k));
  B.note=(...k)=>h('p.b-note',...clean(k));
  /** Testo che va a capo (un messaggio, un consiglio): non allarga la scheda. */
  B.text=(...k)=>h('p.b-text',...clean(k));
  /** Azioni di una riga (pulsanti, allegati): stanno nel lato destro della riga, sotto il valore. */
  B.acts=(...k)=>h('span.b-acts',...clean(k));
  B.foot=(...k)=>h('p.b-foot',...clean(k));
  B.empty=(ic,text)=>h('div.empty.b-empty',icon(ic),text);
  B.skeleton=(height=64)=>h('div.skel.b-skel',{style:{height:`${height}px`}});
  // ---- tessere -----------------------------------------------------------------------------------------------------------------------------------
  B.kpi=({icon:ic=null,label,value='—',sub='',valueId=null,subId=null})=>h('div.kpi',h('span.kpi__label',ic?icon(ic):null,label),h('strong.kpi__value',valueId?{id:valueId}:{},value),h('span.kpi__sub',subId?{id:subId}:{},sub||''));
  /** Barra di avanzamento 0-100. `tone`: 'ok' (verde), 'warn' (ambra), 'bad' (rossa), altrimenti il colore d'accento; `low` = ambra (riserva). */
  B.meter=(percent,{low=false,tone=null,id=null}={})=>h(`div.meter${low?'.is-low':''}${tone?`.is-${tone}`:''}`,{'aria-hidden':'true'},h('i',{...(id?{id}:{}),style:{'--w':`${percent==null?0:Math.max(0,Math.min(100,percent))}%`}}));
  /** Tessera semplice (etichetta, valore, dettaglio, barra facoltativa) con `el.set(valore, dettaglio, percentuale?, tono?, livello?)`;
   *  il livello (`warning`, `critical`, `overdue`) colora il valore. */
  B.tile=({tile,icon:ic,label})=>{
    const k=B.kpi({icon:ic,label}),value=k.children[1],sub=k.children[2],el=h('section.card.tile.wcard',{dataset:{tile}},k);
    el.set=(v,s='',percent=null,tone=null,level=null)=>{
      value.textContent=v;sub.textContent=s;
      if(level)k.dataset.level=level;else delete k.dataset.level;
      const old=el.querySelector(':scope > .meter');
      if(percent==null){old?.remove();return;}
      const m=B.meter(percent,{tone});if(old)old.replaceWith(m);else el.append(m);
    };
    return el;
  };
  // ---- la scheda che si adatta alla sua misura (GUI-068) -----------------------------------------------------------------------------------------
  // Solo logica: gli stili in linea qui sotto cambiano la disposizione dei blocchi (colonne, righe nascoste, altezza dei grafici), mai colori o caratteri.
  const CHART_MIN=96,COL_GAP=16,PAD=34;
  /** Altezza giusta di un grafico largo `w` px. */
  B.chartHeight=w=>Math.max(120,Math.min(230,Math.round(w*.36)));
  B.CHART_MIN=CHART_MIN;
  /** Cosa si toglie, in ordine, quando la scheda è più piccola del contenuto: prima il contorno, mai il titolo e il dato principale. */
  const FIRST_OUT=['.b-foot','.b-note','.legend','.kpi__sub','.b-stat__t > span'];
  /** Blocchi composti (cruscotto): si rimpiccioliscono tutti insieme fino a SCALE_MIN, mai nascosti né smontati pezzo per pezzo. */
  const SCALE='[data-fit="scale"]',SCALE_MIN=.35;
  B.fitter=card=>{
    const off=[];let more=null,drawnAt=0;
    const F={open:false,kvNat:0,rowNat:0};
    const inner=()=>card.matches('.wcard')&&!card.matches('.wrapcard')?card:card.querySelector('.wcard')||card;
    const rowsOf=l=>[...l.children].filter(x=>x.classList.contains('item'));
    F.charts=()=>[...card.querySelectorAll('svg.chart')].filter(x=>x.redraw);
    F.lists=()=>[...card.querySelectorAll('.b-list')].filter(l=>rowsOf(l).length>1);
    F.longest=()=>F.lists().sort((a,b)=>rowsOf(b).length-rowsOf(a).length)[0]||null;
    F.kvs=()=>[...card.querySelectorAll('.b-kv')];
    F.rows=rowsOf;
    /** Il tipo della scheda, dai blocchi che contiene: decide quanto può allargarsi e chi usa meglio lo spazio in più. */
    F.type=kind=>{
      if(kind==='hero'||kind==='full'||kind==='map'||kind==='scene')return kind;
      if(F.charts().length)return 'chart';
      if(card.querySelector('.donut'))return 'donut';
      if(kind==='chart')return 'chart';
      if(card.matches('.tile')||card.querySelector('.tile'))return 'tile';
      if(card.querySelector('.b-list'))return 'list';
      if(card.querySelector('.b-kv'))return 'kv';
      if(card.querySelector('.b-facts'))return 'facts';
      return card.querySelector('.b-stat,.b-value')?'stat':'text';
    };
    const drop=el=>{if(!el||el.gridOff)return;el.gridOff=true;el.gridDisplay=el.style.display;el.style.display='none';off.push(el);};
    const back=el=>{el.style.display=el.gridDisplay||'';el.gridOff=false;};
    /** Torna al contenuto intero (per misurarlo). */
    F.clear=()=>{for(const el of off)back(el);off.length=0;more?.remove();more=null;for(const x of F.charts())x.style.height='';for(const x of card.querySelectorAll('.donut')){x.style.width='';x.style.height='';}for(const x of card.querySelectorAll('.map'))x.style.minHeight='';for(const x of card.querySelectorAll(SCALE))x.style.zoom='';inner().style.padding='';};
    /** Coppie ed elenchi su due colonne quando la scheda è abbastanza larga. */
    F.flow=w=>{
      const two=(el,rows,on)=>{
        if(!!el.gridTwo===on)return;el.gridTwo=on;
        Object.assign(el.style,on?{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(0,1fr)',columnGap:`${COL_GAP}px`,gridAutoRows:'1fr'}:{display:'',gridTemplateColumns:'',columnGap:'',gridAutoRows:''});
        rows.forEach((r,i)=>{r.style.borderBottom=on&&i>=rows.length-(rows.length%2||2)?'0':'';});
      };
      for(const kv of F.kvs()){
        const rows=[...kv.children],slim=w>0&&F.kvNat>0&&w<F.kvNat+PAD-12;two(kv,rows,rows.length>=4&&w>=2*(F.kvNat||230)+COL_GAP+PAD);
        // stretta: etichetta sopra, valore sotto
        if(!!kv.gridSlim!==slim){kv.gridSlim=slim;for(const r of rows){Object.assign(r.style,slim?{flexDirection:'column',alignItems:'stretch',justifyContent:'center',gap:'0'}:{flexDirection:'',alignItems:'',justifyContent:'',gap:''});r.lastElementChild.style.textAlign=slim?'left':'';}}
      }
      for(const l of F.lists()){if(l.classList.contains('signals'))continue;const rows=rowsOf(l);two(l,rows,rows.length>=3&&w>=2*Math.max(280,Math.min(520,F.rowNat||300))+COL_GAP+PAD);}
    };
    /** L'elenco che può accorciarsi: {n, lines, rh (altezza di una riga), scroll (scorre da sé), shown}. */
    F.list=()=>{
      const l=F.longest();if(!l)return null;const n=rowsOf(l).length;
      if(l.classList.contains('signals'))return {n,lines:n,rh:rowsOf(l)[0].offsetHeight||56,scroll:true,shown:l.offsetHeight};
      const lines=l.gridTwo?Math.ceil(n/2):n;return {n,lines,rh:l.offsetHeight/lines,scroll:false};
    };
    /** Adatta il contenuto a un riquadro di w×hh px. `natural()` = altezza del contenuto a questa larghezza; `toggle()` apre o richiude l'elenco. */
    F.fit=(w,hh,natural,toggle)=>{
      F.clear();F.flow(w);
      narrowHead();narrowRows();
      const ch=F.charts();
      if(ch.length)fitCharts(ch,hh,natural,w);
      const list=F.longest();
      if(list?.classList.contains('signals')){const rh=rowsOf(list)[0].offsetHeight||56,free=hh-(natural()-list.offsetHeight);list.style.maxHeight=`${Math.max(2*rh,Math.floor(free/rh)*rh)}px`;}
      else if(list&&F.open)addMore(list,'Mostra meno',toggle);
      else if(list&&natural()>hh+1)trim(list,hh,natural,toggle);
      if(natural()>hh+1)essential(hh,natural);
    };
    // in una scheda stretta il titolo vince sull'azione e sull'icona dell'intestazione
    function narrowHead(){
      const hd=inner().querySelector(':scope > .card__head'),h2=hd?.querySelector('h2');if(!h2)return;
      for(const x of [...hd.children].filter(x=>x!==h2).reverse()){if(h2.clientWidth>=Math.min(h2.scrollWidth,64))break;drop(x);}
    }
    // in una riga stretta il nome vince su icona, freccia e valore a destra (uguale per tutte le righe)
    function narrowRows(){
      const rows=[...card.querySelectorAll('.b-list > .item')];if(!rows.length)return;
      const tight=()=>rows.some(r=>{const m=r.querySelector('.item__main');return m&&m.clientWidth<64;});
      for(const sel of ['.item__icon','.item__go','.item__side'])if(tight())for(const r of rows)drop(r.querySelector(sel));
    }
    function fitCharts(ch,hh,natural,w){
      // sonda a 200 px: i contenitori con un'altezza minima propria non falsano il conto
      const probe=()=>{for(const x of ch)x.style.height='200px';return hh-natural()+200*ch.length;};
      let room=probe();
      for(const sel of ['.b-foot','.b-note','.b-facts','.legend'])if(room<CHART_MIN*ch.length)for(const x of inner().querySelectorAll(sel)){drop(x);room=probe();}
      const each=Math.max(40,Math.floor(room/ch.length)),now=Date.now(),still=now-drawnAt<4000;drawnAt=now;
      for(const x of ch){x.style.height=`${each}px`;x.redraw(Math.max(60,Math.round(x.getBoundingClientRect().width)||Math.round(w-PAD)),each,{still:still||!!x.drawn});}
    }
    function addMore(list,text,toggle){
      more=h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:toggle},text);Object.assign(more.style,{alignSelf:'flex-start',flex:'none'});list.after(more);return more;
    }
    function trim(list,hh,natural,toggle){
      const rows=rowsOf(list),cols=list.gridTwo?2:1,rh=list.offsetHeight/Math.ceil(rows.length/cols),btn=addMore(list,'Altri 00',toggle);
      let keep=Math.max(1,rows.length-Math.max(0,Math.ceil((natural()-hh)/Math.max(1,rh)-.02))*cols);
      for(;;){rows.forEach((x,i)=>{if(i>=keep)drop(x);});if(natural()<=hh+1||keep<=1)break;keep=Math.max(1,keep-cols);}
      const gone=rows.length-keep;
      if(gone>0)btn.textContent=gone===1?'Un altro':`Altri ${gone}`;else{btn.remove();more=null;}
    }
    // più piccola del contenuto: resta l'essenziale, ogni pezzo intero o niente
    function essential(hh,natural){
      const over=()=>natural()>hh+1;
      for(const sel of FIRST_OUT)for(const x of card.querySelectorAll(sel)){if(!over())break;drop(x);}
      for(const kv of F.kvs()){const rows=[...kv.children];for(let i=rows.length-1;i>0&&over();i--)drop(rows[i]);if(over())drop(kv);}
      for(const x of card.querySelectorAll('.map'))if(over())x.style.minHeight='60px';
      for(const x of card.querySelectorAll('.donut'))if(over()){const q=Math.max(44,Math.round(x.getBoundingClientRect().width-(natural()-hh)));x.style.width=x.style.height=`${q}px`;}
      if(more&&over())drop(more);
      // `zoom` (non transform) cambia anche la misura nel flusso: natural() vede subito il risultato
      for(const x of card.querySelectorAll(SCALE)){
        if(!over())break;if(x.gridOff)continue;
        let lo=SCALE_MIN,hi=1;x.style.zoom=String(lo);
        if(!over())for(let i=0;i<7;i++){const z=(lo+hi)/2;x.style.zoom=String(z);if(over())hi=z;else lo=z;}
        x.style.zoom=lo.toFixed(3);
      }
      const whole=x=>!x.closest(SCALE)&&!x.querySelector(SCALE);
      for(const sel of ['.b-text','.b-empty','.b-list','.b-facts','.meter'])for(const x of card.querySelectorAll(sel)){if(!over())break;if(whole(x))drop(x);}
      const body=inner().querySelector('.b-body');
      if(body&&over())for(const x of [...body.children].reverse()){if(!over())break;if(whole(x))drop(x);}
      // una cella sola sul telefono: il bordo interno scende al gradino sotto della scala (12)
      if(over())inner().style.padding='12px';
      // se è avanzato posto, torna ciò che ci sta, dal più importante
      for(const x of [...off].reverse()){if(x===more||x.closest('.card__head,.item')&&!x.classList.contains('item'))continue;back(x);if(over()){x.gridOff=true;x.style.display='none';}else off.splice(off.indexOf(x),1);}
    }
    return F;
  };

  /** Riquadro di caricamento sopra una sezione intera (GUI-073 replay, GUI-074 riepilogo): anello che gira con la percentuale, titolo e
   *  sottotitolo, barra (indeterminata senza percentuale), MB e velocità, parti in arrivo. Il contenitore deve avere `position: relative`.
   *  Compare dopo `delay` ms (niente lampo con dati già pronti) e si chiude in dissolvenza. set({sub, pct 0..1|null, done, rate, steps}),
   *  steps = [{key, label, state run|ok|off|later, info}] nell'ordine voluto. */
  B.loadPanel=function({title='Carico…',delay=120,label=title}={}){
    const txt=(e,t)=>{if(e._t!==t){e._t=t;e.textContent=t;}};
    const pct=h('strong.load-cover__pct',''),head=h('h2.load-cover__title',title),sub=h('p.load-cover__sub',''),fill=h('i');
    const bar=h('div.load-cover__bar',{role:'progressbar','aria-valuemin':'0','aria-valuemax':'100','aria-label':label},fill);
    const done=h('span.load-cover__done',''),rate=h('span.load-cover__rate',''),list=h('ol.load-cover__steps'),items=new Map();
    const el=h('div.load-cover',{hidden:true,role:'status',style:{'--load-delay':`${delay}ms`}},
      h('div.load-cover__panel',h('div.load-cover__head',h('div.load-cover__dial',h('span.load-cover__ring',{'aria-hidden':'true'}),pct),h('div.load-cover__txt',head,sub)),
        bar,h('div.load-cover__nums',done,rate),list));
    let open=false,hideT=0;
    const P={el,isOpen:()=>open,
      open(){if(open)return;open=true;clearTimeout(hideT);el.hidden=false;el.classList.remove('is-out');},
      close(){if(!open)return;open=false;el.classList.add('is-out');hideT=setTimeout(()=>{if(!open)el.hidden=true;},W.reduced()?0:420);},
      set({title:t,sub:s='',pct:p=null,done:d='',rate:r='',steps=[]}={}){
        if(t)txt(head,t);txt(sub,s);
        const known=Number.isFinite(p)&&p>0,n=known?Math.round(Math.min(1,p)*100):0;
        txt(pct,known&&n>=1?`${n}%`:'');el.classList.toggle('is-unknown',!known);fill.style.setProperty('--w',`${n}%`);bar.setAttribute('aria-valuenow',String(n));
        txt(done,d);txt(rate,r);
        const keys=steps.map(x=>x.key);
        for(const [k,li] of items)if(!keys.includes(k)){li.remove();items.delete(k);}
        steps.forEach((x,i)=>{
          let li=items.get(x.key);
          if(!li){li=h('li',h('span.load-cover__dot',icon('check')),h('span',''),h('small',''));items.set(x.key,li);}
          if(list.children[i]!==li)list.insertBefore(li,list.children[i]||null);
          if(li.dataset.state!==x.state)li.dataset.state=x.state;txt(li.children[1],x.label);txt(li.children[2],x.info||'');
        });
      }};
    return P;
  };
  root.WaveNext=Object.assign(root.WaveNext||{},{b:B});
})(globalThis);
