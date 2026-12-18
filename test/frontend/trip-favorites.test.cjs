const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/trips.js'),'utf8');

test('favourites come from the database; the browser list is migrated once and only dropped after the server has it (F6)',()=>{
  assert.match(source,/request\('\/driving\/trip-favorites'\)/);                                    // read at startup
  assert.match(source,/request\('\/driving\/trip-favorites',favorites\.has\(p\.id\)\?\{add:\[\],remove:\[p\.id\]\}:\{add:\[p\.id\],remove:\[\]\}\)/);   // the star writes there
  assert.match(source,/value\.favorites='true'/);                                                   // the filter no longer sends every id in the URL
  assert.doesNotMatch(source,/value\.favorite_ids/);
  assert.doesNotMatch(source,/localStorage\.setItem\(favoritesKey/);                                // nothing is saved in the browser any more
  const migrate=source.slice(source.indexOf('async function loadFavorites'),source.indexOf('async function init'));
  assert.ok(migrate.indexOf("{add:missing.slice(i,i+500),remove:[]}")>0);                           // old ids go up in batches of at most 500
  assert.ok(migrate.indexOf('removeItem(favoritesKey)')>migrate.indexOf("{add:missing.slice"));      // and are removed only after the sending
  assert.match(migrate,/}catch\{\}\s*}/);                                                           // a failure never stops the page from opening
  assert.ok(source.indexOf('await loadFavorites();')>0&&source.indexOf('await loadFavorites();')<source.indexOf('await Promise.all([loadList()'));   // stars known before the list is drawn
});
