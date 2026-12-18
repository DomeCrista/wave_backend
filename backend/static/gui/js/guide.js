/* Guida: ricerca locale tra i termini. Nessuna richiesta di rete, nessun dato di telemetria. */
(function(root){
  'use strict';
  const normalize=value=>String(value).toLocaleLowerCase('it').normalize('NFD').replace(/[̀-ͯ]/g,'');
  function filter(query,items,groups,sections){
    const needle=normalize(query).trim();
    let shown=0;
    for(const item of items){
      const match=!needle||normalize(item.textContent).includes(needle);
      item.hidden=!match;if(match)shown++;
    }
    for(const group of groups)group.hidden=!!needle&&![...group.querySelectorAll('[data-guide-term],tbody tr')].some(item=>!item.hidden);
    for(const section of sections)section.hidden=!!needle&&![...section.querySelectorAll('[data-guide-term],tbody tr')].some(item=>!item.hidden);
    return shown;
  }
  root.WaveGuide={normalize,filter};
  if(typeof module==='object'&&module.exports)module.exports=root.WaveGuide;
  if(typeof document==='undefined')return;
  const input=document.getElementById('guide-search'),status=document.getElementById('guide-search-status');
  if(!input)return;
  const items=[...document.querySelectorAll('[data-guide-term],.guide-table tbody tr')],
    groups=[...document.querySelectorAll('[data-guide-group]')],sections=[...document.querySelectorAll('[data-guide-section]')];
  const run=()=>{
    const query=input.value,shown=filter(query,items,groups,sections);
    status.textContent=query.trim()?(shown?`${shown} ${shown===1?'voce trovata':'voci trovate'}`:'Nessuna voce corrisponde alla ricerca.'):'';
  };
  input.addEventListener('input',run);
})(globalThis);
