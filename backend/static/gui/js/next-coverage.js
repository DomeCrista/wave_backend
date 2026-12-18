/* WAVE Next — mappa della copertura della rete mobile (WI-169, GUI-093): scheda «Copertura rete» di Guida → Percorsi.
   Una cella da ~250 m ogni punto: colore = mediana dei dBm, anello rosso = buco di ricezione. Dati: /api/insights/devices/{id}/coverage. */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-coverage.test.cjs) ----------------------------------------------------------------------------
  /** Livello di una cella: ok da -85 dBm in su, debole fino a -100, scarso sotto; senza misure (solo buchi) «none». */
  function level(dbm){
    if(dbm==null||!Number.isFinite(Number(dbm)))return 'none';
    return dbm>=-85?'ok':dbm>=-100?'warn':'bad';
  }
  const LEVEL_TEXT={ok:'buona',warn:'debole',bad:'scarsa',none:'senza misure'};
  function cellText(c){
    const bits=[c.dbm!=null?`${c.dbm} dBm, ${LEVEL_TEXT[level(c.dbm)]}`:'nessuna misura',c.tech||null,c.samples?`${c.samples} ${c.samples===1?'misura':'misure'}`:null,
      c.gaps?`${c.gaps} ${c.gaps===1?'buco':'buchi'} di ricezione`:null];
    return bits.filter(Boolean).join(' · ');
  }
  /** Riepilogo per la nota sotto la mappa. */
  function summary(d){
    const cells=d?.cells||[],weak=cells.filter(c=>level(c.dbm)==='bad').length;
    return {trips:d?.trips||0,cells:d?.cells_total||0,gaps:d?.gaps_total||0,weak};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={level,cellText,summary};return;}
  // ---- scheda ----------------------------------------------------------------------------------------------------------------------------
  const W=root.WaveNext,{h,store,settle,get,segmented}=W,tok=(n,d)=>W.tokenColor(n,d);
  const COLOR={ok:['--ok','#0f9d74'],warn:['--warn','#c98a12'],bad:['--bad','#d63a43'],none:['--faint','#93a0a8']};
  function card(ctx,onReady){
    const B=W.b,st={range:'all',seq:0,data:null,on:false};
    const mapEl=h('div.map.cov-map',{role:'img','aria-label':'Mappa della copertura della rete mobile'}),note=h('span.muted.small'),foot=B.slot();
    const seg=segmented([['30d','30 giorni'],['90d','90 giorni'],['365d','Un anno'],['all','Sempre']],st.range,v=>{st.range=v;load();});
    const el=B.card({title:'Copertura rete',icon:'wifioff',action:note,cls:'.map-card'},h('div.row.wrap',seg),mapEl,foot);
    let M=null,mapP=null;
    async function draw(){
      const d=st.data;if(!d||!st.on)return;
      const s=summary(d);note.textContent=s.trips?`${s.trips} ${s.trips===1?'viaggio':'viaggi'}`:'';
      B.fill(foot,s.cells?h('div',h('div.cov-legend',...['ok','warn','bad'].map(k=>h('span',h(`i.cov-dot.cov-dot--${k}`),`${{ok:'Buona (≥ −85 dBm)',warn:'Debole',bad:'Scarsa (< −100)'}[k]}`)),h('span',h('i.cov-dot.cov-dot--gap'),'Buco di ricezione')),
        B.foot(`${s.cells} celle da ${Math.round(d.cell_m)} m, ${s.gaps} buchi${d.digests_missing?`; ${d.digests_missing} viaggi ancora da analizzare: riapri tra poco`:''}.`)):
        B.foot(d.digests_missing?`Sto analizzando ${d.digests_missing} viaggi: riapri la scheda tra poco.`:'Ancora nessuna misura: compare dopo i prossimi viaggi (i viaggi vecchi vanno rianalizzati).'));
      if(!d.cells.length)return;
      try{mapP=mapP||W.createMap(mapEl,{zoomControl:ctx.mode==='desktop'});M=await mapP;}catch{mapP=null;note.textContent='Mappa non disponibile';return;}
      if(!st.on)return;
      M.layer.clearLayers();M.map.invalidateSize();
      // le celle senza misure sotto, i buchi sopra come anello
      for(const c of d.cells){
        const k=level(c.dbm),[v,f]=COLOR[k];
        if(c.dbm!=null)M.L.circleMarker([c.lat,c.lon],{radius:6,stroke:false,fillColor:tok(v,f),fillOpacity:.7}).addTo(M.layer).bindTooltip(cellText(c));
        if(c.gaps)M.L.circleMarker([c.lat,c.lon],{radius:10,color:tok('--bad','#d63a43'),weight:2,fillOpacity:.1,dashArray:'3 3'}).addTo(M.layer).bindTooltip(cellText(c));
      }
      if(d.bounds)M.map.fitBounds(d.bounds,{padding:[24,24],maxZoom:15,animate:false});
      onReady?.();
    }
    async function load(){
      if(!store.device&&!store.loaded.summary)return;
      const seq=++st.seq,r=await settle(get(`/api/insights${store.device?`/devices/${encodeURIComponent(store.device)}`:''}/coverage?range=${st.range}`));if(seq!==st.seq)return;
      if(!r.ok){note.textContent='';B.fill(foot,B.empty('wifioff',`Copertura non disponibile: ${r.error.message}`));return;}
      st.data=r.value;draw();
    }
    document.addEventListener('wave:theme',()=>{if(st.on&&st.data)draw();});
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>M?.map.invalidateSize()).observe(mapEl);
    return {card:el,show(){st.on=true;if(st.data)draw();else load();},hide(){st.on=false;},reload(){if(!st.data)load();}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{coverage:{card,level,cellText,summary}});
})(globalThis);
