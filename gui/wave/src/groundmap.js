/* «Asfalto: Mappa» of the 3D car scene: the map seen from above, north up, drawn by a second MapLibre map that is never shown (same loader and style as the visible maps),
   copied into a canvas and handed to the scene (setGroundMap). The scene places it with the car's position and heading, like the buildings. */
(function(root){
  'use strict';
  const SIZE=1024,ZOOM=17.5,SETTLE_MS=6000,MIN_GAP_MS=3000,MAX_AGE_MS=120000;
  // One feeder per page. feed(car, geo) is cheap when there is nothing to do: it only starts a render when the setting is «Mappa» and the picture is missing,
  // the car is more than a quarter of the picture's width from its centre, or the picture is older than two minutes.
  function createFeeder() {
    let map=null,starting=null,busy=false,failed=false,at=-Infinity;
    const ensure=()=>starting??=(async()=>{
      const lib=await root.loadWaveMapLibrary(),host=document.createElement('div');
      // Off screen but with a real size: MapLibre needs it to know how many tiles to draw. Never interactive, no 3D buildings (it is a plan).
      host.setAttribute('aria-hidden','true');host.style.cssText=`position:fixed;left:-${SIZE+200}px;top:0;width:${SIZE}px;height:${SIZE}px;pointer-events:none;visibility:hidden`;
      document.body.append(host);
      map=new lib.Map({container:host,style:root.waveMapStyle(),center:[0,0],zoom:ZOOM,interactive:false,attributionControl:false,fadeDuration:0,pixelRatio:1,
        canvasContextAttributes:{preserveDrawingBuffer:true,antialias:true}});
      await new Promise((res,rej)=>{map.once('load',res);map.once('error',e=>rej(e.error||e));});
      for(const id of ['building-3d'])if(map.getLayer(id))map.setLayoutProperty(id,'visibility','none');
      return map;
    })();
    async function render(car,geo) {
      const m=await ensure();
      m.jumpTo({center:[geo.lon,geo.lat],zoom:ZOOM,pitch:0,bearing:0});
      await new Promise(res=>{const timer=setTimeout(res,SETTLE_MS);m.once('idle',()=>{clearTimeout(timer);res();});m.triggerRepaint();});
      const canvas=document.createElement('canvas');canvas.width=canvas.height=SIZE;
      canvas.getContext('2d').drawImage(m.getCanvas(),0,0,SIZE,SIZE);
      const c=m.getCenter(),a=m.unproject([0,SIZE/2]),b=m.unproject([SIZE,SIZE/2]),size=(b.lng-a.lng)*root.WaveBuildings.metersPerDegree(c.lat).east;
      if(size>0)car.setGroundMap(canvas,{lon:c.lng,lat:c.lat},size);
    }
    return function feed(car,geo) {
      const st=car?.groundMapState?.();
      if(!st?.wanted||!geo||failed||busy||!root.WaveBuildings||!root.loadWaveMapLibrary)return false;
      const t=performance.now();if(t-at<MIN_GAP_MS)return false;
      const moved=st.origin?Math.hypot(...root.WaveBuildings.project(geo.lon,geo.lat,st.origin)):Infinity;
      if(st.origin&&moved<st.size*.25&&t-at<MAX_AGE_MS)return false;
      at=t;busy=true;
      render(car,geo).catch(()=>{failed=true;}).finally(()=>{busy=false;});
      return true;
    };
  }
  root.WaveGroundMap={createFeeder,SIZE,ZOOM};
  if(typeof module!=='undefined')module.exports=root.WaveGroundMap;
})(typeof window!=='undefined'?window:globalThis);
