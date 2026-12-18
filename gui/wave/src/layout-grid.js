/* Griglia di pagina personalizzabile (Live · In diretta): 12 colonne, posizione e dimensione per sezione,
   rimozione e ripristino. Il layout è salvato solo nel browser (localStorage). Le sezioni rimosse restano nel
   DOM (nascoste): il codice che le aggiorna per id continua a trovarle. */
(function(root){
  'use strict';
  const PREFIX='wave.layout.',VERSION=1,COLS=12,MAX_ROWS=40,MAX_Y=500;
  const between=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const whole=(v,lo,hi,fallback)=>Number.isInteger(v)?between(v,lo,hi):fallback;
  const hits=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
  // Gravità: ogni sezione sale fino al primo posto libero. A parità di riga passa prima `first` (quella appena spostata).
  function settle(items,first){
    const rank=item=>item.id===first?0:1,placed=[];
    const sorted=[...items].sort((a,b)=>a.y-b.y||rank(a)-rank(b)||a.x-b.x||(a.id<b.id?-1:1));
    for(const item of sorted){const next={...item,y:0};while(placed.some(p=>hits(p,next)))next.y++;placed.push(next);}
    return placed;
  }
  const limits=t=>({minW:between(t.minW??2,1,COLS),minH:between(t.minH??2,1,MAX_ROWS)});
  function fit(t,raw){
    const {minW,minH}=limits(t),w=whole(raw.w,minW,COLS,t.w),h=whole(raw.h,minH,MAX_ROWS,t.h);
    return {id:t.id,w,h,x:whole(raw.x,0,COLS-w,between(t.x,0,COLS-w)),y:whole(raw.y,0,MAX_Y,t.y)};
  }
  // Layout salvato → layout valido. Le sezioni aggiunte al catalogo dopo il salvataggio compaiono in fondo.
  function normalize(saved,catalog){
    const known=new Map(catalog.map(t=>[t.id,t]));
    if(saved?.version!==VERSION||!Array.isArray(saved.items))return {items:settle(catalog.filter(t=>!t.off).map(t=>fit(t,t))),hidden:catalog.filter(t=>t.off).map(t=>t.id)};
    const items=new Map();
    for(const raw of saved.items)if(known.has(raw?.id)&&!items.has(raw.id))items.set(raw.id,fit(known.get(raw.id),raw));
    const hidden=[...new Set(Array.isArray(saved.hidden)?saved.hidden:[])].filter(id=>known.has(id)&&!items.has(id));
    for(const t of catalog)if(!items.has(t.id)&&!hidden.includes(t.id)){if(t.off)hidden.push(t.id);else items.set(t.id,{...fit(t,t),y:MAX_Y});}
    return {items:settle([...items.values()]),hidden};
  }
  function moveItem(items,id,x,y){
    return settle(items.map(i=>i.id===id?{...i,x:between(x,0,COLS-i.w),y:Math.max(0,y)}:i),id);
  }
  // x/y opzionali: ridimensionando da bordo sinistro/alto cambia anche l'origine.
  function resizeItem(items,id,w,h,t={},x,y){
    const {minW,minH}=limits(t);
    return settle(items.map(i=>{if(i.id!==id)return i;const left=x??i.x,width=between(w,minW,COLS-left);return {...i,x:left,y:y??i.y,w:width,h:between(h,minH,MAX_ROWS)};}),id);
  }
  // Coordinate del puntatore (relative alla griglia) → cella. Fuori griglia: colonna limitata, riga mai negativa.
  function cellAt(px,py,{width,gap,row}){
    const column=(width-gap*(COLS-1))/COLS+gap;
    return {col:between(Math.floor(px/column),0,COLS-1),row:Math.max(0,Math.floor(py/(row+gap)))};
  }
  const signature=items=>JSON.stringify([...items].sort((a,b)=>a.id<b.id?-1:1));
  const api={normalize,settle,moveItem,resizeItem,cellAt,signature,COLS,MAX_ROWS,VERSION};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const icon=glyph=>{const i=node('i','fa-solid '+glyph);i.setAttribute('aria-hidden','true');return i;};
  const HINT='Trascina per spostare, usa i bordi per ridimensionare. Da tastiera: frecce per spostare, Maiusc+frecce per ridimensionare, Canc per rimuovere.';
  const NARROW_HINT='Su questa larghezza le sezioni sono in colonna: qui puoi solo rimuoverle e aggiungerle. Spostamento e dimensioni da 992 px in su.';

  class LayoutGrid{
    /* catalog: [{id,el,label,glyph,group,x,y,w,h,minW?,minH?,movable?}]; el = id dell'elemento già in pagina.
       off: true = nascosta finché non viene aggiunta. movable: false finché la sezione è temporaneamente altrove (non viene riportata nella griglia). */
    constructor({key,container,catalog,links,barHost}){
      Object.assign(this,{key,container,barHost,links:links?[...document.querySelectorAll(links)]:[]});
      this.catalog=new Map();this.els=new Map();this.editing=false;
      for(const t of catalog){const el=document.getElementById(t.el);if(el){this.catalog.set(t.id,t);this.els.set(t.id,el);}}
      this.narrow=root.matchMedia?.('(max-width: 991.98px)')||{matches:false,addEventListener(){}};
      this.narrow.addEventListener('change',()=>{if(this.editing)this.say(this.narrow.matches?NARROW_HINT:HINT);});
      try{this.storage=root.localStorage;}catch{this.storage=null;}
      let saved=null;try{saved=JSON.parse(this.storage?.getItem(PREFIX+key)||'null');}catch{}
      this.layout=normalize(saved,[...this.catalog.values()]);
      this.buildBar();for(const id of this.catalog.keys())this.decorate(id);this.apply();
    }
    save(){try{this.storage?.setItem(PREFIX+this.key,JSON.stringify({version:VERSION,...this.layout}));}catch{}}
    say(text){this.status.textContent=text;if(this.compact)this.bar.hidden=!text;}
    item(id,items=this.layout.items){return items.find(i=>i.id===id);}

    buildBar(){
      const bar=this.bar=node('div','tile-board__bar layout-grid__bar'),status=this.status=node('span','tile-board__status subtle');status.setAttribute('role','status');
      const toggle=this.toggle=node('button','m-btn m-btn--ghost tile-board__toggle');toggle.type='button';toggle.setAttribute('aria-pressed','false');
      toggle.append(icon('fa-table-cells-large'),' ',node('span',undefined,'Personalizza pagina'));toggle.addEventListener('click',()=>this.setEditing(!this.editing));
      const reset=this.reset=node('button','m-btn m-btn--ghost tile-board__reset');reset.type='button';reset.hidden=true;
      reset.append(icon('fa-rotate-left'),' Ripristina');reset.addEventListener('click',()=>{this.layout=normalize(null,[...this.catalog.values()]);this.save();this.apply();this.say('Layout ripristinato');});
      const nav=this.links[0]?.closest('nav')||this.barHost;this.compact=!!nav;bar.hidden=this.compact;bar.append(status);
      if(nav){toggle.classList.add('layout-grid__toggle');nav.append(reset,toggle);}else{bar.hidden=false;bar.append(reset,toggle);}
      this.add=node('div','tile-board__add');this.add.hidden=true;
      this.container.before(bar);bar.after(this.add);
    }
    setEditing(on){
      this.editing=!!on;this.container.classList.toggle('layout-grid--editing',this.editing);
      this.toggle.setAttribute('aria-pressed',String(this.editing));this.toggle.lastChild.textContent=this.editing?'Fine':'Personalizza pagina';
      this.reset.hidden=!this.editing;this.add.hidden=!this.editing;this.say(this.editing?(this.narrow.matches?NARROW_HINT:HINT):'');
      if(this.editing)this.renderAdd();
    }

    decorate(id){
      const el=this.els.get(id),{label}=this.catalog.get(id);
      el.classList.add('layout-item');el.dataset.layoutId=id;
      // Sezione condivisa tra due griglie (Stato del sistema): decorata una volta sola, gestita dalla griglia che la contiene.
      if(el.layoutVeil)return;
      el.layoutOwner=this;const own=()=>el.layoutOwner||this;
      // Il velo copre mappa e modello 3D durante la modifica, così il trascinamento non li muove.
      const veil=node('div','layout-veil');veil.tabIndex=0;veil.setAttribute('role','group');
      veil.addEventListener('pointerdown',e=>own().drag(e,id,'move'));veil.addEventListener('keydown',e=>own().onKey(e,id));
      const badge=this.badge(id);veil.append(badge);
      const controls=node('div','tile-controls layout-controls'),remove=node('button','icon-btn tile-remove');
      remove.type='button';remove.title=`Rimuovi · ${label}`;remove.setAttribute('aria-label',remove.title);remove.append(icon('fa-xmark'));
      remove.addEventListener('click',()=>own().remove(id));controls.append(remove);
      el.append(veil,controls);
      for(const axis of ['n','s','e','w','ne','nw','se','sw']){const h=node('div',`layout-handle layout-handle--${axis}`);h.setAttribute('aria-hidden','true');
        h.addEventListener('pointerdown',e=>own().drag(e,id,axis));el.append(h);}
      el.layoutVeil=veil;
    }
    badge(id){const b=node('span','layout-badge');b.dataset.badge=id;return b;}
    describe(id,item){
      const {label}=this.catalog.get(id);
      return `${label}: colonna ${item.x+1}, larghezza ${item.w} di ${COLS}, altezza ${item.h}`;
    }

    remove(id){
      this.layout={items:settle(this.layout.items.filter(i=>i.id!==id)),hidden:[...this.layout.hidden,id]};
      this.save();this.apply();this.say(`${this.catalog.get(id).label} rimossa`);this.toggle.focus();
    }
    restore(id){
      const t=this.catalog.get(id);
      this.layout={items:settle([...this.layout.items,fit(t,{...t,y:MAX_Y})]),hidden:this.layout.hidden.filter(x=>x!==id)};
      this.save();this.apply();this.say(`${t.label} aggiunta in fondo alla pagina`);
    }

    onKey(event,id){
      if(event.target!==this.els.get(id).layoutVeil)return;
      if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();this.remove(id);return;}
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
      if(!delta||this.narrow.matches)return;
      event.preventDefault();
      const [dx,dy]=delta,now=this.item(id),before=signature(this.layout.items);let next=this.layout.items;
      if(event.shiftKey)next=resizeItem(next,id,now.w+dx,now.h+dy,this.catalog.get(id));
      // La gravità può annullare un passo: si prosegue finché la pagina cambia davvero.
      else for(let step=1;step<=60&&signature(next)===before;step++)next=moveItem(this.layout.items,id,now.x+dx*step,now.y+dy*step);
      if(signature(next)===before)return;
      this.layout.items=next;this.save();this.apply();
      this.say(this.describe(id,this.item(id)));this.els.get(id).layoutVeil.focus();
    }

    // Puntatore (mouse, touch, penna): la sezione scatta tra le celle, le altre si riassestano a partire dal layout iniziale.
    drag(event,id,mode){
      if(event.button!==0||this.narrow.matches||!this.editing)return;
      event.preventDefault();
      const el=this.els.get(id),base=this.layout.items,start=this.item(id),style=getComputedStyle(this.container);
      const metrics=()=>({width:this.container.getBoundingClientRect().width,gap:parseFloat(style.columnGap)||0,row:parseFloat(style.gridAutoRows)||48});
      const cell=(x,y)=>{const r=this.container.getBoundingClientRect();return cellAt(x-r.left,y-r.top,metrics());};
      const grab=cell(event.clientX,event.clientY),offset={col:grab.col-start.x,row:grab.row-start.y};
      let pointer={x:event.clientX,y:event.clientY},preview=base,frame=0,done=false;
      const scroller=this.scroller();
      el.classList.add('is-dragging');
      const update=()=>{
        const c=cell(pointer.x,pointer.y);
        const t=this.catalog.get(id),{minW,minH}=limits(t);let next;
        if(mode==='move')next=moveItem(base,id,c.col-offset.col,c.row-offset.row);
        else{
          const right=start.x+start.w,bottom=start.y+start.h;
          const x=mode.includes('w')?between(c.col,0,right-minW):start.x,y=mode.includes('n')?between(c.row,0,bottom-minH):start.y;
          const w=mode.includes('w')?right-x:mode.includes('e')?c.col-start.x+1:start.w,h=mode.includes('n')?bottom-y:mode.includes('s')?c.row-start.y+1:start.h;
          next=resizeItem(base,id,w,h,t,x,y);
        }
        if(signature(next)===signature(preview))return;
        preview=next;this.place(next);this.say(this.describe(id,this.item(id,next)));
      };
      const tick=()=>{
        if(done)return;
        const margin=70,height=root.innerHeight,speed=pointer.y<margin?-14:pointer.y>height-margin?14:0;
        if(speed){scroller.scrollBy(0,speed);update();}
        frame=requestAnimationFrame(tick);
      };
      const move=e=>{pointer={x:e.clientX,y:e.clientY};update();};
      const finish=commit=>{
        done=true;cancelAnimationFrame(frame);
        document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',cancel);document.removeEventListener('keydown',escape);
        el.classList.remove('is-dragging');
        if(commit){this.layout.items=preview;this.save();}
        this.apply();this.say(commit?this.describe(id,this.item(id)):'Modifica annullata');
      };
      const up=()=>finish(true),cancel=()=>finish(false),escape=e=>{if(e.key==='Escape')finish(false);};
      document.addEventListener('pointermove',move);document.addEventListener('pointerup',up);document.addEventListener('pointercancel',cancel);document.addEventListener('keydown',escape);
      frame=requestAnimationFrame(tick);
    }
    scroller(){
      for(let n=this.container.parentElement;n&&n!==document.body;n=n.parentElement){
        const o=getComputedStyle(n).overflowY;if((o==='auto'||o==='scroll')&&n.scrollHeight>n.clientHeight)return n;
      }
      return document.scrollingElement||document.documentElement;
    }

    place(items){
      for(const item of items){
        const el=this.els.get(item.id);
        if(el.parentElement!==this.container)continue;
        el.style.setProperty('--lx',item.x+1);el.style.setProperty('--ly',item.y+1);el.style.setProperty('--lw',item.w);el.style.setProperty('--lh',item.h);
        el.layoutVeil.setAttribute('aria-label',this.describe(item.id,item));
        el.querySelector(`[data-badge="${item.id}"]`).textContent=`${item.w} × ${item.h}`;
      }
    }
    apply(){
      const {items,hidden}=this.layout,focus=document.activeElement;
      // Ordine DOM = ordine visivo, per tastiera, lettori di schermo e visualizzazione in colonna.
      const order=[...items].sort((a,b)=>a.y-b.y||a.x-b.x).map(i=>i.id).filter(id=>{const m=this.catalog.get(id).movable;return !m||m();});
      const current=[...this.container.children].map(c=>c.dataset.layoutId).filter(id=>order.includes(id));
      if(current.join()!==order.join())for(const id of order)this.container.append(this.els.get(id));
      const mine=id=>this.els.get(id).parentElement===this.container;
      for(const id of this.catalog.keys())if(mine(id))this.els.get(id).layoutOwner=this;
      this.place(items);
      for(const id of hidden)if(mine(id))this.els.get(id).classList.add('is-layout-hidden');
      for(const item of items)if(mine(item.id))this.els.get(item.id).classList.remove('is-layout-hidden');
      if(focus?.isConnected&&focus!==document.activeElement)focus.focus({preventScroll:true});
      for(const a of this.links){const target=document.getElementById(a.hash.slice(1));a.classList.toggle('is-layout-hidden',!!target?.classList.contains('is-layout-hidden'));}
      if(this.editing)this.renderAdd();
    }
    renderAdd(){
      const {hidden}=this.layout,groups=new Map();
      for(const id of hidden){const t=this.catalog.get(id),g=t.group||'Altre';if(!groups.has(g))groups.set(g,[]);groups.get(g).push(t);}
      const parts=[node('p','tile-board__add-title','Aggiungi una sezione')];
      if(!hidden.length)parts.push(node('p','subtle','Tutte le sezioni sono già visibili.'));
      for(const [name,tiles] of groups){
        const row=node('div','tile-board__group');row.append(node('span','tile-board__group-name',name));
        for(const t of tiles){const chip=node('button','tile-chip');chip.type='button';chip.append(icon(t.glyph),' ',node('span',undefined,t.label),' ',icon('fa-plus'));
          chip.addEventListener('click',()=>this.restore(t.id));row.append(chip);}
        parts.push(row);
      }
      this.add.replaceChildren(...parts);
    }
  }
  root.WaveLayoutGrid={...api,LayoutGrid};
})(globalThis);
