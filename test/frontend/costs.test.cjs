const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const C=require('../../gui/wave/src/costs-model.js');
const S=require('../../gui/wave/src/settings.js');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');
const NOW=new Date(2026,10,12,15,30).getTime();   // 12 Nov 2026, local time

test('periods start at local midnight and end at the end of the day',()=>{
  const today=C.range('today',NOW);
  assert.equal(new Date(today.from).getHours(),0);
  assert.equal(new Date(today.to).getHours(),23);
  assert.equal(new Date(C.range('7d',NOW).from).getDate(),6);
  assert.equal(new Date(C.range('30d',NOW).from).getMonth(),9);
  assert.equal(new Date(C.range('month',NOW).from).getDate(),1);
  const year=C.range('year',NOW);
  assert.equal(new Date(year.from).getMonth(),0);
  assert.throws(()=>C.range('boh',NOW),/sconosciuto/);
});

test('custom range: both dates are required, real, and in order',()=>{
  const r=C.range('custom',NOW,{from:'2026-11-01',to:'2026-11-05'});
  assert.equal(new Date(r.from).getDate(),1);
  assert.equal(new Date(r.to).getDate(),5);
  assert.equal(new Date(r.to).getHours(),23);
  assert.throws(()=>C.range('custom',NOW,{from:'',to:'2026-11-05'}),/data di inizio e di fine/);
  assert.throws(()=>C.range('custom',NOW,{from:'2026-02-30',to:'2026-03-05'}),/data di inizio e di fine/);
  assert.throws(()=>C.range('custom',NOW,{from:'2026-11-06',to:'2026-11-05'}),/dopo/);
  assert.equal(C.dayText(new Date(2026,0,5)),'2026-01-05');
});

test('automatic grouping follows the length of the period, a choice wins',()=>{
  const day=86400000;
  assert.equal(C.groupFor(0,7*day),'day');
  assert.equal(C.groupFor(0,90*day),'week');
  assert.equal(C.groupFor(0,365*day),'month');
  assert.equal(C.groupFor(0,365*day,'day'),'day');
  assert.equal(C.groupFor(0,5*day,'auto'),'day');
});

test('formats keep missing values visible',()=>{
  assert.equal(C.eur(null),'—');
  assert.match(C.eur(12.5),/12,50/);
  assert.match(C.price(1.999),/1,999 €\/L/);
  assert.equal(C.price(undefined),'—');
  assert.equal(C.num(3.14159,2),'3,14');
  assert.equal(C.periodLabel('2026-11-09','week'),'sett. 9 nov');
  assert.equal(C.periodLabel('2026-11','month'),'nov 2026');
  assert.equal(C.periodLabel('2026-11-09','day'),'9 nov');
});

test('chart data: series, only priced refuels, newest trips with a known cost',()=>{
  const series=[{period:'2026-11-01',refuel_cost:40.004,refuel_litres:20,trip_cost:5.5,trip_litres:2.7}];
  assert.deepEqual(C.spendChart(series,'day'),{labels:['1 nov'],refuels:[40],trips:[5.5]});
  assert.deepEqual(C.litresChart(series,'day').bought,[20]);
  const refuels=[{occurred_ms:2,price_eur_l:2,brand:'Q8',station_name:'Centro',litres:10},{occurred_ms:1,price_eur_l:1.9,brand:'',station_name:'',litres:5},{occurred_ms:3,price_eur_l:null}];
  const prices=C.priceSeries(refuels);
  assert.deepEqual(prices.map(p=>p.x),[1,2]);
  assert.equal(prices[0].station,'Distributore non identificato');
  assert.equal(prices[1].station,'Q8 · Centro');
  const trips=Array.from({length:50},(_,i)=>({trip_id:i,start_ms:i*86400000,cost:i%5===0?null:1,complete:true,distance_km:3}));
  const shown=C.tripSeries(trips,40);
  assert.equal(shown.length,40);
  assert.ok(shown.every(t=>t.cost!==null));
  assert.equal(shown.at(-1).id,49);
  const noon=new Date(2026,10,3,12).getTime(),h=3600000;
  const perDay=C.tripSeries([{trip_id:1,start_ms:noon,cost:2,complete:true,distance_km:5},{trip_id:2,start_ms:noon+h,cost:3,complete:false,distance_km:7},
    {trip_id:3,start_ms:noon+24*h,cost:1,complete:true,distance_km:2}]);
  assert.equal(perDay.length,2);
  assert.deepEqual([perDay[0].cost,perDay[0].km,perDay[0].complete,perDay[0].trips.length],[5,12,false,2]);
});

