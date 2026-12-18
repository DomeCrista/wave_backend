const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./harness.cjs');
function rf(code=20,at='1000',age='0',quality='VALID') {return {has_observation:true,observed_uptime_ms:at,
 rssi_code:code,ber_code:99,ber_interval:null,rssi_dbm:code===99?null:-113+2*code,
 rssi_relation:code===99?null:code===0?'AT_MOST':code===31?'AT_LEAST':'EXACT',age_ms:age,quality};}
function row(id=1,at='1000',code=20,quality='VALID') {return {schema_version:1,device_id:'A',boot_id:'1',
 diagnostic_id:String(id),created_uptime_ms:String(at),rf:rf(code,String(at),'0',quality),
 registration:{has_observation:true,status:1,observed_uptime_ms:'0',age_ms:String(at)}};}
const page=(items=[],latest=items.at(-1)||null,next_cursor=null)=>({items,latest,next_cursor});
function prepared() {const f=setup();f.app.state.record={boot_id:'1',trip_number:0,uptime_ms:10000};
 Object.assign(f.app.radio,{enabled:true,key:'archive:A:1:0',from:'0',to:'10000',follow:false});return f;}
async function load(f,body,next=false) {const n=f.requests.length,p=f.app.loadRadio(next);f.requests[n].reply(body);await p;}
test('CSQ zero and31 are limits,99 unavailable; classes only valid and BER independent',()=>{
 const {app}=prepared();assert.match(app.radioSignal(rf(0)),/<= -113 dBm.*Debole/);
 assert.match(app.radioSignal(rf(31)),/>= -51 dBm.*Forte/);
 assert.match(app.radioSignal(rf(10)),/Medio/);assert.match(app.radioSignal(rf(99,'0',null,'UNAVAILABLE')),/non disponibile/);
 assert.doesNotMatch(app.radioSignal(rf(20), 'STALE'),/Forte/);
 assert.equal(app.radioQuality(rf(20),14999),'VALID');assert.equal(app.radioQuality(rf(20),15000),'STALE');
 assert.equal(app.radioQuality(rf(20),0,false),'STALE');
});
test('normalization dedups/sorts uint64 and rejects identity conflicts, bounds and bad fields',()=>{
 const {app}=prepared(),a=row(1),b=row(2,'2000');
 assert.deepEqual(Array.from(app.normalizeRadio([b,a,a]),r=>r.diagnostic_id),['1','2']);
 assert.throws(()=>app.normalizeRadio([a,{...a,rf:rf(10)}]));
 assert.throws(()=>app.normalizeRadio(Array(501).fill(a)));
 assert.throws(()=>app.normalizeRadio([{...a,boot_id:'2'}]));
 assert.throws(()=>app.normalizeRadio([{...a,created_uptime_ms:9007199254740992}]));
 assert.throws(()=>app.normalizeRadio([{...a,rf:{...a.rf,rssi_dbm:0}}]));
 app.radio.from='18446744073709550615';app.radio.to='18446744073709551615';
 assert.equal(app.radioX('18446744073709551115'),50);
 const maximum=row('18446744073709551615','18446744073709551615');
 assert.equal(app.normalizeRadio([maximum])[0].diagnostic_id,'18446744073709551615');
});
test('loss repeats yield one marker at loss uptime; gaps and stale RF stay empty',async()=>{
 const f=prepared(),a=row(1),b=row(2,'2000'),c=row(3,'3000',99,'UNAVAILABLE');
 const loss={loss_id:'1',observed_uptime_ms:'500',kind:'MQTT',rf_before_loss:rf(0,'500')};a.last_loss=loss;b.last_loss=loss;
 await load(f,page([c,b,a],b));
 const marks=f.nodes.get('radio-chart').children;
 assert.equal(marks.filter(m=>m.className==='radio-loss-mark').length,1);
 assert.equal(marks.find(m=>m.className==='radio-loss-mark').style.left,'5%');
 assert.equal(marks.filter(m=>m.className==='radio-point').length,2);
 assert.match(f.nodes.get('radio-loss').textContent,/RF prima.*<= -113/);
 assert.match(f.nodes.get('radio-caption').textContent,/spazi vuoti/);
});
test('empty legacy interval is unavailable; future latest is excluded from replay',async()=>{
 const f=prepared();await load(f,page());assert.match(f.nodes.get('radio-current').textContent,/non significa potenza zero/);
 await load(f,page([row()],row(5,'20000')));assert.equal(f.app.radio.summary.diagnostic_id,'1');
 await load(f,page([],row(5,'20000')));assert.equal(f.app.radio.summary,null);
});
test('500-record pages replace, plot cap256 and cursor is forwarded without accumulating',async()=>{
 const f=prepared();await load(f,page(Array.from({length:500},(_,i)=>row(i+1,String(i))),null,'["499","500"]'));
 assert.equal(f.app.radio.rows.length,500);assert.equal(f.nodes.get('radio-chart').children.length,256);
 assert.equal(f.nodes.get('radio-rows').children.length,500);
 await load(f,page([row(501,'501')]),true);assert.equal(f.app.radio.rows.length,1);
 assert.match(f.requests[1].url,/limit=500/);assert.equal(new URL(f.requests[1].url,'http://fixture').searchParams.get('cursor'),'["499","500"]');
 assert.equal(f.app.radio.follow,false);
});
test('seek aborts delayed old reply in same boot; context switch cannot adopt old radio',async()=>{
 const f=prepared();const old=f.app.loadRadio();f.app.radio.to='5000';const current=f.app.loadRadio();
 assert.equal(f.requests[0].options.signal.aborted,true);f.requests[1].reply(page([row(2,'4000')]));await current;
 f.requests[0].reply(page([row()]));await old;assert.equal(f.app.radio.rows[0].diagnostic_id,'2');
 const pending=f.app.loadRadio();f.app.resetRadio();f.app.state.record={boot_id:'2',trip_number:0};
 f.requests[2].reply(page([row()]));await pending;assert.equal(f.app.radio.rows.length,0);
});
test('closed panel makes no request, live cadence <=1/5s and unchanged latest keeps age',async()=>{
 const f=prepared();f.app.radio.enabled=false;await f.app.loadRadio();f.app.syncRadio();assert.equal(f.requests.length,0);
 f.app.radio.enabled=true;f.app.radio.follow=true;f.app.state.view='live';f.app.radio.key='live:A:1:0';
 f.app.state.record.uptime_ms=1000;f.app.syncRadio();assert.equal(f.requests.length,1);
 f.requests[0].reply(page([row()]));await new Promise(r=>setImmediate(r));
 const seen=f.app.radio.seenAt;f.app.syncRadio();assert.equal(f.requests.length,1);
 await load(f,page([row()]));assert.equal(f.app.radio.seenAt,seen);
 f.app.radio.seenAt=performance.now()-16000;f.app.state.liveSnapshot={online:true,age_ms:0};f.app.state.liveSnapshotAt=performance.now();
 f.app.renderRadio();assert.match(f.nodes.get('radio-current').textContent,/STALE/);
 assert.match(f.nodes.get('radio-current').textContent,/Nessuna nuova diagnostica/);
});
test('old initial live radio ages against current snapshot; out-of-order latest never regresses',async()=>{
 const f=prepared();f.app.state.view='live';f.app.state.record.uptime_ms=50000;
 f.app.state.liveSnapshot={online:true,age_ms:0};f.app.state.liveSnapshotAt=performance.now();
 await load(f,page([row()]));assert.match(f.nodes.get('radio-current').textContent,/STALE/);
 await load(f,page([row(2,'2000')]));await load(f,page([row()]));assert.equal(f.app.radio.summary.diagnostic_id,'2');
});
test('invalid range, response and conflicting repeated loss clear prior data and release loading',async()=>{
 const f=prepared();await load(f,page([row()]));await load(f,{items:[],latest:null,next_cursor:42});
 assert.equal(f.app.radio.rows.length,0);assert.equal(f.app.radio.loading,false);assert.match(f.app.radio.error,/Cursor/);
 const a=row(),b=row(2,'2000');a.last_loss={loss_id:'1',observed_uptime_ms:'500',kind:'MQTT',rf_before_loss:rf(0,'500')};
 b.last_loss={...a.last_loss,kind:'PDP'};await load(f,page([a,b]));assert.match(f.app.radio.error,/conflitto/);
 f.app.radio.from='500';f.app.radio.to='0';await f.app.loadRadio();assert.equal(f.app.radio.loading,false);
 assert.match(f.app.radio.error,/invertito/);
});

test('malformed manual range and unsafe snapshot uptime fail visibly without keeping stale rows',async()=>{
 const f=prepared();await load(f,page([row()]));f.app.radio.to='abc';
 await f.app.loadRadio();assert.match(f.app.radio.error,/uint64/);assert.equal(f.app.radio.summary,null);
 f.app.radio.follow=true;f.app.radio.to='10000';f.app.state.record.uptime_ms=9007199254740992;
 f.app.syncRadio();assert.match(f.app.radio.error,/precisione/);assert.equal(f.app.radio.rows.length,0);
});
test('replay summary ages at selected endpoint and loss outside window never gets clamped into chart',async()=>{
 const f=prepared();f.app.radio.to='50000';await load(f,page([row()]));
 assert.match(f.nodes.get('radio-current').textContent,/STALE.*49000 ms/);
 const a=row(2,'40000');a.last_loss={loss_id:'1',observed_uptime_ms:'1000',kind:'MQTT',rf_before_loss:rf(0,'1000')};
 f.app.radio.from='30000';await load(f,page([a]));
 assert.equal(f.nodes.get('radio-chart').children.filter(m=>m.className==='radio-loss-mark').length,0);
});
