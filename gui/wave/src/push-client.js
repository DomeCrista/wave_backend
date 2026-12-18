/* Iscrizione alle notifiche push di questo dispositivo (WI-145), usata dalla webapp, dalla pagina Notifiche e da Next (ADR-0146).
   Chi attiva da una pagina di /next si iscrive col service worker di Next (il tocco apre l'interfaccia nuova), altrove con quello
   classico. Una sola iscrizione per browser: attivarne una toglie l'altra.
   Su iPhone le push esistono solo nella webapp aggiunta alla schermata Home (iOS 16.4+): da Safari normale il browser non le offre,
   e la funzione `support()` lo dice con un testo che spiega cosa fare. */
(function(root){
  'use strict';
  const KEY='wave-push-subscription';
  const APPS={classic:{worker:'/sw.js',scope:'/',key:KEY},next:{worker:'/next/app/sw.js',scope:'/next/app/',key:'wave-next-push-subscription'}};
  const appOf=path=>/^\/next(\/|$)/.test(path||'')?'next':'classic';
  const isIos=ua=>/iPhone|iPad|iPod/.test(ua||'')||(/Macintosh/.test(ua||'')&&/Mobile/.test(ua||''));
  /** What this browser can do: {ok, reason, text}. Pure: the inputs are the browser's own flags. */
  function support(env){
    if(!env.secure)return {ok:false,reason:'insecure',text:"Le notifiche richiedono la connessione sicura (https): apri il sito dall'indirizzo pubblico."};
    if(isIos(env.ua)&&!env.standalone)return {ok:false,reason:'ios-browser',
      text:"Su iPhone le notifiche arrivano solo dall'app: in Safari tocca Condividi → «Aggiungi alla schermata Home», poi apri WAVE dall'icona."};
    if(!env.serviceWorker||!env.pushManager||!env.notification)return {ok:false,reason:'unsupported',text:'Questo browser non supporta le notifiche push.'};
    if(env.permission==='denied')return {ok:false,reason:'denied',
      text:isIos(env.ua)?'Notifiche bloccate: riattivale in Impostazioni → Notifiche → WAVE.':'Notifiche bloccate: riattivale dalle impostazioni del sito nel browser.'};
    return {ok:true,reason:'ok',text:''};
  }
  /** VAPID key (base64url) → bytes for pushManager.subscribe. */
  function keyBytes(base64url){
    const text=base64url.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-base64url.length%4)%4);
    const raw=typeof atob==='function'?atob(text):Buffer.from(text,'base64').toString('binary');
    return Uint8Array.from(raw,c=>c.charCodeAt(0));
  }
  function deviceLabel(ua){
    if(/iPhone/.test(ua))return 'iPhone';
    if(/iPad/.test(ua)||(/Macintosh/.test(ua)&&/Mobile/.test(ua)))return 'iPad';
    if(/Android/.test(ua))return 'Android';
    if(/Windows/.test(ua))return 'PC Windows';
    if(/Macintosh/.test(ua))return 'Mac';
    return 'Dispositivo';
  }
  /** Nome nell'elenco dei dispositivi: dice anche quale delle due app riceve. */
  const labelFor=(ua,app)=>app==='next'?`${deviceLabel(ua)} · app nuova`:deviceLabel(ua);
  const api={support,keyBytes,deviceLabel,labelFor,isIos,appOf,APPS,KEY};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  const env=()=>({secure:root.isSecureContext,ua:navigator.userAgent,standalone:root.matchMedia?.('(display-mode: standalone)').matches||navigator.standalone===true,
    serviceWorker:'serviceWorker' in navigator,pushManager:'PushManager' in root,notification:'Notification' in root,
    permission:'Notification' in root?Notification.permission:'default'});
  const app=appOf(root.location?.pathname),own=APPS[app],other=APPS[app==='next'?'classic':'next'];
  const stored=a=>{try{return JSON.parse(localStorage.getItem(a.key))||null;}catch{return null;}};
  const store=(a,value)=>{try{value?localStorage.setItem(a.key,JSON.stringify(value)):localStorage.removeItem(a.key);}catch{/* solo promemoria locale */}};
  async function request(method,url,body){
    const response=await fetch(url,{method,headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
    let data=null;try{data=await response.json();}catch{data=null;}
    if(!response.ok)throw Error(data?.message||data?.error||`errore ${response.status}`);
    return data;
  }
  /** La registrazione proprio di quell'ambito (getRegistration risponde anche con una più ampia), senza crearla. */
  async function found(a){
    if(!('serviceWorker' in navigator))return null;
    const reg=await navigator.serviceWorker.getRegistration(a.scope);
    return reg&&new URL(reg.scope).pathname===a.scope?reg:null;
  }
  // `serviceWorker.ready` vale solo per l'ambito della pagina: dal sito /next si aspetta il proprio service worker.
  const activated=reg=>reg.active?Promise.resolve(reg):new Promise((resolve,reject)=>{
    const worker=reg.installing||reg.waiting;
    const check=()=>{if(worker.state==='activated')resolve(reg);else if(worker.state==='redundant')reject(Error('Installazione non riuscita: ricarica la pagina e riprova.'));};
    worker.addEventListener('statechange',check);check();
  });
  async function registration(){
    if(!('serviceWorker' in navigator))return null;
    return activated(await navigator.serviceWorker.register(own.worker,{scope:own.scope}));
  }
  async function current(a){
    const reg=await found(a),sub=reg?await reg.pushManager.getSubscription():null,saved=stored(a);
    return {sub,saved,mine:!!(sub&&saved&&saved.endpoint===sub.endpoint)};
  }
  /** Spegne l'iscrizione di un'app su questo browser, qui e sul server. */
  async function drop(a){
    const {sub,saved}=await current(a);
    if(sub)await sub.unsubscribe();
    if(saved?.id!=null){try{await request('DELETE',`/api/notifications/push/subscriptions/${saved.id}`);}catch{/* già rimossa */}}
    store(a,null);
  }
  /** {support, subscribed, id, classic}: whether this device is receiving push right now (`classic`: only through the old webapp). */
  async function state(){
    const s=support(env());
    if(!s.ok)return {support:s,subscribed:false,id:null,classic:false};
    const now=await current(own);
    const classic=app==='next'&&!now.mine&&(await current(APPS.classic)).mine;
    return {support:s,subscribed:now.mine,id:now.saved?.id??null,classic};
  }
  /** Must run inside a tap (iOS asks for permission only then). */
  async function enable(){
    const s=support(env());if(!s.ok)throw Error(s.text);
    const permission=await Notification.requestPermission();
    if(permission!=='granted')throw Error('Permesso negato: le notifiche restano spente.');
    const [reg,info]=await Promise.all([registration(),request('GET','/api/notifications/push')]);
    if(!info.enabled||!info.public_key)throw Error('Il server non può inviare notifiche push.');
    let sub=await reg.pushManager.getSubscription();
    if(sub&&stored(own)?.key!==info.public_key){await sub.unsubscribe();sub=null;}   // server key changed: subscribe again
    sub=sub||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(info.public_key)});
    const result=await request('POST','/api/notifications/push/subscriptions',{subscription:sub.toJSON(),label:labelFor(navigator.userAgent,app),origin:location.origin});
    store(own,{id:result.item.id,endpoint:sub.endpoint,key:info.public_key});
    try{await drop(other);}catch{/* resta nell'elenco dei dispositivi: si toglie da lì */}
    return result.item;
  }
  const disable=()=>drop(own);
  const test=()=>request('POST','/api/notifications/push/test',stored(own)?.id!=null?{id:stored(own).id}:{});
  root.WavePushClient={...api,state,enable,disable,test,registration,env};
})(globalThis);
