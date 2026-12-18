'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const src=path.join(__dirname,'../../gui/wave/src/next');
const staticDir=path.join(__dirname,'../../backend/static');
const read=name=>fs.readFileSync(path.join(src,name),'utf8');
const core=require('../../gui/wave/src/next/core.js');
const charts=require('../../gui/wave/src/next/charts.js');

test('every icon the Next interface asks for exists in the icon set',()=>{
  const used=new Set();
  for(const file of ['blocks.js','grid.js','cards.js','dash.js','views.js','desktop.js','mobile.js','core.js','pages-a.js','pages-b.js','pages-c.js','replay-model.js','replay-scene.js','replay.js']){
    const code=read(file);
    for(const m of code.matchAll(/icon\('([a-z0-9]+)'/g))used.add(m[1]);
    if(file!=='core.js')for(const m of code.matchAll(/\['[a-z]+','[A-Z][^']*','([a-z0-9]+)'(?:,'[^']*')?\]/g))used.add(m[1]);   // NAV / TABS / CLASSIC rows
    for(const m of code.matchAll(/ic:'([a-z0-9]+)'/g))used.add(m[1]);
  }
  assert.ok(used.size>20);
  for(const name of used)assert.ok(core.ICONS[name],`icon missing: ${name}`);
});

test('the theme resolves like the classic site: dark from 19 to 7 in auto, explicit choices win',()=>{
  const at=h=>new Date(2026,10,16,h,0);
  assert.equal(core.resolveTheme('auto',at(12)),'light');
  assert.equal(core.resolveTheme('auto',at(19)),'dark');
  assert.equal(core.resolveTheme('auto',at(6)),'dark');
  assert.equal(core.resolveTheme('light',at(23)),'light');
  assert.equal(core.resolveTheme('dark',at(12)),'dark');
  assert.deepEqual(core.MODES,['auto','light','dark']);
});

test('chart axes use round maxima',()=>{
  assert.equal(charts.niceMax(0),1);
  assert.equal(charts.niceMax(87),100);
  assert.equal(charts.niceMax(121),200);
  assert.equal(charts.niceMax(2.3),2.5);
  assert.equal(charts.niceMax(4800),5000);
});

test('Next pages are generated, self-contained and keep the classic interface reachable',()=>{
  for(const [page,css,script] of [['next.html','next-desktop.css','next-desktop.js'],['next-app.html','next-mobile.css','next-mobile.js']]){
    const html=fs.readFileSync(path.join(staticDir,page),'utf8');
    assert.match(html,new RegExp(`/gui/css/${css}`),page);
    assert.match(html,new RegExp(`/gui/js/${script}`),page);
    assert.doesNotMatch(html,/bootstrap|cooladmin|fontawesome|chart\.js/i,page);
    assert.match(html,/wave-theme/,`${page} sets the theme before first paint`);
    assert.match(html,/viewport-fit=cover/,page);
  }
  const desktop=fs.readFileSync(path.join(staticDir,'next.html'),'utf8');
  assert.match(desktop,/pointer: coarse/,'a phone on the desktop page is sent to the webapp');
  assert.doesNotMatch(desktop,/rel="manifest"/,'only the phone webapp is installable');
  const views=read('views.js');
  for(const href of ['/live','/trips','/costs','/maintenance','/coaching','/notifications','/system','/settings','/guide'])assert.ok(views.includes(`['${href}'`),`classic link ${href}`);
  assert.match(read('desktop.js'),/href:'\/'/,'the sidebar links to the classic site');
});

test('skins: the current UI is the default and each skin pins a valid mode',()=>{
  const keys=core.SKINS.map(s=>s.key);
  assert.deepEqual(keys,['next','c','e','f','g','j']);
  assert.equal(core.SKINS[0].mode,null,'the current UI follows the theme');
  for(const s of core.SKINS.slice(1))assert.ok(s.mode==='dark'||s.mode==='light',s.key);
  assert.equal(core.SKINS.find(s=>s.key==='f').mode,'light');
  // the first-paint script in the generated pages knows the same pinned modes
  const html=fs.readFileSync(path.join(staticDir,'next.html'),'utf8');
  assert.match(html,/wave-next-skin/);
  for(const s of core.SKINS.slice(1))assert.match(html,new RegExp(`${s.key}:'${s.mode}'`),s.key);
  const scss=read('skins.scss');
  for(const s of core.SKINS.slice(1))assert.ok(scss.includes(`:root[data-skin="${s.key}"]`),`tokens for ${s.key}`);
  // the icons over the 3D car follow the skin: one light accent per skin (the hero is dark even in the light ones)
  for(const s of core.SKINS.slice(1)){
    const block=scss.split(`:root[data-skin="${s.key}"] {`)[1].split('));')[0];
    assert.match(block,/hero-accent: #[0-9a-f]{6}/,`hero accent for ${s.key}`);
  }
  assert.match(read('ds.scss'),/--hero-accent: #/);
  assert.match(read('views.scss'),/data-ink="light"\][^}]*--accent-text: var\(--hero-accent\)/);
});
