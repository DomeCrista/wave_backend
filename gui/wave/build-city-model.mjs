// Converts the LowPoly_City_01 kit (3dModel/, not in the repository) into the compact asset of the 3D scene's surroundings (GUI-052):
// node gui/wave/build-city-model.mjs <LowPoly_City_01obj.obj> <color_256x256.jpg> [outDir] [--preview]
// Every kept object becomes one entry: positions quantized in its own box, normals, palette UVs (one shared colour atlas), base on y = 0,
// centred in x/z and turned so its street side faces +z. --preview keeps one copy of every object of the kit, unturned, to look at them.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {MeshoptSimplifier} from 'meshoptimizer';
import {CATALOG} from './src/city-catalog.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const argv=process.argv.slice(2),preview=argv.includes('--preview');
const [input,palette,outDir=path.join(here,'../../backend/static/gui/models')]=argv.filter(a=>!a.startsWith('--'));
if(!input||!palette)throw Error('usage: build-city-model.mjs <kit.obj> <palette.jpg> [outDir] [--preview]');
const MAX_TRIANGLES=6000;

const v=[],t=[],n=[],objects=[];let current=null;
const text=fs.readFileSync(input,'utf8');
for(let start=0;start<text.length;) {
  let end=text.indexOf('\n',start);if(end<0)end=text.length;
  const line=text.slice(start,end);start=end+1;
  const a=line.charCodeAt(0),b=line.charCodeAt(1);
  if(a===118&&b===32){const p=line.trim().split(/\s+/);v.push(+p[1],+p[2],+p[3]);}
  else if(a===118&&b===116){const p=line.trim().split(/\s+/);t.push(+p[1],+p[2]);}
  else if(a===118&&b===110){const p=line.trim().split(/\s+/);n.push(+p[1],+p[2],+p[3]);}
  else if(a===111&&b===32){current={name:line.slice(2).trim(),faces:[]};objects.push(current);}
  else if(a===102&&b===32) {
    const c=line.trim().split(/\s+/).slice(1).map(s=>{const q=s.split('/');const fix=(x,len)=>{const i=+x;return i>0?i-1:len+i;};
      return [fix(q[0],v.length/3),q[1]?fix(q[1],t.length/2):-1,q[2]?fix(q[2],n.length/3):-1];});
    for(let i=1;i<c.length-1;i++)current.faces.push(c[0],c[i],c[i+1]);
  }
}
// Kit names carry Blender suffixes: "house_05_Object137_Mesh.170" -> "house_05". The first object of each base name is the one kept.
const baseName=name=>name.replace(/_(Cube|Object|Box|Line|Rectangle|Cylinder|Plane|Mesh|Circle|Sphere|Text)[\d.]*.*$/,'').replace(/\.\d+$/,'');
const byBase=new Map();for(const o of objects){const k=baseName(o.name);if(!byBase.has(k))byBase.set(k,o);}
const chosen=preview?[...byBase].map(([id,o])=>({id,source:id,o,kind:'preview',front:'+z'})):CATALOG.map(entry=>{
  const o=byBase.get(entry.source);if(!o)throw Error('missing object '+entry.source);return {...entry,o};
});