test('how a trip cost was made is explained, with the reason when there is none',()=>{
  assert.equal(C.lotsText([{litres:10,price:1.899},{litres:2,price:2.299,estimated:true}]),'10,0 L a 1,899 € + 2,0 L a 2,299 € (stima)');
  assert.equal(C.lotsText([{litres:1,price:null}]),'');
  assert.match(C.tripCostNote({cost:null,reason:'no_refuel'}),/Nessun rifornimento/);
  assert.match(C.tripCostNote({cost:3,complete:false,reason:'price_missing'}),/^Parziale: prezzo del rifornimento mancante/);
  assert.equal(C.tripCostNote({cost:3,complete:true,lots:[{litres:2,price:1.5}]}),'2,0 L a 1,500 €');
  assert.match(C.reasonText('qualcosa'),/non disponibile/);
  assert.equal(C.sourceLabel({price_eur_l:null}),'Mancante');
  assert.equal(C.sourceLabel({price_eur_l:1.9,price_source:'mimit'}),'MIMIT');
  assert.equal(C.sourceLabel({price_eur_l:1.9,price_source:'manual'}),'Manuale');
});

test('settings form <-> backend settings',()=>{
  const backend={auto_detect:true,threshold_l:4,settle_ms:1000,radius_m:150,fuel:'benzina',self_service:true};
  assert.deepEqual(S.fromForm(S.toForm(backend)),backend);
  assert.equal(S.toForm({...backend,self_service:false}).self,'served');
  assert.deepEqual(S.fromForm({auto:false,threshold:'5.5',settle:'0',radius:'80',fuel:'gasolio',self:'served'}),
    {auto_detect:false,threshold_l:5.5,settle_ms:0,radius_m:80,fuel:'gasolio',self_service:false});
});

test('generated pages exist, are linked in the menu and load the right scripts',()=>{
  const costs=page('costs.html'),settings=page('settings.html');
  for(const html of [costs,settings,page('live.html'),page('trips.html')]){
    assert.match(html,/href="\/costs"/);
    assert.match(html,/href="\/settings"/);
  }
  assert.match(costs,/gui\/js\/costs-model\.js/);
  assert.match(costs,/gui\/js\/layout-grid\.js/);
  assert.ok(costs.indexOf('costs-model.js')<costs.indexOf('/gui/js/costs.js'));
  assert.match(settings,/gui\/js\/settings\.js/);
  assert.match(costs,/id="costs-layout"/);
  for(const id of ['kpi-spent','kpi-price','kpi-trips','kpi-per100','chart-spend','chart-price','refuels','trips'])assert.match(costs,new RegExp(`id="costs-${id}"`));
  assert.match(page('trips.html'),/id="trip-kpi-cost"/);
});

test('the trips page offers the merge of the trips that share a boot',()=>{
  const html=page('trips.html');
  for(const id of ['trip-boot-panel','trip-boot-device','trip-boot-gap','trip-boot-find','trip-boot-apply','trip-boot-groups'])assert.match(html,new RegExp(`id="${id}"`));
  assert.match(fs.readFileSync(path.join(__dirname,'../../backend/static/gui/js/trips.js'),'utf8'),/\/boot-merge/);
});

test('month forecast card: headline, band, four numbers and the two chart lines',()=>{
  const f={status:'ok',month:{label:'novembre 2026',day:18,days_left:12},actual:{km:260,cost:29.64,trips:13},
    forecast:{km:420,litres:25.2,cost:47.88,cost_low:40,cost_high:55.5,remaining_km:160,vs_previous_percent:-12},
    previous:{label:'ottobre',cost:54.2},basis:{history_days:56,history_trips:40,km_per_day:14.3,l_per_100km:6,price_eur_l:1.9,price_source:'last_refuel'},
    days:[{day:1,cost:0,projected_cost:null},{day:2,cost:2.3,projected_cost:2.3},{day:3,cost:null,projected_cost:4.6}]};
  const v=C.forecastView(f);
  assert.equal(v.title,'Previsione di novembre 2026');
  assert.match(v.headline,/^47,88\s€$/);
  assert.match(v.range,/^tra 40,00\s€ e 55,50\s€/);
  assert.deepEqual(v.kpis.map(k=>k.label),['Speso finora','Km previsti','Litri previsti','Rispetto a ottobre']);
  assert.equal(v.kpis[3].value,'-12 %');
  assert.deepEqual(v.chart.actual,[0,2.3,null]);
  assert.deepEqual(v.chart.projected,[null,2.3,4.6]);
  assert.match(v.note,/ultimi 56 giorni.*ultimo rifornimento/);
  const early=C.forecastView({status:'insufficient',month:{label:'novembre 2026'},actual:{km:30,cost:4,trips:2},forecast:null,basis:{history_days:5,history_trips:2}});
  assert.equal(early.chart,null);
  assert.match(early.range,/due settimane/);
  assert.equal(C.forecastView({status:'no_data',actual:{},basis:{}}).note,'Ancora nessun viaggio registrato.');
});
