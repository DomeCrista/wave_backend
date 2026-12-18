/* Main chart uses original samples; widget curves may reconstruct missing spans. */
(function(root){
  'use strict';
  function series(records,select,limit=120){
    const rows=[],points=[];
    for(const r of records.slice(-Math.max(10,Math.min(600,Number.isInteger(limit)?limit:120)))){
      const m=select(r),valid=m?.quality===1&&Number.isFinite(m.value)&&Number.isFinite(r.received_at_ms)&&
        Number.isFinite(m.age_ms)&&m.age_ms>=0&&m.age_ms<(m.ttl_ms??2000);
      const value=valid?m.value:null;
      if(Number.isFinite(r.received_at_ms)){
        if(r._gap)points.push({x:r.received_at_ms,y:null});
        points.push({x:r.received_at_ms,y:value,relation:m?.relation});
      }
      rows.push({time:r.received_at_ms,value,gap:!!r._gap,quality:m?.quality??0,relation:m?.relation});
    }
    return {points,rows,count:rows.filter(r=>r.value!==null).length};
  }
  function continuous(points){
    const result=points.filter((p,i)=>!(i===0&&p.y===null&&points[i+1]?.x===p.x&&points[i+1]?.y!==null))
      .map(p=>({...p,reconstructed:p.y===null}));
    const valid=result.map((p,i)=>p.y!==null?i:-1).filter(i=>i>=0);
    if(!valid.length)return result;
    let left=0;
    for(let i=0;i<result.length;i++){
      if(!result[i].reconstructed)continue;
      while(left+1<valid.length&&valid[left+1]<i)left++;
      const before=valid[left]<i?result[valid[left]]:null;
      const after=result[valid.find(index=>index>i)];
      if(before&&after&&after.x>before.x){
        const previous=result[valid[left-1]],next=result[valid[left+2]],h=after.x-before.x,d=(after.y-before.y)/h;
        const slope=(a,b,ha,hb)=>a*b>0?(3*(ha+hb))/((2*hb+ha)/a+(hb+2*ha)/b):0;
        const m0=previous&&before.x>previous.x?slope((before.y-previous.y)/(before.x-previous.x),d,before.x-previous.x,h):0;
        const m1=next&&next.x>after.x?slope(d,(next.y-after.y)/(next.x-after.x),h,next.x-after.x):0;
        const t=Math.max(0,Math.min(1,(result[i].x-before.x)/h)),t2=t*t,t3=t2*t;
        result[i].y=(2*t3-3*t2+1)*before.y+(t3-2*t2+t)*h*m0+(-2*t3+3*t2)*after.y+(t3-t2)*h*m1;
      }else result[i].y=(before||after).y;
    }
    return result;
  }
  class LiveChart {
    constructor(canvas,ChartClass=root.Chart){this.canvas=canvas;this.ChartClass=ChartClass;this.chart=null;}
    update(data,label){
      if(!this.ChartClass||!this.canvas)return false;
      if(!this.chart)this.chart=new this.ChartClass(this.canvas,{type:'line',data:{datasets:[{
        label,data:[],borderColor:'#4272d7',backgroundColor:'#eaf0fc',borderWidth:2,
        pointRadius:2,spanGaps:false,tension:0
      }]},options:{responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        plugins:{legend:{display:false}},scales:{x:{type:'linear',ticks:{maxTicksLimit:4,
          callback:v=>new Date(v).toLocaleTimeString('it-IT')}},y:{title:{display:true,text:label}}}}});
      this.chart.data.datasets[0].data=data.points;
      this.chart.data.datasets[0].label=label;
      this.chart.options.scales.y.title.text=label;
      this.chart.update('none');return true;
    }
    destroy(){this.chart?.destroy();this.chart=null;}
  }
  // Adapted from CoolAdmin kpiSparkline: hidden axes and accent area fill.
  class Sparkline extends LiveChart {
    constructor(canvas,color,stepped=false,ChartClass=root.Chart){super(canvas,ChartClass);this.color=color;this.stepped=stepped;}
    update(data,label){
      if(!this.ChartClass||!this.canvas)return false;
      if(!this.chart)this.chart=new this.ChartClass(this.canvas,{type:'line',data:{datasets:[{
        data:[],label,borderColor:this.color,borderWidth:2,pointRadius:0,pointHoverRadius:3,
        spanGaps:true,tension:.35,cubicInterpolationMode:'monotone',stepped:false,fill:'start',
        segment:{borderColor:context=>{
          const from=context.p0.raw?.reconstructed,to=context.p1.raw?.reconstructed;
          if(!from&&!to)return this.color;
          const gradient=context.chart.ctx.createLinearGradient(context.p0.x,0,context.p1.x,0);
          gradient.addColorStop(0,from?'#e55353':this.color);
          gradient.addColorStop(1,to?'#e55353':this.color);return gradient;
        }},
        backgroundColor:context=>{
          const {ctx,chartArea}=context.chart;
          if(!chartArea)return this.color+'22';
          const gradient=ctx.createLinearGradient(0,chartArea.top,0,chartArea.bottom);
          gradient.addColorStop(0,this.color+'38');gradient.addColorStop(1,this.color+'00');return gradient;
        }
      }]},options:{responsive:true,maintainAspectRatio:false,animation:false,parsing:false,
        plugins:{legend:{display:false},tooltip:{callbacks:{title:items=>items.length?new Date(items[0].parsed.x).toLocaleTimeString('it-IT'):'',
          label:item=>`${item.dataset.label}: ${item.raw.relation==='AT_LEAST'?'≥ ':item.raw.relation==='AT_MOST'?'≤ ':''}${item.formattedValue}${item.raw.reconstructed?' · ricostruito':''}`}}},
        scales:{x:{type:'linear',display:false},y:{display:false}}}});
      this.chart.data.datasets[0].data=continuous(data.points);this.chart.data.datasets[0].label=label;
      this.chart.data.datasets[0].pointRadius=data.count===1?2:0;
      this.chart.options.scales.x.min=data.points[0]?.x;
      this.chart.options.scales.x.max=data.points.at(-1)?.x;
      this.chart.update('none');return true;
    }
  }
  const api={series,continuous,LiveChart,Sparkline};root.WaveCharts=api;
  if(typeof module!=='undefined')module.exports=api;
})(globalThis);
