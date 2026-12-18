const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../../gui/wave/src/driving.js');
const {fmt,evidenceSeries}=globalThis.WaveDrivingModel;
const {mergeTiles}=globalThis.WaveDrivingModel;
test('partial tile is updated once without changing first-reception order',()=>{
 const a={id:1,first_received_at_ms:100,first_receive_sequence:1,change_seq:1,event:null};
 const b={id:2,first_received_at_ms:101,first_receive_sequence:2,change_seq:2};
 const update={...a,change_seq:3,event:{type:3}};
 assert.deepEqual(mergeTiles([b,a],[update,update]).map(p=>p.id),[2,1]);
 assert.equal(mergeTiles([update],[a])[0].change_seq,3);
 assert.equal(mergeTiles([a,b],[],[1]).length,1);
});
test('reconnect replay, ties and bounded memory',()=>{
 const rows=Array.from({length:250},(_,i)=>({id:i,change_seq:i,first_received_at_ms:10,first_receive_sequence:i}));
 const once=mergeTiles([],rows),twice=mergeTiles(once,rows);
 assert.equal(twice.length,200);assert.equal(twice[0].id,249);assert.deepEqual(once,twice);
});
test('missing measurements differ from real zero',()=>{
 assert.equal(fmt(null),'Non disponibile');assert.equal(fmt(0),'0');
});
test('evidence preserves uint64 acquisition order, observed zeros and quality',()=>{
 const sample=(t,value,quality=1)=>({values:[{signal:1,acquired_us:t,value,quality,source_can_id:520}]});
 const packets=[{revision:2,decoded:{context:[sample('18446744073709551615',1),sample('18446744073709551614',0,2)]}},
 {revision:1,decoded:{context:[sample('1000',99)]}},
 {revision:2,decoded:{event:{before:sample('18446744073709551614',0,2)}}}];
 const rows=evidenceSeries(packets,1);
 assert.equal(rows.length,2);assert.equal(rows[0].t,18446744073709551614n);assert.equal(rows[0].value,0);assert.equal(rows[0].quality,2);
 assert.deepEqual(evidenceSeries(packets,2),[]);
});
