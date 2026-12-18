const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const M=require('../../gui/wave/src/maintenance-model.js');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');
const NOW=new Date(2026,10,12,15,30).getTime();
const item=(over={})=>({id:1,code:'oil',name:'Olio',part:'engine',level:'ok',interval_km:15000,interval_months:12,remaining_km:8000,remaining_days:200,progress:.4,...over});

test('the worst level of a component decides its color, disabled items do not count',()=>{
  assert.equal(M.worst([item({level:'ok'}),item({level:'overdue'}),item({level:'soon'})]),'overdue');
  assert.equal(M.worst([item({level:'ok'}),item({level:'unknown'})]),'ok');
  assert.equal(M.worst([item({level:'disabled'})]),'disabled');
  assert.equal(M.worst([]),'disabled');
});

test('items are grouped by component and unknown parts are ignored',()=>{
  const grouped=M.byPart([item({id:1,part:'engine',level:'ok'}),item({id:2,part:'engine',level:'soon'}),item({id:3,part:'tyres_front',level:'ok'}),
    item({id:4,part:''}),item({id:5,part:'wings'})]);
  assert.deepEqual(Object.keys(grouped).sort(),['engine','tyres_front']);
  assert.equal(grouped.engine.level,'soon');
  assert.equal(grouped.engine.items.length,2);
});

test('every component of the 3D model has a label, a marker and a zoom pose on the car',()=>{
  assert.ok(M.PARTS.includes('tyres_front')&&M.PARTS.includes('tyres_rear'));   // one per axle
  for(const part of M.PARTS){
    const c=M.COMPONENTS[part];
    assert.ok(c.label&&c.shapes.length,part);
    assert.equal(c.marker.length,3);
    for(const shape of c.shapes)assert.ok(['box','cyl','ring'].includes(shape.kind),part);
    assert.ok(c.look.zoom>1&&c.look.zoom<=8,`${part} zoom`);
    for(const v of [c.marker[0],c.look.x])assert.ok(Math.abs(v)<1.1,`${part} inside the width`);
    assert.ok(Math.abs(c.marker[2])<2.1&&Math.abs(c.look.z)<2.1,`${part} inside the length`);
  }
});

test('remaining text covers km, days, overdue and unknown',()=>{
  assert.match(M.remaining(item()),/tra 8\.?000 km · tra 200 giorni/);
  assert.match(M.remaining(item({remaining_km:-300,remaining_days:null})),/scaduta da 300 km/);
  assert.match(M.remaining(item({remaining_km:null,remaining_days:-5})),/scaduta da 5 giorni/);
  assert.match(M.remaining(item({remaining_km:null,remaining_days:null,level:'unknown'})),/Registra l’ultimo intervento/);
  assert.equal(M.remaining(item({remaining_km:null,remaining_days:null,level:'disabled'})),'Disattivata');
  assert.equal(M.intervalText(item()),'ogni 15.000 km o ogni anno');
  assert.equal(M.intervalText(item({interval_km:null,interval_months:24})),'ogni 2 anni');
  assert.equal(M.intervalText(item({interval_km:null,interval_months:18})),'ogni 18 mesi');
});

test('the intervention form becomes a request or says what is wrong',()=>{
  assert.deepEqual(M.logPayload({item_id:'7',date:'2026-11-10',km:'39800',cost:'180,50',note:' Officina '},NOW),
    {date:'2026-11-10',item_id:7,km:39800,cost:180.5,note:'Officina'});
  assert.deepEqual(M.logPayload({title:'Lavaggio',date:'2026-11-10',kind:'expense'},NOW),{date:'2026-11-10',title:'Lavaggio',kind:'expense'});
  assert.equal(M.logPayload({item_id:'7',date:'2026-11-10',include_children:false},NOW).include_children,false);
  assert.throws(()=>M.logPayload({item_id:'7',date:''},NOW),/data/);
  assert.throws(()=>M.logPayload({item_id:'7',date:'2026-12-31'},NOW),/futuro/);
  assert.throws(()=>M.logPayload({date:'2026-11-10'},NOW),/Scrivi cosa/);
  assert.throws(()=>M.logPayload({item_id:'7',date:'2026-11-10',cost:'-3'},NOW),/costo/);
  assert.throws(()=>M.logPayload({item_id:'7',date:'2026-11-10',km:'abc'},NOW),/km/);
});

test('attachments: only PDF and photos within the size limit',()=>{
  const file=(name,type,size=1000)=>({name,type,size});
  assert.equal(M.fileProblem(file('fattura.pdf','application/pdf')),null);
  assert.equal(M.fileProblem(file('foto.jpg','image/jpeg')),null);
  assert.equal(M.fileProblem(file('foto.heic','')),null);
  assert.match(M.fileProblem(file('virus.exe','application/x-msdownload')),/PDF e foto/);
  assert.match(M.fileProblem(file('grande.pdf','application/pdf',M.MAX_FILE+1)),/12 MB/);
  assert.match(M.fileProblem(file('vuoto.pdf','application/pdf',0)),/vuoto/);
  assert.match(M.fileProblem(null),/Nessun file/);
});

test('the generated page is in the menu, loads its scripts in order and has every card',()=>{
  const html=page('maintenance.html');
  for(const other of ['live.html','costs.html','trips.html'])assert.match(page(other),/href="\/maintenance"/);
  const order=['car208.js','layout-grid.js','maintenance-model.js','maintenance3d.js','/gui/js/maintenance.js'].map(s=>html.indexOf(s));
  assert.ok(order.every(i=>i>0)&&order.every((i,n)=>n===0||i>order[n-1]),'script order');
  for(const id of ['maint-layout','maint-3d','maint-detail','maint-items','maint-log','maint-settings','maint-form','maint-form-files','maint-reset'])assert.match(html,new RegExp(`id="${id}"`));
  assert.match(html,/accept="application\/pdf/);
  assert.match(page('costs.html'),/id="costs-maint"/);
  assert.match(fs.readFileSync(path.join(__dirname,'../../backend/static/gui/js/costs.js'),'utf8'),/renderMaintenance/);
});

test('the 3D scene offers the stage, see-through car and point focus the maintenance page needs',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/car208.js'),'utf8');
  for(const name of ['stage:setStage','xray:setXray','focus(pose)','internals:()=>'])assert.ok(source.includes(name),name);
  const ui=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/maintenance3d.js'),'utf8');
  for(const call of ['car.stage(true)','car.xray(true)','car.focus('])assert.ok(ui.includes(call),call);
});
