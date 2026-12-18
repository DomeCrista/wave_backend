/* Pagina Manutenzione (WI-137): il modello 3D della 208, semitrasparente, con i componenti da tenere d'occhio colorati per stato.
   Il clic su un componente inquadra quella parte (zoom); `onPick(part)` avvisa la pagina, che mostra i dettagli. Usa `WaveCar208`
   (palco pulito, trasparenza, focus della camera) e ne legge scena e camera da `internals()`. */
(function(root){
  'use strict';
  const M=root.WaveMaintenanceModel;
  const OVERVIEW={x:0,y:.55,z:0,zoom:1.05,az:.75,el:.5};   // three-quarter front: the engine bay and the wheels are both in view
  const QUALITY={render:'media',lights:'bassa',shadows:'off',textures:'bassa',reflections:'off',scenery:'off',wheelSpin:'limitata'};

  async function create(host,options={}){
    const car=await root.WaveCar208.mount(host,{quality:QUALITY,...options.mount});
    car.stage(true);car.xray(true);car.setTime('giorno',true);car.pose(OVERVIEW.az,OVERVIEW.el);
    const {THREE,car:group,camera,canvas,invalidate,orbit}=car.internals();
    const levelColor=l=>(options.colors?.()||M.LEVEL_COLOR)[l]||M.LEVEL_COLOR[l]||M.LEVEL_COLOR.unknown;
    const parts=new Map();       // part -> {meshes, marker, level, pulse}
    const picks=[];              // marker spheres: the objects the pointer can hit
    let selected=null,hovered=null,items=[];
    const reduced=()=>root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const shapeGeometry=shape=>{
      if(shape.kind==='box')return new THREE.BoxGeometry(...shape.size);
      if(shape.kind==='ring')return new THREE.TorusGeometry(shape.size[0],shape.size[1],10,40);
      return new THREE.CylinderGeometry(shape.size[0],shape.size[0],shape.size[1],28);
    };
    for(const part of M.PARTS){
      const def=M.COMPONENTS[part],material=new THREE.MeshStandardMaterial({color:M.LEVEL_COLOR.unknown,emissive:M.LEVEL_COLOR.unknown,emissiveIntensity:.35,roughness:.5,metalness:.1});
      const meshes=def.shapes.map(shape=>{
        const mesh=new THREE.Mesh(shapeGeometry(shape),material);
        mesh.position.set(...shape.pos);
        // Discs and rings face the side of the car; the coolant tank stands upright.
        if(shape.kind==='ring')mesh.rotation.y=Math.PI/2;else if(shape.kind==='cyl'&&!shape.upright)mesh.rotation.z=Math.PI/2;
        mesh.renderOrder=5;mesh.userData.part=part;group.add(mesh);return mesh;
      });
      const markerMaterial=new THREE.MeshBasicMaterial({color:M.LEVEL_COLOR.unknown,transparent:true,opacity:.95,depthTest:false,toneMapped:false});
      const marker=new THREE.Mesh(new THREE.SphereGeometry(.055,20,14),markerMaterial);
      marker.position.set(...def.marker);marker.renderOrder=20;marker.userData.part=part;group.add(marker);
      const halo=new THREE.Mesh(new THREE.RingGeometry(.08,.105,32),new THREE.MeshBasicMaterial({color:M.LEVEL_COLOR.unknown,transparent:true,opacity:.7,depthTest:false,side:THREE.DoubleSide,toneMapped:false}));
      halo.renderOrder=19;halo.position.copy(marker.position);halo.userData.part=part;group.add(halo);
      // The pointer hits a generous invisible sphere, not the small dot.
      const hit=new THREE.Mesh(new THREE.SphereGeometry(.13,10,8),new THREE.MeshBasicMaterial({visible:false}));
      hit.position.copy(marker.position);hit.userData.part=part;group.add(hit);picks.push(hit);
      parts.set(part,{meshes,material,marker,markerMaterial,halo,level:'unknown'});
    }

    const paint=()=>{
      const now=performance.now()/1000,near=1/Math.max(1,orbit.zoom*.6);   // markers shrink as the camera comes in
      for(const [part,p] of parts){
        const color=levelColor(p.level),urgent=p.level==='overdue'||p.level==='soon';
        const beat=urgent&&!reduced()?.5+.5*Math.sin(now*(p.level==='overdue'?5:3)):0;
        p.material.color.set(color);p.material.emissive.set(color);p.material.emissiveIntensity=.25+(selected===part?.4:0)+beat*.5;
        p.markerMaterial.color.set(color);p.halo.material.color.set(color);
        const grow=((selected===part||hovered===part?1.35:1)+beat*.25)*near;
        p.marker.scale.setScalar(grow);p.halo.scale.setScalar(grow*(1+beat*.5));p.halo.material.opacity=.75-beat*.45;
        p.halo.quaternion.copy(camera.quaternion);   // the ring always faces the viewer
        const visible=p.level!=='disabled';p.marker.visible=p.halo.visible=visible;for(const m of p.meshes)m.visible=visible;
      }
      invalidate();
    };
    // Redraw while something pulses or the pointer moves; idle pages cost nothing.
    const timer=setInterval(()=>{if(!document.hidden&&(selected||[...parts.values()].some(p=>p.level==='overdue'||p.level==='soon')))paint();},60);
    let press=null;
    const caster=new THREE.Raycaster(),pointer=new THREE.Vector2();
    const pick=event=>{
      const box=canvas.getBoundingClientRect();
      pointer.set((event.clientX-box.left)/box.width*2-1,-((event.clientY-box.top)/box.height*2-1));
      caster.setFromCamera(pointer,camera);
      const found=caster.intersectObjects(picks,false)[0]||caster.intersectObjects([...parts.values()].flatMap(p=>p.meshes),false)[0];
      return found?.object.userData.part||null;
    };
    canvas.addEventListener('pointerdown',e=>{press={x:e.clientX,y:e.clientY};});
    canvas.addEventListener('pointerup',e=>{
      if(!press)return;const moved=Math.hypot(e.clientX-press.x,e.clientY-press.y);press=null;
      if(moved>6)return;                              // a drag turns the car; only a click picks
      const part=pick(e);if(part)options.onPick?.(part);
    });
    canvas.addEventListener('pointermove',e=>{
      if(press)return;const part=pick(e);
      if(part!==hovered){hovered=part;canvas.style.cursor=part?'pointer':'';options.onHover?.(part,e);paint();}
    });
    canvas.addEventListener('pointerleave',()=>{if(hovered){hovered=null;options.onHover?.(null);paint();}});

    const api={
      car,
      /** Stato per componente da `/api/maintenance/status`. */
      setItems(next){
        items=next;const grouped=M.byPart(next);
        for(const [part,p] of parts)p.level=grouped[part]?.level||'disabled';
        paint();
      },
      select(part){
        selected=part&&parts.has(part)?part:null;
        if(selected)car.focus(M.COMPONENTS[selected].look);else car.focus(OVERVIEW);
        paint();
      },
      reset(){api.select(null);},
      /** Ridisegna con i colori correnti (cambio di stile). */
      refresh:paint,
      level:part=>parts.get(part)?.level,
      items:()=>items,
      /** Prove: punto dello schermo (in pixel del canvas) del marcatore di un componente. */
      screenPoint(part){
        const p=parts.get(part);if(!p)return null;
        const v=p.marker.getWorldPosition(new THREE.Vector3()).project(camera),box=canvas.getBoundingClientRect();
        return {x:box.left+(v.x+1)/2*box.width,y:box.top+(1-v.y)/2*box.height,behind:v.z>1};
      },
      destroy(){clearInterval(timer);},
    };
    paint();
    return api;
  }
  root.WaveMaintenance3D={create};
  if(typeof module!=='undefined')module.exports=root.WaveMaintenance3D;
})(globalThis);
