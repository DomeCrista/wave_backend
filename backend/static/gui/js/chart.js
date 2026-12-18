/* Main chart uses original samples; widget curves may reconstruct missing spans. */
(function(root){
  'use strict';
  function series(records,select,limit=120){
    const rows=[],points=[];
    for(const r of records.slice(-Math.max(10,Math.min(600,Number.isInteger(limit)?limit:120)))){
      const m=select(r),valid=m?.quality===1&&Number.isFinite(m.value)&&Number.isFinite(r.received_at_ms)&&
        Number.isFinite(m.age_ms)&&m.age_ms>=0&&m.age_ms<(m.ttl_ms??2000);
      const value=valid?m.value:null;
      if(Number.isFinite(r.received_at_ms)){
        if(r._gap)points.push({x:r.received_at_ms,y:null});
        points.push({x:r.received_at_ms,y:value,relation:m?.relation});
      }
      rows.push({time:r.received_at_ms,value,gap:!!r._gap,quality:m?.quality??0,relation:m?.relation});
    }
    return {points,rows,count:rows.filter(r=>r.value!==null).length};
  }
  function continuous(points){
    const result=points.filter((p,i)=>!(i===0&&p.y===null&&points[i+1]?.x===p.x&&points[i+1]?.y!==null))
      .map(p=>({...p,reconstructed:p.y===null}));
    const valid=result.map((p,i)=>p.y!==null?i:-1).filter(i=>i>=0);
    if(!valid.length)return result;
    let left=0;
    for(let i=0;i<result.length;i++){
      if(!result[i].reconstructed)continue;
      while(left+1<valid.length&&valid[left+1]<i)left++;
      const before=valid[left]<i?result[valid[left]]:null;
      const after=result[valid.find(index=>index>i)];
      if(before&&after&&after.x>before.x){
        const previous=result[valid[left-1]],next=result[valid[left+2]],h=after.x-before.x,d=(after.y-before.y)/h;
        const slope=(a,b,ha,hb)=>a*b>0?(3*(ha+hb))/((2*hb+ha)/a+(hb+2*ha)/b):0;
        const m0=previous&&before.x>previous.x?slope((before.y-previous.y)/(before.x-previous.x),d,before.x-previous.x,h):0;
        const m1=next&&next.x>after.x?slope(d,(next.y-after.y)/(next.x-after.x),h,next.x-after.x):0;
        const t=Math.max(0,Math.min(1,(result[i].x-before.x)/h)),t2=t*t,t3=t2*t;
        result[i].y=(2*t3-3*t2+1)*before.y+(t3-2*t2+t)*h*m0+(-2*t3+3*t2)*after.y+(t3-t2)*h*m1;
      }else result[i].y=(before||after).y;
    }
    return result;
  }
  class LiveChart {
    constructor(canvas,ChartClass=root.Chart){this.canvas=canvas;this.ChartClass=ChartClass;this.chart=null;}
    update(data,label){
      if(!this.ChartClass||!this.canvas)return false;
      if(!this.chart)this.chart=new this.ChartClass(this.canvas,{type:'line',data:{datasets:[{
        label,data:[],borderColor:'#4272d7',backgroundColor:'#eaf0fc',borderWidth:2,
        pointRadius:2,spanGaps:false,tension:0
      }]},options:{responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        plugins:{legend:{display:false}},scales:{x:{type:'linear',ticks:{maxTicksLimit:4,
          callback:v=>new Date(v).toLocaleTimeString('it-IT')}},y:{title:{display:true,text:label}}}}});
      this.chart.data.datasets[0].data=data.points;
      this.chart.data.datasets[0].label=label;
      this.chart.options.scales.y.title.text=label;
      this.chart.update('none');return true;
    }
    destroy(){this.chart?.destroy();this.chart=null;}
  }
  // Adapted from CoolAdmin kpiSparkline: hidden axes and accent area fill.
  class Sparkline extends LiveChart {
    constructor(canvas,color,stepped=false,ChartClass=root.Chart){super(canvas,ChartClass);this.color=color;this.stepped=stepped;}
    update(data,label){
      if(!this.ChartClass||!this.canvas)return false;
      if(!this.chart)this.chart=new this.ChartClass(this.canvas,{type:'line',data:{datasets:[{
        data:[],label,borderColor:this.color,borderWidth:2,pointRadius:0,pointHoverRadius:3,
        spanGaps:true,tension:.35,cubicInterpolationMode:'monotone',stepped:false,fill:'start',
        segment:{borderColor:context=>{
          const from=context.p0.raw?.reconstructed,to=context.p1.raw?.reconstructed;
          if(!from&&!to)return this.color;
          const gradient=context.chart.ctx.createLinearGradient(context.p0.x,0,context.p1.x,0);
          gradient.addColorStop(0,from?'#e55353':this.color);
          gradient.addColorStop(1,to?'#e55353':this.color);return gradient;
        }},
        backgroundColor:context=>{
          const {ctx,chartArea}=context.chart;
          if(!chartArea)return this.color+'22';
          const gradient=ctx.createLinearGradient(0,chartArea.top,0,chartArea.bottom);
          gradient.addColorStop(0,this.color+'38');gradient.addColorStop(1,this.color+'00');return gradient;
        }
      }]},options:{responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        plugins:{legend:{display:false},tooltip:{callbacks:{title:items=>items.length?new Date(items[0].parsed.x).toLocaleTimeString('it-IT'):'',
          label:item=>`${item.dataset.label}: ${item.raw.relation==='AT_LEAST'?'≥ ':item.raw.relation==='AT_MOST'?'≤ ':''}${item.formattedValue}${item.raw.reconstructed?' · ricostruito':''}`}}},
        scales:{x:{type:'linear',display:false},y:{display:false}}}});
      this.chart.data.datasets[0].data=continuous(data.points);this.chart.data.datasets[0].label=label;
      this.chart.data.datasets[0].pointRadius=data.count===1?2:0;
      this.chart.options.scales.x.min=data.points[0]?.x;
      this.chart.options.scales.x.max=data.points.at(-1)?.x;
      this.chart.update('none');return true;
    }
  }
  const api={series,continuous,LiveChart,Sparkline};root.WaveCharts=api;
  if(typeof module!=='undefined')module.exports=api;
})(globalThis);

