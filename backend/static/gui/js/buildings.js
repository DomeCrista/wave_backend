/* Map geometry for the 3D car scene: metres around an origin, building footprints (OpenMapTiles `building`, GeoJSON) and the placement of a world-fixed layer.
   Used by city.js (how built-up the place is) and by the ground map (groundmap.js, car208.js). Pure functions, no DOM and no three.js.
   Heights come from the map (render_height); a building without one gets DEFAULT_HEIGHT_M [D]. */
(function(root){
  'use strict';
  const EARTH_RADIUS_M=6378137,DEFAULT_HEIGHT_M=6,MAX_HEIGHT_M=300;
  const finite=Number.isFinite;
  // Equirectangular metres per degree at a latitude: exact enough within a few hundred metres of the origin.
  const metersPerDegree=lat=>({east:Math.PI/180*EARTH_RADIUS_M*Math.cos(lat*Math.PI/180),north:Math.PI/180*EARTH_RADIUS_M});
  const project=(lon,lat,origin)=>{const m=metersPerDegree(origin.lat);return [(lon-origin.lon)*m.east,(lat-origin.lat)*m.north];};
  const signedArea=ring=>{let a=0;for(let i=0;i<ring.length;i++){const [x1,y1]=ring[i],[x2,y2]=ring[(i+1)%ring.length];a+=x1*y2-x2*y1;}return a/2;};
  // Open ring (no repeated closing point), counter-clockwise for an outer ring and clockwise for a hole, as three.js' shapes expect. null if degenerate.
  const clean=(ring,origin,hole)=>{
    let pts=ring.filter(p=>Array.isArray(p)&&finite(p[0])&&finite(p[1])).map(p=>project(p[0],p[1],origin));
    if(pts.length>1&&pts[0][0]===pts[pts.length-1][0]&&pts[0][1]===pts[pts.length-1][1])pts=pts.slice(0,-1);
    if(pts.length<3)return null;
    const a=signedArea(pts);if(Math.abs(a)<1)return null;
    return (a>0)===!hole?pts:pts.reverse();
  };
  // Footprints of the features near the origin, nearest first, at most `max`. Features repeat across tile borders: same id (or same first vertex and height) counts once.
  function collect(features,origin,{radius=150,max=300}={}) {
    if(!origin||!finite(origin.lon)||!finite(origin.lat))return [];
    const seen=new Set(),out=[];
    for(const f of features||[]) {
      const g=f?.geometry,polys=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:[];
      const p=f?.properties||{},top=finite(Number(p.render_height))&&Number(p.render_height)>0?Math.min(MAX_HEIGHT_M,Number(p.render_height)):DEFAULT_HEIGHT_M;
      const base=finite(Number(p.render_min_height))&&Number(p.render_min_height)>0?Math.min(top-1,Number(p.render_min_height)):0;
      polys.forEach((poly,i)=>{
        const outer=poly?.[0]&&clean(poly[0],origin,false);if(!outer)return;
        const key=`${f.id??`${poly[0][0]?.join(',')}`}:${i}:${top}`;if(seen.has(key))return;seen.add(key);
        let cx=0,cy=0;for(const [x,y] of outer){cx+=x;cy+=y;}cx/=outer.length;cy/=outer.length;
        const distance=Math.hypot(cx,cy);if(distance>radius)return;
        out.push({outer,holes:poly.slice(1).map(r=>clean(r,origin,true)).filter(Boolean),height:Math.max(1,top-base),base,distance});
      });
    }
    return out.sort((a,b)=>a.distance-b.distance).slice(0,max);
  }
  // Placement. Footprints live in a frame with x = east, z = -north (right-handed, y up). The car sits at (east,north) heading `heading` degrees clockwise from north;
  // the scene has the car at the origin facing +z with +x on the driver's (left) side. Returns the group's rotation about y and position: scene = R(yaw) * (point - car).
  function sceneTransform(east,north,headingDeg) {
    const yaw=((Number(headingDeg)||0)*Math.PI/180)+Math.PI,c=Math.cos(yaw),s=Math.sin(yaw),px=east,pz=-north;
    return {yaw,x:-(px*c+pz*s),z:-(-px*s+pz*c)};
  }
  const api={collect,sceneTransform,project,metersPerDegree,DEFAULT_HEIGHT_M};
  root.WaveBuildings=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
