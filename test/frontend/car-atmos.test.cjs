// Luci e meteo della 208 (GUI-064, WI-147): parte pura di gui/wave/src/car-atmos.js.
const test=require('node:test');const assert=require('node:assert/strict');
const A=require('../../gui/wave/src/car-atmos.js');

test('sceneWeather: senza meteo è sereno e asciutto',()=>{
  const s=A.sceneWeather(null);
  assert.equal(s.kind,'clear');
  for(const k of ['clouds','dark','rain','snow','fog','lightning','wet','puddles'])assert.equal(s[k],0,k);
  assert.equal(A.sceneWeather({kind:'tornado'}).kind,'clear');   // un tipo sconosciuto non rompe la scena
});

test('sceneWeather: la pioggia bagna, fa pozzanghere e scurisce; il temporale ha i lampi',()=>{
  const rain=A.sceneWeather({kind:'rain',intensity:.65,cloud_cover:100,wet:true,recent_precipitation_mm:4,wind_kmh:14,wind_dir_deg:220,is_day:false,temperature_c:11.3,label:'pioggia'});
  assert.ok(rain.rain>.6&&rain.rain<=1,String(rain.rain));
  assert.equal(rain.wet,1);assert.ok(rain.puddles>.8);assert.ok(rain.dark>.4);assert.equal(rain.lightning,0);
  assert.equal(rain.day,false);assert.equal(rain.temperature,11.3);assert.equal(rain.label,'pioggia');
  const drizzle=A.sceneWeather({kind:'drizzle',intensity:.3});
  assert.ok(drizzle.rain>0&&drizzle.rain<rain.rain);
  assert.equal(drizzle.wet,1);                                     // piove: bagnato anche se il backend non lo dice
  assert.equal(A.sceneWeather({kind:'storm',intensity:1}).lightning,1);
  assert.ok(A.sceneWeather({kind:'snow',intensity:.6}).snow>.5);
  assert.equal(A.sceneWeather({kind:'fog'}).fog,1);
});

test('sceneWeather: asfalto ancora bagnato dopo la pioggia; nei cieli asciutti conta la copertura misurata',()=>{
  const after=A.sceneWeather({kind:'partly',cloud_cover:30,wet:true,recent_precipitation_mm:1});
  assert.equal(after.rain,0);assert.equal(after.wet,1);assert.ok(after.puddles>0);
  const few=A.sceneWeather({kind:'overcast',cloud_cover:20}),many=A.sceneWeather({kind:'partly',cloud_cover:95});
  assert.ok(many.clouds>few.clouds,`${many.clouds} > ${few.clouds}`);
  assert.equal(A.sceneWeather({kind:'clear',cloud_cover:0}).clouds,0);
});

test('PREVIEW: ogni cielo del menu è un meteo valido e diverso dal sereno dove serve',()=>{
  for(const [key,w] of Object.entries(A.PREVIEW)){assert.ok(A.KINDS.includes(w.kind),key);A.sceneWeather(w);}
  assert.ok(A.sceneWeather(A.PREVIEW.rain).rain>0);
  assert.equal(A.sceneWeather(A.PREVIEW.storm).lightning,1);
  assert.equal(A.sceneWeather(A.PREVIEW.clear).rain,0);
});

test('blinkLevel: frecce tra 60 e 120 lampi al minuto, accese all’inizio, fronti brevi',()=>{
  const perMinute=60000/A.BLINK_MS;assert.ok(perMinute>=60&&perMinute<=120,String(perMinute));
  assert.equal(A.blinkLevel(100),1);
  assert.equal(A.blinkLevel(A.BLINK_ON_MS+200),0);
  assert.ok(A.blinkLevel(10)>0&&A.blinkLevel(10)<1);                 // salita del LED
  assert.equal(A.blinkLevel(A.BLINK_MS+100),A.blinkLevel(100));       // periodico
  let on=0;for(let t=0;t<A.BLINK_MS;t++)on+=A.blinkLevel(t);
  assert.ok(on/A.BLINK_MS>.45&&on/A.BLINK_MS<.65,'acceso circa metà del periodo');
});

