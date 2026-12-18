/* WAVE Next — dati condivisi da desktop e telefono: stesse API e stessi modelli puri del sito classico (nessun endpoint nuovo). */
(function(root){
  'use strict';
  const W=()=>root.WaveNext,M=()=>root.WaveAppModel,C=()=>root.WaveCostsModel;
  const shared=new Map();   // letture condivise dei viaggi (store.shared)
  const RANGES=[[30,'30 giorni'],[90,'3 mesi'],[180,'6 mesi'],[365,'12 mesi']];
  const LIVE_POLL_MS=1000,LIVE_SILENT_MS=6000;   // ripiego della Live: una lettura al secondo (il firmware pubblica a 1 Hz); stream muto oltre 6 s = caduto
  /** Attesa prima di riaprire uno stream chiuso dal server: 2, 4, 8, 16 s, poi 30 s. */
  const liveRetryMs=fails=>Math.min(30000,2000*2**Math.max(0,Math.min(4,fails-1)));
  const store={
    device:null,data:{},loaded:{},range:1,live:{snapshot:null,at:0,view:null,online:false,track:{key:null,points:[],at:0,loading:false}},
    trips:{},chat:[],listeners:new Set(),
    on(fn){store.listeners.add(fn);return()=>store.listeners.delete(fn);},
    emit(what){store.listeners.forEach(fn=>{try{fn(what);}catch(e){console.error(e);}});},
    withDevice(url){return store.device?`${url}${url.includes('?')?'&':'?'}device=${encodeURIComponent(store.device)}`:url;},

    // Everything loads in parallel and each answer paints its own part at once. URLs are stable (day-aligned start) so the service worker's copies match offline.
    async load(){
      const {get,settle}=W(),day=new Date();day.setHours(0,0,0,0);
      const from=day.getTime()-RANGES[store.range][0]*86400000;
      const jobs=[['car','/api/app/car'],['system','/api/system/status'],['forecast','/api/costs/forecast'],['summary',`/api/costs/summary?from=${from}&group=${store.group()}`],
        ['maint','/api/maintenance/status'],['notes','/api/notifications?limit=40'],['trophies','/api/achievements']];
      let ok=0;
      await Promise.all(jobs.map(([key,url])=>settle(get(url)).then(r=>{
        store.loaded[key]=true;
        if(r.ok){ok++;store.data[key]=r.value;if(key==='car'){store.device=r.value.device_id;store.ensureLive();}}
        else store.errors={...store.errors,[key]:r.error.message};
        store.emit(key);
      })));
      if(!ok)W().net.listeners.forEach(f=>f(true));
      return ok;
    },
    // Granularità dei grafici di Costi: giorno per 30 giorni, settimana per 3 mesi, mese oltre.
    group(){return ['day','week','month','month'][store.range]||'month';},
    setRange(i){store.range=Math.max(0,Math.min(RANGES.length-1,i));store.loaded.summary=false;return store.load();},
    status(){return M().carStatus(store.data.car,store.data.system,Date.now());},

    // ---- Live: stesso stream SSE del sito, stesse regole di freschezza di live-model.js ------------------------------------------------
    // Più schede possono chiedere la Live insieme: un solo collegamento, chiuso quando l'ultima smette.
    // Se lo stream cade (rete del telefono, schermo bloccato) si legge ogni secondo solo finché non torna: lo stream si riapre da solo (prima
    // il browser, poi noi con attese crescenti fino a 30 s) e anche quando la pagina torna visibile o tace oltre LIVE_SILENT_MS (heartbeat ogni 2 s).
    startLive(){const L=store.live;L.users=(L.users||0)+1;if(L.users===1||(!L.es&&!L.poll))store.openLive();},
    stopLive(){const L=store.live;L.users=Math.max(0,(L.users||0)-1);if(L.users===0)store.closeLive();},
    ensureLive(){const L=store.live;if(L.users>0&&!L.es&&!L.poll&&store.device)store.openLive();},
    openLive(){
      store.closeLive();if(!store.device)return;
      const url=`/devices/${encodeURIComponent(store.device)}/live`,L=store.live;
      const take=s=>{L.snapshot=s;L.at=Date.now();store.emit('live');};
      const poll=async()=>{try{take(await W().get(url));}catch{/* resta l'ultimo dato */}};
      const startPoll=()=>{if(!L.poll){poll();L.poll=setInterval(poll,LIVE_POLL_MS);}};
      const stopPoll=()=>{clearInterval(L.poll);L.poll=null;};
      const connect=()=>{
        clearTimeout(L.retry);L.retry=null;L.es?.close();L.es=null;
        if(typeof EventSource!=='function'){startPoll();return;}
        const es=new EventSource(`${url}/stream`);L.es=es;L.heard=Date.now();
        es.addEventListener('open',()=>{if(L.es===es)L.heard=Date.now();});
        es.addEventListener('health',()=>{if(L.es===es)L.heard=Date.now();});
        es.addEventListener('snapshot',e=>{if(L.es!==es)return;L.heard=Date.now();L.fails=0;stopPoll();try{take(JSON.parse(e.data));}catch{/* evento malformato */}});
        es.onerror=()=>{
          if(L.es!==es)return;startPoll();
          // CONNECTING: il browser riprova da solo; CLOSED (risposta d'errore, es. 503 con troppi stream): si riprova noi più tardi
          if(es.readyState===2){es.close();L.es=null;L.fails=(L.fails||0)+1;L.retry=setTimeout(connect,liveRetryMs(L.fails));}
        };
      };
      L.reconnect=connect;connect();poll();
      L.tick=setInterval(()=>{
        if(L.es&&!document.hidden&&Date.now()-L.heard>LIVE_SILENT_MS){startPoll();connect();}   // stream muto (socket sospeso): si riapre
        store.emit('live-tick');
      },1000);
    },
    closeLive(){const L=store.live;L.es?.close();L.es=null;clearInterval(L.poll);L.poll=null;clearInterval(L.tick);L.tick=null;clearTimeout(L.retry);L.retry=null;L.fails=0;L.reconnect=null;},
    liveView(){
      const L=store.live;
      return M().liveView(L.snapshot,root.LiveModel,Date.now(),L.snapshot?Date.now()-L.at:0);
    },
    // Percorso fatto del viaggio in corso (posizioni GPS valide), rinfrescato ogni 15 s.
    async loadTrack(boot,trip){
      const T=store.live.track,key=`${boot}/${trip}`;
      if(T.loading||T.key===key&&Date.now()-T.at<15000)return false;
      T.loading=true;
      try{
        const pts=[];
        for(let offset=0;offset<4000;offset+=1000){
          const q=new URLSearchParams({boot_id:boot,trip_number:trip,limit:1000,offset});
          const d=await W().get(`/devices/${encodeURIComponent(store.device)}/track?${q}`),items=Array.isArray(d?.items)?d.items:[];
          for(const p of items){const lat=Number(p.latitude),lon=Number(p.longitude);if(p.fix_valid!==false&&p.latitude!=null&&p.longitude!=null&&Number.isFinite(lat)&&Number.isFinite(lon)&&(lat||lon))pts.push([lat,lon]);}
          if(items.length<1000)break;
        }
        T.key=key;T.points=pts;T.at=Date.now();return true;
      }catch{T.key=key;T.at=Date.now();return false;}finally{T.loading=false;}
    },

    // ---- viaggi ----------------------------------------------------------------------------------------------------------
    allTrips(){return store.data.summary?.trips||[];},
    trip(id){return store.allTrips().find(t=>t.trip_id===id)||null;},
    /** Lettura pesante chiesta da più parti della pagina (mappa e schede del viaggio): una sola richiesta, esito {ok, value|error} tenuto un minuto
     *  se riuscito. Il proxy chiude a 15 s (502/503/504) mentre il backend finisce il calcolo: un secondo tentativo dopo 1,5 s di solito lo trova pronto. */
    shared(url){
      const hit=shared.get(url);if(hit&&(hit.pending||Date.now()-hit.at<60000))return hit.p;
      const {get,settle}=W(),entry={pending:true,at:0};
      entry.p=(async()=>{
        let r=await settle(get(url));
        if(!r.ok&&[502,503,504].includes(r.error?.status)){await new Promise(q=>setTimeout(q,1500));r=await settle(get(url));}
        entry.pending=false;entry.at=Date.now();if(!r.ok&&shared.get(url)===entry)shared.delete(url);
        return r;
      })();
      shared.set(url,entry);if(shared.size>40)shared.delete(shared.keys().next().value);
      return entry.p;
    },
    /** Panoramica, commento e giudizio di un viaggio (tre richieste in parallelo, ognuna può mancare). */
    async loadTrip(id){
      const {get,settle}=W(),dev=encodeURIComponent(store.device),base=`/driving/devices/${dev}/trips/${id}`;
      const [overview,ai,style]=await Promise.all([store.shared(`${base}/overview`),settle(get(`/api/insights/devices/${dev}/trips/${id}/ai`)),settle(get(`${base}/style`))]);
      return store.trips[id]={overview,ai,style};
    },
    async setStyle(id,value,note=''){
      return W().send('POST',`/driving/devices/${encodeURIComponent(store.device)}/trips/${id}/style`,{style:value,note});
    },
    async writeComment(id,force){
      return W().send('POST',`/api/insights/devices/${encodeURIComponent(store.device)}/trips/${id}/ai`,force?{force:true}:{});
    },

    // ---- costi -----------------------------------------------------------------------------------------------------------
    forecastView(){const f=store.data.forecast;return f?C().forecastView(f):null;},
    async confirmRefuel(id){await W().send('PATCH',`/api/costs/refuels/${id}`,{status:'confirmed'});return store.load();},

    // ---- assistente ---------------------------------------------------------------------------------------------------------
    // Stesse risposte e stessi messaggi d'errore dell'assistente del sito (pet.js), senza il suo pulsante flottante.
    outcome(status,body){
      const text=body&&typeof body.answer==='string'?body.answer:'';
      if(status===200)return {kind:body&&body.status==='ok'?'ok':'soft',text:text||'Non ho trovato una risposta.',model:body&&typeof body.model==='string'?body.model:null};
      if(status===409)return {kind:'error',text:"L'assistente è spento: manca la chiave di Gemini."};
      if(status===503)return {kind:'error',text:text||"L'assistente non risponde adesso: riprova tra poco."};
      if(status===400)return {kind:'error',text:'La domanda deve essere tra 3 e 300 caratteri.'};
      if(status===404)return {kind:'error',text:'Nessun dispositivo ha ancora inviato dati.'};
      return {kind:'error',text:'Non sono riuscito a rispondere: riprova tra poco.'};
    },
    async ask(text,page='live'){
      try{
        const r=await fetch('/api/insights/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:text,context:{page}})});
        let body=null;try{body=await r.json();}catch{body=null;}
        return store.outcome(r.status,body);
      }catch{return store.outcome(0,null);}
    },
    // ---- coppe (WI-161): una lettura per tutti i viaggi; si rilegge dopo una modifica alle coppe personali ------------------------------
    async loadTrophies(){
      const {get,settle}=W(),r=await settle(get('/api/achievements'));
      store.loaded.trophies=true;if(r.ok)store.data.trophies=r.value;store.emit('trophies');return r.ok;
    },
    // ---- preferiti (nel database, ADR-0120) ------------------------------------------------------------------------------------------
    favorites:new Set(),
    async loadFavorites(){const r=await W().settle(W().get('/driving/trip-favorites'));if(r.ok&&Array.isArray(r.value.ids)){store.favorites=new Set(r.value.ids);store.emit('favorites');}},
    async toggleFavorite(id){
      const on=store.favorites.has(id),next=new Set(store.favorites);on?next.delete(id):next.add(id);store.favorites=next;store.emit('favorites');
      try{const r=await W().send('POST','/driving/trip-favorites',on?{remove:[id]}:{add:[id]});if(Array.isArray(r.ids)){store.favorites=new Set(r.ids);store.emit('favorites');}}
      catch(e){const back=new Set(store.favorites);on?back.add(id):back.delete(id);store.favorites=back;store.emit('favorites');throw e;}
    },
    async markRead(){await W().send('POST','/api/notifications/read',{all:true});return store.load();},
    async version(){const r=await W().settle(W().get('/health'));return r.ok?r.value:null;}
  };
  // tornando sulla pagina (telefono sbloccato, app riaperta) la Live non aspetta il prossimo tentativo
  if(typeof document!=='undefined')document.addEventListener?.('visibilitychange',()=>{const L=store.live;if(!document.hidden&&L.users>0&&L.reconnect&&(!L.es||L.es.readyState!==1||Date.now()-L.heard>LIVE_SILENT_MS/2))L.reconnect();});
  if(typeof module!=='undefined'&&module.exports)module.exports={RANGES,liveRetryMs,store};
  root.WaveNext=Object.assign(root.WaveNext||{},{store,RANGES});
})(globalThis);
