'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,plan,timing}=require('../../gui/wave/src/next/soft.js');
const mid=(a,b,v)=>plan(a,b).text(v);

test('an integer stays an integer all the way, decimals are the ones the value already has',()=>{
  assert.equal(mid('87','104',95.4),'95');
  assert.equal(mid('2310','2890',2500.7),'2501');
  assert.equal(mid('58 %','61 %',59.5),'60 %');
  assert.equal(mid('9,5 °C','10,1 °C',9.84),'9,8 °C');
  assert.equal(mid('1,200 L','1,350 L',1.2754),'1,275 L');
  assert.equal(mid('95,40 €','101,20 €',98.333),'98,33 €');
  assert.equal(mid('-0,02 g','0,15 g',-.001),'0,00 g','no minus zero');
});
test('the numbers keep the writing of the site: grouping, units, the part that does not change',()=>{
  assert.equal(mid('9999 km','10.200 km',10050),'10.050 km');
  assert.equal(mid('48210 km','48215 km',48212.4),'48212 km','a value written without grouping stays without');
  assert.equal(mid('6,3 L/100 km','6,5 L/100 km',6.42),'6,4 L/100 km');
  assert.equal(mid('25,5 L nel serbatoio','25,1 L nel serbatoio',25.3),'25,3 L nel serbatoio');
  assert.deepEqual([plan('62','28').from,plan('62','28').to],[62,28]);
});
test('what is not one number that changes passes at once',()=>{
  for(const [a,b] of [['—','87'],['87','—'],['87','87'],['08:07','08:08'],['4ª','5ª'],['1.4.2','1.4.3'],['25 nov','26 nov'],['2026-11-25','2026-11-26'],['41.1092, 12.8901','41.1093, 12.8901'],
    ['62 → 28 km/h','70 → 30 km/h'],['59 s','1 min'],['12,0° a sinistra','3,0° a destra'],['1 h 59 min','2 h 0 min'],['v5','v6'],['Sì','No'],['0:59','1:00'],['16×','8×'],['3/1000','4/1000'],['07','08']])
    assert.equal(plan(a,b),null,`${a} → ${b}`);
});
test('the passage lasts as long as the time between two arrivals, within limits; rare changes are short',()=>{
  assert.deepEqual(timing(1000),{ms:1000,linear:true});
  assert.equal(timing(60).ms,250);assert.equal(timing(2400).ms,1100);
  assert.deepEqual(timing(60000),{ms:650,linear:false});assert.deepEqual(timing(null),{ms:650,linear:false});
});
test('a cap makes live gauges reach the new value quickly instead of trailing one data interval (ADR-0139, 2026-12-03)',()=>{
  assert.deepEqual(timing(1000,300),{ms:300,linear:false});
  assert.deepEqual(timing(200,300),{ms:250,linear:true},'already shorter: unchanged');
  assert.deepEqual(timing(null,300),{ms:300,linear:false});
  assert.deepEqual(timing(1000,null),{ms:1000,linear:true});
});
test('numbers inside words and codes are text',()=>{
  assert.deepEqual(parse('CAN 0x40B, n.3, A4').nums,[]);
  assert.deepEqual(parse('0,62 m, tratteggiata').nums.map(n=>n.value),[.62]);
});
