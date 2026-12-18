const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');
const PAGES=['live.html','trips.html','trip.html','guide.html','notifications.html','assistant.html','costs.html','maintenance.html','settings.html'];

test('the Guida entry sits at the bottom of the side menu, in the block below the sections, after Settings, Notifications, System and Debug',()=>{
  for(const name of PAGES){
    const html=page(name),main=html.indexOf('aria-label="Sezioni"'),footer=html.indexOf('navbar-sidebar navbar-sidebar--footer'),guide=html.indexOf('href="/guide"'),debug=html.indexOf('href="/debug"');
    assert.ok(main>0&&footer>main,`${name}: the footer block follows the sections`);
    assert.ok(debug>footer&&debug<guide,`${name}: Settings, Notifications, System and Debug / Backup sit in the footer block, just above Guida`);
    for(const href of ['/settings','/notifications','/system'])assert.ok(html.indexOf(`href="${href}"`,footer)>footer&&html.indexOf(`href="${href}"`,footer)<debug,`${name}: ${href} is in the footer block`);
    assert.ok(guide>footer,`${name}: the Guida link is in the footer block, not among the sections`);
    assert.equal(html.split('href="/guide"').length-1,1,`${name}: exactly one Guida link`);
  }
  assert.match(page('guide.html'),/<li class="active"><a href="\/guide" aria-current="page"/);
  assert.match(fs.readFileSync(path.join(__dirname,'../../gui/wave/src/wave.scss'),'utf8'),/\.navbar-sidebar--footer \{ margin-top: auto;/);   // pushed to the bottom
});

test('the guide covers every page of the site and its index points at real sections',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/guide-content.html'),'utf8');
  for(const id of ['avanzamento','principi','live','manovre','driving','storico','notifiche','assistente','costi','manutenzione','impostazioni','sistema','glossario']){
    assert.match(html,new RegExp(`<section id="guida-${id}"`),id);
    assert.match(html,new RegExp(`<a href="#guida-${id}">`),`index: ${id}`);
  }
  for(const target of html.match(/href="#guida-[a-z]+"/g))assert.match(html,new RegExp(`id="${target.slice(7,-1)}"`),target);
  assert.doesNotMatch(html,/Sezione 02 e 03/);                                              // the placeholders are gone from the menu
  for(const area of ['Notifiche e Telegram','Assistente','Costi','Manutenzione','Impostazioni','Sistema'])assert.match(html,new RegExp(`<th scope="row">${area}</th>`),area);
  assert.equal(new Set([...html.matchAll(/<section id="([^"]+)"/g)].map(m=>m[1])).size,[...html.matchAll(/<section id="/g)].length);   // no repeated section id
});
