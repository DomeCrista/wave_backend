/* Card KPI personalizzabili (Live e Ultimo viaggio): ordine con drag and drop, aggiunta/rimozione,
   larghezza e riga di dettaglio per card. Il layout è salvato solo nel browser (localStorage). */
(function(root){
  'use strict';
  const PREFIX='wave.tiles.',VERSION=1;
  const unique=list=>[...new Set(list)];
  // Layout salvato → layout valido: scarta id sconosciuti e opzioni di card non visibili.
  function normalize(saved,ids,defaults){
    const known=new Set(ids),keep=list=>Array.isArray(list)?unique(list.filter(id=>known.has(id))):null;
    const order=(saved?.version===VERSION&&keep(saved.order))||defaults.filter(id=>known.has(id));
    const shown=new Set(order),only=list=>(keep(list)||[]).filter(id=>shown.has(id));
    return {order,wide:saved?.version===VERSION?only(saved.wide):[],plain:saved?.version===VERSION?only(saved.plain):[]};
  }
  function moveTo(order,id,index){
    const from=order.indexOf(id);if(from<0)return order.slice();
    const next=order.slice();next.splice(from,1);next.splice(Math.max(0,Math.min(next.length,index)),0,id);return next;
  }
  const flip=(list,id,on)=>on?unique([...list,id]):list.filter(x=>x!==id);
  const api={normalize,moveTo,flip,VERSION};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const icon=glyph=>{const i=node('i','fa-solid '+glyph);i.setAttribute('aria-hidden','true');return i;};
  const button=(glyph,label,onClick,cls='icon-btn')=>{
    const b=node('button',cls);b.type='button';b.title=label;b.setAttribute('aria-label',label);b.append(icon(glyph));b.addEventListener('click',onClick);return b;};
  const content=value=>Array.isArray(value)?value:[document.createTextNode(value??'')];

  // Card uniforme: etichetta + icona, valore con unità e una riga di dettaglio.
  function makeCard({color='c1',glyph='fa-gauge-high',label,subClass}){
    const card=node('article','stat-card'),head=node('div','stat-card__head'),ic=node('span',`stat-card__icon stat-card__icon--${color}`);
    ic.setAttribute('aria-hidden','true');ic.append(icon(glyph));head.append(node('p','stat-card__label',label),ic);
    const value=node('strong',undefined,'—'),unit=node('span','unit'),row=node('p','stat-card__value'),sub=node('span',subClass==='stat-card__sub'?undefined:'stat-card__delta-period quality-badge');
    row.append(value,' ',unit);
    const detail=subClass==='stat-card__sub'?node('p','stat-card__sub'):node('p','stat-card__delta');
    if(subClass==='stat-card__sub')detail.textContent=' ';else detail.append(sub);
    card.append(head,row,detail);
    return {card,value,unit,sub:subClass==='stat-card__sub'?detail:sub};
  }

  class TileBoard{
    /* catalog: [{id,label,glyph,color,group,adopt?}]; adopt = elemento già in pagina da riusare (id usati altrove). */
    constructor({key,container,catalog,defaults,subClass='stat-card__delta',onChange,host}){
      Object.assign(this,{key,container,defaults,subClass,onChange,host});
      this.catalog=new Map(catalog.map(t=>[t.id,t]));this.nodes=new Map();this.editing=false;
      try{this.storage=root.localStorage;}catch{this.storage=null;}
      let saved=null;try{saved=JSON.parse(this.storage?.getItem(PREFIX+key)||'null');}catch{}
      this.layout=normalize(saved,[...this.catalog.keys()],defaults);
      this.buildBar();this.apply();
    }
    save(){try{this.storage?.setItem(PREFIX+this.key,JSON.stringify({version:VERSION,...this.layout}));}catch{}}
    get order(){return this.layout.order;}
    node(id){return this.nodes.get(id);}
    // Aggiorna i valori di una card costruita da questo modulo (le card adottate sono aggiornate dal codice che le possiede).
    set(id,{text,unit='',sub,stale=false}){
      const n=this.nodes.get(id);if(!n||n.adopted)return;
      n.value.textContent=text??'—';n.unit.textContent=unit;
      if(sub!==undefined)n.sub.replaceChildren(...content(sub));
      n.card.classList.toggle('is-stale',!!stale);
    }
    setVisible(on){this.container.hidden=!on;this.shown=!!on;this.syncBar();if(!on)this.setEditing(false);}
    syncBar(){const on=this.shown!==false;this.bar.hidden=!on||(!!this.host&&!this.status.textContent);this.toggle.hidden=!on;if(!on)this.reset.hidden=true;}
    visibleCards(){return [...this.container.children].filter(c=>c.dataset.tileId&&!c.hidden);}

    buildBar(){
      const bar=this.bar=node('div','tile-board__bar'),status=this.status=node('span','tile-board__status subtle');status.setAttribute('role','status');
      const toggle=this.toggle=node('button','m-btn m-btn--ghost tile-board__toggle');toggle.type='button';toggle.setAttribute('aria-pressed','false');
      toggle.append(icon('fa-sliders'),' ',node('span',undefined,'Personalizza'));toggle.addEventListener('click',()=>this.setEditing(!this.editing));
      const reset=this.reset=node('button','m-btn m-btn--ghost tile-board__reset');reset.type='button';reset.hidden=true;
      reset.append(icon('fa-rotate-left'),' Ripristina');reset.addEventListener('click',()=>{this.layout=normalize(null,[...this.catalog.keys()],this.defaults);this.save();this.apply();this.say('Layout ripristinato');});
      const host=this.host=this.host||this.container.closest('.m-card')?.querySelector('.last-trip__actions');
      if(host){bar.append(status);host.append(reset,toggle);}else bar.append(status,reset,toggle);
      this.add=node('div','tile-board__add');this.add.hidden=true;
      this.container.before(bar);this.container.after(this.add);this.container.classList.add('tile-board');this.syncBar();
    }
    say(text){this.status.textContent=text;this.syncBar();}
    setEditing(on){
      this.editing=!!on;this.container.classList.toggle('tile-board--editing',this.editing);
      this.toggle.setAttribute('aria-pressed',String(this.editing));this.toggle.lastChild.textContent=this.editing?'Fine':'Personalizza';
      this.reset.hidden=!this.editing||this.shown===false;this.add.hidden=!this.editing;this.say(this.editing?'Trascina le card per riordinarle, oppure usa i pulsanti':'');
      if(this.editing)this.renderAdd();
    }

    make(id){
      const t=this.catalog.get(id);let n;
      const adopted=typeof t.adopt==='function'?t.adopt():null;
      if(adopted)n={card:adopted,adopted:true};else n={...makeCard({color:t.color,glyph:t.glyph,label:t.label,subClass:this.subClass}),adopted:false};
      n.card.dataset.tileId=id;n.controls=this.controls(id,n);n.card.append(n.controls.group);return n;
    }
    controls(id,n){
      const group=node('div','tile-controls'),grip=button('fa-grip-vertical',`Trascina · ${this.catalog.get(id).label}`,()=>{},'icon-btn tile-grip');
      grip.addEventListener('pointerdown',e=>this.drag(e,id,n));
      const label=this.catalog.get(id).label;
      const prev=button('fa-arrow-left',`Sposta prima · ${label}`,()=>this.shift(id,-1)),next=button('fa-arrow-right',`Sposta dopo · ${label}`,()=>this.shift(id,1));
      const wide=button('fa-left-right',`Card larga o normale · ${label}`,()=>this.option(id,'wide'));
      const plain=button('fa-eye-slash',`Mostra o nascondi il dettaglio · ${label}`,()=>this.option(id,'plain'));
      const remove=button('fa-xmark',`Rimuovi · ${label}`,()=>this.remove(id),'icon-btn tile-remove');
      group.append(grip,prev,next,wide,plain,remove);return {group,prev,next,wide,plain};
    }
    shift(id,delta){const i=this.layout.order.indexOf(id);this.layout.order=moveTo(this.layout.order,id,i+delta);this.save();this.apply();
      this.nodes.get(id)?.controls[delta<0?'prev':'next'].focus();}
    option(id,name){const on=!this.layout[name].includes(id);this.layout[name]=flip(this.layout[name],id,on);this.save();this.apply();}
    remove(id){
      this.layout.order=this.layout.order.filter(x=>x!==id);for(const k of ['wide','plain'])this.layout[k]=this.layout[k].filter(x=>x!==id);
      this.save();this.apply();this.say(`${this.catalog.get(id).label} rimossa`);
    }
    addTile(id){if(this.layout.order.includes(id))return;this.layout.order=[...this.layout.order,id];this.save();this.apply();this.say(`${this.catalog.get(id).label} aggiunta`);}

    // Drag and drop con pointer events (mouse, touch, penna): la card segue l'ordine sotto il puntatore.
    drag(event,id,n){
      if(event.button!==0)return;event.preventDefault();
      const card=n.card;card.classList.add('is-dragging');
      const move=e=>{
        const cards=this.visibleCards(),over=cards.find(c=>{if(c===card)return false;const r=c.getBoundingClientRect();return e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;});
        if(!over)return;cards.indexOf(card)<cards.indexOf(over)?over.after(card):over.before(card);
      };
      const end=()=>{
        document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',end);document.removeEventListener('pointercancel',end);
        card.classList.remove('is-dragging');
        this.layout.order=this.visibleCards().map(c=>c.dataset.tileId);this.save();this.apply();
      };
      document.addEventListener('pointermove',move);document.addEventListener('pointerup',end);document.addEventListener('pointercancel',end);
    }

    apply(){
      const {order,wide,plain}=this.layout;
      for(const id of order){
        let n=this.nodes.get(id);if(!n){n=this.make(id);this.nodes.set(id,n);}
        n.card.hidden=false;this.container.append(n.card);
        n.card.classList.toggle('tile-wide',wide.includes(id));n.card.classList.toggle('tile-plain',plain.includes(id));
        const i=order.indexOf(id);n.controls.prev.disabled=i===0;n.controls.next.disabled=i===order.length-1;
        n.controls.wide.setAttribute('aria-pressed',String(wide.includes(id)));n.controls.plain.setAttribute('aria-pressed',String(plain.includes(id)));
      }
      // Le card adottate restano nel DOM (nascoste): il codice che le aggiorna per id continua a trovarle.
      for(const [id,n] of [...this.nodes])if(!order.includes(id)){
        if(n.adopted){n.card.hidden=true;n.card.classList.remove('tile-wide','tile-plain');this.container.append(n.card);}
        else{n.card.remove();this.nodes.delete(id);}
      }
      if(this.editing)this.renderAdd();
      this.onChange?.(this);
    }
    renderAdd(){
      const hidden=[...this.catalog.values()].filter(t=>!this.layout.order.includes(t.id)),groups=new Map();
      for(const t of hidden){const g=t.group||'Altre';if(!groups.has(g))groups.set(g,[]);groups.get(g).push(t);}
      const parts=[node('p','tile-board__add-title','Aggiungi una card')];
      if(!hidden.length)parts.push(node('p','subtle','Tutte le card disponibili sono già visibili.'));
      for(const [name,tiles] of groups){
        const row=node('div','tile-board__group');row.append(node('span','tile-board__group-name',name));
        for(const t of tiles){const chip=node('button','tile-chip');chip.type='button';chip.append(icon(t.glyph),' ',node('span',undefined,t.label),' ',icon('fa-plus'));
          chip.addEventListener('click',()=>this.addTile(t.id));row.append(chip);}
        parts.push(row);
      }
      this.add.replaceChildren(...parts);
    }
  }
  root.WaveTileBoard={...api,TileBoard,makeCard};
})(globalThis);
