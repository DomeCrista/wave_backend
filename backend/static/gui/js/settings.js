/* Pagina Impostazioni: per ora le preferenze di rifornimenti e costi (WI-135). Dati da /api/costs/settings. */
(function(root){
  'use strict';
  const $=id=>document.getElementById(id);
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const when=ms=>ms?new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
  let defaults=null,poll=0;

  // Impostazioni del backend -> valori dei campi, e ritorno: funzioni pure per i test.
  const toForm=s=>({auto:s.auto_detect,threshold:s.threshold_l,settle:s.settle_ms,radius:s.radius_m,fuel:s.fuel,self:s.self_service?'self':'served'});
  const fromForm=f=>({auto_detect:!!f.auto,threshold_l:Number(f.threshold),settle_ms:Number(f.settle),radius_m:Number(f.radius),fuel:f.fuel,self_service:f.self==='self'});
  const api={toForm,fromForm};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}

  async function request(url,options){
    const response=await fetch(url,{cache:'no-store',...options});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(body.message||body.error||`Errore ${response.status}`);
    return body;
  }
  function say(text,error){const box=$('settings-message');box.hidden=!text;box.textContent=text||'';box.classList.toggle('is-error',!!error);}
  function fill(s){const f=toForm(s);$('set-auto').checked=f.auto;$('set-threshold').value=f.threshold;$('set-settle').value=f.settle;$('set-radius').value=f.radius;$('set-fuel').value=f.fuel;$('set-self').value=f.self;}
  function render(data){
    defaults=data.defaults;
    const r=data.ranges,fuel=$('set-fuel');
    if(!fuel.options.length)fuel.append(...Object.entries(data.fuels).map(([id,label])=>new Option(label,id)));
    for(const [id,key,unit] of [['set-threshold','threshold_l',''],['set-settle','settle_ms',''],['set-radius','radius_m','']]){
      $(id).min=r[key][0];$(id).max=r[key][1];
    }
    $('set-threshold-hint').textContent=`Da ${r.threshold_l[0]} a ${r.threshold_l[1]} L. Il galleggiante in marcia si muove fino a circa 1,5 L: sotto i 2 L si rischiano falsi rifornimenti.`;
    $('set-radius-hint').textContent=`Da ${r.radius_m[0]} a ${r.radius_m[1]} m. Il GPS fermo vicino alle pompe è preciso a pochi metri.`;
    if(document.activeElement===document.body||!$('settings-form').contains(document.activeElement))fill(data.settings);
    const p=data.prices,facts=[['Impianti conosciuti',String(p.stations)],['Prezzi salvati',String(p.prices)],['Ultimo scaricamento',when(p.last_import_ms)],
      ['Estrazione MIMIT',p.extraction||'—'],['Stato',p.importing?'Scaricamento in corso…':p.last_error?`Ultimo errore: ${p.last_error}`:'Aggiornato']];
    const list=$('settings-facts');list.replaceChildren();
    for(const [label,value] of facts){const cell=node('div',undefined,'ai-fact');cell.append(node('dt',label),node('dd',value));list.append(cell);}
    $('settings-refresh').disabled=!!p.importing;
    if(p.importing&&!poll)poll=setTimeout(()=>{poll=0;load();},3000);
  }
  async function load(){
    try{render(await request('/api/costs/settings'));}
    catch(e){say(`Impossibile leggere le impostazioni: ${e.message}`,true);}
  }
  $('settings-form').addEventListener('submit',async event=>{
    event.preventDefault();$('settings-error').hidden=true;
    const form={auto:$('set-auto').checked,threshold:$('set-threshold').value,settle:$('set-settle').value,radius:$('set-radius').value,fuel:$('set-fuel').value,self:$('set-self').value};
    try{
      render(await request('/api/costs/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fromForm(form))}));
      say('Impostazioni salvate. Valgono dai prossimi rifornimenti; quelli già registrati non cambiano.');
    }catch(e){const box=$('settings-error');box.hidden=false;box.textContent=e.message;}
  });
  $('settings-reset').addEventListener('click',()=>{if(defaults)fill(defaults);say('Valori predefiniti caricati: premi «Salva» per applicarli.');});
  $('settings-refresh').addEventListener('click',async()=>{
    try{await request('/api/costs/prices/refresh',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});say('Scaricamento dei prezzi avviato.');setTimeout(load,1500);}
    catch(e){say(`Impossibile avviare lo scaricamento: ${e.message}`,true);}
  });
  load();
})(globalThis);
