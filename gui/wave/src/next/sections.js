/* WAVE Next — registro unico delle sezioni (GUI-072, ADR-0143): nomi, icone, descrizioni, gruppi, schede interne e parole chiave.
   Da qui nascono la barra laterale del sito, la tab bar e «Altro» del telefono, le rotte (anche verso una scheda: #/guida/routes) e la ricerca. */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-sections.test.cjs) --------------------------------------------------------------------------
  /** Gruppi nell'ordine della barra laterale e di «Altro» sul telefono. */
  const GROUPS=[['drive','In auto'],['study','Analisi'],['service','Servizi'],['account','Account']];
  /** key, label (wide: nome sul sito se diverso), icon, group, about (una riga), words (sinonimi per la ricerca), tab (tab bar del telefono),
   *  pet (pagina per l'assistente; pets: per scheda), tabs: [[chiave, etichetta, icona, descrizione, parole]] = schede interne con #/sezione/scheda. */
  const SECTIONS=[
    {key:'home',label:'Auto',icon:'car',group:'drive',tab:true,pet:'live',about:'L’auto adesso: carburante, porte, luci e meteo',words:'cruscotto stato home 3d serbatoio autonomia meteo luci porte cinture'},
    {key:'live',label:'Live',icon:'speedo',group:'drive',tab:true,pet:'live',about:'Il viaggio in corso, in diretta',words:'diretta tachimetro contagiri marcia mappa segnali velocita giri limite velocita cartello telecamera limite successivo prossimo limite quota pendenza modalita eco sport'},
    {key:'trips',label:'Viaggi',icon:'route',group:'drive',tab:true,pet:'trips',about:'Lo storico dei viaggi con mappa, schede e replay',words:'storico replay grafici percorso tragitto preferiti'},
    {key:'calendario',label:'Calendario',icon:'calendar',group:'drive',pet:'trips',about:'I viaggi dell’anno a quadretti, giorno per giorno e ora per ora',words:'calendario quadretti contributi github giorni ore settimana quando guido abitudini storico anno mappa di calore'},
    {key:'guida',label:'Guida',icon:'steer',group:'study',pet:'coaching',about:'Coach, manovre, percorsi e punti critici',words:'stile di guida coaching punteggio score',tabs:[
      ['coach','Coach','steer','Le tue abitudini rispetto al solito','consigli abitudini andamento oltre il limite limiti di velocita clima aria condizionata temperatura modalita'],
      ['man','Manovre','gforce','Frenate, accelerazioni e curve una per una','frenata accelerazione sterzata curva strattone'],
      ['routes','Percorsi','pins','I tragitti abituali e l’ora migliore per partire','percorsi abituali casa lavoro traffico ora di partenza'],
      ['spots','Punti critici','pin','Dove freni o curvi forte più spesso','mappa frenate forti curve pericolo']]},
    {key:'traguardi',label:'Traguardi',icon:'trophy',group:'study',pet:'trips',about:'Le coppe vinte con i viaggi e le tue coppe personali',words:'coppe coppa trofei achievement medaglie record obiettivi gamification',tabs:[
      ['bacheca','Bacheca','trophy','Tutte le coppe, vinte e da vincere','record medaglie oro argento bronzo'],
      ['personali','Personali','user','Le coppe che crei tu, con le tue condizioni','personalizzate regole condizioni crea']]},
    // Spese: quanto costa l'auto, carburante e manutenzione insieme (GUI-072)
    {key:'spese',label:'Spese',icon:'euro',group:'study',tab:true,pet:'costs',pets:{fuel:'costs',maint:'maintenance'},about:'Carburante, rifornimenti e manutenzione',words:'costi soldi euro spesa',tabs:[
      ['fuel','Carburante','fuel','Previsione del mese, rifornimenti, prezzi e costo dei viaggi','costi rifornimento pieno benzina prezzo distributore consumo previsione clima salita discesa pendenza'],
      ['maint','Manutenzione','wrench','Scadenze, interventi, fatture e usura dei freni','tagliando olio gomme pneumatici pressione gomme nel tempo spia motore guasti freni pastiglie revisione bollo assicurazione fattura']]},
    {key:'notifications',label:'Notifiche',icon:'bell',group:'service',pet:'notifications',about:'Cronologia, zone, regole e canali',words:'avvisi allarmi',tabs:[
      ['storia','Cronologia','bell','Gli avvisi ricevuti','lette non lette'],
      ['zone','Zone','pin','Avvisi di arrivo e partenza da un luogo','geofence casa lavoro luogo cerchio'],
      ['regole','Regole','toggles','Quando avvisare e con quale soglia','soglia regola'],
      ['eventi','Eventi','alert','Avvisi del sistema','sistema disco backend'],
      ['canali','Canali','send','Telegram e notifiche push sul telefono','telegram push telefono']]},
    {key:'assistant',label:'Assistente',icon:'spark',group:'service',pet:'live',about:'Chiedi ai tuoi dati, modelli e quota',words:'gemini ai intelligenza artificiale domanda',tabs:[
      ['chiedi','Chiedi','chat','Una domanda sui tuoi dati','domanda chat'],
      ['modelli','Modelli e quota','battery','Modelli usati e richieste rimaste','quota limiti'],
      ['stats','Statistiche','bars','Richieste, errori, token e latenza','token latenza errori'],
      ['commenti','Commenti','spark','I commenti scritti sui viaggi','commento viaggio']]},
    {key:'system',label:'Sistema',icon:'server',group:'service',pet:'live',about:'Salute del backend, disco e storico',words:'backend server disco mqtt database salute versione'},
    {key:'profile',label:'Profilo',icon:'user',group:'account',pet:'settings',about:'Dati personali, password e accessi',words:'account password utente accessi sessioni login'},
    // sul telefono «Altro» raccoglie anche le sezioni fuori dalla tab bar; sul sito contiene solo le impostazioni
    {key:'more',label:'Altro',wide:'Impostazioni',icon:'gear',group:'account',tab:true,pet:'settings',about:'Aspetto, tema e stile dell’interfaccia',words:'impostazioni tema scuro chiaro stile font aspetto'},
    {key:'help',label:'Glossario',icon:'help',group:'account',pet:'live',about:'Il significato di ogni termine',words:'aiuto glossario termini significato definizioni'}];
  const BY_KEY=Object.fromEntries(SECTIONS.map(s=>[s.key,s]));
  const section=key=>BY_KEY[key]||null;
  const tabOf=(key,sub)=>section(key)?.tabs?.find(t=>t[0]===sub)||null;
  /** Nome mostrato: sul sito (wide) alcune sezioni si chiamano in un altro modo. */
  const labelOf=(s,wide=false)=>wide&&s.wide||s.label;
  /** Indirizzi di prima del riordino (e delle card) che portano ancora al posto giusto. */
  const ALIASES={costs:['spese','fuel'],costi:['spese','fuel'],maintenance:['spese','maint'],manutenzione:['spese','maint']};
  /** Pagina dell'assistente per la rotta: per scheda dove serve (Spese → costi o manutenzione). */
  const petOf=r=>{const s=section(r?.name);return s?(r.sub&&s.pets?.[r.sub])||s.pet:'live';};

  /** #nome[/viaggio[/replay[/secondi]|/charts]] oppure #nome/scheda[/voce] → {name, id, tab, sec, sub, item?}. `item` solo su #/spese/fuel/<rifornimento>. Rotte sconosciute → Auto. */
  function parseRoute(hash){
    let [name,arg,sub,at]=String(hash||'').replace(/^#\/?/,'').split('/');
    if(ALIASES[name])[name,arg]=ALIASES[name];
    const n=name==='trip'?'trips':name;
    if(!BY_KEY[n])return {name:'home',id:null,tab:null,sec:null,sub:null};
    const id=n==='trips'&&/^\d+$/.test(arg||'')?Number(arg):null,tab=id!=null&&(sub==='replay'||sub==='charts')?sub:null;
    const route={name:n,id,tab,sec:tab==='replay'&&/^\d+$/.test(at||'')?Number(at):null,sub:tabOf(n,arg)?arg:null};
    if(n==='spese'&&arg==='fuel'&&/^\d+$/.test(sub||''))route.item=Number(sub);
    return route;
  }

  /** Testo per confronti: minuscolo, senza accenti, spazi singoli («Città» = «citta»). */
  const norm=v=>String(v??'').toLocaleLowerCase('it').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/\s+/g,' ').trim();
  /** Un numero da solo vale come numero intero: «26» non è dentro «2026» né nei minuti di «18:26», «1» non è dentro «11». */
  const numberIn=(text,n)=>new RegExp(`(^|[^\\d:])${n}(?!\\d)`).test(text);
  /** Vero se ogni parola della ricerca compare nel testo (già normalizzato), in qualsiasi ordine. */
  const matches=(query,text)=>{const q=norm(query);return !q||q.split(' ').every(w=>/^\d+$/.test(w)?numberIn(text,w):text.includes(w));};

  const pad=n=>String(n).padStart(2,'0');
  const WEEKDAYS=['domenica','lunedi','martedi','mercoledi','giovedi','venerdi','sabato'];
  const MONTHS=['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
  /** Testo di ricerca di un viaggio: titolo e la data scritta in tanti modi (giovedì, 26 novembre, 26/11, 26/11/2026, 2026-11-26, novembre 2026, 18:21, oggi, ieri). */
  function tripText(t,now=Date.now()){
    const out=[t?.title||'Viaggio'];
    if(Number.isFinite(t?.start_ms)){
      const d=new Date(t.start_ms),D=d.getDate(),M=d.getMonth()+1,Y=d.getFullYear();
      out.push(WEEKDAYS[d.getDay()],`${D} ${MONTHS[M-1]} ${Y}`,`${MONTHS[M-1]} ${Y}`,`${D}/${M} ${D}/${M}/${Y} ${pad(D)}/${pad(M)}/${Y} ${Y}-${pad(M)}-${pad(D)}`,`${pad(d.getHours())}:${pad(d.getMinutes())}`);
      const day=x=>{const c=new Date(x);c.setHours(0,0,0,0);return c.getTime();},diff=Math.round((day(now)-day(t.start_ms))/86400000);
      if(diff===0)out.push('oggi');else if(diff===1)out.push('ieri');
    }
    return norm(out.join(' '));
  }

  /** Quando di un viaggio in una riga: «Giovedì 26 novembre, 18:21–19:04» (con l'anno se non è quello in corso). */
  function tripWhen(ms,durationMin,now=Date.now()){
    if(!Number.isFinite(ms))return '';
    const d=new Date(ms),hm=x=>`${pad(x.getHours())}:${pad(x.getMinutes())}`;
    const day=d.toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',...(d.getFullYear()!==new Date(now).getFullYear()?{year:'numeric'}:{})});
    const end=Number.isFinite(durationMin)&&durationMin>0?new Date(ms+durationMin*60000):null;
    const s=`${day}, ${hm(d)}${end?`–${hm(end)}`:''}`;
    return s[0].toUpperCase()+s.slice(1);
  }

  /** Voci di ricerca delle pagine e delle loro schede: {key, route, label, about, icon, parent?, text}. */
  function pageEntries({wide=false}={}){
    const out=[];
    for(const s of SECTIONS){
      const name=labelOf(s,wide);
      out.push({key:s.key,route:s.key,label:name,about:s.about,icon:s.icon,text:norm(`${name} ${s.label} ${s.about} ${s.words||''}`)});
      for(const [k,label,ic,about,words] of s.tabs||[])out.push({key:`${s.key}/${k}`,route:`${s.key}/${k}`,label,about:`${name} · ${about}`,icon:ic,parent:s.key,text:norm(`${label} ${name} ${about} ${words||''}`)});
    }
    return out;
  }
  /** Le voci che corrispondono, con prima quelle il cui nome comincia come la ricerca. Senza ricerca: solo le pagine principali. */
  function findPages(query,entries=pageEntries()){
    const q=norm(query);
    if(!q)return entries.filter(e=>!e.parent);
    const first=q.split(' ')[0],hit=entries.filter(e=>matches(q,e.text));
    const score=e=>norm(e.label).startsWith(first)?0:norm(e.label).includes(first)?1:2;
    return hit.map((e,i)=>[score(e),i,e]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]).map(x=>x[2]);
  }
  /** Viaggi che corrispondono, dal più recente; `limit` tiene la lista corta. Restituisce {items, total}. */
  function findTrips(query,trips,{limit=30,now=Date.now()}={}){
    const seen=new Set(),all=[];
    for(const t of trips||[]){if(t&&!seen.has(t.trip_id)){seen.add(t.trip_id);all.push(t);}}
    all.sort((a,b)=>(b.start_ms||0)-(a.start_ms||0));
    const q=norm(query),hit=q?all.filter(t=>matches(q,tripText(t,now))):all;
    return {items:hit.slice(0,limit),total:hit.length};
  }

  const api={GROUPS,SECTIONS,ALIASES,section,tabOf,labelOf,petOf,parseRoute,norm,matches,tripText,tripWhen,pageEntries,findPages,findTrips};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveNext=Object.assign(root.WaveNext||{},{sections:api});
})(globalThis);
