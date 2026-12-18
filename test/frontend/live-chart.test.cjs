const {test}=require('node:test');
const assert=require('node:assert/strict');
const {series,LiveChart}=require('../../gui/wave/src/chart.js');
const {Sparkline,continuous}=require('../../gui/wave/src/chart.js');
const Model=require('../../backend/static/live-model.js');
const record=(time,value,quality=1,age_ms=0,gap=false)=>({received_at_ms:time,m:{value,quality,age_ms},_gap:gap});
test('chart retains real zero and precision, breaking missing/invalid/stale samples and sequence gaps',()=>{
 const data=series([record(1,0),record(2,1.234567),record(3,10,3),record(4,12,1,2000),record(5,20,1,0,true)],r=>r.m);
 assert.deepEqual(data.points.map(p=>p.y),[0,1.234567,null,null,null,20]);
 assert.equal(data.count,3);assert.equal(data.rows.length,5);assert.equal(data.rows.at(-1).gap,true);
});
test('widget sources preserve zero, GPS fix validity and independent RSSI TTL/limits',()=>{
 assert.equal(Model.widgetMeasurement({measurements:[{signal_id:1,value:0,quality:1,age_ms:0}]},'rpm').value,0);
 const r={gps:{fix_valid:true,fix_mode:3,sats_total:8,latitude:0,longitude:0}};
 assert.equal(Model.widgetMeasurement(r,'gps').value,8);r.gps.fix_valid=false;assert.equal(Model.widgetMeasurement(r,'gps'),null);
 r.mobile_network={present:true,ttl_ms:15000,power:{rssi_dbm:-73,relation:'EXACT',observation:{has_observation:true,age_ms:'14000',observed_uptime_ms:'1000',absence_reason:'AVAILABLE',invalidated:false}}};
 assert.equal(Model.widgetMeasurement(r,'mobile').value,-73);
 r.mobile_network.power.observation.age_ms='15000';assert.equal(Model.widgetMeasurement(r,'mobile'),null);
 r.mobile_network.power.observation.age_ms='0';r.mobile_network.power.relation='AT_MOST';assert.equal(Model.widgetMeasurement(r,'mobile').relation,'AT_MOST');
});
test('sparkline keeps template area style with hidden axes, original values and bounded instance lifecycle',()=>{
 let made=0,destroyed=0;
 class Chart{constructor(canvas,config){Object.assign(this,config);made++;}update(mode){assert.equal(mode,'none');}destroy(){destroyed++;}}
 const view=new Sparkline({},'#4272d7',true,Chart),data=series([record(1,0),record(2,8,1,0,true)],r=>r.m);
 view.update(data,'satelliti');view.update(data,'satelliti');assert.equal(made,1);
 assert.equal(view.chart.data.datasets[0].fill,'start');assert.equal(view.chart.data.datasets[0].stepped,false);
 assert.equal(view.chart.options.scales.x.display,false);assert.equal(view.chart.options.animation,false);
 assert.deepEqual(view.chart.data.datasets[0].data.map(p=>p.y),[0,8,8]);view.destroy();assert.equal(destroyed,1);
 view.update(data,'satelliti');assert.equal(made,2);
});
test('chart window is bounded and invalid timestamps cannot reach Chart.js',()=>{
 const data=series(Array.from({length:400},(_,i)=>record(i,i,1,0,true)),r=>r.m);
 assert.equal(data.rows.length,120);assert.equal(data.points.length,240);assert.equal(data.rows[0].value,280);
 assert.equal(series([record(NaN,1)],r=>r.m).points.length,0);
});
test('adapter reuses instance, disables interpolation and spanning gaps, releases and recreates canvas',()=>{
 let made=0,destroyed=0;
 class Chart{constructor(canvas,config){made++;Object.assign(this,config);}update(mode){assert.equal(mode,'none');}destroy(){destroyed++;}}
 const view=new LiveChart({},Chart),data=series([record(1,0)],r=>r.m);
 view.update(data,'km/h');view.update(data,'giri/min');assert.equal(made,1);
 assert.equal(view.chart.options.animation,false);assert.equal(view.chart.data.datasets[0].spanGaps,false);
 assert.equal(view.chart.options.scales.y.title.text,'giri/min');view.destroy();assert.equal(destroyed,1);
 view.update(data,'km/h');assert.equal(made,2);
 assert.equal(new LiveChart({},null).update(data,'km/h'),false);
});


