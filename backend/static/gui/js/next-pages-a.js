/* WAVE Next — pagine Guida (coach + manovre) e Notifiche (cronologia, regole, eventi di sistema, canali). Stesse API e stesse funzioni della UI classica. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,store,charts,toast,segmented,get,send,settle,overlay}=W,m=W.m,M=root.WaveAppModel;
  const empty=(ic,text)=>h('div.empty',icon(ic),text);
  const head=(title,...right)=>h('div.card__head',h('h2',title),...right);
  const fld=(label,control,hint)=>h('label.fld',h('span.fld__l',label),control,hint?h('small.muted',hint):null);
  const sw=(checked,onchange,label)=>{const i=h('input.switch',{type:'checkbox',checked:!!checked,role:'switch','aria-label':label,onchange(){onchange(i);}});return i;};
  const swRow=(label,sub,checked,onchange)=>h('label.item',h('span.item__main',h('strong',label),sub?h('span',sub):null),sw(checked,onchange,label));
  const pill=(text,kind)=>h(`span.pill${kind?'.pill--'+kind:''}`,text);
  const guard=async(fn,after)=>{try{const r=await fn();if(after)await after();return r;}catch(e){toast(e.message,true);return null;}};
  const wide=ctx=>ctx.mode==='desktop';
  const trendPill=hb=>hb.trend?pill(hb.trend,hb.trend==='in miglioramento'?'ok':hb.trend==='in peggioramento'?'bad':null):null;

  // ============================ Pagine a griglia (GUI-063 consegna 9) =========================================================
  /** Tessere della griglia da una lista fissa, come quelle di Auto e Live. defs: [[id, etichetta, icona]].
   *  Restituisce {entries (per W.grid.of), set(rows)}; rows nello stesso ordine: [etichetta, valore, nota, livello?, percentuale?, tono?]. */
  function tileSet(defs){
    const els=defs.map(([id,label,ic])=>W.b.tile({tile:id,icon:ic,label}));
    return {entries:defs.map(([id,label,ic],i)=>[id,label,ic,null,els[i]]),
      set:rows=>rows.forEach((r,i)=>{if(els[i]&&r)els[i].set(r[1],r[2]||'',r[4]??null,r[5]||null,r[3]||null);})};
  }
  /** Pagina divisa in schede (segmented in alto) con una griglia per scheda. tabs: [[chiave, etichetta, icona, pannello]];
   *  pannello = {el, show, hide, update?, tools?}: `tools` (filtri del pannello) sta nella stessa riga delle schede, a destra. */
  function tabbed(cls,tabs,start,{ctx,route,onTab}={}){
    let cur=start,shown=null;
    const body=h('div'),tools=h('div.row.wrap.tab-tools');
    // la scheda scelta va nell'indirizzo (#/guida/routes) senza nuova voce di cronologia: si può ricaricare, condividere, cercare
    const seg=segmented(tabs.map(([k,l,ic])=>[k,l,ic]),cur,v=>{cur=v;paint();if(ctx&&route)root.history.replaceState(root.history.state,'',ctx.href(`${route}/${v}`));});
    const el=h(`div.view.${cls}`,h('div.row.wrap',seg,h('span.grow'),tools),body);
    function paint(){
      const p=tabs.find(t=>t[0]===cur)[3];
      if(shown&&shown!==p)shown.hide?.();
      body.replaceChildren(p.el);tools.replaceChildren(...(p.tools?[p.tools]:[]));shown=p;p.show?.();onTab?.(cur,el);
    }
    /** Apre una scheda da fuori (rotta #/sezione/scheda, ricerca): come toccarla. */
    const open=(key,item)=>{const i=tabs.findIndex(t=>t[0]===key);if(i<0)return;if(key!==cur)seg.querySelectorAll('button')[i].click();if(item!=null)tabs[i][3].open?.(item);};
    return {el,show:paint,hide(){shown?.hide?.();},update(what){for(const t of tabs)t[3].update?.(what);},visible:p=>shown===p,open,reload:()=>shown?.reload?.()};
  }

  // ============================ Guida: coach ================================================================================
  function coachPane(ctx){
    const B=W.b,st={range:'30d',ov:null,habit:null,seq:0};
    const habitSel=h('select.field.select--sm',{'aria-label':'Abitudine',onchange(){st.habit=habitSel.value;drawTrend();}});
    const tools=segmented(m.COACH_RANGES.map(([v,l])=>[v,l]),st.range,v=>{st.range=v;load();});
    const coach=B.card({title:'Il tuo coach',icon:'smile',cls:'.coach-card',action:h('button.btn.btn--sm',{type:'button',onclick:openChat},icon('chat'),'Chiedi al coach')},B.skeleton(80));
    const kt=tileSet([['co-trips','Viaggi analizzati','route'],['co-inline','In linea col solito','check'],['co-streak','Di fila senza correzioni','star'],
      ['co-up','Abitudini in miglioramento','up'],['co-down','Abitudini in peggioramento','down'],['co-focus','Su cosa lavorare','smile']]);
    const habits=B.card({title:'Abitudini, viaggio per viaggio',icon:'list'}),trend=B.card({title:'Andamento',icon:'chart',action:habitSel}),
      weeks=B.card({title:'Settimana per settimana',icon:'calendar'}),outcomes=B.card({title:'Come sono andati i viaggi',icon:'check'}),
      work=B.card({title:'Su cosa lavorare',icon:'wrench'}),strengths=B.card({title:'I tuoi punti di forza',icon:'star'}),
      trips=B.card({title:'Ultimi viaggi',icon:'route',action:h('a.btn.btn--ghost.btn--sm',{href:ctx.href('trips')},'Tutti')});
    const modes=W.drive.modesCard();   // WI-168
    const limTrend=W.trends.limitCard(ctx),climTrend=W.trends.climateCard();   // GUI-099: tendenze dai riassunti
    const grid=W.grid.of('guida-coach',ctx,[['coach','Il tuo coach','smile','full',coach],...kt.entries,['habits','Abitudini, viaggio per viaggio','list',null,habits],
      ['trend',"Andamento di un'abitudine",'chart','chart',trend],['work','Su cosa lavorare','wrench',null,work],['strengths','I tuoi punti di forza','star',null,strengths],
      ['modes','Consumi per modalità','knob',null,modes.el],['limits','Oltre il limite, viaggio per viaggio','limit','chart',limTrend.el,true],['climate','Clima e temperatura esterna','thermo',null,climTrend.el,true],['weeks','Settimana per settimana','calendar','chart',weeks],['outcomes','Come sono andati i viaggi','check','chart',outcomes],['trips','Ultimi viaggi','route',null,trips]]);
    const cw=wide(ctx)?520:320,ch=wide(ctx)?200:170;
    function openChat(){
      const chat=W.views.assistant(ctx,{page:()=>'coaching'});chat.show();
      overlay(h('div',h('h2',{style:{marginBottom:'10px'}},'Chiedi al coach'),chat.el),{sheet:!wide(ctx)});
    }
    function drawTrend(){
      const ov=st.ov;if(!ov)return;
      const hb=ov.habits.find(x=>x.area===st.habit);
      if(!hb){B.fill(trend,B.empty('pulse','Servono più viaggi per vedere un andamento.'));return;}
      const s=hb.series;
      B.fill(trend,B.chart(charts.lineChart({series:[{values:s.map(p=>p.usual),proj:true,color:'var(--faint)'},{values:s.map(p=>p.value),fill:true}],labels:s.map(p=>m.dayMonth(p.start_ms)),width:cw,height:ch,unit:v=>fmt.num(v,v<10?1:0)}),
        h('div.legend',h('span',h('i'),hb.label),h('span',h('i.proj'),'Il tuo solito'))),B.foot(`Unità: ${hb.unit}`));
    }
    function draw(){
      const ov=st.ov;
      const msg=m.coachMessage(ov),moodIcon={contento:'smile',neutro:'pulse',preoccupato:'bell'}[msg.mood]||'pulse';
      coach.dataset.mood=msg.mood;coach.querySelector(':scope > .card__head > svg')?.replaceWith(icon(moodIcon));
      B.fill(coach,B.text(msg.text),ov.goal?B.text(h('span.coach-goal',icon('check'),` Obiettivo: ${ov.goal.text}`)):null,B.foot(m.MOOD_TEXT[msg.mood]));
      kt.set(m.coachKpis(ov));modes.set(ov.drive_modes);limTrend.show();climTrend.show();
      B.fill(habits,ov.habits.length?B.list(ov.habits.map(hb=>{
        const ok=hb.trips-hb.better_trips-hb.worse_trips,t=Math.max(1,hb.trips);
        return B.row({cls:'.habit',onclick(){st.habit=hb.area;habitSel.value=hb.area;drawTrend();},title:hb.label,
          sub:h('span.stackbar',{'aria-label':`${hb.better_trips} migliori, ${ok} in linea, ${hb.worse_trips} da correggere`},
            h('i.stackbar__a',{style:{flex:String(hb.better_trips/t)}}),h('i.stackbar__b',{style:{flex:String(ok/t)}}),h('i.stackbar__c',{style:{flex:String(hb.worse_trips/t)}})),
          side:trendPill(hb),sideSub:`solito ${String(hb.usual).replace('.',',')} ${hb.unit}`});
      })):B.empty('pulse','Servono almeno 4 viaggi da 3 km per il confronto.'),
        B.foot(h('span.legend',h('span',h('i.lg-a'),'Migliori del solito'),h('span',h('i.lg-b'),'In linea'),h('span',h('i.lg-c'),'Da correggere'))));
      habitSel.replaceChildren(...ov.habits.map(x=>h('option',{value:x.area},x.label)));
      if(!ov.habits.some(x=>x.area===st.habit))st.habit=ov.to_work_on[0]||ov.habits[0]?.area||null;
      habitSel.value=st.habit||'';habitSel.disabled=!ov.habits.length;drawTrend();
      const wk=m.weeklyBuckets(ov.timeline);
      B.fill(weeks,wk.labels.length?B.chart(charts.stackChart({labels:wk.labels,sets:[{label:'In linea',values:wk.inLine,color:'var(--ok)'},{label:'Da correggere',values:wk.toFix,color:'var(--bad)'}],width:cw,height:ch}),
        h('div.legend',h('span',h('i.lg-b2'),'In linea'),h('span',h('i.lg-c'),'Da correggere'))):B.empty('calendar','Nessuna settimana confrontabile.'));
      const ob=m.outcomeBuckets(ov.timeline);
      B.fill(outcomes,ob.some(n=>n>0)?B.chart(h('div.row.wrap.donut-row',charts.donut({parts:[{label:'In linea',value:ob[0],color:'var(--ok)'},{label:'Da correggere',value:ob[1],color:'var(--bad)'},{label:'Non confrontabili',value:ob[2],color:'var(--faint)'}],center:ob.reduce((a,b)=>a+b,0)}),
        h('div.legend.col',h('span',h('i.lg-b2'),`In linea: ${ob[0]}`),h('span',h('i.lg-c'),`Da correggere: ${ob[1]}`),h('span',h('i.lg-d'),`Non confrontabili: ${ob[2]}`)))):B.empty('pulse','Nessun viaggio.'));
      // un consiglio, se c'è, è la cosa più utile della riga: va sotto il nome; il conteggio va a destra
      const list=(areas,kind)=>areas.map(a=>ov.habits.find(x=>x.area===a)).filter(Boolean).map(hb=>{
        const c=kind==='work'?hb.worse_trips:hb.better_trips;
        return B.row({title:hb.label,sub:kind==='work'&&hb.tip?h('span.habit-tip',hb.tip):`tuo solito ${String(hb.usual).replace('.',',')} ${hb.unit}`,
          side:trendPill(hb),sideSub:`${c} su ${hb.trips} ${kind==='work'?'peggiori':'migliori'}`});});
      const w=list(ov.to_work_on,'work'),s=list(ov.strengths,'strength');
      B.fill(work,w.length?B.list(w):B.empty('check','Niente da correggere.'));B.fill(strengths,s.length?B.list(s):B.empty('star','Nessun punto di forza ancora.'));
      const nm=a=>(ov.habits.find(x=>x.area===a)||{label:a}).label;
      B.fill(trips,ov.trips.length?B.list(ov.trips.map(t=>B.row({href:ctx.href(`trip/${t.trip_id}`),icon:'route',title:`Viaggio del ${m.stamp(t.start_ms)}`,
        sub:[`${String(t.km).replace('.',',')} km`,!t.judged?'non confrontabile':!t.worse.length?'in linea':`da correggere: ${t.worse.map(nm).join(', ')}`,t.better.length?`meglio del solito: ${t.better.map(nm).join(', ')}`:null].filter(Boolean).join(' · '),
        side:pill(!t.judged?'—':!t.worse.length?'In linea':'Da correggere',!t.judged?null:!t.worse.length?'ok':'bad'),go:'right'}))):B.empty('route','Nessun viaggio nel periodo.'));
    }
    async function load(){
      const seq=++st.seq;
      const dev=store.device?`/devices/${encodeURIComponent(store.device)}`:'';
      const r=await settle(get(`/api/insights${dev}/coaching?range=${st.range}`));if(seq!==st.seq)return;
      if(!r.ok){B.fill(coach,B.empty('pulse',`Non riesco a leggere i dati del coach (${r.error.message})`));return;}
      st.ov=r.value;draw();
    }
    return {el:grid.el,tools,show(){grid.show();load();},hide(){grid.hide();}};
  }

  // ============================ Guida: manovre ===============================================================================
  // Un solo codice colore per la gravità, in lista, intestazione e grafico: Lieve verde, Media ambra, Forte rosso.
  const SEV={1:'ok',2:'warn',3:'bad'},SEV_VAR={1:'var(--ok)',2:'var(--warn)',3:'var(--bad)'};
  const sevPill=item=>pill(m.MAN_SEVERITIES[item.severity]||'—',SEV[item.severity]||null);
  function maneuverDetail(ctx,item,watch=null){
    const p=item.peaks||{},sev=item.severity||1,color=SEV_VAR[sev]||'var(--accent)',comps=m.manComponents(item);
    const trip=tripOf(item),mapEl=h('div.map.map--sm'),traceBox=h('div.trace',h('div.skel',{style:{height:'190px'}}));
    const head_=h('div.man-head',{style:{'--sc':color}},h('span.man-head__icon',icon(m.MAN_ICON[item.type]||'gauge')),
      h('div.grow',h('h2',m.MAN_TYPES[item.type]||'Manovra'),h('p.muted',[m.manMoment(item),trip?trip.title||'Viaggio':null].filter(Boolean).join(' · '))),sevPill(item));
    const watchBtn=watch?h('button.btn.btn--soft.btn--sm.man-watch',{type:'button',onclick:watch},icon('play'),'Guarda nel replay'):null;
    const tiles=h('div.man-tiles',[['Velocità',`${fmt.num(p.speed_start_kmh,0)} → ${fmt.num(p.speed_end_kmh,0)}`,'km/h'],['Decelerazione max',m.fmt(p.max_decel,2),'m/s²'],['Accel. laterale max',m.fmt(p.max_lat_accel,2),'m/s²'],['Durata',m.manDuration(item.duration_ms),'']]
      .map(([k,v,u])=>h('div.man-tile',h('span.muted.small',k),h('strong',v,u?h('small',` ${u}`):null))));
    // linea del tempo: dove cade ogni componente dentro la manovra
    const total=Math.max(item.duration_ms||0,...(item.components||[]).map(c=>(c.start_offset_ms||0)+(c.duration_ms||0)),1);
    const timeline=h('div.man-timeline',h('div.man-timeline__track',(item.components||[]).map(c=>h('span.man-timeline__seg',{title:`${m.MAN_TYPES[c.type]||'Manovra'} · ${m.MAN_SEVERITIES[c.severity]||'—'}`,
      style:{left:`${(c.start_offset_ms||0)/total*100}%`,width:`${Math.max(2,(c.duration_ms||0)/total*100)}%`,background:SEV_VAR[c.severity]||color}}))),
      h('div.row.small.muted',h('span','0'),h('span.grow'),h('span',m.manDuration(total))));
    const compList=comps.length?h('div.list',comps.map((c,i)=>{const src=item.components[i];return h('div.item',{style:{minHeight:'48px'}},h('span.sevdot',{style:{background:SEV_VAR[src.severity]||color}}),h('span.item__main',h('strong',c.label),h('span',`inizio ${c.start} · durata ${c.duration}`)),
      h('span.item__side',h('strong',c.peak),c.gap?h('span','segnale mancante'):null));})):null;
    const q=m.qualityLines(item),facts=h('dl.dl',[['Sterzo max',`${m.fmt(p.max_steering_rate_dps,0)} °/s`],['Cambi di marcia',m.fmt(p.gear_changes,0)],['Inizio',m.manPosition({start_position:item.start_position})],['Fine',m.manPosition({start_position:item.end_position})]].map(([k,v])=>h('div',h('dt',k),h('dd',{style:{fontSize:'1rem'}},v))));
    const box=h('div.col.man-detail',{style:{'--sc':color}},head_,watchBtn,tiles,
      h('div.cols.man-split',h('div.col',h('h3','Dove'),mapEl,facts),h('div.col',h('h3','Com\'è fatta'),timeline,compList,h('h3',{style:{marginTop:'6px'}},'Qualità'),h('ul.plain',q.map(t=>h('li',t))))),
      h('div',h('h3',{style:{margin:'4px 0 8px'}},'Traccia a 20 Hz'),traceBox));
    // mappa: inizio (A) e fine (B), creata quando la finestra ha finito di aprirsi
    const pos=pt=>pt&&pt.lat_e7!=null&&pt.lon_e7!=null?[Number(pt.lat_e7)/1e7,Number(pt.lon_e7)/1e7]:null,A=pos(item.start_position),B=pos(item.end_position);
    setTimeout(async()=>{
      if(!A&&!B){mapEl.replaceChildren(h('p.map-msg',{style:{position:'static'}},'Posizione non disponibile'));return;}
      try{
        const mp=await W.createMap(mapEl);mp.map.invalidateSize();
        const pin=(kind)=>mp.L.divIcon({className:'pin-wrap',html:`<span class="pin pin--${kind}"></span>`,iconSize:[24,24],iconAnchor:[12,12]});
        if(A)mp.L.marker(A,{icon:pin('a'),interactive:false}).addTo(mp.layer).bindTooltip('Inizio');if(B)mp.L.marker(B,{icon:pin('b'),interactive:false}).addTo(mp.layer).bindTooltip('Fine');
        if(A&&B){mp.L.polyline([A,B],{color,weight:5,opacity:.9,dashArray:'2 8',lineCap:'round'}).addTo(mp.layer);mp.map.fitBounds(mp.L.latLngBounds([A,B]),{padding:[36,36],maxZoom:18,animate:false});}
        else mp.map.setView(A||B,17);
      }catch{mapEl.replaceChildren(h('p.map-msg',{style:{position:'static'}},'Mappa non disponibile'));}
    },420);
    (async()=>{
      const r=await settle(get(`/driving/devices/${encodeURIComponent(store.device)}/maneuvers/${item.id}/trace`));
      if(!r.ok){traceBox.replaceChildren(empty('pulse','Traccia non disponibile.'));return;}
      const t=r.value,names=Object.keys(m.CHANNELS).filter(c=>t.channels?.[c]);
      if(!names.length){traceBox.replaceChildren(empty('pulse','Nessun canale registrato.'));return;}
      let cur=names.includes('speed')?'speed':names[0];
      const holder=h('div'),sel=segmented(names.map(c=>[c,m.CHANNELS[c]]),cur,v=>{cur=v;paint();});
      const paint=()=>{
        const ch=t.channels[cur],step=Math.max(1,Math.ceil(t.t_ms.length/220)),idx=t.t_ms.map((_,i)=>i).filter(i=>i%step===0),vals=idx.map(i=>ch.values[i]);
        const range=Math.max(...vals.filter(v=>v!=null))-Math.min(...vals.filter(v=>v!=null));
        const dig=range<4?2:range<40?1:0;
        holder.replaceChildren(charts.lineChart({series:[{values:vals,fill:true,color}],labels:idx.map(i=>`${(t.t_ms[i]/1000).toFixed(2)} s`),width:wide(ctx)?760:340,height:wide(ctx)?230:200,xEvery:Math.ceil(idx.length/6),
          unit:v=>fmt.num(v,range<4?1:0),valueLabel:v=>`${fmt.num(v,dig)} ${ch.unit}`}),h('p.muted.small',`${m.CHANNELS[cur]} (${ch.unit}) · tempo dall'inizio della manovra: sotto zero è il preavviso`));
      };
      traceBox.replaceChildren(h('div.chips-scroll',sel),holder);paint();
    })();
    return box;
  }
  // il viaggio a cui appartiene una manovra: quello che era in corso a quell'ora
  function tripOf(item){
    const t=item.utc_start_ms==null?null:Number(item.utc_start_ms);if(t==null||Number.isNaN(t))return null;
    return store.allTrips().find(x=>t>=x.start_ms-60000&&t<=x.start_ms+(x.duration_min||0)*60000+60000)||null;
  }
  function maneuverRow(ctx,item,pick){
    const comps=m.manComponents(item),sev=item.severity||1;
    return h('button.item.man-row',{type:'button',style:{'--sc':SEV_VAR[sev]},onclick:()=>pick(item)},h('span.man-row__icon',icon(comps.length>1?'grid':m.MAN_ICON[item.type]||'gauge')),
      h('span.item__main',h('strong',`${m.MAN_TYPES[item.type]||'Manovra'}${comps.length>1?` · ${comps.length} componenti`:''}`),h('span',item.utc_start_ms==null?'Orario non disponibile':new Date(Number(item.utc_start_ms)).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'}))),
      h('span.item__side',sevPill(item),h('span',m.manDuration(item.duration_ms))));
  }
  // sul telefono il dettaglio è un foglio a tutta larghezza: la larghezza «wide» vale solo per la finestra del desktop
  const maneuverPick=(ctx,item,{watch=null}={})=>{const ov=overlay(maneuverDetail(ctx,item,watch?()=>{ov.close();watch();}:null),{sheet:!wide(ctx)});if(wide(ctx))ov.box.classList.add('modal--wide');return ov;};
  function maneuverPane(ctx){
    const B=W.b,st={type:'',severity:'',items:[],loading:false,offset:0,more:true,loaded:false,on:false};
    const moreBtn=h('button.btn.btn--ghost.btn--sm',{type:'button',hidden:true,onclick:()=>load(false)},'Carica altre'),types=h('div.row.wrap'),sevs_=h('div.row.wrap');
    const kt=tileSet([['mv-all','Manovre','gforce'],['mv-1','Lievi','check'],['mv-2','Medie','bell'],['mv-3','Forti','bolt']]);
    const filters=B.card({title:'Filtri',icon:'funnel'},types,sevs_,B.foot('Il colore indica la gravità: verde lieve, ambra media, rosso forte.'));
    const list=B.card({title:'Manovre per viaggio',icon:'route',action:moreBtn},B.skeleton(120));
    const grid=W.grid.of('guida-man',ctx,[...kt.entries,['filters','Filtri','funnel',null,filters],['groups','Manovre per viaggio','route','full',list]]);
    const drawChips=()=>{
      types.replaceChildren(...[['','Tutte'],...Object.entries(m.MAN_TYPES)].map(([v,l])=>h('button.chip',{type:'button','aria-pressed':String(String(st.type)===String(v)),onclick(){st.type=v;load(true);}},l)));
      sevs_.replaceChildren(...[['','Ogni gravità'],...Object.entries(m.MAN_SEVERITIES)].map(([v,l])=>h('button.chip',{type:'button',style:v?{'--sc':SEV_VAR[v]}:{},class:v?'chip--sev':'','aria-pressed':String(String(st.severity)===String(v)),onclick(){st.severity=v;load(true);}},l)));
    };
    const pick=item=>maneuverPick(ctx,item);
    function paintList(){
      const n=st.items.length,count=sv=>st.items.filter(i=>i.severity===sv).length;
      if(!n){B.fill(list,B.empty('pulse','Nessuna manovra con questi filtri.'));kt.set([['','0','con questi filtri'],...[1,2,3].map(sv=>['','0','',null,0,SEV[sv]])]);return;}
      const groups=[],byKey=new Map(),openKeys=maneuverPane.open||(maneuverPane.open=new Set());
      for(const it of st.items){
        const trip=tripOf(it),day=it.utc_start_ms==null?'?':new Date(Number(it.utc_start_ms)).toDateString(),key=trip?`t${trip.trip_id}`:`d${day}`;
        if(!byKey.has(key)){const g={key,trip,day:it.utc_start_ms==null?null:Number(it.utc_start_ms),items:[]};byKey.set(key,g);groups.push(g);}
        byKey.get(key).items.push(it);
      }
      kt.set([['',String(n),`in ${groups.length} ${groups.length===1?'gruppo':'gruppi'}${st.more?' (le più recenti)':''}`],
        ...[1,2,3].map(sv=>{const c=count(sv);return ['',String(c),`${Math.round(c/n*100)} % delle manovre`,null,c/n*100,SEV[sv]];})]);
      B.fill(list,...groups.map(g=>{
        const t=g.trip,title=t?(t.title||'Viaggio'):'Fuori dai viaggi registrati',when=t?fmt.full(t.start_ms):g.day?fmt.day(g.day):'Data non disponibile';
        const sevs=[1,2,3].map(sv=>[sv,g.items.filter(i=>i.severity===sv).length]).filter(x=>x[1]);
        // ogni gruppo è chiuso finché non lo apri (l'apertura resta anche quando carichi altre manovre)
        const open=openKeys.has(g.key),body=h('div.list',{hidden:!open},g.items.map(i=>maneuverRow(ctx,i,pick)));
        const toggle=h('button.mgroup__toggle',{type:'button','aria-expanded':String(open),onclick(){
          const on=body.hidden;body.hidden=!on;toggle.setAttribute('aria-expanded',String(on));sec.classList.toggle('is-open',on);on?openKeys.add(g.key):openKeys.delete(g.key);
          grid.relayout();}},
          h('span.item__icon',icon(t?'route':'clock')),h('div.grow',h('h3',title),h('p.muted.small',[when,t?`${fmt.num(t.distance_km,1)} km`:null,`${g.items.length} ${g.items.length===1?'manovra':'manovre'}`].filter(Boolean).join(' · '))),
          h('div.row',{style:{gap:'6px'}},sevs.map(([sv,c])=>h('span.pill',{class:`pill--${SEV[sv]}`,title:m.MAN_SEVERITIES[sv]},String(c)))),icon('down','mgroup__chev'));
        const sec=h(`div.mgroup${open?'.is-open':''}`,h('div.mgroup__head',toggle,t?h('a.btn.btn--ghost.btn--sm',{href:ctx.href(`trip/${t.trip_id}`)},'Apri viaggio'):null),body);
        return sec;
      }));
    }
    async function load(reset){
      if(st.loading||!store.device)return;
      if(reset){st.items=[];st.offset=0;st.more=true;drawChips();}
      st.loading=true;st.loaded=true;
      const q=new URLSearchParams({limit:'60',offset:String(st.offset)});if(st.type)q.set('type',st.type);if(st.severity)q.set('severity',st.severity);
      const r=await settle(get(`/driving/devices/${encodeURIComponent(store.device)}/maneuvers?${q}`));st.loading=false;
      if(!r.ok){B.fill(list,B.empty('pulse',`Manovre non disponibili: ${r.error.message}`));moreBtn.hidden=true;return;}
      const items=r.value.items||[];st.items.push(...items);st.offset+=items.length;st.more=items.length>=60;paintList();moreBtn.hidden=!st.more;
    }
    drawChips();
    return {el:grid.el,show(){st.on=true;grid.show();if(!st.loaded)load(true);},hide(){st.on=false;grid.hide();},
      // il dispositivo arriva dopo il primo disegno: le manovre si caricano appena c'è
      update(what){if(what==='car'&&st.on&&!st.items.length&&!st.loading)load(true);}};
  }

  function guida(ctx){
    const P=W.places;
    return tabbed('view-guida',[['coach','Coach','steer',coachPane(ctx)],['man','Manovre','gforce',maneuverPane(ctx)],
      ['routes','Percorsi','pins',P.routesPane(ctx)],['spots','Punti critici','pin',P.hotspotsPane(ctx)]],'coach',{ctx,route:'guida'});
  }

  // ============================ Notifiche ======================================================================================
  function notifications(ctx){
    const st={tab:'storia',catalog:null,rules:[],system:[],channel:null,push:null,devices:[],pushState:null};
    const body=h('div.col');
    const zonePane=W.zones.pane(ctx);let zonesOn=false;
    const tabs=segmented([['storia','Cronologia','bell'],['zone','Zone','pin'],['regole','Regole','toggles'],['eventi','Eventi','alert'],['canali','Canali','send']],st.tab,v=>{st.tab=v;paint();root.history.replaceState(root.history.state,'',ctx.href(`notifications/${v}`));});
    const KEYS=['storia','zone','regole','eventi','canali'];
    const el=h('div.view.view-notif',h('div.row.wrap',tabs),body);
    const R=(method,path,b)=>send(method,path,b);
    // ---- cronologia
    function history(){
      const n=store.data.notes,items=n?.items||[];
      return h('section.card',head('Cronologia',n?.unread_count?pill(`${n.unread_count} non lette`,'accent'):null,h('button.btn.btn--soft.btn--sm',{type:'button',disabled:!n?.unread_count,onclick:()=>guard(()=>store.markRead(),()=>toast('Tutte lette'))},'Segna tutte come lette')),
        h('div.list',items.length?items.map(it=>h(`div.item${it.read_at_ms?'.is-read':''}`,{style:{alignItems:'flex-start'}},h('span.item__icon',{class:it.severity==='critical'||it.severity==='warning'?'is-bad':''},icon('bell')),
          h('span.item__main',h('strong',it.rule_name),h('span',{style:{whiteSpace:'normal'}},it.message),h('span',`${m.SEVERITY_LABEL[it.severity]||it.severity} · ${it.device_id||'sistema'} · ${new Date(it.created_at_ms).toLocaleString('it-IT')}`)),
          it.read_at_ms?null:h('button.btn.btn--soft.btn--sm',{type:'button',onclick:()=>guard(()=>R('POST','/api/notifications/read',{ids:[it.id]}),()=>store.load())},'Letta'))):[empty('bell','Nessuna notifica.')]));
    }
    // ---- regole
    function ruleForm(){
      const c=st.catalog;if(!c)return h('div.skel',{style:{height:'120px'}});
      const groups=new Map(),metric=h('select.field',{'aria-label':'Valore',onchange:sync});
      for(const it of c.items){if(!groups.has(it.group)){const g=h('optgroup',{label:it.group});groups.set(it.group,g);metric.append(g);}groups.get(it.group).append(h('option',{value:it.id},`${it.label}${it.unit?` (${it.unit})`:''}`));}
      const op=h('select.field',c.operators.map(o=>h('option',{value:o.id},o.label))),sev=h('select.field',c.severities.map(s=>h('option',{value:s},m.SEVERITY_LABEL[s]||s))),
        dev=h('select.field',h('option',{value:''},'Tutti i dispositivi'),...st.devices.map(d=>h('option',{value:d},d))),cool=h('select.field',m.COOLDOWN.map(([s,l])=>h('option',{value:s},l))),
        thr=h('input.field',{type:'text',inputmode:'decimal',placeholder:'Soglia'}),name=h('input.field',{type:'text',placeholder:'Nome (facoltativo)',maxlength:80}),hint=h('small.muted'),
        tg=sw(false,()=>{},'Telegram'),ph=sw(false,()=>{},'Telefono');sev.value='warning';
      function sync(){const mt=c.items.find(x=>x.id===metric.value);hint.textContent=mt?.hint||'';}
      sync();
      return h('form.form',{onsubmit(e){e.preventDefault();const t=thr.value.trim().replace(',','.'),v=Number(t);if(!t||!Number.isFinite(v)){toast('Inserisci una soglia numerica.',true);return;}
        guard(()=>R('POST','/api/notifications/rules',{metric:metric.value,operator:op.value,threshold:v,severity:sev.value,device_id:dev.value||null,cooldown_s:Number(cool.value),name:name.value,telegram:tg.checked,push:ph.checked}),
          async()=>{toast('Regola aggiunta');thr.value='';name.value='';await loadRules();paint();});}},
        h('div.fgrid',fld('Quando',metric,null),fld('Condizione',op),fld('Soglia',thr),fld('Importanza',sev),fld('Dispositivo',dev),fld('Ripeti',cool),fld('Nome',name)),hint,
        h('div.row.wrap',h('label.row',tg,'Invia su Telegram'),h('label.row',ph,'Invia sul telefono'),h('span.grow'),h('button.btn',{type:'submit'},icon('plus'),'Aggiungi regola')));
    }
    function rules(){
      return h('div.col',h('section.card',head('Nuova regola'),ruleForm()),h('section.card',head('Le tue regole'),h('div.list',st.rules.length?st.rules.map(r=>h(`div.item${r.enabled?'':'.is-read'}`,{style:{alignItems:'flex-start',flexWrap:'wrap'}},
        h('span.item__main',{style:{minWidth:'200px'}},h('strong',r.name),h('span',{style:{whiteSpace:'normal'}},`${m.describeRule(r)} · ${m.SEVERITY_LABEL[r.severity]} · ${r.device_id||'tutti i dispositivi'} · ${m.cooldownLabel(r.cooldown_s)}`)),
        h('div.row.wrap',{style:{gap:'12px'}},h('label.row.small',sw(r.enabled,i=>guard(()=>R('PATCH',`/api/notifications/rules/${r.id}`,{enabled:i.checked}),loadRules),'Attiva'),'Attiva'),
          h('label.row.small',sw(r.telegram,i=>guard(()=>R('PATCH',`/api/notifications/rules/${r.id}`,{telegram:i.checked}),loadRules),'Telegram'),'Telegram'),
          h('label.row.small',sw(r.push,i=>guard(()=>R('PATCH',`/api/notifications/rules/${r.id}`,{push:i.checked}),loadRules),'Telefono'),'Telefono'),
          h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>editThreshold(r)},icon('sliders'),'Soglia'),
          h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>{if(confirm(`Eliminare la regola «${r.name}»? La cronologia resta.`))guard(()=>R('DELETE',`/api/notifications/rules/${r.id}`),async()=>{toast('Regola eliminata');await loadRules();paint();});}},icon('trash'),'Elimina')))):[empty('sliders','Nessuna regola: aggiungine una qui sopra.')])));
    }
    function editThreshold(r){
      const input=h('input.field',{type:'text',inputmode:'decimal',value:String(r.threshold),autofocus:true});
      const ov=overlay(h('form',{onsubmit(e){e.preventDefault();const t=input.value.trim().replace(',','.'),v=Number(t);if(!t||!Number.isFinite(v)){toast('Inserisci un numero valido.',true);return;}
        guard(()=>R('PATCH',`/api/notifications/rules/${r.id}`,{threshold:v}),async()=>{ov.close();toast('Soglia aggiornata');await loadRules();paint();});}},
        h('h2',{style:{marginBottom:'8px'}},`Soglia di «${r.name}»`),h('p.muted',{style:{marginBottom:'10px'}},describeUnit(r)),input,h('div.row',{style:{marginTop:'14px'}},h('button.btn.btn--ghost.grow',{type:'button',onclick:()=>ov.close()},'Annulla'),h('button.btn.grow',{type:'submit'},'Salva'))),{sheet:!wide(ctx)});
    }
    const describeUnit=r=>r.unit?`Valore in ${r.unit}.`:'Valore numerico.';
    // ---- eventi di sistema
    function events(){
      return h('section.card',head('Eventi di sistema'),h('p.muted.small',{style:{marginBottom:'6px'}},'Cosa vuoi sapere e dove: sul sito, su Telegram o sul telefono.'),h('div.list',st.system.map(it=>h('div.item',{style:{alignItems:'flex-start',flexDirection:'column',gap:'8px'}},
        h('span.item__main',{style:{width:'100%'}},h('strong',it.label),h('span',{style:{whiteSpace:'normal'}},it.description)),
        h('div.row.wrap',{style:{gap:'14px'}},...Object.entries(it.params||{}).map(([n,v])=>h('label.fld.fld--inline',h('span.fld__l',m.PARAM_LABEL[n]||n),h('input.field',{type:'number',min:(m.PARAM_RANGE[n]||[10,3600])[0],max:(m.PARAM_RANGE[n]||[10,3600])[1],value:v,style:{width:'110px'},
          onchange(e){guard(()=>R('PATCH',`/api/notifications/system/${it.kind}`,{params:{[n]:Number(e.target.value)}}),async()=>{toast('Impostazione aggiornata');await loadSystem();});}}))),
          ...(it.switches||['enabled','in_app','telegram','push']).map(f=>h('label.row.small',sw(it[f],i=>guard(()=>R('PATCH',`/api/notifications/system/${it.kind}`,{[f]:i.checked}),loadSystem),m.switchLabel(it.kind,f)),m.switchLabel(it.kind,f))))))));
    }
    // ---- canali
    function channels(){
      const ch=st.channel,p=st.push,ps=st.pushState,P=root.WavePushClient;
      const tgCard=h('section.card',head('Telegram',pill(ch?.enabled?'Attivo':'Non configurato',ch?.enabled?'ok':'warn')),h('p.muted',m.channelText(ch)),
        h('div.row',{style:{marginTop:'12px'}},h('button.btn',{type:'button',disabled:!ch?.enabled,onclick:()=>guard(()=>R('POST','/api/notifications/channel/test',{}),()=>toast('Messaggio di prova in coda: controlla Telegram'))},icon('send'),'Invia messaggio di prova')));
      const canEnable=P&&ps?.support?.ok&&p?.enabled;
      const where=!ps?.support?.ok?(ps?.support?.text||'Questo browser non supporta le notifiche push.'):ps.subscribed?'Questo dispositivo riceve le notifiche.':
        ps.classic?'Questo dispositivo le riceve dalla webapp classica: attivale qui per aprirle in questa.':'Questo dispositivo non riceve notifiche.';
      // sul telefono le due webapp non si vedono fra loro: la voce vecchia va tolta a mano, altrimenti gli avvisi arrivano doppi
      const twice=ps?.subscribed&&(p?.subscriptions||[]).some(d=>d.id!==ps.id&&d.label===P.deviceLabel(navigator.userAgent));
      const pushCard=h('section.card',head('Notifiche sul telefono',pill(p?.enabled?`${p.subscriptions.length} dispositivi`:'Non disponibili',p?.enabled?'accent':'warn')),
        h('p.muted',!p?'Stato non disponibile.':!p.enabled?'Il server non può inviare notifiche push.':where),
        twice?h('p.muted.small',{style:{marginTop:'6px'}},`Nell'elenco c'è anche «${P.deviceLabel(navigator.userAgent)}», della webapp classica: se è questo dispositivo rimuovilo, per non ricevere ogni avviso due volte.`):null,
        h('div.row.wrap',{style:{margin:'10px 0'}},canEnable?h('button.btn',{type:'button',onclick:()=>guard(()=>ps.subscribed?P.disable():P.enable(),async()=>{await loadPush();paint();})},ps.subscribed?'Disattiva su questo dispositivo':'Attiva su questo dispositivo'):null,
          h('button.btn.btn--ghost',{type:'button',disabled:!p?.subscriptions?.length,onclick:()=>guard(()=>R('POST','/api/notifications/push/test',{}),()=>toast('Prova inviata'))},'Invia una prova')),
        h('div.list',(p?.subscriptions||[]).map(d=>h('div.item',h('span.item__icon',icon('phone')),h('span.item__main',h('strong',d.label||'Dispositivo'),h('span',`${d.service} · iscritto il ${new Date(d.created_at_ms).toLocaleDateString('it-IT')}${d.last_error?` · errore: ${d.last_error}`:''}`)),
          h('button.btn.btn--ghost.btn--sm',{type:'button',onclick:()=>{if(confirm(`Smettere di inviare notifiche a «${d.label||'questo dispositivo'}»?`))guard(()=>R('DELETE',`/api/notifications/push/subscriptions/${d.id}`),async()=>{await loadPush();paint();});}},'Rimuovi')))));
      return h('div.cols',tgCard,pushCard);
    }
    const syncZones=on=>{if(zonesOn===on)return;zonesOn=on;on?zonePane.show():zonePane.hide();};
    function paint(){if(st.tab==='zone'){if(!zonesOn){body.replaceChildren(zonePane.el);syncZones(true);}return;}syncZones(false);body.replaceChildren(st.tab==='storia'?history():st.tab==='regole'?rules():st.tab==='eventi'?events():channels());}
    async function loadRules(){const r=await settle(get('/api/notifications/rules'));if(r.ok){st.rules=r.value.items;if(st.tab==='regole')paint();}}
    async function loadSystem(){const r=await settle(get('/api/notifications/system'));if(r.ok){st.system=r.value.items;if(st.tab==='eventi')paint();}}
    async function loadPush(){
      const [p,s,c]=await Promise.all([settle(get('/api/notifications/push')),root.WavePushClient?settle(root.WavePushClient.state()):Promise.resolve({ok:false}),settle(get('/api/notifications/channel'))]);
      st.push=p.ok?p.value:null;st.pushState=s.ok?s.value:null;st.channel=c.ok?c.value:null;if(st.tab==='canali')paint();
    }
    async function loadAll(){
      const [cat,dv]=await Promise.all([settle(get('/api/notifications/metrics')),settle(get('/devices?limit=100'))]);
      if(cat.ok)st.catalog=cat.value;if(dv.ok)st.devices=(dv.value.items||[]).map(d=>d.device_id||d.id).filter(Boolean);
      await Promise.all([loadRules(),loadSystem(),loadPush()]);paint();
    }
    return {el,update(what){if(what==='notes'&&st.tab==='storia')paint();zonePane.update(what);},show(){paint();loadAll();},hide(){syncZones(false);},
      open(key){const i=KEYS.indexOf(key);if(i>=0&&key!==st.tab)tabs.querySelectorAll('button')[i].click();}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{pages:Object.assign((root.WaveNext||{}).pages||{},{guida,notifications,fld,sw,swRow,pill,head,empty,guard,maneuverRow,maneuverPick,tileSet,tabbed})});
})(globalThis);
