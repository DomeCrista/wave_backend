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