test('continuous widget curve reconstructs gaps and ends without changing zero or source points',()=>{
 const points=[{x:0,y:null},{x:1,y:0},{x:2,y:null},{x:3,y:8},{x:4,y:null}];
 const shown=continuous(points);assert.deepEqual(shown.map(p=>p.y),[0,0,4,8,8]);
 assert.deepEqual(shown.map(p=>p.reconstructed),[true,false,true,false,true]);
 assert.equal(points[2].y,null);assert.equal(continuous([{x:0,y:null}])[0].y,null);
 const reset=continuous([{x:0,y:null},{x:0,y:7}]);assert.equal(reset.length,1);assert.equal(reset[0].reconstructed,false);
});

test('missing segment fades from accent to red rather than recoloring the entire dataset',()=>{
 class Chart{constructor(canvas,config){Object.assign(this,config);}update(){}destroy(){}}
 const view=new Sparkline({},'#4272d7',false,Chart);view.update(series([record(1,0),record(2,10)],r=>r.m),'rpm');
 const colors=[],context={p0:{x:0,raw:{reconstructed:false}},p1:{x:10,raw:{reconstructed:true}},chart:{ctx:{createLinearGradient(){return {addColorStop:(position,color)=>colors.push([position,color])};}}}};
 view.chart.data.datasets[0].segment.borderColor(context);assert.deepEqual(colors,[[0,'#4272d7'],[1,'#e55353']]);
 assert.equal(view.chart.data.datasets[0].borderColor,'#4272d7');assert.equal(view.chart.data.datasets[0].cubicInterpolationMode,'monotone');
});

test('missing widget samples use monotone nonlinear cubic interpolation and preserve irregular-time anchors',()=>{
 const points=[{x:0,y:0},{x:1,y:null},{x:2,y:null},{x:3,y:null},{x:4,y:8}];
 const shown=continuous(points);
 assert.deepEqual(shown.map(p=>p.y),[0,1.25,4,6.75,8]);
 assert.equal(points[1].y,null);
 const irregular=continuous([{x:0,y:0},{x:1,y:1},{x:2,y:null},{x:4,y:7},{x:10,y:8}]);
 assert.notEqual(irregular[2].y,3);assert.ok(irregular[2].y>=1&&irregular[2].y<=7);
 const turning=continuous([{x:0,y:10},{x:1,y:0},{x:2,y:null},{x:5,y:10},{x:6,y:0}]);
 assert.ok(turning[2].y>=0&&turning[2].y<=10);
 assert.notEqual(turning[2].y,2.5);
 assert.deepEqual(continuous([{x:0,y:0},{x:1,y:null},{x:2,y:0}]).map(p=>p.y),[0,0,0]);
});


test('graph window uses validated standard/custom limits and retains RSSI relation metadata',()=>{
 const records=Array.from({length:700},(_,i)=>record(i,i));
 assert.equal(series(records,r=>r.m,30).rows.length,30);assert.equal(series(records,r=>r.m,60).rows.length,60);
 assert.equal(series(records,r=>r.m,57).rows.length,57);assert.equal(series(records,r=>r.m,999).rows.length,600);
 const r={received_at_ms:1,m:{value:-51,quality:1,age_ms:0,relation:'AT_LEAST'}};
 assert.equal(series([r],r=>r.m,30).points[0].relation,'AT_LEAST');assert.equal(series([r],r=>r.m).rows[0].relation,'AT_LEAST');
});
