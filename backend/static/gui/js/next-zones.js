/* WAVE Next — zone (geofence, WI-150, ADR-0141): scheda «Zone» di Notifiche. Mappa con i cerchi, elenco con «l'auto è qui», editor e ultimi passaggi. */
(function(root){
  'use strict';
  const MIN=100,MAX=20000,STEPS=100;
  // ---- parte pura (test/frontend/next-zones.test.cjs) -----------------------------------------------------------------------------
  /** Cursore 0..100 ↔ raggio in metri, in scala logaritmica e a valori tondi. */
  function radiusOf(pos){
    const r=MIN*Math.pow(MAX/MIN,Math.max(0,Math.min(STEPS,pos))/STEPS),unit=r<500?10:r<2000?50:r<5000?100:500;
    return Math.max(MIN,Math.min(MAX,Math.round(r/unit)*unit));
  }
  const posOf=r=>Math.round(Math.log(Math.max(MIN,Math.min(MAX,r))/MIN)/Math.log(MAX/MIN)*STEPS);
  const meters=r=>r<1000?`${Math.round(r)} m`:`${(r/1000).toLocaleString('it-IT',{maximumFractionDigits:1})} km`;
  function alerts(z){
    if(!z.enabled)return 'in pausa';
    return z.notify_enter&&z.notify_exit?'avvisa ad arrivo e partenza':z.notify_enter?'avvisa all’arrivo':z.notify_exit?'avvisa alla partenza':'nessun avviso, solo cronologia';
  }
  const stay=ms=>{const m=Math.round(ms/60000);return m>=60?`${Math.floor(m/60)} h ${String(m%60).padStart(2,'0')} min`:`${m} min`;};
  const passage=e=>e.kind==='enter'?'Arrivo':e.stay_ms!=null&&e.stay_ms>=60000?`Partenza dopo ${stay(e.stay_ms)}`:'Partenza';
  if(typeof module!=='undefined'&&module.exports){module.exports={radiusOf,posOf,meters,alerts,passage};return;}

  const W=root.WaveNext,{h,icon,fmt,store,toast,overlay,settle,get,send}=W;
  const tok=(n,d)=>W.tokenColor(n,d);
  const CAR=L=>L.divIcon({className:'pin-wrap',html:'<span class="pin pin--car"></span>',iconSize:[24,24],iconAnchor:[12,12]});
  const ITALY=[41.9,12.5];
  async function remove(id){const r=await fetch(`/api/geofences/${id}`,{method:'DELETE'});if(!r.ok&&r.status!==404)throw Error(`errore ${r.status}`);}

  // ============================ editor ================================================================================================
  function editor(ctx,zone,{car,saved}){
    const fresh=!zone.id;let center=zone.latitude!=null?[zone.latitude,zone.longitude]:car?[car.latitude,car.longitude]:null,radius=zone.radius_m||200;
    const name=h('input.field',{type:'text',maxlength:60,placeholder:'Casa, lavoro, palestra…',value:zone.name||'',required:true,autocomplete:'off'});
    const out=h('strong',meters(radius)),slider=h('input.zone-range',{type:'range',min:0,max:STEPS,value:posOf(radius),'aria-label':'Raggio',oninput(e){radius=radiusOf(Number(e.target.value));out.textContent=meters(radius);slider.setAttribute('aria-valuetext',meters(radius));draw();},onchange:()=>frame()});
    const P=W.pages,enter=P.sw(zone.notify_enter!==false,()=>{},'Avvisa all’arrivo'),exit=P.sw(zone.notify_exit!==false,()=>{},'Avvisa alla partenza'),on=P.sw(zone.enabled!==false,()=>{},'Zona attiva');
    const mapEl=h('div.map.zone-map'),hint=h('p.muted.small','Tocca la mappa per spostare il centro.'),err=h('p.form-error',{hidden:true,role:'alert'});
    const row=(label,control)=>h('label.zone-row',h('span',label),control);
    const save=h('button.btn.grow',{type:'submit'},icon('check'),fresh?'Crea zona':'Salva');
    let M=null,circle=null,dot=null;
    function draw(){
      if(!M||!center)return;
      const color=tok('--accent','#0782a2');
      if(!circle){circle=M.L.circle(center,{radius,color,weight:2,fillColor:color,fillOpacity:.16}).addTo(M.layer);
        dot=M.L.marker(center,{draggable:true,keyboard:false,icon:M.L.divIcon({className:'pin-wrap',html:'<span class="pin pin--head zone-dot"></span>',iconSize:[24,24],iconAnchor:[12,12]})}).addTo(M.layer);
        dot.on('drag',()=>{const p=dot.getLatLng();center=[p.lat,p.lng];circle.setLatLng(p);});}
      circle.setLatLng(center);circle.setRadius(radius);dot.setLatLng(center);
    }
    const frame=()=>{if(M&&center){draw();M.map.fitBounds(circle.getBounds(),{padding:[26,26],maxZoom:17,animate:!W.reduced()});}};
    const here=car?h('button.btn.btn--soft.btn--sm',{type:'button',onclick(){center=[car.latitude,car.longitude];frame();}},icon('car'),'Dov’è l’auto'):null;
    const drop=fresh?null:h('button.btn.btn--ghost',{type:'button',async onclick(){if(!confirm(`Eliminare la zona «${zone.name}»? La cronologia dei passaggi resta.`))return;try{await remove(zone.id);ov.close();toast('Zona eliminata');saved();}catch(e){fail(e.message);}}},icon('trash'),'Elimina');
    const fail=t=>{err.textContent=t;err.hidden=false;};
    const box=h('form.zone-edit',{novalidate:true,async onsubmit(e){
      e.preventDefault();err.hidden=true;
      if(!name.value.trim()){fail('Dai un nome alla zona.');name.focus();return;}
      if(!center){fail('Tocca la mappa per scegliere il centro.');return;}
      save.disabled=true;
      const body={name:name.value,latitude:center[0],longitude:center[1],radius_m:radius,notify_enter:enter.checked,notify_exit:exit.checked,enabled:on.checked};
      try{await send(fresh?'POST':'PATCH',fresh?'/api/geofences':`/api/geofences/${zone.id}`,body);ov.close();toast(fresh?'Zona creata':'Zona salvata');saved();}
      catch(x){fail(x.message);}finally{save.disabled=false;}
    }},h('h2',fresh?'Nuova zona':'Modifica zona'),name,mapEl,h('div.row.wrap',hint,h('span.grow'),here),h('div.zone-radius',h('div.row',h('span','Raggio'),h('span.grow'),out),slider),
      row('Avvisa all’arrivo',enter),row('Avvisa alla partenza',exit),fresh?null:row('Zona attiva',on),err,h('div.row.wrap',drop,save));
    const ov=overlay(box,{sheet:ctx.mode==='mobile',onClose:()=>{const m=M;M=null;setTimeout(()=>m?.map.remove(),600);}});
    setTimeout(async()=>{
      try{M=await W.createMap(mapEl);}catch{mapEl.hidden=true;hint.textContent='Mappa non disponibile: riprova più tardi.';save.disabled=true;return;}
      M.map.setView(center||ITALY,center?15:6);frame();
      if(car)M.L.marker([car.latitude,car.longitude],{icon:CAR(M.L),interactive:false,keyboard:false,zIndexOffset:-100}).addTo(M.layer);
      M.map.on('click',e=>{const first=!center;center=[e.latlng.lat,e.latlng.lng];draw();if(first)frame();});
      new ResizeObserver(()=>M?.map.invalidateSize()).observe(mapEl);
    },380);   // a finestra aperta: la mappa nasce già della misura giusta
  }

  // ============================ scheda ================================================================================================
  function pane(ctx){
    const mapEl=h('div.map.zone-map.zone-map--all'),list=h('div.list',W.skel('100%','56px')),log=h('div.list');
    const add=h('button.btn.btn--sm',{type:'button',onclick:()=>edit({})},icon('plus'),'Nuova zona');
    const el=h('div.col.zones',h('section.card',h('div.card__head',icon('pin'),h('h2','Zone'),add),
      h('p.muted.small','Un avviso quando l’auto arriva o parte da un posto. Funziona mentre l’auto è accesa: da spenta non manda la posizione.'),mapEl,list),
      h('section.card',h('div.card__head',icon('clock'),h('h2','Ultimi passaggi')),log));
    let data=null,M=null,mapP=null,active=false,sig='';
    const edit=zone=>editor(ctx,zone,{car:data?.car||null,saved:load});
    function drawList(){
      list.replaceChildren(...(data.items.length?data.items.map(z=>{
        const inside=z.states.some(s=>s.inside)&&z.enabled,since=z.states.find(s=>s.inside)?.since_ms;
        return h(`button.item.zone-item${z.enabled?'':'.is-read'}`,{type:'button',onclick:()=>edit(z)},h('span.item__icon',{class:inside?'is-ok':''},icon('pin')),
          h('span.item__main',h('strong',z.name),h('span',`${meters(z.radius_m)} di raggio, ${alerts(z)}`)),inside?h('span.pill.pill--ok',since?`Qui da ${stay(Date.now()-since)}`:'L’auto è qui'):icon('right'));
      }):[W.b.empty('pin','Nessuna zona. Crea «Casa» per sapere quando l’auto arriva e quando parte.')]));
      log.replaceChildren(...(data.events.length?data.events.map(e=>h('div.item',h('span.item__icon',{class:e.kind==='enter'?'is-ok':''},icon(e.kind==='enter'?'pin':'external2')),
        h('span.item__main',h('strong',e.zone_name),h('span',passage(e))),h('span.item__side.muted.small',new Date(e.at_ms).toLocaleString('it-IT',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})))):[h('p.muted.small','Ancora nessun passaggio.')]));
    }
    async function drawMap(force){
      mapEl.hidden=!data.items.length;if(mapEl.hidden||!active)return;
      try{mapP=mapP||W.createMap(mapEl,{zoomControl:ctx.mode!=='mobile'});M=await mapP;}catch{mapP=null;mapEl.hidden=true;return;}
      if(!active)return;
      const s=JSON.stringify([data.items.map(z=>[z.id,z.latitude,z.longitude,z.radius_m,z.enabled]),data.car]);if(s===sig&&!force)return;sig=s;
      M.layer.clearLayers();M.map.invalidateSize();
      const accent=tok('--accent','#0782a2'),faint=tok('--faint','#93a0a8');let bounds=null;
      for(const z of data.items){
        M.L.circle([z.latitude,z.longitude],{radius:z.radius_m,color:z.enabled?accent:faint,weight:2,fillColor:z.enabled?accent:faint,fillOpacity:.16}).bindTooltip(z.name).on('click',()=>edit(z)).addTo(M.layer);
        const b=M.L.latLng(z.latitude,z.longitude).toBounds(z.radius_m*2);bounds=bounds?bounds.extend(b):b;
      }
      if(data.car)M.L.marker([data.car.latitude,data.car.longitude],{icon:CAR(M.L),interactive:false,keyboard:false}).addTo(M.layer);
      M.map.fitBounds(bounds,{padding:[30,30],maxZoom:16,animate:false});
    }
    async function load(){
      const r=await settle(get(store.withDevice('/api/geofences')));
      if(!r.ok){list.replaceChildren(h('p.muted.small',`Zone non disponibili: ${r.error.message}`));return;}
      data={items:r.value.items||[],events:r.value.events||[],car:r.value.car||null};drawList();drawMap();
    }
    document.addEventListener('wave:theme',()=>{if(data&&active)drawMap(true);});
    return {el,show(){active=true;load();},hide(){active=false;},update(what){if(active&&what==='notes')load();}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{zones:{pane}});
})(globalThis);