/* Local dashboard preferences; original measurements remain in LiveModel. */
(function(root){
  'use strict';
  const BATTERY_BUILTINS=['battery_soc','battery_voltage','battery_rate','battery_state'];
  const BUILTINS=['rpm','temp','fuel','range','gear','mobile','gps',...BATTERY_BUILTINS];
  const DEFAULTS=BUILTINS.map(name=>'builtin:'+name),MAX_WIDGETS=20,STORAGE='wave.dashboard.v1';
  const validKey=key=>typeof key==='string'&&(DEFAULTS.includes(key)||/^semantic:\d{1,5}$/.test(key)||/^dbc:\d{1,9}:.{1,128}$/.test(key));
  const validWindow=n=>Number.isInteger(n)&&n>=10&&n<=600;
  class Preferences{
    constructor(storage){this.storage=storage;this.window=30;this.widgets=[...DEFAULTS];this.persistent=!!storage;
      try{const saved=JSON.parse(storage?.getItem(STORAGE)||'null');if([1,2].includes(saved?.version)){
        if(validWindow(saved.window))this.window=saved.window;
        if(Array.isArray(saved.widgets))this.widgets=[...new Set(saved.widgets.filter(validKey))].slice(0,MAX_WIDGETS);
        if(saved.version===1){for(const name of BATTERY_BUILTINS)if(this.widgets.length<MAX_WIDGETS&&!this.widgets.includes('builtin:'+name))this.widgets.push('builtin:'+name);this.save();}
      }}catch{this.persistent=false;}
    }
    save(){try{this.storage?.setItem(STORAGE,JSON.stringify({version:2,window:this.window,widgets:this.widgets}));}catch{this.persistent=false;}}
    setWindow(n){if(!validWindow(n))return false;this.window=n;this.save();return true;}
    add(key){if(!validKey(key)||this.widgets.includes(key)||this.widgets.length>=MAX_WIDGETS)return false;this.widgets.push(key);this.save();return true;}
    remove(key){this.widgets=this.widgets.filter(k=>k!==key);this.save();}
    move(key,delta){const i=this.widgets.indexOf(key),j=i+delta;if(i<0||j<0||j>=this.widgets.length)return false;
      [this.widgets[i],this.widgets[j]]=[this.widgets[j],this.widgets[i]];this.save();return true;}
    restore(){this.widgets=[...DEFAULTS];this.save();}
  }
  class Customizer{
    constructor({getState,onChange}){
      this.getState=getState;this.onChange=onChange;this.nodes=new Map();this.catalog=new Map();this.suspended=false;
      let storage;try{storage=root.localStorage;}catch{}
      this.preferences=new Preferences(storage);
      this.$=id=>document.getElementById(id);this.grid=document.querySelector('.widget-grid');
      for(const name of BUILTINS){const card=this.$('widget-'+name);this.nodes.set('builtin:'+name,{card,builtin:true});this.controls(card,'builtin:'+name);}
      const select=this.$('graph-window'),custom=this.$('graph-custom');
      select.value=[30,60,120,300].includes(this.preferences.window)?String(this.preferences.window):'custom';custom.value=this.preferences.window;
      const sync=()=>{for(const id of ['graph-custom','graph-custom-label','graph-apply'])this.$(id).hidden=select.value!=='custom';};sync();
      select.addEventListener('change',()=>{sync();if(select.value!=='custom'){this.preferences.setWindow(Number(select.value));this.changed();}});
      this.$('graph-apply').addEventListener('click',()=>{if(this.preferences.setWindow(Number(custom.value)))this.changed();else this.message('Scegli un numero intero di campioni tra 10 e 600.');});
      this.$('widget-add').addEventListener('click',()=>{if(this.preferences.add(this.$('widget-choice').value))this.changed();else this.message('Widget già presente o limite di 20 widget raggiunto.');});
      this.$('widget-restore').addEventListener('click',()=>{this.preferences.restore();this.changed();});
      this.applyLayout();
    }
    message(text){this.$('dashboard-message').textContent=text;}
    changed(){const focus=document.activeElement;this.applyLayout();if(focus?.isConnected&&!focus.closest('article')?.hidden){
      if(focus.disabled)focus.closest('article')?.querySelector('.widget-actions button:not(:disabled)')?.focus();else focus.focus();
    }this.message(this.preferences.persistent?'Configurazione salvata nel browser.':'Configurazione applicata; salvataggio locale non disponibile.');this.onChange();}
    controls(card,key){
      const group=document.createElement('div');group.className='widget-actions';
      for(const [role,label,action] of [['widget.previous','Sposta prima',()=>this.preferences.move(key,-1)],['widget.next','Sposta dopo',()=>this.preferences.move(key,1)],['widget.remove','Rimuovi widget',()=>this.preferences.remove(key)]]){
        const button=document.createElement('button');button.type='button';button.className='icon-btn'+(role==='widget.remove'?' widget-remove':'');
        const icon=document.createElement('i');icon.className=root.WaveIcons[role].classes;icon.setAttribute('aria-hidden','true');button.append(icon);button.title=label;
        button.setAttribute('aria-label',label+' · '+(this.catalog.get(key)?.label||card.querySelector('h2')?.textContent||'Misura'));button.addEventListener('click',()=>{action();this.changed();if(card.hidden||!card.isConnected)this.$('widget-add').focus();});group.append(button);
      }card.append(group);
    }
    source(key,record){
      if(key.startsWith('semantic:'))return root.LiveModel.semantic(record,Number(key.slice(9)));
      const [,id,...name]=key.split(':');return root.LiveModel.dbc(record,Number(id),name.join(':'));
    }
    buildCatalog(){
      const s=this.getState(),options=new Map();
      const uncollected=new Set(s.catalog.filter(meta=>meta.collected===false).map(meta=>`dbc:${meta.can_id}:${meta.signal_name}`));
      for(const name of BUILTINS)options.set('builtin:'+name,{label:this.$('widget-'+name).querySelector('h2').textContent,builtin:true});
      for(const [id,meta] of Object.entries(root.LiveModel.SEMANTIC))options.set('semantic:'+id,{...meta,label:s.semanticLabels?.[id]||meta.label,classification:Number(id)===4?'enum':'misura'});
      for(const meta of [...s.catalog,...(s.record?.dbc_measurements||[])]){
        if(meta.collected===false||uncollected.has(`dbc:${meta.can_id}:${meta.signal_name}`))continue;
        const key=`dbc:${meta.can_id}:${meta.signal_name}`;if(!options.has(key))options.set(key,{...meta,label:meta.label||meta.signal_name});
      }
      for(const m of s.record?.measurements||[])if(!options.has('semantic:'+m.signal_id))options.set('semantic:'+m.signal_id,{label:'ID semantico '+m.signal_id});
      this.catalog=options;
      for(const [key,n] of this.nodes)for(const button of n.card.querySelectorAll('.widget-actions button'))
        button.setAttribute('aria-label',button.title+' · '+(options.get(key)?.label||'Misura'));
      const signature=JSON.stringify([...options].filter(([k])=>!this.preferences.widgets.includes(k)).map(([k,m])=>[k,m.label,m.unit]));
      if(signature!==this.choiceSignature){const select=this.$('widget-choice'),old=select.value;select.replaceChildren();
        for(const [key,meta] of options)if(!this.preferences.widgets.includes(key))select.add(new Option(meta.label+(meta.unit?' · '+meta.unit:''),key));
        if([...select.options].some(o=>o.value===old))select.value=old;this.choiceSignature=signature;
      }this.$('widget-add').disabled=this.preferences.widgets.length>=MAX_WIDGETS||!this.$('widget-choice').options.length;
    }
    create(key){
      const card=document.createElement('article');card.className='stat-card widget custom-widget';card.dataset.widgetKey=key;
      const cardHead=document.createElement('div'),title=document.createElement('h2'),icon=document.createElement('span'),glyph=document.createElement('i');
      cardHead.className='stat-card__head';title.className='stat-card__label';
      icon.className='stat-card__icon stat-card__icon--c'+(((this.nextId||0)%4)+1);icon.setAttribute('aria-hidden','true');glyph.className='fa-solid fa-chart-line';icon.append(glyph);cardHead.append(title,icon);
      const content=document.createElement('div'),line=document.createElement('p'),value=document.createElement('strong'),quality=document.createElement('p');
      content.className='widget-body';line.className='stat-card__value';line.append(value);content.append(line,quality);card.append(cardHead,content);
      const trend=document.createElement('div');trend.className='widget-trend';const status=document.createElement('p');
      const box=document.createElement('div');box.className='stat-card__sparkline';const canvas=document.createElement('canvas');
      const statusId='custom-trend-'+this.nextId++;status.id=statusId;canvas.setAttribute('role','img');canvas.setAttribute('aria-describedby',statusId);
      box.append(canvas);
      const details=document.createElement('details');details.className='spark-samples';const summary=document.createElement('summary');summary.textContent='Campioni del grafico';
      const wrapper=document.createElement('div');wrapper.className='table-responsive';const table=document.createElement('table');table.className='m-table';
      const head=document.createElement('thead'),tr=document.createElement('tr');for(const text of ['Ricezione','Valore']){const th=document.createElement('th');th.textContent=text;tr.append(th);}head.append(tr);
      const rows=document.createElement('tbody');table.append(head,rows);wrapper.append(table);details.append(summary,wrapper);details.addEventListener('toggle',()=>{if(!this.suspended)this.onChange();});
      trend.append(status,box,details);card.append(trend);this.controls(card,key);
      return {card,title,value,quality,trend,status,details,rows,chart:new root.WaveCharts.Sparkline(canvas,'#4272d7')};
    }
    applyLayout(){
      this.nextId??=0;this.buildCatalog();
      for(const [key,n] of this.nodes)if(!this.preferences.widgets.includes(key)){
        if(n.builtin){n.card.hidden=true;}else{n.chart.destroy();n.card.remove();this.nodes.delete(key);}
      }
      for(const [index,key] of this.preferences.widgets.entries()){let n=this.nodes.get(key);if(!n){n=this.create(key);this.nodes.set(key,n);}n.card.hidden=false;this.grid.append(n.card);
        const buttons=n.card.querySelectorAll('.widget-actions button');buttons[0].disabled=index===0;buttons[1].disabled=index===this.preferences.widgets.length-1;
      }
      // Built-in nodes remain attached (hidden) so they can be restored without losing references.
    }
    update(elapsed,online,draw=false){
      if(this.suspended)return;this.buildCatalog();
      const s=this.getState();
      for(const key of this.preferences.widgets){const n=this.nodes.get(key);if(!n||n.builtin)continue;
        const meta=this.catalog.get(key)||{label:key},m=this.source(key,s.record),q=root.LiveModel.quality(m,elapsed,online);
        n.title.textContent=meta.label;n.value.textContent=root.LiveModel.format(m,meta)+(meta.unit?' '+meta.unit:'');
        n.quality.textContent=q.label+(q.age===null?'':' · '+root.LiveModel.formatDuration(q.age));n.card.classList.toggle('is-stale',!q.fresh);
        const continuous=!!meta.unit&&!Object.keys(meta.choices||{}).length&&!['enum','flag'].includes(meta.classification);
        n.trend.hidden=!continuous;if(!continuous){n.chart.destroy();continue;}
        if(draw){const data=root.WaveCharts.series(s.history,r=>this.source(key,r),this.preferences.window);n.chart.update(data,meta.label+' · '+meta.unit);
          n.chart.canvas.setAttribute('aria-label','Andamento · '+meta.label+' · '+meta.unit);
          n.status.textContent=`${data.count} campioni / ${data.rows.length} · rosso: eventuali tratti ricostruiti`;
          n.rows.replaceChildren();if(n.details.open)for(const p of data.rows){const tr=document.createElement('tr');
            for(const value of [new Date(p.time).toLocaleTimeString('it-IT'),p.value===null?'—':String(p.value)]){const td=document.createElement('td');td.textContent=value;tr.append(td);}n.rows.append(tr);
          }
        }
      }
    }
    destroy(){this.suspended=true;for(const n of this.nodes.values())n.chart?.destroy();}
    resume(){this.suspended=false;}
  }
  const api={Preferences,Customizer,MAX_WIDGETS,validWindow};root.WaveDashboard=api;
  if(typeof module!=='undefined')module.exports=api;
})(globalThis);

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