// Splits every triangle of an indexed mesh on the planes axis = k * step, adding interpolated vertices (position, normal, uv). In place.
function sliceAll(pos,nor,uv,index,axis,step) {
  const mix=(a,b,t)=>{const at=pos.length/3;for(let c=0;c<3;c++){pos.push(pos[a*3+c]+(pos[b*3+c]-pos[a*3+c])*t);nor.push(nor[a*3+c]+(nor[b*3+c]-nor[a*3+c])*t);}
    for(let c=0;c<2;c++)uv.push(uv[a*2+c]+(uv[b*2+c]-uv[a*2+c])*t);return at;};
  const cut=(tri,value)=>{
    const d=tri.map(i=>pos[i*3+axis]-value);
    if(d.every(x=>x>=-1e-6)||d.every(x=>x<=1e-6))return [tri];
    const above=[],below=[];
    for(let i=0;i<3;i++){const a=tri[i],b=tri[(i+1)%3],da=d[i],db=d[(i+1)%3];(da>=0?above:below).push(a);if(da>0&&db<0||da<0&&db>0){const m=mix(a,b,da/(da-db));above.push(m);below.push(m);}}
    const fan=p=>p.slice(1,-1).map((_,i)=>[p[0],p[i+1],p[i+2]]);
    return [...fan(above),...fan(below)];
  };
  let tris=[];for(let i=0;i<index.length;i+=3)tris.push([index[i],index[i+1],index[i+2]]);
  let lo=Infinity,hi=-Infinity;for(let i=0;i<pos.length;i+=3){lo=Math.min(lo,pos[i+axis]);hi=Math.max(hi,pos[i+axis]);}
  for(let v=Math.ceil(lo/step)*step;v<hi;v+=step)tris=tris.flatMap(t=>cut(t,v));
  index.length=0;for(const t of tris)index.push(...t);
}
// Turn so that the street side faces +z: a quarter turn per step about y.
const TURN={'+z':0,'+x':1,'-z':2,'-x':3};
const turn=(x,z,k)=>{for(let i=0;i<k;i++)[x,z]=[z,-x];return [x,z];};
await MeshoptSimplifier.ready;
const entries=[],chunks=[];let offset=0,total=0;
const pushChunk=typed=>{const bytes=Buffer.from(typed.buffer,typed.byteOffset,typed.byteLength),pad=(4-bytes.length%4)%4;chunks.push(bytes,Buffer.alloc(pad));const at=offset;offset+=bytes.length+pad;return at;};
for(const entry of chosen) {
  const {o}=entry,k=TURN[entry.front];if(k===undefined)throw Error('bad front '+entry.front);
  const map=new Map(),pos=[],nor=[],uv=[],index=[];
  for(const [vi,ti,ni] of o.faces) {
    const key=`${vi}/${ti}/${ni}`;let at=map.get(key);
    if(at===undefined){
      at=pos.length/3;map.set(key,at);
      const [x,z]=turn(v[vi*3],v[vi*3+2],k),[nx,nz]=ni<0?[0,0]:turn(n[ni*3],n[ni*3+2],k);
      pos.push(x,v[vi*3+1],z);nor.push(nx,ni<0?1:n[ni*3+1],nz);uv.push(ti<0?0:t[ti*2],ti<0?0:t[ti*2+1]);
    }
    index.push(at);
  }
  // The scene bends every vertex onto the road's curve: a road piece made of a few large triangles would bend as a broken line next to the camera's
  // smooth lines. Cut into strips of 2 m along the road and 3 m across.
  if(entry.kind==='road')for(const [axis,step] of [[2,2],[0,3]])sliceAll(pos,nor,uv,index,axis,step);
  let idx=Uint32Array.from(index);
  const cap=entry.max||MAX_TRIANGLES;
  // Colours live in the UVs: the simplifier must not slide a corner across two palette cells. A looser error only when the strict pass is not enough.
  for(const error of [.01,.03,.08])if(idx.length/3>cap)idx=MeshoptSimplifier.simplifyWithAttributes(idx,new Float32Array(pos),3,new Float32Array(uv),2,[4,4],null,cap*3,error,['Prune'])[0];
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const vi of idx)for(let c=0;c<3;c++){min[c]=Math.min(min[c],pos[vi*3+c]);max[c]=Math.max(max[c],pos[vi*3+c]);}
  // Base on the ground, centred: the scene places an asset by the middle of its footprint. Road pieces are 0.1 m thick slabs with the
  // markings 1 cm above: their asphalt goes to y = 0, where the car's wheels are.
  const lift=entry.kind==='road'?max[1]-.011:min[1];
  const centre=[(min[0]+max[0])/2,lift,(min[2]+max[2])/2],size=max.map((m,c)=>m-min[c]),scale=size.map(s=>s||1);
  const used=new Map(),qp=[],qn=[],qt=[],qi=[];
  for(const vi of idx){let at=used.get(vi);if(at===undefined){at=qp.length/3;used.set(vi,at);
    for(let c=0;c<3;c++){qp.push(Math.round((pos[vi*3+c]-min[c])/scale[c]*65535));qn.push(Math.round(Math.max(-1,Math.min(1,nor[vi*3+c]))*127));}
    qn.push(0);for(let c=0;c<2;c++)qt.push(Math.round(Math.max(0,Math.min(1,uv[vi*2+c]))*65535));}qi.push(at);}
  const wide=qp.length/3>65535;
  total+=qi.length/3;
  const {o:_,...meta}=entry;
  delete meta.source;delete meta.max;
  entries.push({...meta,size:size.map(s=>+s.toFixed(3)),min:min.map((m,c)=>+(m-centre[c]).toFixed(3)),
    vertices:qp.length/3,indices:qi.length,wide,position:pushChunk(Uint16Array.from(qp)),normal:pushChunk(Int8Array.from(qn)),uv:pushChunk(Uint16Array.from(qt)),index:pushChunk(wide?Uint32Array.from(qi):Uint16Array.from(qi))});
}
const header=Buffer.from(JSON.stringify({version:1,palette:'city-palette.jpg',assets:entries}));
const prefix=Buffer.alloc(8);prefix.writeUInt32LE(0x59544943,0);prefix.writeUInt32LE(header.length,4); // "CITY"
const padHeader=Buffer.alloc((4-(8+header.length)%4)%4,32);
fs.mkdirSync(outDir,{recursive:true});
const output=path.join(outDir,preview?'city-preview.bin':'city.bin');
fs.writeFileSync(output,Buffer.concat([prefix,header,padHeader,...chunks]));
fs.copyFileSync(palette,path.join(outDir,'city-palette.jpg'));
console.log(`${entries.length} assets, ${total} triangles, ${(fs.statSync(output).size/1048576).toFixed(2)} MB -> ${output}`);
