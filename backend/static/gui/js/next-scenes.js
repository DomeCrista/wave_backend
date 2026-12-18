/* WAVE Next — il garage dell'auto in Auto (ADR-0131): un solo ambiente, futuristico ma sobrio, fatto di soli CSS (pareti a pannelli, barre di luce, pavimento lucido).
   La scritta di stato sta dietro l'auto e si riflette davvero nella vernice: è un cartello nell'ambiente dei riflessi del 3D (`envSign` di car208.js). */
(function(root){
  'use strict';
  const W=root.WaveNext,{h}=W;

  /** Lo sfondo: parete a pannelli, barre di luce, pavimento lucido, alone dietro la scritta e ombra sotto le ruote (variabili `--feet --fx --fl --fa`). */
  const garage=()=>h('div.garage',h('i.g__wall'),h('i.g__halo'),h('i.g__bar.g__bar--t'),h('i.g__bar.g__bar--l'),h('i.g__bar.g__bar--r'),
    h('i.g__floor'),h('i.g__base'),h('i.g__pool'),h('i.g__contact'));

  /** Misura di dove poggia l'auto sul pavimento (dai pixel del canvas 3D). */
  function rig(){
    let seen=null,seenAt=0;
    /** Da chiamare subito dopo un render (onFrame), quando il buffer del canvas è ancora leggibile: sagoma opaca, centro, larghezza e inclinazione delle ruote. */
    function measure(canvas){
      const now=performance.now();if(now-seenAt<140||!canvas.width||!canvas.height)return;seenAt=now;
      const tw=200,th=Math.max(8,Math.round(tw*canvas.height/canvas.width));
      try{
        const c=measure.c||(measure.c=document.createElement('canvas'));c.width=tw;c.height=th;const x=c.getContext('2d',{willReadFrequently:true});x.clearRect(0,0,tw,th);x.drawImage(canvas,0,0,tw,th);
        const d=x.getImageData(0,0,tw,th).data;let minX=tw,maxX=-1,minY=th,maxY=-1;
        for(let j=0;j<th;j++)for(let i=0;i<tw;i++){const k=(j*tw+i)*4;if(d[k+3]>235){if(i<minX)minX=i;if(i>maxX)maxX=i;if(j<minY)minY=j;if(j>maxY)maxY=j;}}
        if(maxX<0||maxY-minY<6)return;
        const colBottom=(from,to)=>{let m=-1;for(let i=from;i<to;i++)for(let j=th-1;j>=0;j--)if(d[(j*tw+i)*4+3]>235){if(j>m)m=j;break;}return m;},
          w=maxX-minX+1,yl=colBottom(minX,minX+Math.max(2,Math.round(w/3))),yr=colBottom(maxX-Math.max(2,Math.round(w/3)),maxX+1);
        seen={cx:(minX+maxX+1)/2/tw,bottom:(maxY+1)/th,top:minY/th,w:w/tw,yl:yl/th,yr:yr/th};
      }catch{/* canvas non leggibile: resta l'ultima misura, senza riflesso */}
    }
    /** Dove poggia l'auto rispetto a `host` (px): centro, larghezza dell'impronta e inclinazione. */
    function contact(host,canvas){
      if(!seen||!canvas)return null;
      const r=canvas.getBoundingClientRect(),h0=host.getBoundingClientRect();if(!r.width||!h0.height)return null;
      const carH=(seen.bottom-seen.top)*r.height,bw=seen.w*r.width,ox=r.left-h0.left,oy=r.top-h0.top,
        yl=seen.yl*r.height,yr=seen.yr*r.height,angle=Math.atan2(yr-yl,Math.max(1,bw*.66))*180/Math.PI;
      return {x:ox+seen.cx*r.width,y:oy+seen.bottom*r.height-carH*.075,len:bw*1.08,angle};
    }
    return {measure,contact};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{scenes:{garage,rig}});
})(globalThis);
