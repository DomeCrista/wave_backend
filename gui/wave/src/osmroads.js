/* Roads of OpenStreetMap for the 3D world (GUI-055): the ways with their node ids (the real topology: which roads meet where) and their tags
   (lanes, one-way, roundabout, bridge, tunnel), which the map's vector tiles do not carry. Asked to the Overpass API by cells of the zoom-15
   tile grid (about 1.2 x 0.9 km here) around the track of the trip, so what is sent is the same kind of information a map sends when it loads
   its tiles, not the track itself. Asked first to the site, which serves a local extract (WI-130, ADR-0105: the public Overpass is
   overloaded and asks apps to use extracts); Overpass only for the cells outside it, each kept in the browser (IndexedDB).
   Pure functions (cells, query, parse) plus the loader. Data (c) OpenStreetMap contributors, ODbL. */
(function(root){
  'use strict';
  const ZOOM=15,N=2**ZOOM,MARGIN_M=380,STEP_M=120,BATCH_CELLS=30,TTL_MS=30*86400e3,TIMEOUT_MS=45000;
  const ENDPOINTS=['https://overpass-api.de/api/interpreter','https://overpass.private.coffee/api/interpreter'];
  const LOCAL='/osm/roads',LOCAL_BATCH=64;  // the site's extract (WI-130); 64 = backend MAX_CELLS
  const HIGHWAYS='motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
  const NODE_KINDS='crossing|traffic_signals|mini_roundabout|stop|give_way';
  // Tags kept from a way (the rest is dropped before the cell is stored).
  const TAGS=['highway','oneway','junction','lanes','lanes:forward','lanes:backward','width','bridge','tunnel','layer','service','sidewalk','name','ref','access','area','covered'];
  const DEG=Math.PI/180;
  const cellOf=(lon,lat)=>[Math.floor((lon+180)/360*N),Math.floor((1-Math.asinh(Math.tan(lat*DEG))/Math.PI)/2*N)];
  const lonOf=x=>x/N*360-180,latOf=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/N)))/DEG;
  const keyOf=(x,y)=>`${ZOOM}/${x}/${y}`;
  const boundsOf=key=>{const [,x,y]=key.split('/').map(Number);return {west:lonOf(x),east:lonOf(x+1),north:latOf(y),south:latOf(y+1)};};

  // Cells within `margin` metres of a track ([{lon,lat}] or [[lon,lat]]), in the order the track meets them.
  function cellsAlong(points,margin=MARGIN_M) {
    const out=[],seen=new Set(),add=(lon,lat)=>{const [x,y]=cellOf(lon,lat),k=keyOf(x,y);if(!seen.has(k)){seen.add(k);out.push(k);}};
    let prev=null;
    for(const raw of points||[]) {
      const p=Array.isArray(raw)?{lon:raw[0],lat:raw[1]}:raw;if(!p||!Number.isFinite(p.lon)||!Number.isFinite(p.lat))continue;
      const kx=111320*Math.cos(p.lat*DEG),ky=111320,steps=prev?Math.max(1,Math.ceil(Math.hypot((p.lon-prev.lon)*kx,(p.lat-prev.lat)*ky)/STEP_M)):1;
      for(let i=1;i<=steps;i++){
        const lon=prev?prev.lon+(p.lon-prev.lon)*i/steps:p.lon,lat=prev?prev.lat+(p.lat-prev.lat)*i/steps:p.lat;
        for(const dx of [-1,0,1])for(const dy of [-1,0,1])add(lon+dx*margin/kx,lat+dy*margin/ky);
      }
      prev=p;
    }
    return out;
  }
  // Overpass QL for a set of cells: neighbours in a row are asked as one box.
  function query(keys) {
    const rows=new Map();for(const k of keys){const [,x,y]=k.split('/').map(Number);(rows.get(y)||rows.set(y,[]).get(y)).push(x);}
    const boxes=[];
    for(const [y,xs] of rows){xs.sort((a,b)=>a-b);for(let i=0;i<xs.length;){let j=i;while(j+1<xs.length&&xs[j+1]===xs[j]+1)j++;
      boxes.push([latOf(y+1),lonOf(xs[i]),latOf(y),lonOf(xs[j]+1)].map(v=>v.toFixed(6)).join(','));i=j+1;}}
    return `[out:json][timeout:60];(${boxes.map(b=>`way["highway"~"^(${HIGHWAYS})$"](${b});`).join('')});out body geom qt;node(w)["highway"~"^(${NODE_KINDS})$"];out body qt;`;
  }
  // An Overpass answer as compact ways {id, nodes:[id], pts:[lon,lat,...], tags} and node features {id, lon, lat, kind}.
  function parse(json) {
    const ways=[],nodes=[],r=v=>Math.round(v*1e7)/1e7;
    for(const e of json?.elements||[]) {
      if(e.type==='way'&&Array.isArray(e.nodes)&&Array.isArray(e.geometry)&&e.nodes.length===e.geometry.length&&e.nodes.length>1&&e.tags?.highway){
        const tags={};for(const t of TAGS)if(e.tags[t]!==undefined)tags[t]=String(e.tags[t]);
        const pts=[];for(const g of e.geometry)pts.push(r(g.lon),r(g.lat));
        ways.push({id:e.id,nodes:e.nodes,pts,tags});
      }else if(e.type==='node'&&e.tags?.highway&&Number.isFinite(e.lon))nodes.push({id:e.id,lon:r(e.lon),lat:r(e.lat),kind:e.tags.highway});
    }
    return {ways,nodes};
  }
  // What of an answer belongs to each asked cell: a way to every cell its bounding box touches (so a cell alone has all the roads crossing it).
  function split(parsed,keys) {
    const out=new Map(keys.map(k=>[k,{ways:[],nodes:[]}])),B=new Map(keys.map(k=>[k,boundsOf(k)]));
    for(const w of parsed.ways){let w0=Infinity,e0=-Infinity,s0=Infinity,n0=-Infinity;for(let i=0;i<w.pts.length;i+=2){w0=Math.min(w0,w.pts[i]);e0=Math.max(e0,w.pts[i]);s0=Math.min(s0,w.pts[i+1]);n0=Math.max(n0,w.pts[i+1]);}
      for(const [k,b] of B)if(w0<=b.east&&e0>=b.west&&s0<=b.north&&n0>=b.south)out.get(k).ways.push(w);}
    for(const n of parsed.nodes){const k=keyOf(...cellOf(n.lon,n.lat));out.get(k)?.nodes.push(n);}
    return out;
  }
  // The cells put together: each way and node once.
  function merge(cells) {
    const ways=new Map(),nodes=new Map();
    for(const c of cells){for(const w of c?.ways||[])ways.set(w.id,w);for(const n of c?.nodes||[])nodes.set(n.id,n);}
    return {ways:[...ways.values()].sort((a,b)=>a.id-b.id),nodes:[...nodes.values()].sort((a,b)=>a.id-b.id)};
  }

  // Cells kept in the browser. Without IndexedDB (or when it fails) nothing is kept and every visit asks again.
  function browserStore() {
    let db=null;
    const open=()=>db??=new Promise((res,rej)=>{const q=root.indexedDB.open('wave-osm',1);q.onupgradeneeded=()=>q.result.createObjectStore('cells');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});
    const run=async(mode,fn)=>{const d=await open();return new Promise((res,rej)=>{const tx=d.transaction('cells',mode),q=fn(tx.objectStore('cells'));tx.oncomplete=()=>res(q?.result);tx.onerror=tx.onabort=()=>rej(tx.error);});};
    return {get:k=>run('readonly',s=>s.get(k)).catch(()=>undefined),set:(k,v)=>run('readwrite',s=>s.put(v,k)).catch(()=>{})};
  }
  async function ask(q,{fetch=root.fetch,signal,endpoints=ENDPOINTS}={}) {
    let last=null;
    for(const url of endpoints){
      const c=new AbortController(),t=setTimeout(()=>c.abort(),TIMEOUT_MS),stop=()=>c.abort();signal?.addEventListener('abort',stop);
      try{const r=await fetch(url,{method:'POST',body:'data='+encodeURIComponent(q),headers:{'Content-Type':'application/x-www-form-urlencoded'},signal:c.signal});
        if(!r.ok)throw Error(`Overpass ${r.status}`);return await r.json();}
      catch(e){last=e;if(signal?.aborted)throw e;}
      finally{clearTimeout(t);signal?.removeEventListener('abort',stop);}
    }
    throw last||Error('Overpass unreachable');
  }
  // Cells from the site's own OpenStreetMap extract (WI-130, `/osm/roads`): {cells: Map, outside: [keys it does not cover], source},
  // or null when the site has no extract (404) or does not answer. Not kept in the browser: the site is the cache, and a new extract
  // shows up at once.
  async function fromSite(keys,{fetch=root.fetch,signal,local=LOCAL}={}) {
    if(!local||!keys.length)return null;
    const cells=new Map(),outside=[];let source=null;
    for(let i=0;i<keys.length;i+=LOCAL_BATCH){
      const r=await fetch(`${local}?cells=${keys.slice(i,i+LOCAL_BATCH).join(',')}`,{signal});
      if(!r.ok)return null;
      const j=await r.json();if(!j||typeof j.cells!=='object'||!Array.isArray(j.outside))return null;
      for(const [k,c] of Object.entries(j.cells))cells.set(k,{ways:c.ways||[],nodes:c.nodes||[]});
      outside.push(...j.outside);source=j.source||source;
    }
    return {cells,outside,source};
  }
  // Roads around a track: first the site's extract, then, for the cells it does not cover, the browser's store and Overpass (the missing
  // or old ones asked in batches along the track). Resolves with {ways, nodes, cells, missing: cells that could not be had, source: the
  // site's extract or null}; an old cell is used when asking again fails.
  async function load(points,{store=root.indexedDB?browserStore():null,now=Date.now,margin=MARGIN_M,onProgress=null,...net}={}) {
    const keys=cellsAlong(points,margin),have=new Map(),want=[];
    let rest=keys,site=null;
    try{site=await fromSite(keys,net);}catch(e){if(net.signal?.aborted)throw e;}
    if(site){for(const [k,c] of site.cells)have.set(k,c);rest=site.outside;}
    for(const k of rest){const c=store?await store.get(k):undefined;if(c)have.set(k,c);if(!c||now()-c.at>TTL_MS)want.push(k);}
    const missing=[];
    for(let i=0;i<want.length;i+=BATCH_CELLS){
      const batch=want.slice(i,i+BATCH_CELLS);
      try{const parts=split(parse(await ask(query(batch),net)),batch);for(const [k,c] of parts){const cell={...c,at:now()};have.set(k,cell);await store?.set(k,cell);}}
      catch(e){if(net.signal?.aborted)throw e;for(const k of batch)if(!have.has(k))missing.push(k);}
      onProgress?.({done:Math.min(want.length,i+BATCH_CELLS),total:want.length});
    }
    return {...merge(keys.map(k=>have.get(k))),cells:keys,missing,source:site?.source??null};
  }
  const api={ZOOM,MARGIN_M,cellOf,keyOf,boundsOf,cellsAlong,query,parse,split,merge,fromSite,load,browserStore};
  root.WaveOsmRoads=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
