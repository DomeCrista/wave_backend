const test=require('node:test');const assert=require('node:assert/strict');
const {wheelDeviations,wheelSpinRatios,haloState,HALO_COLORS}=require('../../gui/wave/src/car208.js');
const M=require('../../backend/static/live-model.js');
const m=(can_id,signal_name,value,quality=1)=>({can_id,signal_name,value,quality,age_ms:0});
const rec=list=>({dbc_measurements:list});
const WHEELS=[m(781,'P263_VehV_VPsvValWhlFrtL',50),m(781,'P264_VehV_VPsvValWhlFrtR',50),m(781,'P265_VehV_VPsvValWhlBckL',50),m(781,'P266_VehV_VPsvValWhlBckR',50)];

test('LiveModel: quattro ruote e interventi solo con dati freschi',()=>{
  const s=M.vehicleSignals(rec([...WHEELS,m(845,'P147_Com_bESPIntvActv',0),m(845,'P352_StbIntv_bTCSIntvActv',1),m(1293,'P351_Com_bABSIntvActv',0)]),0,true);
  assert.deepEqual(s.wheelSpeeds,{LF:50,RF:50,LB:50,RB:50});
  assert.deepEqual(s.assist,{esp:false,tcs:true,abs:false});
  const car=M.carState(s);assert.deepEqual(car.wheels,s.wheelSpeeds);assert.deepEqual(car.assist,s.assist);
  // ESP: basta uno dei due bit documentati (0x34D bit 6 o bit 52).
  assert.equal(M.vehicleSignals(rec([m(845,'P353_StbIntv_bESPExclvIntvActv',1)]),0,true).assist.esp,true);
  // Una sola ruota mancante, offline o qualità non valida: nessuna velocità per ruota e nessun intervento «per ipotesi».
  assert.equal(M.vehicleSignals(rec(WHEELS.slice(0,3)),0,true).wheelSpeeds,null);
  assert.equal(M.vehicleSignals(rec(WHEELS),0,false).wheelSpeeds,null);
  const off=M.vehicleSignals(rec([m(845,'P147_Com_bESPIntvActv',1,0),m(1293,'P351_Com_bABSIntvActv',1)]),5000,true);
  assert.deepEqual(off.assist,{esp:null,tcs:null,abs:null});
  assert.equal(M.vehicleSignals(rec([m(781,'P264_VehV_VPsvValWhlFrtR',999),...WHEELS.filter(w=>w.signal_name!=='P264_VehV_VPsvValWhlFrtR')]),0,true).wheelSpeeds,null,'valore fuori campo');
});

test('scarti ruota: rettilineo, curva e ruota che pattina',()=>{
  const even={LF:50,RF:50,LB:50,RB:50},d=wheelDeviations(even,0);
  assert.equal(d.ref,50);for(const k of Object.keys(even))assert.equal(d.dev[k],0);
  // In curva a sinistra (curvatura +) le ruote di sinistra sono all'interno e vanno più piano: non è slittamento.
  const k=.02,bend={LF:50*(1-.75*k),LB:50*(1-.75*k),RF:50*(1+.75*k),RB:50*(1+.75*k)};
  for(const v of Object.values(wheelDeviations(bend,k).dev))assert.ok(Math.abs(v)<1e-9);
  assert.ok(Math.abs(wheelDeviations(bend,0).dev.LF)>.01,'senza correzione la differenza si vedrebbe');
  // Una ruota anteriore gira più veloce: la mediana non si sposta e solo quella ruota ha lo scarto.
  const spin=wheelDeviations({LF:60,RF:50,LB:50,RB:50},0);
  assert.ok(Math.abs(spin.dev.LF-.2)<1e-9);assert.equal(spin.dev.RF,0);assert.equal(spin.dev.LB,0);
  // Sotto i 5 km/h il rapporto non ha senso (quantizzazione): nessuno scarto.
  assert.equal(wheelDeviations({LF:4,RF:0,LB:0,RB:0},0).dev.LF,0);
  assert.equal(wheelDeviations(null,0),null);assert.equal(wheelDeviations({LF:1,RF:1,LB:1},0),null);
});

test('rotazione per ruota: rapporto sulla media, 1 se mancano i dati',()=>{
  assert.deepEqual(wheelSpinRatios(null),{LF:1,RF:1,LB:1,RB:1});
  const r=wheelSpinRatios({LF:60,RF:40,LB:50,RB:50});assert.equal(r.LF,1.2);assert.equal(r.RF,.8);assert.equal(r.LB,1);
  assert.deepEqual(wheelSpinRatios({LF:2,RF:2,LB:2,RB:2}),{LF:1,RF:1,LB:1,RB:1});
});

test('alone: priorità ABS > ESP > TCS > slittamento, TCS solo sulle motrici',()=>{
  const none={dev:{LF:0,RF:0,LB:0,RB:0}};
  assert.ok(Object.values(haloState(null,null)).every(h=>h.kind===null&&h.level===0));
  assert.ok(Object.values(haloState({esp:false,tcs:false,abs:false},none)).every(h=>h.kind===null));
  assert.ok(Object.values(haloState({abs:true,esp:true,tcs:true},none)).every(h=>h.kind==='abs'));
  assert.ok(Object.values(haloState({abs:false,esp:true,tcs:true},none)).every(h=>h.kind==='esp'));
  const tcs=haloState({abs:false,esp:false,tcs:true},none);assert.deepEqual(Object.fromEntries(Object.entries(tcs).map(([k,h])=>[k,h.kind])),{LF:'tcs',RF:'tcs',LB:null,RB:null});
  const slip=haloState({tcs:true},{dev:{LF:.5,RF:.05,LB:-.2,RB:0}});
  assert.equal(slip.LF.kind,'tcs','il flag dell\'ECU ha la precedenza sulla stima');assert.equal(slip.RF.kind,'tcs');
  assert.equal(slip.LB.kind,'slip');assert.ok(slip.LB.level>.3&&slip.LB.level<1);assert.equal(slip.RB.kind,null);
  assert.equal(haloState(null,{dev:{LF:.5,RF:0,LB:0,RB:0}}).LF.level,1,'oltre il 35% l\'alone è al massimo');
  assert.equal(haloState(null,{dev:{LF:.1,RF:0,LB:0,RB:0}}).LF.kind,null,'il 10% esatto non è ancora slittamento');
  assert.equal(new Set(Object.values(HALO_COLORS)).size,4);
});
