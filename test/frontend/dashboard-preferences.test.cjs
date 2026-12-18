const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Preferences,MAX_WIDGETS}=require('../../gui/wave/src/dashboard.js');
const memory=()=>({value:null,getItem(){return this.value;},setItem(key,value){this.value=value;}});
test('widget dropdown excludes uncollected catalog entries even if present in a record',()=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const context={LiveModel:{SEMANTIC:{1:{label:'Motore'}}},Option:function(label,value){this.label=label;this.value=value;}};
 vm.runInNewContext(fs.readFileSync('gui/wave/src/dashboard.js','utf8'),context);
 const select={options:[],value:'',replaceChildren(){this.options=[];},add(o){this.options.push(o);}};
 const state={catalog:[{can_id:520,signal_name:'RPM',label:'Regime configurato',collected:true},
  {can_id:114,signal_name:'ADC2',label:'ADC2',collected:false}],record:{dbc_measurements:[{can_id:114,signal_name:'ADC2'}]}};
 const customizer=Object.create(context.WaveDashboard.Customizer.prototype);
 Object.assign(customizer,{getState:()=>state,preferences:{widgets:[]},nodes:new Map(),
  $:id=>id==='widget-choice'?select:id==='widget-add'?{}:{querySelector:()=>({textContent:id})}});
 customizer.buildCatalog();
 assert.ok(select.options.some(o=>o.value==='dbc:520:RPM'));
 assert.ok(!select.options.some(o=>o.value==='dbc:114:ADC2'));
 assert.ok(select.options.some(o=>o.value==='semantic:1'));
 assert.equal(state.catalog.length,2);
});
test('window defaults to 30 and persists standard and custom validated sizes',()=>{
 const storage=memory(),p=new Preferences(storage);assert.equal(p.window,30);
 for(const n of [60,120,300,57,600]){assert.equal(p.setWindow(n),true);assert.equal(new Preferences(storage).window,n);}
 for(const n of [0,9,601,NaN,Infinity,12.5,'30'])assert.equal(p.setWindow(n),false);
});
test('layout add/remove/move persists without duplicates and restores builtins',()=>{
 const storage=memory(),p=new Preferences(storage);assert.equal(p.add('dbc:1458:P146_Com_tEnvT'),true);
 assert.equal(p.add('dbc:1458:P146_Com_tEnvT'),false);p.remove('builtin:gear');
 assert.equal(p.move('dbc:1458:P146_Com_tEnvT',-1),true);
 assert.deepEqual(new Preferences(storage).widgets,p.widgets);assert.equal(p.move(p.widgets[0],-1),false);
 p.restore();assert.equal(p.widgets.length,11);assert.equal(p.widgets[0],'builtin:rpm');
});
test('corrupt storage, unavailable storage and excessive saved widgets are bounded',()=>{
 const storage=memory();storage.value='broken';assert.equal(new Preferences(storage).window,30);
 storage.value=JSON.stringify({version:1,window:9999,widgets:['bad','builtin:gear','builtin:gear',...Array.from({length:100},(_,i)=>'semantic:'+i)]});
 const p=new Preferences(storage);assert.equal(p.window,30);assert.equal(p.widgets.length,MAX_WIDGETS);assert.equal(new Set(p.widgets).size,MAX_WIDGETS);
 const blocked={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};
 const q=new Preferences(blocked);assert.equal(q.setWindow(60),true);assert.equal(q.persistent,false);assert.equal(q.window,60);
});
