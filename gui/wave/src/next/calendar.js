/* WAVE Next — calendario dei viaggi a quadretti (GUI-096, WI-172): sezione «Calendario» con la griglia annuale (settimane × giorni, stile contributi di GitHub)
   e la griglia dei giorni della settimana × ore. I dati arrivano da `/api/trips/calendar` (solo viaggi e riassunti già salvati); giorno, giorno della
   settimana e ora sono locali (Europe/Rome) già dal backend. Qui solo disegno e conti. */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-calendar.test.cjs) ----------------------------------------------------------------------------
  const METRICS=[['km','Km'],['minutes','Minuti'],['trips','Viaggi']];
  const WEEKDAYS=['lunedì','martedì','mercoledì','giovedì','venerdì','sabato','domenica'],WEEKDAYS_SHORT=['Lun','Mar','Mer','Gio','Ven','Sab','Dom'];
  const MONTHS=['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
  const MONTHS_SHORT=['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'];
  const WEEKS=53,LEVELS=5,MS_DAY=86400000;
  const pad=n=>String(n).padStart(2,'0');
  /** Numero del giorno (giorni dal 1970) di una data «AAAA-MM-GG»: i conti sui giorni non dipendono dal fuso né dall'ora legale. */
  const dayNum=iso=>{const [y,m,d]=String(iso).split('-').map(Number);return Math.round(Date.UTC(y,m-1,d)/MS_DAY);};
  const isoOf=n=>new Date(n*MS_DAY).toISOString().slice(0,10);
  const weekdayOf=n=>(new Date(n*MS_DAY).getUTCDay()+6)%7;   // 0 = lunedì
  /** La data di oggi nel fuso del dispositivo, «AAAA-MM-GG». */
  const todayISO=(now=new Date())=>`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
  const num=(v,d=1)=>String(+Number(v||0).toFixed(d)).replace('.',',');
  const minText=m=>{const r=Math.round(m||0);return r<60?`${r} min`:`${Math.floor(r/60)} h${r%60?` ${r%60} min`:''}`;};
  const plural=(n,one,many)=>`${n} ${n===1?one:many}`;
  const valueOf=(cell,metric)=>metric==='trips'?cell.trips:metric==='minutes'?cell.minutes:cell.km;

  /** Totali per giorno: Map «AAAA-MM-GG» → {trips, km, minutes, items:[viaggio…]}. Un viaggio senza riassunto conta come viaggio con km e minuti a zero. */
  function byDay(trips){
    const map=new Map();
    for(const t of trips||[]){
      if(!t||!t.day)continue;
      const d=map.get(t.day)||{trips:0,km:0,minutes:0,items:[]};
      d.trips++;d.km+=Number(t.km)||0;d.minutes+=Number(t.minutes)||0;d.items.push(t);map.set(t.day,d);
    }
    for(const d of map.values())d.items.sort((a,b)=>a.start_ms-b.start_ms);
    return map;
  }
  /** Tre soglie (quartili dei valori positivi) che dividono l'intensità in livelli 1…4; il livello 0 è «niente». */
  function thresholds(values){
    const v=values.filter(x=>x>0).sort((a,b)=>a-b);
    if(!v.length)return [0,0,0];
    const q=p=>v[Math.floor(p*(v.length-1))];
    return [q(.25),q(.5),q(.75)];
  }
  const levelOf=(value,th)=>!(value>0)?0:value<=th[0]?1:value<=th[1]?2:value<=th[2]?3:4;

  /** La griglia annuale: `cells` in ordine colonna per colonna (colonna = settimana da lunedì, riga = giorno), `months` = etichette {col, label}.
   *  Gli ultimi 365 giorni terminano oggi: i quadretti dopo oggi sono `future`, quelli prima dell'inizio della finestra `out`. */
  function buildYear(trips,{today=todayISO(),metric='km'}={}){
    const days=byDay(trips),end=dayNum(today),start=end-364,first=end-weekdayOf(end)-(WEEKS-1)*7;
    const cells=[];
    for(let col=0;col<WEEKS;col++)for(let row=0;row<7;row++){
      const n=first+col*7+row,iso=isoOf(n),d=days.get(iso),cell={day:iso,col,row,trips:d?.trips||0,km:d?.km||0,minutes:d?.minutes||0,future:n>end,out:n<start};
      cell.value=cell.future||cell.out?0:valueOf(cell,metric);cells.push(cell);
    }
    const live=cells.filter(c=>!c.future&&!c.out),th=thresholds(live.map(c=>c.value));
    for(const c of cells)c.level=levelOf(c.value,th);
    const months=[];
    for(let col=0;col<WEEKS;col++){
      const firstOfMonth=cells.slice(col*7,col*7+7).find(x=>x.day.endsWith('-01')&&!x.future);   // l'etichetta sta sulla settimana in cui comincia il mese
      if(firstOfMonth)months.push({col,label:MONTHS_SHORT[Number(firstOfMonth.day.slice(5,7))-1]});
    }
    if(!months.length||months[0].col>=3)months.unshift({col:0,label:MONTHS_SHORT[Number(cells[3].day.slice(5,7))-1]});
    return {cells,months,thresholds:th,metric,totals:totals(live)};
  }
  function totals(cells){
    return {trips:cells.reduce((s,c)=>s+c.trips,0),km:cells.reduce((s,c)=>s+c.km,0),minutes:cells.reduce((s,c)=>s+c.minutes,0),days:cells.filter(c=>c.trips>0).length};
  }

  /** La griglia 7 giorni × 24 ore: `cells[giorno][ora]`; `usual` = giorno e ora in cui si guida più spesso (per numero di viaggi), null senza viaggi. */
  function buildHours(trips,{metric='km'}={}){
    const cells=Array.from({length:7},(_,w)=>Array.from({length:24},(_,hr)=>({weekday:w,hour:hr,trips:0,km:0,minutes:0,value:0,level:0})));
    for(const t of trips||[]){
      const c=cells[t.weekday]?.[t.hour];if(!c)continue;
      c.trips++;c.km+=Number(t.km)||0;c.minutes+=Number(t.minutes)||0;
    }
    const flat=cells.flat();for(const c of flat)c.value=valueOf(c,metric);
    const th=thresholds(flat.map(c=>c.value));for(const c of flat)c.level=levelOf(c.value,th);
    const perDay=cells.map(r=>r.reduce((s,c)=>s+c.trips,0)),perHour=Array.from({length:24},(_,hr)=>cells.reduce((s,r)=>s+r[hr].trips,0));
    const n=perDay.reduce((a,b)=>a+b,0);
    const top=a=>a.indexOf(Math.max(...a));
    return {cells,thresholds:th,metric,usual:n?{weekday:top(perDay),hour:top(perHour),trips:n}:null};
  }

  const dayLabel=iso=>{const n=dayNum(iso),[y,m,d]=iso.split('-').map(Number);return `${WEEKDAYS[weekdayOf(n)]} ${d} ${MONTHS[m-1]} ${y}`;};
  const cap=s=>s[0].toUpperCase()+s.slice(1);
  /** Cosa dice un quadretto dell'anno: «Giovedì 26 novembre 2026: 3 viaggi, 42,5 km, 1 h 10 min». */
  function dayText(cell){
    if(cell.future)return cap(dayLabel(cell.day));
    if(!cell.trips)return `${cap(dayLabel(cell.day))}: nessun viaggio`;
    return `${cap(dayLabel(cell.day))}: ${plural(cell.trips,'viaggio','viaggi')}, ${num(cell.km)} km, ${minText(cell.minutes)}`;
  }
  /** Cosa dice un quadretto delle ore: «Giovedì alle 18: 5 viaggi, 40 km, 2 h 5 min». */
  function hourText(cell){
    const head=`${cap(WEEKDAYS[cell.weekday])} alle ${cell.hour}`;
    return cell.trips?`${head}: ${plural(cell.trips,'viaggio','viaggi')}, ${num(cell.km)} km, ${minText(cell.minutes)}`:`${head}: nessun viaggio`;
  }
  /** «Di solito guidi il giovedì, soprattutto tra le 18 e le 19». */
  const usualText=u=>u?`Di solito guidi il ${WEEKDAYS[u.weekday]}, soprattutto tra le ${u.hour} e le ${(u.hour+1)%24}.`:'';
  const model={METRICS,WEEKDAYS,WEEKDAYS_SHORT,MONTHS,WEEKS,LEVELS,dayNum,isoOf,weekdayOf,todayISO,byDay,thresholds,levelOf,buildYear,buildHours,dayLabel,dayText,hourText,usualText,minText,num};
  if(typeof module!=='undefined'&&module.exports){module.exports=model;return;}

  // ---- interfaccia ----------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,icon,store,get,settle,segmented}=W;
  const FRESH_MS=60000;

  function page(ctx){
    const B=W.b;
    const st={on:false,data:null,at:0,loading:false,error:null,metric:'km',day:null};
    const metricSeg=segmented(METRICS,st.metric,v=>{st.metric=v;draw();});
    const yearBox=h('div.cal-year-wrap'),legendYear=legend(),dayBox=h('div'),hoursBox=h('div.cal-hours-wrap'),sumBox=h('p.b-note.cal-sum');
    const yearCard=B.card({title:'Ultimi 12 mesi',icon:'calendar'},B.skeleton(140));
    const hoursCard=B.card({title:'Quando guidi',icon:'clock'},B.skeleton(140));
    const dayCard=B.card({title:'Viaggi del giorno',icon:'route'},B.empty('calendar','Tocca un giorno per vedere i suoi viaggi.'));
    const el=h('div.view.view-calendar',h('div.row.wrap.cal-tools',h('span.muted.small','Intensità per'),metricSeg),yearCard,dayCard,hoursCard);

    function legend(){
      return h('div.cal-legend',{'aria-hidden':'true'},h('span','Meno'),...Array.from({length:LEVELS},(_,i)=>h(`i.cal-cell.cal-l${i}`)),h('span','Più'));
    }
    const tripList=items=>B.list(items.map(t=>{
      const d=new Date(t.start_ms),hm=`${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return B.row({icon:'route',title:t.title||'Viaggio',sub:`${hm}${t.minutes?` · ${minText(t.minutes)}`:''}`,side:t.km!=null?`${num(t.km)} km`:'—',go:'right',href:ctx.href(`trip/${t.trip_id}`)});
    }));
    function drawDay(year){
      const cell=year.cells.find(c=>c.day===st.day);
      if(!cell){B.fill(dayCard,B.empty('calendar','Tocca un giorno per vedere i suoi viaggi.'));return;}
      const items=byDay(st.data.trips).get(cell.day)?.items||[];
      B.fill(dayCard,B.note(dayText(cell)),items.length?tripList(items):B.empty('route','Nessun viaggio in questo giorno.'));
    }
    function draw(){
      if(!st.data){
        const msg=st.error?B.empty('calendar','Calendario non disponibile: riprova più tardi.'):B.skeleton(140);
        B.fill(yearCard,msg);B.fill(hoursCard,st.error?B.empty('clock','Dati non disponibili.'):B.skeleton(140));return;
      }
      const trips=st.data.trips,year=buildYear(trips,{metric:st.metric}),hours=buildHours(trips,{metric:st.metric});
      const missing=st.data.digests_missing?B.foot(`${plural(st.data.digests_missing,'viaggio non ha','viaggi non hanno')} ancora km e durata: si completano aprendo Guida o Traguardi.`):null;
      B.fill(yearCard,B.note(trips.length?`${plural(year.totals.trips,'viaggio','viaggi')} in ${plural(year.totals.days,'giorno','giorni')}, ${num(year.totals.km,0)} km, ${minText(year.totals.minutes)}.`:'Nessun viaggio negli ultimi 12 mesi.'),
        yearGrid(year),legendYear,missing);
      const scroller=yearCard.querySelector('.cal-scroll');if(scroller)scroller.scrollLeft=scroller.scrollWidth;
      B.fill(hoursCard,B.note(hours.usual?usualText(hours.usual):'Appena ci sono viaggi, qui vedi in che giorni e a che ora guidi di solito.'),hoursGrid(hours),legend());
      drawDay(year);
    }
    function yearGrid(year){
      const g=h('div.cal-year',{role:'grid','aria-label':'Calendario dei viaggi degli ultimi 12 mesi'});
      for(const m of year.months)g.append(h('span.cal-mon',{style:{gridColumn:String(m.col+2),gridRow:'1'}},m.label));
      [[0,'Lun'],[2,'Mer'],[4,'Ven']].forEach(([r,l])=>g.append(h('span.cal-wd',{style:{gridColumn:'1',gridRow:String(r+2)}},l)));
      for(const c of year.cells){
        if(c.future||c.out){g.append(h('i.cal-cell.cal-void',{style:{gridColumn:String(c.col+2),gridRow:String(c.row+2)}}));continue;}
        const text=dayText(c);
        g.append(h(`button.cal-cell.cal-l${c.level}${c.day===st.day?'.is-picked':''}`,{type:'button',title:text,'aria-label':text,dataset:{day:c.day},style:{gridColumn:String(c.col+2),gridRow:String(c.row+2)},
          onclick(){st.day=c.day;g.querySelectorAll('.is-picked').forEach(x=>x.classList.remove('is-picked'));this.classList.add('is-picked');drawDay(year);}}));
      }
      return h('div.cal-scroll',g);
    }
    function hoursGrid(hours){
      const g=h('div.cal-hours',{role:'grid','aria-label':'Giorni della settimana e ore in cui guidi'});
      for(let hr=0;hr<24;hr+=3)g.append(h('span.cal-mon',{style:{gridColumn:`${hr+2} / span 3`,gridRow:'1'}},String(hr)));
      WEEKDAYS_SHORT.forEach((l,r)=>g.append(h('span.cal-wd',{style:{gridColumn:'1',gridRow:String(r+2)}},l)));
      for(const row of hours.cells)for(const c of row){
        const text=hourText(c);
        g.append(h(`i.cal-cell.cal-l${c.level}`,{role:'gridcell',title:text,'aria-label':text,style:{gridColumn:String(c.hour+2),gridRow:String(c.weekday+2)}}));
      }
      return g;
    }
    async function load(){
      if(st.loading)return;st.loading=true;
      const r=await settle(get(store.withDevice('/api/trips/calendar?days=365')));
      st.loading=false;
      if(r.ok){st.data=r.value;st.at=Date.now();st.error=null;}else if(!st.data)st.error=r.error?.message||'errore';
      if(st.on)draw();
    }
    return {el,show(){st.on=true;draw();if(!st.data||Date.now()-st.at>FRESH_MS)load();},hide(){st.on=false;}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{calendar:{...model,page}});
})(globalThis);
