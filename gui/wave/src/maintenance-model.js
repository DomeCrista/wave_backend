/* Pagina Manutenzione (WI-137): componenti del modello 3D, livelli, formati e controlli dei moduli. Funzioni pure, nessun DOM: i test Node le usano direttamente. */
(function(root){
  'use strict';
  const DAY=86400000;
  const LEVEL_LABEL={overdue:'Scaduta',soon:'In scadenza',ok:'In regola',unknown:'Da configurare',disabled:'Disattivata'};
  const LEVEL_COLOR={overdue:'#ef4444',soon:'#f59e0b',ok:'#22c55e',unknown:'#94a3b8',disabled:'#64748b'};
  const RANK={overdue:4,soon:3,ok:2,unknown:1,disabled:0};
  const KIND_LABEL={service:'Intervento',check:'Controllo',expense:'Spesa'};
  // Componenti nel modello 3D (metri: x a sinistra, y in alto, z in avanti; il muso è a +z). `look` è il punto inquadrato dallo zoom.
  // Ogni voce di manutenzione ha un `part` che punta a uno di questi.
  const COMPONENTS={
    engine:{label:'Motore',marker:[0,.98,1.5],look:{x:0,y:.7,z:1.5,zoom:2.8,az:.55,el:.55},
      shapes:[{kind:'box',size:[.62,.46,.5],pos:[.05,.64,1.5]},{kind:'box',size:[.2,.18,.3],pos:[-.3,.9,1.62]}]},
    cabin:{label:'Abitacolo',marker:[-.38,.95,.75],look:{x:-.35,y:.8,z:.75,zoom:2.6,az:-.7,el:.5},
      shapes:[{kind:'box',size:[.32,.1,.22],pos:[-.38,.78,.85]}]},
    brakes_front:{label:'Freni anteriori',marker:[.8,.42,1.2],look:{x:.7,y:.32,z:1.2,zoom:4.2,az:1.45,el:.25},
      shapes:[{kind:'cyl',size:[.19,.03],pos:[.66,.316,1.2]},{kind:'cyl',size:[.19,.03],pos:[-.66,.316,1.2]}]},
    brakes_rear:{label:'Freni posteriori',marker:[.8,.42,-1.35],look:{x:.7,y:.32,z:-1.35,zoom:4.2,az:1.65,el:.25},
      shapes:[{kind:'cyl',size:[.17,.025],pos:[.66,.316,-1.35]},{kind:'cyl',size:[.17,.025],pos:[-.66,.316,-1.35]}]},
    tyres_front:{label:'Gomme anteriori',marker:[-.9,.64,1.2],look:{x:-.75,y:.32,z:1.2,zoom:3.8,az:-1.45,el:.2},
      shapes:[{kind:'ring',size:[.3,.045],pos:[.755,.316,1.2]},{kind:'ring',size:[.3,.045],pos:[-.755,.316,1.2]}]},
    tyres_rear:{label:'Gomme posteriori',marker:[-.9,.64,-1.35],look:{x:-.75,y:.32,z:-1.35,zoom:3.8,az:-1.65,el:.2},
      shapes:[{kind:'ring',size:[.3,.045],pos:[.755,.316,-1.35]},{kind:'ring',size:[.3,.045],pos:[-.755,.316,-1.35]}]},
    battery:{label:'Batteria 12 V',marker:[.58,.9,1.78],look:{x:.55,y:.75,z:1.78,zoom:3.4,az:.9,el:.55},
      shapes:[{kind:'box',size:[.24,.2,.18],pos:[.58,.74,1.78]}]},
    coolant:{label:'Liquido refrigerante',marker:[-.55,.96,1.8],look:{x:-.5,y:.8,z:1.8,zoom:3.4,az:-.9,el:.55},
      shapes:[{kind:'cyl',size:[.07,.16],pos:[-.52,.8,1.8],upright:true}]},
    gearbox:{label:'Cambio',marker:[-.6,.62,1.3],look:{x:-.55,y:.5,z:1.3,zoom:3.2,az:-1.1,el:.4},
      shapes:[{kind:'box',size:[.3,.3,.42],pos:[-.55,.5,1.35]}]}};
  const PARTS=Object.keys(COMPONENTS);

  const rank=level=>RANK[level]??0;
  /** Livello peggiore tra le voci (le disattivate non contano). `items` può essere filtrato da chi chiama. */
  function worst(items){
    let best='disabled';
    for(const item of items)if(rank(item.level)>rank(best))best=item.level;
    return best;
  }
  /** part -> {level, items} per ogni componente del 3D che ha almeno una voce attiva. */
  function byPart(items){
    const out={};
    for(const item of items){
      if(!item.part||!COMPONENTS[item.part])continue;
      (out[item.part]??=[]).push(item);
    }
    return Object.fromEntries(Object.entries(out).map(([part,list])=>[part,{level:worst(list),items:list}]));
  }
  const num=(n,digits=0)=>Number(n).toLocaleString('it-IT',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const km=n=>n==null?'—':`${num(Math.round(n))} km`;
  const eur=n=>n==null?'—':`${num(n,2)} €`;
  const day=ms=>ms==null?'—':new Date(ms).toLocaleDateString('it-IT',{day:'2-digit',month:'short',year:'numeric'});
  /** Frase breve sulla scadenza: «tra 8.500 km o 120 giorni» / «scaduta da 300 km». */
  function remaining(item){
    const parts=[];
    if(item.remaining_km!=null)parts.push(item.remaining_km<=0?`scaduta da ${km(-item.remaining_km)}`:`tra ${km(item.remaining_km)}`);
    if(item.remaining_days!=null)parts.push(item.remaining_days<=0?`scaduta da ${-item.remaining_days} giorni`:`tra ${item.remaining_days} giorni`);
    if(!parts.length)return item.level==='disabled'?'Disattivata':'Registra l’ultimo intervento per calcolare la scadenza';
    return parts.join(' · ');
  }
  function intervalText(item){
    const parts=[];
    if(item.interval_km)parts.push(`ogni ${km(item.interval_km)}`);
    if(item.interval_months)parts.push(item.interval_months===12?'ogni anno':item.interval_months%12===0?`ogni ${item.interval_months/12} anni`:`ogni ${item.interval_months} mesi`);
    return parts.join(' o ')||'—';
  }
  const NOTES={odometer_missing:'Contachilometri non disponibile: conta solo la scadenza a tempo.',registration_missing:'Imposta la data di immatricolazione per calcolare la scadenza.'};
  const noteText=code=>NOTES[code]||code;

  // ---- moduli ---------------------------------------------------------------------------------------
  const ALLOWED=['application/pdf','image/jpeg','image/png','image/webp','image/heic'];
  const MAX_FILE=12*1024*1024;
  /** Errore leggibile per un file da allegare, oppure null. Il backend controlla comunque il contenuto. */
  function fileProblem(file){
    if(!file)return 'Nessun file';
    if(file.size>MAX_FILE)return `${file.name}: supera ${MAX_FILE/1024/1024} MB`;
    if(file.size===0)return `${file.name}: file vuoto`;
    const type=file.type||(/\.pdf$/i.test(file.name)?'application/pdf':/\.heic$/i.test(file.name)?'image/heic':'');
    return ALLOWED.includes(type)?null:`${file.name}: sono accettati PDF e foto (JPEG, PNG, WebP, HEIC)`;
  }
  const todayText=(now=Date.now())=>{const d=new Date(now);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  /** Campi del modulo «registra intervento» -> corpo della richiesta. Lancia Error con un messaggio per l'utente. */
  function logPayload(form,now=Date.now()){
    const out={};
    const date=(form.date||'').trim();
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('Scegli la data dell’intervento');
    if(date>todayText(now))throw Error('La data non può essere nel futuro');
    out.date=date;
    if(form.item_id)out.item_id=Number(form.item_id);
    const title=(form.title||'').trim();
    if(title)out.title=title;
    else if(!form.item_id)throw Error('Scrivi cosa hai fatto');
    if(form.kind)out.kind=form.kind;
    for(const [name,label,max] of [['km','I km',2000000],['cost','Il costo',1000000]]){
      const raw=String(form[name]??'').trim().replace(',','.');
      if(raw==='')continue;
      const value=Number(raw);
      if(!Number.isFinite(value)||value<0||value>max)throw Error(`${label} non sono validi`.replace('Il costo non sono','Il costo non è'));
      out[name]=value;
    }
    const note=(form.note||'').trim();
    if(note)out.note=note;
    if(form.include_children===false)out.include_children=false;
    return out;
  }

  const api={DAY,LEVEL_LABEL,LEVEL_COLOR,KIND_LABEL,COMPONENTS,PARTS,rank,worst,byPart,num,km,eur,day,remaining,intervalText,noteText,fileProblem,logPayload,todayText,ALLOWED,MAX_FILE};
  root.WaveMaintenanceModel=api;
  if(typeof module!=='undefined')module.exports=api;
})(globalThis);
