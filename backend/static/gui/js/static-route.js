/* Mappa statica del percorso (tile OSM, pan/zoom/tastiera), condivisa da Storico e Live. */
(()=>{
  'use strict';
  const node=(tag,text,classes)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(classes)n.className=classes;return n;};
  // Maneuver markers shared by every route map on the page (items: {title,location,maneuver}); set by maneuvers.js.
  const shared={items:[],onSelect:null,repaints:new Set()};
  const EVENT_COLORS={1:'#ef4444',2:'#4272d7',3:'#f97316',4:'#ec4899'},EVENT_ICONS={1:'fa-arrow-down',2:'fa-arrow-up',3:'fa-arrows-left-right',4:'fa-bolt'};
  function setMarkers(items,{onSelect}={}){shared.items=items||[];shared.onSelect=onSelect||null;for(const repaint of shared.repaints)repaint();}
  function renderRoute(route,title='Percorso del viaggio'){
    const M=globalThis.WaveTripReplayModel;
    const figure=node('figure',undefined,'trip-static-route'),viewport=new M.RouteViewport(route.paths);
    if(!viewport.layout()){figure.classList.add('is-empty');figure.append(node('p','Percorso GPS non disponibile per questo viaggio.'));return figure;}
    const frame=node('div',undefined,'trip-route-frame'),canvas=node('div',undefined,'trip-static-route-canvas');
    canvas.tabIndex=0;canvas.setAttribute('role','region');canvas.setAttribute('aria-label','Mappa del percorso: trascina per spostare, usa più e meno per lo zoom, frecce per spostare e Home per mostrare tutto');
    const loading=node('span',undefined,'btn-spinner trip-route-spinner');loading.setAttribute('aria-hidden','true');
    const unavailable=node('span','Cartografia non disponibile; percorso osservato visibile','trip-route-unavailable');unavailable.hidden=true;
    const controls=node('div',undefined,'trip-route-controls');controls.setAttribute('role','group');controls.setAttribute('aria-label','Controlli mappa');
    let scheduled=null,stamp=0;
    const schedule=()=>{if(scheduled===null)scheduled=requestAnimationFrame(()=>{scheduled=null;if(canvas.isConnected)paint();});};
    shared.repaints.add(schedule);
    const buttons=[['Zoom avanti','fa-plus','zoom-in',()=>viewport.zoomBy(1)],['Zoom indietro','fa-minus','zoom-out',()=>viewport.zoomBy(-1)],['Mostra tutto il percorso','fa-expand','fit',()=>viewport.reset()]].map(([label,glyph,action,change])=>{
      const button=node('button',undefined,'trip-icon-action');button.type='button';button.title=label;button.setAttribute('aria-label',label);button.dataset.mapAction=action;
      const icon=node('i',undefined,'fa-solid '+glyph);icon.setAttribute('aria-hidden','true');button.append(icon);button.addEventListener('click',()=>{change();schedule();});controls.append(button);return button;
    });
    function paint(){
      const layout=viewport.layout(),generation=++stamp,scene=[];let pending=layout.tiles.length;
      loading.hidden=false;unavailable.hidden=true;
      for(const tile of layout.tiles){const img=node('img');img.alt='';img.draggable=false;img.decoding='async';
        img.style.cssText=`left:${tile.left/layout.width*100}%;top:${tile.top/layout.height*100}%;width:${256/layout.width*100}%;height:${256/layout.height*100}%`;
        img.addEventListener('load',()=>{if(generation===stamp&&--pending===0)loading.hidden=true;});img.addEventListener('error',()=>{if(generation===stamp){loading.hidden=true;unavailable.hidden=false;}});img.src=tile.url;scene.push(img);
      }
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox',`0 0 ${layout.width} ${layout.height}`);svg.setAttribute('aria-hidden','true');
      for(const line of layout.lines){if(line.length<2)continue;const path=document.createElementNS(svg.namespaceURI,'polyline');path.setAttribute('points',line.map(p=>p.join(',')).join(' '));path.setAttribute('class','trip-route-line');svg.append(path);}scene.push(svg);
      for(const [position,name,glyph,kind] of [[layout.start,'Partenza osservata','fa-location-dot','departure'],[layout.end,'Arrivo osservato','fa-flag-checkered','arrival']]){
        const marker=node('span',undefined,'trip-route-endpoint is-'+kind);marker.title=name;marker.style.left=position[0]/layout.width*100+'%';marker.style.top=position[1]/layout.height*100+'%';
        const icon=node('i',undefined,'fa-solid '+glyph);icon.setAttribute('aria-hidden','true');marker.append(icon);scene.push(marker);
      }
      const scale=256*2**layout.zoom;
      for(const item of shared.items){
        let x=(item.location.longitude+180)/360;x+=Math.round(layout.center[0]-x);
        const px=x*scale-(layout.center[0]*scale-layout.width/2),py=(1-Math.asinh(Math.tan(item.location.latitude*Math.PI/180))/Math.PI)/2*scale-(layout.center[1]*scale-layout.height/2);
        if(!(px>=0&&px<=layout.width&&py>=0&&py<=layout.height))continue;
        const button=node('button',undefined,'trip-map-event static-route-event');button.type='button';button.title=item.title;button.setAttribute('aria-label',item.title);
        button.style.left=px/layout.width*100+'%';button.style.top=py/layout.height*100+'%';button.style.setProperty('--event-color',EVENT_COLORS[item.maneuver?.type]||'#667287');
        const icon=node('i',undefined,'fa-solid '+(EVENT_ICONS[item.maneuver?.type]||'fa-circle-question'));icon.setAttribute('aria-hidden','true');button.append(icon);
        button.addEventListener('pointerdown',e=>e.stopPropagation());
        button.addEventListener('click',()=>shared.onSelect?.([item]));scene.push(button);
      }
      canvas.replaceChildren(...scene,loading,unavailable);canvas.dataset.zoom=layout.zoom;canvas.dataset.center=JSON.stringify(layout.center);
      buttons[0].disabled=layout.zoom===19;buttons[1].disabled=layout.zoom===0;
    }
    const point=event=>{const rect=canvas.getBoundingClientRect();return rect.width>0&&rect.height>0?[(event.clientX-rect.left)*640/rect.width,(event.clientY-rect.top)*280/rect.height]:null;};
    const pointers=new Map();let pinch=null;
    canvas.addEventListener('pointerdown',event=>{const position=point(event);if(event.button!==0||!position)return;event.preventDefault();canvas.focus({preventScroll:true});pointers.set(event.pointerId,position);pinch=null;canvas.classList.add('is-dragging');try{canvas.setPointerCapture(event.pointerId);}catch{}});
    canvas.addEventListener('pointermove',event=>{
      if(!pointers.has(event.pointerId))return;event.preventDefault();const before=pointers.get(event.pointerId),now=point(event);if(!now){pointers.clear();pinch=null;canvas.classList.remove('is-dragging');return;}pointers.set(event.pointerId,now);
      if(pointers.size===1)viewport.pan(now[0]-before[0],now[1]-before[1]);
      else{const [a,b]=[...pointers.values()],distance=Math.hypot(a[0]-b[0],a[1]-b[1]);if(pinch&&distance>0){const ratio=distance/pinch;if(ratio>1.25||ratio<.8){viewport.zoomBy(ratio>1?1:-1,[(a[0]+b[0])/2,(a[1]+b[1])/2]);pinch=distance;}}else pinch=distance;}
      schedule();
    });
    const release=event=>{pointers.delete(event.pointerId);pinch=null;if(!pointers.size)canvas.classList.remove('is-dragging');};
    for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,release);
    canvas.addEventListener('wheel',event=>{const position=point(event);if(!position)return;event.preventDefault();if(event.deltaY){viewport.zoomBy(event.deltaY<0?1:-1,position);schedule();}},{passive:false});
    canvas.addEventListener('keydown',event=>{
      const actions={'+':()=>viewport.zoomBy(1),'=':()=>viewport.zoomBy(1),'-':()=>viewport.zoomBy(-1),Home:()=>viewport.reset(),ArrowLeft:()=>viewport.pan(64,0),ArrowRight:()=>viewport.pan(-64,0),ArrowUp:()=>viewport.pan(0,64),ArrowDown:()=>viewport.pan(0,-64)};
      if(actions[event.key]){event.preventDefault();actions[event.key]();schedule();}
    });
    paint();frame.append(canvas,controls);
    const caption=node('figcaption',`Percorso osservato · ${route.points} posizioni · le interruzioni non sono ricostruite. `),credit=node('a','© OpenStreetMap');credit.href='https://www.openstreetmap.org/copyright';credit.target='_blank';credit.rel='noopener noreferrer';caption.append(credit);
    figure.append(...(title?[node('h4',title)]:[]),frame,caption);return figure;
  }
  globalThis.WaveStaticRoute={render:renderRoute,setMarkers};
})();
