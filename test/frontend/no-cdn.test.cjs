const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const staticDir=path.join(__dirname,'../../backend/static');
const read=name=>fs.readFileSync(path.join(staticDir,name),'utf8');
const walk=dir=>fs.readdirSync(path.join(staticDir,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);

test('no page or script loads a library from a public CDN: the map libraries are served by the site (A7)',()=>{
  const files=[...fs.readdirSync(staticDir).filter(n=>/\.(html|js)$/.test(n)),...walk('gui/js').filter(n=>n.endsWith('.js'))];
  assert.ok(files.length>20);
  for(const name of files)assert.doesNotMatch(read(name),/unpkg\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net/,name);
  assert.match(read('live-map.js'),/'\/gui\/vendor\/maplibre-gl\/maplibre-gl\.js'/);
  assert.match(read('live-map.js'),/'\/gui\/vendor\/maplibre-gl\/maplibre-gl\.css'/);
  assert.match(read('app.js'),/"\/gui\/vendor\/leaflet\/leaflet\.js"/);
});

test('the vendored map libraries are in the asset manifest, exist, and carry their licenses',()=>{
  const manifest=JSON.parse(read('gui/asset-manifest.json'));
  const expected={'/gui/vendor/maplibre-gl/maplibre-gl.js':'text/javascript','/gui/vendor/maplibre-gl/maplibre-gl.css':'text/css','/gui/vendor/leaflet/leaflet.js':'text/javascript',
    '/gui/vendor/leaflet/leaflet.css':'text/css','/gui/vendor/leaflet/images/marker-icon.png':'image/png','/gui/vendor/leaflet/images/layers.png':'image/png'};
  for(const [url,type] of Object.entries(expected)){
    assert.ok(manifest[url],url);
    assert.ok(manifest[url][1].startsWith(type),url);
    assert.ok(fs.statSync(path.join(staticDir,manifest[url][0])).size>100,url);
  }
  assert.match(read('gui/vendor/maplibre-gl/maplibre-gl.js'),/MapLibre GL JS/);
  assert.match(read('gui/vendor/maplibre-gl/maplibre-gl.js'),/v?5\.6\.0/);                      // the pinned version of package.json
  assert.match(read('gui/vendor/leaflet/leaflet.js'),/Leaflet 1\.9\.4/);
  for(const license of ['maplibre-gl-BSD-3-Clause.txt','leaflet-BSD-2-Clause.txt'])assert.ok(manifest[`/gui/licenses/${license}`],license);
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'../../gui/wave/package.json'),'utf8'));
  assert.deepEqual([pkg.devDependencies['maplibre-gl'],pkg.devDependencies.leaflet],['5.6.0','1.9.4']);   // exact pins, no ranges
});
