/* Caricamento e movimento condivisi: skeleton dei componenti e animazione di tutti i grafici (WI-141, ADR-0128).
   Caricato su ogni pagina dopo Chart.js. Rispetta «riduci movimento» del sistema. */
(function(root){
  'use strict';
  /** Chart.js animation option: a short ease-out entrance and smooth data changes, none when the user asked for less motion. */
  const chartAnimation=reduced=>reduced?false:{duration:700,easing:'easeOutQuart'};
  const prefersReduced=()=>!!(root.matchMedia&&root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  /** Sizes of the skeleton lines the template defines (skeleton-line--sm|md|lg). */
  const SIZES=['sm','md','lg'];
  const api={chartAnimation,SIZES};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}
  if(root.Chart&&root.Chart.defaults)root.Chart.defaults.animation=chartAnimation(prefersReduced());

  const node=(tag,classes)=>{const n=document.createElement(tag);n.className=classes;n.setAttribute('aria-hidden','true');return n;};
  const line=size=>node('span',`skeleton-line${SIZES.includes(size)?' skeleton-line--'+size:''}`);
  const block=extra=>node('span',`skeleton-block${extra?' '+extra:''}`);
  /** `count` skeleton rows put in `container` until the real rows replace them (a table body gets table rows). */
  function rows(container,count=3){
    if(!container)return;
    const table=container.tagName==='TBODY';
    container.replaceChildren(...Array.from({length:count},()=>{
      const row=node(table?'tr':container.tagName==='UL'||container.tagName==='OL'?'li':'div','skeleton-row'),cell=table?document.createElement('td'):row;
      if(table){cell.colSpan=12;row.append(cell);}
      cell.append(line('lg'),line('md'));
      return row;
    }));
    container.setAttribute('aria-busy','true');
    setTimeout(()=>{if(container.getAttribute('aria-busy')==='true'&&container.querySelector(':scope > .skeleton-row')){container.replaceChildren();container.removeAttribute('aria-busy');}},20000);   // a request that never answers must not shimmer forever
  }
  const rowsDone=container=>{if(container)container.removeAttribute('aria-busy');};
  /** A KPI card waiting for its numbers: two skeleton lines in place of the value and the note. */
  function kpi(valueNode,noteNode){
    if(valueNode)valueNode.replaceChildren(line('lg'));
    if(noteNode)noteNode.replaceChildren(line('md'));
  }
  /** A shimmer over a chart's canvas until the first data arrives. */
  function chart(canvas){
    const host=canvas&&canvas.parentElement;
    if(!host||host.querySelector(':scope > .chart-skeleton'))return;
    host.classList.add('has-chart-skeleton');
    host.append(block('chart-skeleton'));
  }
  function chartDone(canvas){
    const host=canvas&&canvas.parentElement;
    if(!host)return;
    host.classList.remove('has-chart-skeleton');
    host.querySelector(':scope > .chart-skeleton')?.remove();
  }
  /** Skeletons on every chart canvas matching `selector` (default: the chart panels of the page). */
  const armCharts=(selector='.ai-chart canvas, .costs-chart canvas, .sys-chart canvas, .coach-chart canvas')=>document.querySelectorAll(selector).forEach(chart);
  /** Lists and table bodies that declare `data-skeleton-rows="N"` start with N skeleton rows. */
  const armLists=()=>document.querySelectorAll('[data-skeleton-rows]').forEach(el=>rows(el,Number(el.dataset.skeletonRows)||3));
  root.WaveLoading=Object.assign({line,block,rows,rowsDone,kpi,chart,chartDone,armCharts,armLists,prefersReduced},api);
  const arm=()=>{armCharts();armLists();};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',arm);else arm();
})(globalThis);
