// Converts the user's OBJ of the 208 (2021) into the compact asset served to the Live and adapts it to their car,
// grey roof, GT black trim, facelift rear lamps (ADR-0095). The asset is tracked in the private repository:
// node gui/wave/build-car-model.mjs <model.obj> [output.bin] [--plate AB123CD]
// The plate number is personal: it lives only in the generated asset, never in the sources.
// Model axes: +z front, +x driver side (left-hand drive), y up, metres.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {MeshoptSimplifier} from 'meshoptimizer';

const here=path.dirname(fileURLToPath(import.meta.url));
const argv=process.argv.slice(2),plateAt=argv.indexOf('--plate'),plate=plateAt>=0?argv.splice(plateAt,2)[1]:null;
if(plate!==null&&!/^[A-Z]{2}\d{3}[A-Z]{2}$/.test(plate))throw Error('plate must look like AB123CD');
const [input,output=path.join(here,'../../backend/static/gui/models/car208.bin')]=argv;
if(!input)throw Error('usage: build-car-model.mjs <model.obj> [output.bin]');

const MATERIAL={Carro_Pintura:'paint',Carro_Vidros:'glass',Carro_Vidros_1:'lens',Carro_Vidro_R_:'lens',Carro_Metal_Preto:'black',Carro_Metal_Preto_1:'black',
  Carro_Plastico:'black',Carro_Plastico_1:'black',Carro_Cromado:'chrome',Carro_Refletor_Farol:'chrome',Carro_Refletor_Farol_1:'chrome',
  Carro_Refletor_Lanterna:'chrome',Carro_Refletor_Lanterna_1:'chrome',Carro_Espelhos:'chrome',Carro_Metal_Vermelho:'red',Carro_Metal_Vermelho_1:'red',
  Carro_Interno:'interior',Carro_Pneu1:'tyre',Carro_Roda:'rim',Carro_Roda_1:'rimDark',Carro_Freio:'rimDark',Carro_Freio_Disco:'rimDark'};
// Keep the shape: tyres are hugely over-tessellated, painted panels carry the look.
const DETAIL={paint:[1,0],glass:[1,0],lens:[.6,.0008],black:[.75,.0006],chrome:[.4,.0015],red:[.5,.0015],interior:[.3,.002],rim:[.3,.002],rimDark:[.25,.002]};
const B_PILLAR_Z=-.28;
// The owner's car, not the 2021 model: panoramic roof -> painted roof, GT gloss black mirrors and arch trims.
function adapted(group,cls) {
  if(/\bG_208_90_19\b/.test(group))return 'paint';
  if(cls==='paint'&&/\bGroup(5|22|7|24)\b/.test(group))return 'black';
  return cls;
}
// Lamps that light up get their own material. Left = +x (driver side, left-hand drive). The model's front is pre-facelift:
// its lamp elements are reused by position, as an approximation of the real optics.
function lamp(group,cls,raw,x,y,z) {
  const ax=Math.abs(x),turn=x>0?'turnL':'turnR';
  if(cls==='red'&&/\bMesh501\b/.test(group))return 'stopHigh';
  if(!/^Carro_Refletor_Farol/.test(raw))return cls;                          // never the mirror glass or the trim
  if(ax>.8&&y>.98&&y<1.05&&z>.42&&z<.66)return turn;                         // mirror repeater
  if(z>1.45&&y>.68&&y<.83) {
    if(ax>.725)return turn;                                                  // outer headlamp element
    if(ax<.58&&z>1.7)return 'lowBeam';                                       // inner projector
    if(ax>.6)return 'highBeam';                                              // claw elements
  }
  return cls;
}
// Dropped: pre-facelift tailgate lion and vertical lamp claws, whip antenna, and the tyres, whose mesh covers the
// rims and is 40% of the triangles (car208.js draws plain tyres).
function dropped(group,cls,x,y,z) {
  if(cls==='tyre')return true;
  if(cls!=='paint'&&y>1.33&&Math.abs(x)<.55&&z>-.9&&z<.26&&!/\bMesh170\b/.test(group))return true; // panoramic roof frame
  if(/\bMesh3\b/.test(group)&&/\bG_208_90_4\b/.test(group))return true;
  if(/\bG_208_90_9\b/.test(group))return true;
  if(cls==='red'&&/\bGroup(14|31)\b/.test(group))return true;
  return /\bMesh170\b/.test(group)&&y>1.475;
}

