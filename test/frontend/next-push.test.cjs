// Notifiche push in Next (ADR-0146): quale service worker si iscrive, una sola iscrizione per browser, dove porta il tocco.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..'),read=f=>fs.readFileSync(path.join(root,'gui/wave/src',f),'utf8');
const ORIGIN='https://wave.example',IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1',WINDOWS='Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126';
const P=require(path.join(root,'gui/wave/src/push-client.js'));

test('the page decides the app: /next subscribes the new one, everything else the classic one',()=>{
  for(const p of ['/next','/next/','/next/app/','/next/app'])assert.equal(P.appOf(p),'next',p);
  for(const p of ['/','/app','/notifications','/nextfoo'])assert.equal(P.appOf(p),'classic',p);
  assert.deepEqual([P.APPS.next.worker,P.APPS.next.scope],['/next/app/sw.js','/next/app/']);
  assert.notEqual(P.APPS.next.key,P.APPS.classic.key);
  assert.equal(P.labelFor(IPHONE,'next'),'iPhone · app nuova');
  assert.equal(P.labelFor(IPHONE,'classic'),'iPhone');
});

/** push-client.js dentro un browser finto: registrazioni per ambito, iscrizioni, localStorage e le chiamate al server. */
function browser(pathname){
  const registrations=new Map(),saved=new Map(),calls=[];let ids=10;
  const registration=scope=>{
    let sub=null;
    const reg={scope:ORIGIN+scope,active:{state:'activated'},pushManager:{getSubscription:async()=>sub,
      subscribe:async()=>(sub={endpoint:`https://push.example${scope}`,toJSON(){return {endpoint:this.endpoint,keys:{}};},unsubscribe:async()=>{sub=null;return true;}})}};
    return reg;
  };
  const serviceWorker={
    register:async(url,{scope})=>{calls.push(['register',url,scope]);if(!registrations.has(scope))registrations.set(scope,registration(scope));return registrations.get(scope);},
    // come il browser: risponde la registrazione dall'ambito più lungo che contiene l'indirizzo
    getRegistration:async p=>[...registrations].filter(([s])=>p.startsWith(s)).sort((a,b)=>b[0].length-a[0].length)[0]?.[1]};
  const context={URL,Uint8Array,Error,Promise,JSON,Buffer,atob,document:{},location:{pathname,origin:ORIGIN},isSecureContext:true,
    navigator:{userAgent:WINDOWS,serviceWorker},PushManager:function(){},Notification:{permission:'granted',requestPermission:async()=>'granted'},
    localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
    fetch:async(url,{method,body}={})=>{calls.push([method,url,body&&JSON.parse(body)]);
      return {ok:true,json:async()=>url.endsWith('/push')?{enabled:true,public_key:'QUJD'}:{item:{id:++ids},queued:1}};}};
  context.matchMedia=()=>({matches:false});
  const open=p=>{const sandbox={...context,location:{pathname:p,origin:ORIGIN}};sandbox.globalThis=sandbox;vm.createContext(sandbox);vm.runInContext(read('push-client.js'),sandbox);return sandbox.WavePushClient;};
  return {registrations,saved,calls,open,client:open(pathname)};
}

test('enabling from Next moves the browser from the classic subscription to the new one',async()=>{
  const b=browser('/notifications');
  await b.client.enable();
  assert.deepEqual([...b.registrations.keys()],['/']);
  const next=b.open('/next');
  let s=await next.state();
  assert.deepEqual([s.subscribed,s.classic],[false,true]);
  assert.deepEqual([...b.registrations.keys()],['/'],'leggere lo stato non installa niente');
  await next.enable();
  assert.ok(b.calls.some(c=>c[0]==='register'&&c[1]==='/next/app/sw.js'&&c[2]==='/next/app/'));
  assert.ok(b.calls.some(c=>c[0]==='DELETE'&&c[1]==='/api/notifications/push/subscriptions/11'),'la vecchia iscrizione sparisce dal server');
  assert.equal(await b.registrations.get('/').pushManager.getSubscription(),null);
  assert.equal(b.calls.filter(c=>c[0]==='POST').at(-1)[2].label,'PC Windows · app nuova');
  s=await next.state();
  assert.deepEqual([s.subscribed,s.classic,s.id],[true,false,12]);
  await next.test();assert.deepEqual(b.calls.at(-1)[2],{id:12});
  await next.disable();
  assert.equal((await next.state()).subscribed,false);
  assert.equal(b.saved.size,0);
});

test('disabling in Next with only the classic app installed leaves the classic subscription alone',async()=>{
  const b=browser('/');
  await b.client.enable();
  const next=b.open('/next/app/');
  await next.disable();
  assert.equal((await b.client.state()).subscribed,true);
});

/** Il service worker di Next con un `self` finto: notifiche mostrate, finestre aperte, messaggi alle pagine. */
function worker(ua,windows=[]){
  const listeners={},shown=[],opened=[],messages=[];
  const clients=windows.map(url=>({url:ORIGIN+url,postMessage:m=>messages.push([url,m]),focus:async()=>{}}));
  const self={location:{origin:ORIGIN},navigator:{userAgent:ua},addEventListener:(n,f)=>listeners[n]=f,
    registration:{showNotification:async(title,options)=>shown.push([title,options])},
    clients:{matchAll:async()=>clients,openWindow:async url=>opened.push(url),claim:async()=>{}}};
  vm.runInContext(read('next/sw.js').replace("'__VERSION__'","'t'").replace('__SHELL_FILES__','[]'),vm.createContext({self,URL,Response,Headers,caches:{},fetch:()=>{},setTimeout}));
  const fire=async(name,event)=>{let wait;listeners[name]({...event,waitUntil:p=>{wait=p;}});await wait;};
  const push=data=>fire('push',{data:{json:()=>data,text:()=>''}});
  const tap=data=>fire('notificationclick',{notification:{data,close(){}}});
  return {shown,opened,messages,push,tap};
}

test('the Next service worker shows the message and opens the page it is about',async()=>{
  const phone=worker(IPHONE);
  await phone.push({title:'Viaggio concluso',body:'12 km',url:'/app#viaggio/7',next:'trips/7',tag:'trip_finished-7'});
  const [title,options]=phone.shown[0];
  assert.deepEqual([title,options.body,options.data.route,options.tag],['Viaggio concluso','12 km','trips/7','trip_finished-7']);
  await phone.tap(options.data);
  assert.deepEqual(phone.opened,[`${ORIGIN}/next/app/#trips/7`]);
  const desk=worker(WINDOWS);
  await desk.tap({route:'spese/maint'});
  assert.deepEqual(desk.opened,[`${ORIGIN}/next#/spese/maint`]);
  for(const bad of ['https://evil.org','//evil.org','../x',undefined]){await phone.push({next:bad});assert.equal(phone.shown.at(-1)[1].data.route,'notifications',String(bad));}
});

test('an open page moves by itself; the login page and the classic app do not count',async()=>{
  const open=worker(IPHONE,['/next/app/login','/app','/next/app/']);
  await open.tap({route:'live'});
  assert.deepEqual(JSON.parse(JSON.stringify(open.messages)),[['/next/app/',{type:'wave-open',route:'live'}]]);
  assert.deepEqual(open.opened,[]);
  for(const shell of ['desktop.js','mobile.js'])assert.match(read(`next/${shell}`),/e\.data\?\.type==='wave-open'\)\{ctx\.go\(e\.data\.route\)/,shell);
});
