/* Tema chiaro/scuro: caricato nell'<head> (senza defer) per evitare il lampo di colore. Scelta in localStorage: auto | light | dark.
   «auto» = scuro la sera e la notte (DARK_FROM–DARK_TO, ora locale). Le pagine reagiscono all'evento `wave:theme`. */
(function(root){
  'use strict';
  const KEY='wave-theme',MODES=['auto','light','dark'],DARK_FROM=19,DARK_TO=7;
  const resolve=(mode,date=new Date())=>mode==='dark'||mode==='light'?mode:(date.getHours()>=DARK_FROM||date.getHours()<DARK_TO?'dark':'light');
  /** Phone opening the Live page → the webapp (WI-145), unless the user chose the full site («?desktop=1», remembered). */
  function mobileTarget(loc,phone,remembered){
    const params=new URLSearchParams(loc.search||'');
    if(params.get('desktop')==='1')return {redirect:null,remember:true};
    if(!phone||remembered||!['/','/live'].includes(loc.pathname))return {redirect:null,remember:false};
    return {redirect:'/app'+(loc.hash||''),remember:false};
  }
  const api={KEY,MODES,DARK_FROM,DARK_TO,resolve,mobileTarget};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}
  try{
    const phone=!!root.matchMedia?.('(max-width: 820px) and (pointer: coarse)').matches;
    const target=mobileTarget(root.location,phone,localStorage.getItem('wave-desktop')==='1');
    if(target.remember)localStorage.setItem('wave-desktop','1');
    if(target.redirect){root.location.replace(target.redirect);return;}
  }catch{/* senza storage resta il sito completo */}
  const mode=()=>{try{const v=localStorage.getItem(KEY);return MODES.includes(v)?v:'auto';}catch{return 'auto';}};
  function chart(){
    const C=root.Chart;if(!C||!C.defaults)return;
    const dark=document.documentElement.dataset.theme==='dark';
    C.defaults.color=dark?'#c3cddf':'#475569';C.defaults.borderColor=dark?'rgba(148,163,184,.18)':'rgba(0,0,0,.1)';
    for(const c of Object.values(C.instances||{})){try{c.update('none');}catch{/* grafico distrutto */}}
  }
  function apply(){
    const theme=resolve(mode()),el=document.documentElement,changed=el.dataset.theme!==theme;
    el.dataset.theme=theme;el.setAttribute('data-bs-theme',theme);el.style.colorScheme=theme;
    if(changed){chart();document.dispatchEvent(new CustomEvent('wave:theme',{detail:{theme,mode:mode()}}));}
  }
  api.mode=mode;api.apply=apply;
  api.set=value=>{if(!MODES.includes(value))return;try{localStorage.setItem(KEY,value);}catch{/* storage non disponibile */}apply();};
  root.WaveTheme=api;
  apply();
  // Chart.js si carica dopo (defer): appena esiste si imposta il colore dei testi, prima che le pagine creino i grafici.
  if(!root.Chart){
    Object.defineProperty(root,'Chart',{configurable:true,enumerable:true,get(){return undefined;},set(v){Object.defineProperty(root,'Chart',{value:v,writable:true,configurable:true,enumerable:true});chart();}});
  }
  setInterval(apply,60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)apply();});
  document.addEventListener('DOMContentLoaded',()=>{
    for(const input of document.querySelectorAll('input[name="theme-mode"]')){
      input.checked=input.value===mode();
      input.addEventListener('change',()=>{if(input.checked)api.set(input.value);});
    }
  });
})(globalThis);
