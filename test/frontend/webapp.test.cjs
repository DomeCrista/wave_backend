'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const W=require('../../gui/wave/src/webapp-model.js');
const P=require('../../gui/wave/src/push-client.js');
const T=require('../../gui/wave/src/theme.js');

const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');
const at=(y,m,d,h=0,min=0)=>new Date(y,m-1,d,h,min).getTime();
const NOW=at(2026,11,18,12,0);
const IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test('the home screen word follows the system level and the car state',()=>{
  const parked={last_seen_ms:NOW-5*60000,driving:false,parking:{latitude:41,longitude:16},trip:{state:'COMPLETED'}};
  assert.deepEqual(W.carStatus(parked,{overall:{level:'ok'}},NOW),{word:'TUTTO OK',level:'ok',line:'Parcheggiata · aggiornata 5 min fa',driving:false});
  assert.equal(W.carStatus(parked,{overall:{level:'critical'}},NOW).word,'PROBLEMA');
  assert.equal(W.carStatus(parked,{overall:{level:'warning'}},NOW).word,'ATTENZIONE');
  const driving=W.carStatus({last_seen_ms:NOW,driving:true,trip:{started_ms:NOW-75*60000}},null,NOW);
  assert.equal(driving.driving,true);
  assert.equal(driving.line,'In viaggio da 1 h 15');
  assert.equal(W.carStatus(null,null,NOW).line,"Nessun dato dall'auto");
});

test('times, durations, fuel, maintenance and the maps link',()=>{
  assert.equal(W.ago(NOW-20000,NOW),'adesso');
  assert.equal(W.ago(at(2026,11,17,18,40),NOW),'ieri alle 18:40');
  assert.equal(W.ago(at(2026,11,12,9,5),NOW),'12/11 alle 09:05');
  assert.equal(W.duration(42),'42 min');
  assert.equal(W.duration(125),'2 h 05');
  assert.deepEqual(W.fuelTile({percent:62.4,litres:27.3,range_km:410}),{value:'62 %',sub:'27,3 L · 410 km di autonomia',percent:62.4});
  assert.equal(W.fuelTile(null).value,'—');
  const m=W.maintenanceTile({items:[{name:'Gomme',level:'ok',progress:.2},{name:'Tagliando',level:'soon',progress:.9,remaining_km:800,remaining_days:40}]});
  assert.deepEqual(m,{value:'Tagliando',sub:'tra 800 km o tra 40 giorni',level:'soon'});
  assert.match(W.mapsLink(41.1,12.8,IPHONE),/^https:\/\/maps\.apple\.com\/\?q=.*&ll=41\.100000,12\.800000$/);
  assert.match(W.mapsLink(41.1,12.8,'Android'),/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=41\.100000,12\.800000$/);
});

test('trips are grouped by day, newest first, with a readable row',()=>{
  const trips=[{trip_id:1,start_ms:at(2026,11,16,8),distance_km:12.34,duration_min:20,cost:2.1,l_per_100km:6.1,title:null},
    {trip_id:3,start_ms:at(2026,11,18,8,5),distance_km:5,duration_min:9,cost:null},{trip_id:2,start_ms:at(2026,11,17,19),distance_km:7,duration_min:15}];
  const groups=W.groupTrips(trips,NOW);
  assert.deepEqual(groups.map(g=>g.label.split(' ')[0]),['Oggi','Ieri','lunedì']);
  assert.deepEqual(groups.map(g=>g.items.map(t=>t.trip_id)),[[3],[2],[1]]);
  const row=W.tripRow(trips[0]);
  assert.equal(row.title,'Viaggio');
  assert.equal(row.km,'12,3 km');
  assert.equal(row.time,'08:00');
  assert.match(row.cost,/^2,10\s€$/);
  assert.equal(row.consumption,'6,1 L/100 km');
});

test('route sketch fits the box and keeps gaps between GPS paths',()=>{
  const shape=W.routePath([[[12.80,41.10],[12.81,41.11]],[[12.82,41.12],[12.83,41.10]]],320,200);
  assert.equal((shape.d.match(/M/g)||[]).length,2);
  for(const [x,y] of [shape.start,shape.end]){assert.ok(x>=12&&x<=308);assert.ok(y>=12&&y<=188);}
  assert.equal(W.routePath([[[12.8,41.1]]],320,200),null);
  assert.deepEqual(W.linePoints([0,null,5,10],300,100,10),['0.0,100.0','200.0,50.0 300.0,0.0']);
});

test('hash routes, the tab they light up and the assistant context',()=>{
  assert.deepEqual(W.route('#viaggio/42'),{screen:'viaggio',id:42,tab:'viaggi'});
  assert.deepEqual(W.route('#viaggio/x'),{screen:'viaggi',id:null,tab:'viaggi'});
  assert.deepEqual(W.route('#notifiche'),{screen:'notifiche',id:null,tab:'altro'});
  assert.deepEqual(W.route('#boh'),{screen:'auto',id:null,tab:'auto'});
  assert.deepEqual(W.route('#assistente'),{screen:'assistente',id:null,tab:''});
  assert.deepEqual(W.route('#live'),{screen:'live',id:null,tab:'live'});
  assert.equal(W.contextPage('costi'),'costs');
  assert.equal(W.contextPage('viaggio'),'trip');
});

