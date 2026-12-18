// Link condivisi (WI-149): parte pura della pagina pubblica e della finestra «Condividi», e file generati.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),src=f=>path.join(root,'gui/wave/src/next',f),out=f=>fs.readFileSync(path.join(root,'backend/static',f),'utf8');
const S=require(src('share.js')),D=require(src('share-dialog.js'));

test('a sample is interpolated inside a stretch and absent inside a gap',()=>{
  const rows=S.flatten([[[0,41,16,10],[2,41.002,16,30]],[[60,42,17,50],[61,null,null,null]]]);
  const s=S.sampleAt(rows,1);assert.ok(s.v===20&&s.k===0&&Math.abs(s.at[0]-41.001)<1e-9&&s.at[1]===16);
  assert.equal(S.sampleAt(rows,30),null);
  assert.equal(S.sampleAt(rows,60.5).at,null);
  assert.equal(S.sampleAt(rows,60.5).v,null);
  assert.equal(S.sampleAt(rows,-5).t,0);
  assert.equal(S.sampleAt(rows,99).t,61);
  assert.equal(S.sampleAt([],1),null);
});

test('absent values stay a dash, never zero',()=>{
  assert.equal(S.num(null),'—');assert.equal(S.num(0),'0');assert.equal(S.num(12.34,1),'12,3');
  assert.equal(S.duration(null),'—');assert.equal(S.duration(0),'0 s');assert.equal(S.duration(125),'2 min');assert.equal(S.duration(3725),'1 h 02 min');
  assert.equal(S.elapsed(65),'1:05');assert.equal(S.elapsed(3725),'1:02:05');
  assert.equal(S.ago(null),'in attesa di dati');assert.equal(S.ago(12000),'ultimo dato 12 s fa');
});

test('every reason the server can give has its own words',()=>{
  const py=fs.readFileSync(path.join(root,'backend/trips/share.py'),'utf8'),status=py.match(/STATUS = \{([^}]*)\}/)[1];
  for(const code of [...status.matchAll(/'(\w+)':/g)].map(m=>m[1]))assert.equal(S.REASONS[code]?.length,2,code);
});

test('share dialog: wording of the active links, durations accepted by the server, absolute link',()=>{
  assert.equal(D.describe({kind:'live',opens:0}),'fino alla fine del viaggio, mai aperto');
  assert.match(D.describe({kind:'trip',expires_at_ms:null,opens:3}),/^senza scadenza, aperto 3 volte$/);
  assert.match(D.describe({kind:'trip',expires_at_ms:1_800_000_000_000,opens:1}),/^fino al .*aperto 1 volta$/);
  const py=fs.readFileSync(path.join(root,'backend/trips/share.py'),'utf8').match(/TRIP_TTLS_H = \(([^)]*)\)/)[1].split(',').map(Number);
  assert.deepEqual(D.TTLS.map(t=>t[0]).filter(v=>v!=null),py);
  assert.equal(D.full({url:null,path:'/s/x'},'https://a.it'),'https://a.it/s/x');
  assert.equal(D.full({url:'https://b.it/s/x',path:'/s/x'},'http://192.168.1.2:8080'),'https://b.it/s/x');
});

test('the public page has no way into the site: no links, no inline script, only its own files',()=>{
  const html=out('next-share.html');
  assert.doesNotMatch(html,/<a\s|manifest|next-store|next-views|<script>/);
  assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m=>m[1]),['/gui/app/icon-192.png','/gui/css/next-share.css','/gui/js/next-core.js','/gui/js/next-share.js']);
  const js=fs.readFileSync(src('share.js'),'utf8');
  assert.doesNotMatch(js,/href:|\/next|\/api\/|\/devices|\/driving|location\.(href|replace|assign)|localStorage/);
  const worker=out('next-app-sw.js');
  assert.ok(!worker.includes('next-share.js')&&worker.includes('next-share-dialog.js'));
});