test('mergeLights: l’anteprima accende, non spegne mai una luce reale',()=>{
  const real={low:'on',high:'off',stop:'off',reverse:'on',left:false,right:true};
  assert.deepEqual(A.mergeLights(real,{}),{low:'on',high:'off',stop:'off',reverse:'on',left:false,right:true});
  assert.deepEqual(A.mergeLights(real,{left:true,stop:true}),{low:'on',high:'off',stop:'on',reverse:'on',left:true,right:true});
  const hazard=A.mergeLights(null,{hazard:true});assert.equal(hazard.left&&hazard.right,true);
  assert.equal(A.mergeLights(null,{high:true}).low,'on');             // con gli abbaglianti restano accesi anche gli anabbaglianti
  assert.deepEqual(A.mergeLights(null,null),{low:'off',high:'off',stop:'off',reverse:'off',left:false,right:false});
});

test('cloudField: la striscia si ripete senza giunture e la copertura cresce con il nuvoloso',()=>{
  const W=128,H=48,f=A.cloudField({width:W,height:H,cover:.8,seed:5});
  assert.equal(f.alpha.length,W*H);
  // al bordo destro la nuvola continua in quello sinistro: il salto tra l’ultima e la prima colonna è come tra due colonne qualsiasi
  let seam=0,inner=0;for(let y=0;y<H;y++){seam+=Math.abs(f.alpha[y*W+W-1]-f.alpha[y*W]);inner+=Math.abs(f.alpha[y*W+W/2]-f.alpha[y*W+W/2-1]);}
  assert.ok(seam<=inner*3+.5,`giuntura ${seam.toFixed(2)} contro ${inner.toFixed(2)}`);
  const mean=c=>{const a=A.cloudField({width:W,height:H,cover:c,seed:5}).alpha;return a.reduce((s,v)=>s+v,0)/a.length;};
  assert.ok(mean(.9)>mean(.4)&&mean(.4)>mean(.05),'più copertura, più nuvole');
  for(const v of f.light)assert.ok(v>=.15-1e-6&&v<=1.1+1e-6);   // Float32
});

test('gocce sul vetro: nascono solo con la pioggia, le grandi scivolano, poi evaporano',()=>{
  let seed=1;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
  const d=A.createDrops(50,rnd);
  for(let i=0;i<20;i++)d.step(.1,0,400,300);assert.equal(d.list.length,0);
  for(let i=0;i<60;i++)d.step(.1,1,400,300);
  assert.ok(d.list.length>10&&d.list.length<=50,String(d.list.length));
  const big={x:200,y:20,r:7,vy:0,age:0,trail:0};d.list.push(big);
  for(let i=0;i<5;i++)d.step(.05,0,400,300);
  assert.ok(big.y>20,'una goccia grande scivola');
  const still=A.createDrops(50,rnd);for(let i=0;i<30;i++)still.step(.1,1,400,300,false);
  assert.ok(still.list.every(x=>x.vy===0),'con «riduci movimento» nessuna goccia si muove');
  const before=d.list.length;for(let i=0;i<200;i++)d.step(.1,0,400,300);
  assert.ok(d.list.length<before,'senza pioggia evaporano');
});