function partOf(group,x,y,z) {
  const ax=Math.abs(x),wheel=/\broda[1-4]\b/.test(group);
  if(wheel)return 'body';
  const side=/\blado1\b/.test(group)?'driver':/\blado2\b/.test(group)?'passenger':null;
  if(side) {
    const rear=side==='driver'?'rearLeft':'rearRight',front=side;
    if(/\bGroup(3|20)\b/.test(group))return front;
    if(/\bGroup(4|21)\b/.test(group))return rear;
    if(/\bGroup(5|22|6|23|8|25)\b/.test(group))return z>B_PILLAR_Z?front:rear;
    if(ax>.74&&y>.98&&y<1.12&&z>.4&&z<.66)return front;           // mirror glass and housing
    if(ax>.79&&y>.76&&y<.86)return z>-.26&&z<.06?front:z>-1.03&&z<-.72?rear:'body'; // handles
    return 'body';
  }
  return 'body';
}
function isTailgate(group,material,x,y,z) {
  if(material==='interior'||/\bMesh555\b/.test(group)||/\blado[12]\b/.test(group)||/\broda[1-4]\b/.test(group))return false;
  if(Math.abs(y)<.63||z>-1.25||Math.abs(x)>.56)return false;
  // The fin and the fixed lamp lenses stay on the body.
  return !/\bMesh(170|567|568)\b/.test(group);
}