test('the daylight phase follows the sun, so the home screen matches the real light',()=>{
  assert.equal(W.daylight(45),'day');
  assert.equal(W.daylight(12),'day');
  assert.equal(W.daylight(6),'golden');
  assert.equal(W.daylight(-3),'dusk');
  assert.equal(W.daylight(-12),'night');
  assert.equal(W.daylight(NaN),'day');
});

test('push support explains what to do on iPhone, and the key is decoded',()=>{
  const ok={secure:true,ua:IPHONE,standalone:true,serviceWorker:true,pushManager:true,notification:true,permission:'default'};
  assert.equal(P.support(ok).ok,true);
  assert.equal(P.support({...ok,standalone:false}).reason,'ios-browser');
  assert.match(P.support({...ok,standalone:false}).text,/Aggiungi alla schermata Home/);
  assert.equal(P.support({...ok,secure:false}).reason,'insecure');
  assert.equal(P.support({...ok,permission:'denied'}).reason,'denied');
  assert.match(P.support({...ok,permission:'denied'}).text,/Impostazioni → Notifiche/);
  assert.equal(P.support({...ok,ua:'Android',standalone:false,pushManager:false}).reason,'unsupported');
  const bytes=P.keyBytes('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  assert.equal(bytes.length,65);
  assert.equal(bytes[0],4);
  assert.equal(P.deviceLabel(IPHONE),'iPhone');
});

test('a phone opening the Live goes to the webapp, unless it chose the full site',()=>{
  assert.deepEqual(T.mobileTarget({pathname:'/',search:'',hash:''},true,false),{redirect:'/app',remember:false});
  assert.deepEqual(T.mobileTarget({pathname:'/',search:'?desktop=1',hash:''},true,false),{redirect:null,remember:true});
  assert.deepEqual(T.mobileTarget({pathname:'/',search:'',hash:''},true,true),{redirect:null,remember:false});
  assert.deepEqual(T.mobileTarget({pathname:'/costs',search:'',hash:''},true,false),{redirect:null,remember:false});
  assert.deepEqual(T.mobileTarget({pathname:'/',search:'',hash:''},false,false),{redirect:null,remember:false});
});

test('the generated webapp is installable and loads its scripts in order',()=>{
  const html=page('webapp.html');
  assert.match(html,/<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials">/);
  assert.match(html,/<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/);
  assert.match(html,/apple-touch-icon" href="\/gui\/app\/icon-180\.png"/);
  const order=['/gui/js/theme.js','/live-model.js','/gui/js/costs-model.js','/gui/js/pet.js','/gui/js/push-client.js','/gui/js/webapp-model.js','/gui/js/webapp.js'].map(s=>html.indexOf(s));
  assert.ok(order.every((i,k)=>i>0&&(k===0||i>order[k-1])),order.join());
  for(const tab of ['auto','live','viaggi','costi','altro'])assert.match(html,new RegExp(`href="#${tab}" data-tab="${tab}"`));
  for(const screen of W.SCREENS)assert.match(html,new RegExp(`data-screen="${screen}"`),screen);
  const worker=page('sw.js');
  assert.match(worker,/const VERSION = "[0-9a-f]{12}";/);
  assert.match(worker,/addEventListener\('push'/);
  assert.match(page('notifications.html'),/\/gui\/js\/push-client\.js[\s\S]*\/gui\/js\/notifications\.js/);
  assert.match(page('notifications.html'),/id="rule-push"/);
});

test('the live screen reads speed, rpm, gear, fuel, trip and cabin through the desktop LiveModel',()=>{
  const LM=require('../../backend/static/live-model.js');
  const m=value=>({value,quality:1,age_ms:100});
  const snapshot={device_id:'d',boot_id:'7',trip_number:3,last_seen_ms:NOW,online:true,
    publish:{measurements:[{signal_id:2,...m(87.4)},{signal_id:1,...m(2600)},{signal_id:4,...m(3)}],
      dbc_measurements:[{can_id:1358,signal_name:'FILTERED_FUEL_LEVEL',...m(58)},{can_id:1554,signal_name:'INFO_NIV_CARB',...m(25.5)},{can_id:1326,signal_name:'AUTONOMY_KM',...m(395)},
        {can_id:1042,signal_name:'DOORS_STATUS',...m(2)},{can_id:1394,signal_name:'DRIVER_SEATBELT',...m(1)},{can_id:1394,signal_name:'PASSENGER_SEATBELT',...m(2)}],
      gps:{fix_valid:true,stale:false,latitude:41.1,longitude:12.9,fix_mode:3,sats_total:9,hdop:1.1,age_ms:300}},
    current_trip:{device_id:'d',boot_id:'7',trip_number:3,trip_name:'Casa',title:'Casa',loading:false,uptime_ms:'600000',
      fuel_estimate:{model:'user_puretech_warm_v1',status:'estimated',liters:.5,rate_lh:6,l_per_100km:6.4,observed_seconds:590,observation_uptime_ms:'599900'},
      distance:{value_m:8200,omitted_intervals:0}}};
  const v=W.liveView(snapshot,LM,NOW,0);
  assert.equal(v.online,true);
  assert.equal(v.status,'In diretta');
  assert.deepEqual([v.speed,v.rpm,v.gear,v.advice,v.advised],[87,2600,3,'up',4]);
  assert.equal(Math.round(v.rpmPercent),37);
  assert.deepEqual(v.fuel,{percent:58,liters:25.5});
  assert.equal(v.range,395);
  assert.equal(v.trip.distanceKm,8.2);
  assert.equal(v.trip.rate,6);
  assert.deepEqual(v.position,{lat:41.1,lon:12.9,course:null});
  assert.equal(v.doors,'Aperte: passeggero');
  assert.equal(v.belts,'Cintura non allacciata: guida');
  // what moves the 3D car of the «Auto» card: steering wheel and speed from the same readings, null without the four wheel speeds
  assert.equal(v.motion.speedKmh,87.4);assert.equal(v.motion.steering,null);assert.equal(v.motion.wheels,null);
  const turning=W.liveView({...snapshot,publish:{...snapshot.publish,dbc_measurements:[...snapshot.publish.dbc_measurements,{can_id:773,signal_name:'ANGLE',...m(-42.3)}]}},LM,NOW,0);
  assert.equal(turning.motion.steering,-42.5);
  const off=W.liveView({...snapshot,online:false,last_seen_ms:NOW-3*60000},LM,NOW,0);
  assert.equal(off.status,'Auto spenta · dati di 3 min fa');
  assert.equal(off.speedFresh,false);
  assert.equal(W.liveView(null,LM,NOW).status,"Nessun dato dall'auto");
  assert.equal(W.liveView(null,LM,NOW).motion,null);
});

test('the home card catalogue: saved choice is cleaned, every card has content from the loaded data',()=>{
  assert.deepEqual(W.cleanTiles(null),W.DEFAULT_TILES);
  assert.deepEqual(W.cleanTiles('x'),W.DEFAULT_TILES);
  assert.deepEqual(W.cleanTiles(['price','boh','fuel','price',3]),['price','fuel']);
  assert.deepEqual(W.cleanTiles([]),[]);                                  // removing everything is a choice
  assert.ok(W.DEFAULT_TILES.every(id=>id in W.TILES));
  const monday=at(2026,11,16,8),data={
    car:{fuel:{percent:12,litres:5.3,range_km:70},parking:{latitude:41.1,longitude:12.8},driving:false},
    forecast:{actual:{km:260.4,trips:13},month:{label:'novembre 2026'},forecast:{cost:119.4},basis:{l_per_100km:6.42}},
    maint:{items:[{name:'Tagliando',level:'soon',progress:.9,remaining_km:800}]},
    summary:{trips:[{start_ms:at(2026,11,18,8),distance_km:20},{start_ms:monday,distance_km:12.5},{start_ms:at(2026,11,10,8),distance_km:99}],
      totals:{cost_per_100km:11.8,avg_price:1.8694},refuels:[{occurred_ms:at(2026,11,3,18),litres:30,cost:57},{occurred_ms:at(2026,11,9,18),litres:33,cost:64.98}]},
    notes:{unread_count:2}};
  const get=id=>W.tileContent(id,data,NOW,IPHONE,{forecastView:()=>({headline:'119,41 €'})});
  assert.deepEqual([get('fuel').value,get('fuel').low,get('fuel').percent],['12 %',true,12]);
  assert.match(get('park').href,/maps\.apple\.com/);
  assert.equal(get('park').external,true);
  assert.equal(get('month').value,'119,41 €');
  assert.equal(get('maint').value,'Tagliando');
  assert.deepEqual([get('weekkm').value,get('weekkm').sub],['33 km','2 viaggi da lunedì']);
  assert.deepEqual([get('monthkm').value,get('monthkm').sub],['260 km','13 viaggi in novembre']);
  assert.equal(get('consumption').value,'6,4 L/100 km');
  assert.match(get('cost100').value,/^11,80\s€$/);
  assert.equal(get('price').value,'1,869 €/L');
  assert.match(get('lastrefuel').sub,/9 nov · 64,98/);
  assert.equal(get('lastrefuel').value,'33,0 L');
  assert.deepEqual([get('unread').value,get('unread').sub],['2','notifiche da leggere']);
  for(const id of Object.keys(W.TILES)){                                  // nothing loaded yet: no card breaks, none invents a number
    const empty=W.tileContent(id,{},NOW,IPHONE,{forecastView:()=>({headline:'x'})});
    assert.equal(typeof empty.value,'string',id);
    assert.ok(empty.value==='—'||id==='unread'||id==='weekkm',`${id}: ${empty.value}`);
  }
  assert.equal(W.tileContent('park',{car:{driving:true}},NOW,IPHONE).disabled,true);
});