test('lights of the 208 come from the lamps marked on the model: same total per light, tilt and apertures kept',()=>{
  const A=require('../../gui/wave/src/car-atmos.js');
  // every lamp is a point or a line on the car, with a unit direction
  for(const [key,pos,dir,ap,w,path] of A.LAMPS){
    assert.ok(path.length>=1&&pos.length===3&&ap.length===2&&w>0,key);
    assert.ok(Math.abs(Math.hypot(...dir)-1)<.01,`${key} direction`);
  }
  // more sources share the light the scene was tuned on (two low beams, three turn signals per side...)
  const total={};for(const l of A.LIGHTS)total[l[0]]=(total[l[0]]||0)+l[7];
  for(const [key,n] of Object.entries(A.TUNED))assert.ok(Math.abs(total[key]-n)<1e-9,`${key}: ${total[key]}`);
  // the third brake light only lights itself, every drawn line has its strip
  assert.ok(!A.LIGHTS.some(l=>l[0]==='stop3'));
  assert.equal(A.STRIPS.length,A.LAMPS.filter(l=>l[5].length>1).length);
  // wide lights: the cone is at half strength at half the aperture
  const turn=A.LIGHTS.find(l=>l[0]==='left');assert.ok(Math.abs(turn[4]-(2*Math.cos(60*Math.PI/180)-1))<1e-9);
  // one beam per side, aimed like its lamps (low beams tilted down towards the ground)
  assert.deepEqual(A.BEAMS.map(b=>[b[0],Math.sign(b[1][0])]),[['low',1],['low',-1],['high',1],['high',-1]]);
  for(const b of A.BEAMS)assert.ok(Math.abs(Math.hypot(...b[2])-1)<1e-9);
  assert.ok(A.BEAMS[0][2][1]<-.15&&A.BEAMS[2][2][1]>-.1);
});

// ---- vento (GUI-101) ----------------------------------------------------------------------------------------------------------------------
test('windVector: Open-Meteo dice da dove soffia; la scena vuole dove va l\'aria, in m/s',()=>{
  const v=A.windVector({wind_kmh:36,wind_dir_deg:0});         // da nord a 10 m/s: l'aria va verso sud
  assert.ok(Math.abs(v.windMs-10)<1e-9);assert.ok(Math.abs(v.wx)<1e-9);assert.ok(Math.abs(v.wy+10)<1e-9);
  assert.ok(Math.abs(v.gustMs-15)<1e-9);                       // senza raffiche: 1,5 volte il medio
  assert.ok(Math.abs(A.windVector({wind_kmh:36,gust_kmh:20,wind_dir_deg:90}).gustMs-10)<1e-9);   // mai sotto il medio
  assert.ok(A.windVector({wind_kmh:36,wind_dir_deg:90}).wx<-9.9);                                  // da est: verso ovest
  const s=A.sceneWeather({kind:'rain',wind_kmh:18,wind_dir_deg:270});assert.ok(s.wx>4.9&&Math.abs(s.wy)<1e-9);
});

test('windRel: vento rispetto all\'auto, a parole',()=>{
  const head=A.windRel({wind_kmh:20,wind_dir_deg:0},0);         // da nord andando a nord: contro, l'aria va verso la coda
  assert.equal(head.word,'contrario');assert.equal(Math.abs(head.rel),180);
  assert.equal(A.windRel({wind_kmh:20,wind_dir_deg:180},0).word,'a favore');
  const cross=A.windRel({wind_kmh:20,wind_dir_deg:270},0);      // da ovest andando a nord: arriva da sinistra, spinge a destra
  assert.equal(cross.word,'laterale');assert.equal(cross.rel,90);assert.equal(cross.side,'da sinistra');
  assert.equal(A.windRel({wind_kmh:20,wind_dir_deg:90},0).side,'da destra');
  assert.equal(A.windRel({wind_kmh:20,wind_dir_deg:350},170).word,'a favore');   // nessun salto attorno a nord
  const blind=A.windRel({wind_kmh:20,wind_dir_deg:0,gust_kmh:12},null);
  assert.equal(blind.rel,null);assert.equal(blind.word,null);assert.equal(blind.gust,20);
  assert.equal(A.windRel({wind_kmh:2,wind_dir_deg:0},0).word,'calma');
  assert.equal(A.windRel(null,0),null);assert.equal(A.windRel({wind_kmh:null},0),null);
  assert.equal(A.compass(225),'sud-ovest');assert.equal(A.compass(359),'nord');
});

test('gustLevel: fra 0 e 1, senza scatti',()=>{
  let last=A.gustLevel(0),max=0;
  for(let t=0;t<120;t+=.05){const g=A.gustLevel(t);assert.ok(g>=0&&g<=1);assert.ok(Math.abs(g-last)<.08);last=g;max=Math.max(max,g);}
  assert.ok(max>.6,'qualche raffica forte in due minuti');
});