const v=[],n=[],faces=[],buckets=new Map(),lampLens=[];
// Splits a triangle on an axis plane, adding interpolated vertices, so a panel's edge follows the plane exactly.
function clip(tri,axis,value) {
  const side=([vi])=>v[vi*3+axis]-value;
  const d=tri.map(side);
  if(d.every(x=>x>=0)||d.every(x=>x<=0))return [tri];
  const mix=(a,b,t)=>{
    const vi=v.length/3;for(let k=0;k<3;k++)v.push(v[a[0]*3+k]+(v[b[0]*3+k]-v[a[0]*3+k])*t);
    let ni=a[1];if(a[1]>=0&&b[1]>=0){ni=n.length/3;const m=[0,1,2].map(k=>n[a[1]*3+k]+(n[b[1]*3+k]-n[a[1]*3+k])*t),l=Math.hypot(...m)||1;n.push(m[0]/l,m[1]/l,m[2]/l);}
    return [vi,ni];
  };
  const above=[],below=[];
  for(let i=0;i<3;i++) {
    const a=tri[i],b=tri[(i+1)%3],da=d[i],db=d[(i+1)%3];
    (da>=0?above:below).push(a);
    if(da>0&&db<0||da<0&&db>0){const m=mix(a,b,da/(da-db));above.push(m);below.push(m);}
  }
  const fan=p=>p.slice(1,-1).map((_,i)=>[p[0],p[i+1],p[i+2]]);
  return [...fan(above),...fan(below)];
}
let group='',material='';
const text=fs.readFileSync(input,'utf8');
let start=0;
while(start<text.length) {
  let end=text.indexOf('\n',start);if(end<0)end=text.length;
  const line=text.slice(start,end).trim();start=end+1;
  if(line.startsWith('v ')){const a=line.split(/\s+/);v.push(+a[1],+a[2],+a[3]);}
  else if(line.startsWith('vn ')){const a=line.split(/\s+/);n.push(+a[1],+a[2],+a[3]);}
  else if(line.startsWith('o ')||line.startsWith('g '))group=line.slice(2);
  else if(line.startsWith('usemtl '))material=line.slice(7).trim();
  else if(line.startsWith('f ')) {
    const corners=line.split(/\s+/).slice(1).map(t=>{const p=t.split('/');const fix=(s,len)=>{const i=+s;return i>0?i-1:len+i;};return [fix(p[0],v.length/3),p[2]?fix(p[2],n.length/3):-1];});
    const base=MATERIAL[material];if(!base)throw Error('unmapped material '+material);
    faces.push({group,cls:adapted(group,base),raw:material,corners});
  }
}
// Second pass: clipping appends vertices, which must not shift the indices of OBJ lines still to be read.
for(const {group,cls,raw,corners} of faces) {
    const pieces=[];
    for(let i=1;i<corners.length-1;i++)pieces.push([corners[0],corners[i],corners[i+1]]);
    const door=/\bGroup(5|22|6|23|8|25)\b/.test(group),rearEnd=!/\blado[12]\b|\broda[1-4]\b/.test(group)&&cls!=='interior';
    const cut=door?pieces.flatMap(t=>clip(t,2,B_PILLAR_Z)):rearEnd?pieces.flatMap(t=>{
      // Only the band crossing the tailgate edge is cut: clipping the whole body would only add triangles.
      const cz=(v[t[0][0]*3+2]+v[t[1][0]*3+2]+v[t[2][0]*3+2])/3,cy=(v[t[0][0]*3+1]+v[t[1][0]*3+1]+v[t[2][0]*3+1])/3;
      return cz<-1.25&&cy>.63&&!/\bMesh(555|567|568)\b/.test(group)?clip(t,0,.56).flatMap(q=>clip(q,0,-.56)):[t];
    }):pieces;
    for(const tri of cut) {
      const c=[0,1,2].map(k=>tri.reduce((t,[vi])=>t+v[vi*3+k],0)/3);
      if(dropped(group,cls,...c))continue;
      if(/\bMesh567\b/.test(group))lampLens.push(...tri.map(([vi])=>[v[vi*3],v[vi*3+1],v[vi*3+2]]));
      const part=isTailgate(group,cls,...c)?'trunk':partOf(group,...c);
      const key=part+'/'+lamp(group,cls,raw,...c);
      if(!buckets.has(key))buckets.set(key,[]);
      buckets.get(key).push(...tri);
    }
}
// Facelift signature: three horizontal bars following the outer surface of each lamp lens.
function addLampBars() {
  const add=(px,py,pz)=>{v.push(px,py,pz);return v.length/3-1;};
  const normal=(()=>{n.push(0,.1,-1);return n.length/3-1;})();
  const bucket=name=>{if(!buckets.has(name))buckets.set(name,[]);return buckets.get(name);};
  for(const sign of [1,-1])for(const level of [.897,.918,.942,.966]) {
    const corners=bucket(level<.9?(sign>0?'body/turnL':'body/turnR'):'body/tailBar');
    const line=[];
    for(let x=.535;x<=.725;x+=.012) {
      const near=lampLens.filter(p=>Math.abs(p[0]-x)<.012&&Math.abs(p[1]-level)<.012);
      if(near.length)line.push([x,level,Math.min(...near.map(p=>p[2]))-.004]);
    }
    for(let i=0;i<line.length-1;i++) {
      const [a,b]=[line[i],line[i+1]],h=.0055;
      const q=[add(sign*a[0],a[1]-h,a[2]),add(sign*b[0],b[1]-h,b[2]),add(sign*b[0],b[1]+h,b[2]),add(sign*a[0],a[1]+h,a[2])];
      corners.push([q[0],normal],[q[1],normal],[q[2],normal],[q[0],normal],[q[2],normal],[q[3],normal]);
    }
  }
}
addLampBars();
await MeshoptSimplifier.ready;
const parts=[],chunks=[];let offset=0,totalTris=0,sourceTris=0;
const pushChunk=typed=>{const bytes=Buffer.from(typed.buffer,typed.byteOffset,typed.byteLength),pad=(4-bytes.length%4)%4;chunks.push(bytes,Buffer.alloc(pad));const at=offset;offset+=bytes.length+pad;return at;};
const bound={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]};
for(let i=0;i<v.length;i+=3)for(let k=0;k<3;k++){bound.min[k]=Math.min(bound.min[k],v[i+k]);bound.max[k]=Math.max(bound.max[k],v[i+k]);}
const scale=bound.max.map((m,k)=>(m-bound.min[k])||1);
for(const [key,corners] of buckets) {
  const [part,cls]=key.split('/'),map=new Map(),pos=[],nor=[],index=new Uint32Array(corners.length);
  corners.forEach(([vi,ni],i)=>{
    const id=vi*1e7+ni+1;let at=map.get(id);
    if(at===undefined){at=pos.length/3;map.set(id,at);pos.push(v[vi*3],v[vi*3+1],v[vi*3+2]);nor.push(ni<0?0:n[ni*3],ni<0?1:n[ni*3+1],ni<0?0:n[ni*3+2]);}
    index[i]=at;
  });
  sourceTris+=corners.length/3;
  const [ratio,error]=DETAIL[cls]||[1,0],target=Math.max(3,Math.floor(corners.length*ratio/3)*3);
  const simple=ratio>=1?index:MeshoptSimplifier.simplify(index,new Float32Array(pos),3,target,error,['LockBorder'])[0];
  const used=new Map(),qp=[],qn=[],qi=new Uint32Array(simple.length);
  simple.forEach((vi,i)=>{let at=used.get(vi);if(at===undefined){at=qp.length/3;used.set(vi,at);
    for(let k=0;k<3;k++){qp.push(Math.round((pos[vi*3+k]-bound.min[k])/scale[k]*65535));qn.push(Math.round(nor[vi*3+k]*32767));}}qi[i]=at;});
  totalTris+=simple.length/3;
  parts.push({part,material:cls,vertices:qp.length/3,indices:qi.length,position:pushChunk(Uint16Array.from(qp)),normal:pushChunk(Int16Array.from(qn)),index:pushChunk(qi)});
}
const header=Buffer.from(JSON.stringify({version:1,min:bound.min,scale,plate,parts}));
const prefix=Buffer.alloc(8);prefix.writeUInt32LE(0x38303243,0);prefix.writeUInt32LE(header.length,4);
const padHeader=Buffer.alloc((4-(8+header.length)%4)%4,32);
fs.mkdirSync(path.dirname(output),{recursive:true});
fs.writeFileSync(output,Buffer.concat([prefix,header,padHeader,...chunks]));
const summary={};for(const p of parts)summary[p.part]=(summary[p.part]||0)+p.indices/3;
console.log(`triangles ${sourceTris} -> ${totalTris}; ${(fs.statSync(output).size/1048576).toFixed(2)} MB; bbox`,bound.min,bound.max);
console.log(summary);
