const {test}=require('node:test');const assert=require('node:assert/strict');
const {groupEvents,measurements,mapTiles,quality,clock}=require('../../gui/wave/src/driving-tile.js');
const event=(id,start,end=start+1000000n,extra={})=>({id,identity:{device_id:'car',boot_id:'18446744073709551615',acquisition_session:'1',event_id:String(id)},
 event:{type:3,start_us:String(start),end_us:String(end)},analytics_usable:true,transport_complete:true,capture_complete:false,
 context_samples:8,source_frames:40,...extra});
test('nearby events group without changing their identities, payloads or reception order',()=>{
 const a=event(1,1000000n),b=event(2,3000000n),far=event(3,20000000n),items=[far,b,a],before=JSON.stringify(items);
 const groups=groupEvents(items);assert.equal(groups.length,2);assert.deepEqual(groups[0].members,[far]);
 assert.deepEqual(groups[1].members,[a,b]);assert.equal(JSON.stringify(items),before);
 assert.deepEqual(groupEvents(items,false).map(g=>g.members[0].id),[3,2,1]);
});
test('exact 3 second gap included, larger gaps split, long chains cannot consume a trip',()=>{
 assert.equal(groupEvents([event(1,0n),event(2,4000000n)]).length,1);
 assert.equal(groupEvents([event(1,0n),event(2,4000001n)]).length,2);
 const chain=Array.from({length:10},(_,i)=>event(i,BigInt(i)*3000000n));
 assert.ok(groupEvents(chain).length>1);
 assert.ok(groupEvents(chain).every(g=>g.end-g.start<=12000000n));
});
test('device, boot, acquisition session and trip boundaries isolate visual groups',()=>{
 const a=event(1,0n);
 for(const [field,value]of [['device_id','other'],['boot_id','18446744073709551614'],['acquisition_session','2']]){
  const b=event(2,1n);b.identity[field]=value;assert.equal(groupEvents([a,b]).length,2);
 }
 const b=event(2,1n,100n,{trip_associations:[{trip_id:8}]});
 assert.equal(groupEvents([a,b]).length,2);
 assert.equal(groupEvents([a,{...event(2,1n),event:null}]).length,2);
});
test('GPS excludes distant events, including ends of a spatial chain',()=>{
 const at=(id,lat)=>event(id,BigInt(id)*1000000n,BigInt(id)*1000000n+100n,{location:{latitude:lat,longitude:9}});
 assert.equal(groupEvents([at(1,45),at(2,45.0001)]).length,1);
 assert.equal(groupEvents([at(1,45),at(2,45.002)]).length,2);
 assert.equal(groupEvents([at(1,45),at(2,45.0006),at(3,45.0012)]).length,2);
});
test('uint64 clocks retain microsecond precision; incomplete and invalid times stay individual',()=>{
 const t=18446744073700000000n;assert.equal(groupEvents([event(1,t),event(2,t+4000001n)]).length,2);
 assert.equal(clock(389288616n),'6:29');
 assert.equal(groupEvents([{...event(1,0n),event:{start_us:'bad',end_us:'0'}},event(2,0n)]).length,2);
});
test('visible measurements preserve zero, ignore stale values and never label weighted RPM as RPM',()=>{
 const p=event(1,0n);p.boundary_metrics={before:[{signal:1,value:20.8,quality:1}],after:[{signal:1,value:0,quality:1}]};
 p.metric={value:4.92,unit:'m/s²'};assert.match(measurements(p)[0].value,/20,8 → 0/);assert.match(measurements(p)[1].value,/4,92/);
 p.boundary_metrics.after[0].quality=2;assert.equal(measurements(p)[0].label,'Velocità osservata');
 p.event.type=17;p.boundary_metrics={};p.metric={value:9999,unit:'weighted_rpm'};assert.deepEqual(measurements(p),[]);
});
test('quality differentiates summary-only, incomplete transport, reduced and complete capture',()=>{
 const p=event(1,0n);assert.equal(quality([p]).text,'Evidenza ridotta');
 assert.equal(quality([{...p,context_samples:0,source_frames:0}]).text,'Solo riepilogo');
 assert.equal(quality([{...p,transport_complete:false}]).kind,'warning');
 assert.equal(quality([{...p,analytics_usable:false}]).text,'Dati da verificare');
 assert.equal(quality([{...p,capture_complete:true}]).kind,'complete');
});
test('static map crop uses bounded wrapped OSM tiles and correct center at equator',()=>{
 const tiles=mapTiles({latitude:0,longitude:0});assert.ok(tiles.length<=8);
 assert.ok(tiles.some(t=>t.left===384&&t.top===128));
 for(const longitude of [-180,180])for(const t of mapTiles({latitude:85,longitude})){
  const parts=t.url.match(/\/15\/(\d+)\/(\d+)\.png$/);assert.ok(parts);
  assert.ok(Number(parts[1])<32768&&Number(parts[2])<32768);
 }
});
