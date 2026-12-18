'use strict';
// Live di Next (WI-178): lo stream SSE caduto si riapre da solo; nel frattempo una lettura al secondo, che si ferma quando lo stream torna.
const test=require('node:test');
const assert=require('node:assert/strict');

const sources=[];let gets=0;
class FakeSource{
  constructor(url){this.url=url;this.readyState=0;this.on={};sources.push(this);}
  addEventListener(n,f){(this.on[n]||=[]).push(f);}
  close(){this.readyState=2;this.closed=true;}
  fire(n,data){for(const f of this.on[n]||[])f({data:JSON.stringify(data)});}
}
const doc={hidden:false,on:{},addEventListener(n,f){(this.on[n]||=[]).push(f);}};

test('a dropped live stream falls back to one read per second and comes back by itself',t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1_000_000});
  globalThis.EventSource=FakeSource;globalThis.document=doc;
  globalThis.WaveNext={get:async()=>{gets++;return {online:true};}};
  const {store,liveRetryMs}=require('../../gui/wave/src/next/store.js');
  assert.deepEqual([1,2,3,4,5,9].map(liveRetryMs),[2000,4000,8000,16000,30000,30000]);
  store.device='car';store.startLive();
  const L=store.live;assert.equal(sources.length,1);assert.match(sources[0].url,/\/devices\/car\/live\/stream$/);
  sources[0].readyState=1;sources[0].fire('snapshot',{v:1});
  assert.equal(L.poll,null,'stream alive: no polling');

  // rete persa: il browser riprova da solo (CONNECTING), intanto si legge ogni secondo
  sources[0].readyState=0;sources[0].onerror();
  assert.ok(L.poll,'polling while the stream reconnects');const before=gets;t.mock.timers.tick(3000);assert.ok(gets-before>=3,'one read per second');
  sources[0].readyState=1;sources[0].fire('snapshot',{v:2});
  assert.equal(L.poll,null,'the first snapshot of the stream stops the polling');assert.equal(sources.length,1,'same EventSource, reopened by the browser');

  // risposta d'errore (CLOSED): lo riapriamo noi dopo l'attesa
  sources[0].readyState=2;sources[0].onerror();
  assert.equal(L.es,null);t.mock.timers.tick(1999);assert.equal(sources.length,1);t.mock.timers.tick(1);
  assert.equal(sources.length,2,'reopened after 2 s');sources[1].readyState=1;sources[1].fire('snapshot',{v:3});assert.equal(L.poll,null);

  // stream muto (socket sospeso dal telefono): dopo 6 s senza nulla si riapre
  t.mock.timers.tick(7000);assert.ok(sources.length>=3,'silent stream replaced');assert.ok(sources[1].closed);

  // tornando sulla pagina con uno stream non aperto si riapre subito
  const n=sources.length;sources[n-1].readyState=0;for(const f of doc.on.visibilitychange||[])f();
  assert.equal(sources.length,n+1,'reopened when the page is visible again');

  store.stopLive();assert.equal(L.es,null);assert.equal(L.poll,null);assert.equal(L.tick,null);
  const after=sources.length;t.mock.timers.tick(60000);assert.equal(sources.length,after,'nothing reopens after the last user left');
});
