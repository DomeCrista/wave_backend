const {test}=require('node:test');const assert=require('node:assert/strict');
const {Player,nearest,trackSegments,series,routeLayout,RouteViewport}=require('../../gui/wave/src/trip-replay-model.js');

test('map camera zoom and pan preserve every path point, restore fit and bound invalid input',()=>{
 const paths=[[[9,45],[9.1,45.1]],[[9.2,45.2],[9.3,45.3]]],copy=JSON.stringify(paths),view=new RouteViewport(paths),fit=view.layout();
 view.zoomBy(1);assert.equal(view.zoom,fit.zoom+1);assert.deepEqual(view.center,fit.center);
 view.pan(64,32);const moved=view.layout();assert.notDeepEqual(moved.start,fit.start);assert.equal(moved.lines.length,2);assert.equal(moved.lines.flat().length,4);
 view.reset();assert.deepEqual(view.layout(),fit);assert.equal(JSON.stringify(paths),copy);
 view.pan(Infinity,NaN);view.zoomBy(NaN);assert.deepEqual(view.layout(),fit);
 view.zoomBy(1000);assert.equal(view.zoom,19);view.zoomBy(-1000);assert.equal(view.zoom,0);
 view.pan(1e300,1e300);assert.ok(view.layout().tiles.length<=12);
});

test('zoom retains the coordinate below the pointer and handles dateline paths',()=>{
 const view=new RouteViewport([[[179.99,0],[-179.99,0]]]),point=[100,90],old=view.layout();
 const coordinate=[old.center[0]+(point[0]-320)/(256*2**old.zoom),old.center[1]+(point[1]-140)/(256*2**old.zoom)];
 view.zoomBy(1,point);const next=view.layout();
 assert.ok(Math.abs(next.center[0]+(point[0]-320)/(256*2**next.zoom)-coordinate[0])<1e-12);
 assert.ok(Math.abs(next.center[1]+(point[1]-140)/(256*2**next.zoom)-coordinate[1])<1e-12);
 assert.ok(next.tiles.every(t=>!t.url.includes('NaN')));
});

test('static route fits all observed paths and endpoints without connecting gaps',()=>{
 const r=routeLayout([[[9,45],[9.1,45.1]],[[9.2,45.2],[9.3,45.3]]]);
 assert.equal(r.lines.length,2);assert.deepEqual(r.start,r.lines[0][0]);assert.deepEqual(r.end,r.lines[1][1]);
 for(const [x,y] of r.lines.flat()){assert.ok(x>=31&&x<=609);assert.ok(y>=31&&y<=249);}
 assert.ok(r.tiles.length<=12);assert.equal(routeLayout([]),null);
 const single=routeLayout([[[9,45]]]);assert.deepEqual(single.start,single.end);
 const crossing=routeLayout([[[179.99,0],[-179.99,0]]]);assert.ok(crossing.zoom>5);
});
test('player elapsed time, all rates, pause, restart and bounds',()=>{
 const p=new Player(10000);p.playing=true;p.tick(1000);assert.equal(p.position,1000);
 for(const rate of [.5,1,2,4]){p.seek(0);p.playing=true;p.speed(rate);p.tick(1000);assert.equal(p.position,1000*rate);}
 p.playing=false;p.tick(1000);assert.equal(p.position,4000);p.seek(-5);assert.equal(p.position,0);
 p.playing=true;p.tick(10000);assert.equal(p.position,10000);assert.equal(p.playing,false);
 assert.throws(()=>p.speed(3));assert.throws(()=>p.seek(NaN));
});
test('selecting the same event from map/tile uses one state and pauses at peak',()=>{
 const p=new Player(10000);p.playing=true;p.select({id:8,timeline:{start_ms:1000,peak_ms:1200}});
 assert.equal(p.playing,false);assert.equal(p.selected,8);assert.equal(p.position,1200);
 p.select({id:9,timeline:{start_ms:1500,peak_ms:null}});assert.equal(p.position,1500);
});
test('missing observations do not interpolate GPS or values across gaps',()=>{
 const sample=(t,boot='99',gps=true)=>({t_ms:t,boot_id:boot,segment_key:boot,gps:gps?{longitude:9+t/1e6,latitude:45}:null});
 const rows=[sample(0),sample(1000),sample(7000),sample(8000,'100'),sample(9000,'100',false),sample(10000,'100')];
 assert.equal(nearest(rows,4000),null);assert.equal(nearest(rows,9000).gps,null);
 assert.deepEqual(trackSegments(rows).map(s=>s.length),[2,1,1,1]);
});
test('series preserves quality, units, provenance, nulls and uint64 source clocks',()=>{
 const value=(t,v,quality=1)=>({signal:3,t_ms:t,value:v,quality,unit:'m/s²',source:'persisted_semantic_measurement',acquired_us:'18446744073709551615'});
 const points=series([{boot_id:'1',signals:[value(0,0),value(1000,-2),value(7000,null,4)]}],[],3);
 assert.equal(points[0].y,0);assert.equal(points.at(-1).y,null);assert.equal(points[0].meta.unit,'m/s²');
 assert.equal(points[0].meta.acquired_us,'18446744073709551615');assert.equal(points.filter(p=>p.y===null).length,2);
 assert.deepEqual(series([],[],8),[]);
});
test('GPS source timestamps and distinct CAN provenance do not form false bridges',()=>{
 const samples=[{t_ms:1000,boot_id:'1',segment_key:'x',gps:{t_ms:1000,longitude:9,latitude:45}},
 {t_ms:2000,boot_id:'1',segment_key:'x',gps:{t_ms:500,longitude:10,latitude:45}}];
 assert.deepEqual(trackSegments(samples).map(p=>p.length),[1,1]);
 const rows=[{boot_id:'1',signals:[{signal:1,t_ms:0,value:30,source:'semantic',source_can_id:781}]}];
 const evidence=[{signal:1,t_ms:1,value:31,valid_for_plot:true,boot_id:'1',source:'driving',source_can_id:909}];
 assert.equal(series(rows,evidence,1,'semantic:781').length,1);assert.equal(series(rows,evidence,1,'driving:909').length,1);
});
