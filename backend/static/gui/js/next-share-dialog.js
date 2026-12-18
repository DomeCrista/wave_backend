/* WAVE Next — tasto «Condividi» (WI-149, ADR-0140): crea un link per un viaggio passato o per la Live in corso, elenca e disattiva quelli attivi.
   Il link si vede solo quando si crea (il server ne tiene l'impronta): per darlo a qualcun altro se ne crea uno nuovo. */
(function(root){
  'use strict';
  const TTLS=[[24,'1 giorno'],[168,'7 giorni'],[720,'30 giorni'],[null,'Senza scadenza']];
  const day=ms=>new Date(ms).toLocaleString('it-IT',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  /** Riga descrittiva di un link attivo. */
  function describe(x){
    const until=x.kind==='live'?'fino alla fine del viaggio':x.expires_at_ms?`fino al ${day(x.expires_at_ms)}`:'senza scadenza';
    return `${until}, ${x.opens===0?'mai aperto':x.opens===1?'aperto 1 volta':`aperto ${x.opens} volte`}`;
  }
  const full=(created,origin)=>created.url||origin+created.path;
  if(typeof module!=='undefined'&&module.exports){module.exports={TTLS,describe,full};return;}

  const W=root.WaveNext,{h,icon,toast,store}=W;
  async function copy(text,input){
    try{await navigator.clipboard.writeText(text);}
    catch{input.focus();input.select();let ok=false;try{ok=document.execCommand('copy');}catch{ok=false;}if(!ok){toast('Copia il link selezionato',true);return;}}
    toast('Link copiato');
  }
  async function revoke(id){
    const r=await fetch(`/api/shares/${id}`,{method:'DELETE'});
    if(!r.ok&&r.status!==404)throw Error(`errore ${r.status}`);
  }
  /** Elenco dei link attivi (`only` = filtro), con «Disattiva»; usato dalla finestra e dal Profilo. */
  function links({only=()=>true,none='Nessun link attivo.',changed=()=>{}}={}){
    const el=h('div.list.share-links');
    async function load(){
      const r=await W.settle(W.get('/api/shares'));
      if(!r.ok){el.replaceChildren(h('p.muted.small',`Link non disponibili: ${r.error.message}`));return;}
      const items=(r.value.items||[]).filter(only);changed(items.length);
      el.replaceChildren(...(items.length?items.map(x=>h('div.item',h('span.item__icon',icon(x.kind==='live'?'gauge':'route')),
        h('span.item__main',h('strong',x.kind==='live'?'Diretta in corso':x.title||`Viaggio ${x.trip_id}`),h('span',describe(x))),
        h('button.btn.btn--ghost.btn--sm',{type:'button',async onclick(e){e.currentTarget.disabled=true;try{await revoke(x.id);toast('Link disattivato');}catch(err){toast(`Non disattivato: ${err.message}`,true);}load();}},'Disattiva'))):[h('p.muted.small',none)]));
    }
    return {el,load};
  }
  /** Finestra «Condividi»: `trip` = id del viaggio, oppure null per la diretta. */
  function open(ctx,{trip=null}={}){
    const isLive=trip==null;let hours=168;
    const err=h('p.form-error',{hidden:true,role:'alert'}),out=h('div.share-out',{hidden:true}),field=h('input.field',{type:'text',readonly:true,'aria-label':'Link da condividere',onclick(e){e.currentTarget.select();}});
    const make=h('button.btn.btn--block',{type:'button',autofocus:true,async onclick(){
      err.hidden=true;make.disabled=true;
      try{
        const c=await W.send('POST','/api/shares',{kind:isLive?'live':'trip',device_id:store.device,...(isLive?{}:{trip_id:trip,expires_hours:hours})});
        const url=full(c,location.origin);field.value=url;form.hidden=true;
        const share=typeof navigator.share==='function'?h('button.btn',{type:'button',onclick:()=>navigator.share({title:isLive?'Segui il mio viaggio':'Il mio viaggio',url}).catch(()=>{/* chiuso dall'utente */})},icon('share'),'Invia'):null;
        out.replaceChildren(field,h('div.row.wrap',share,h(`button.btn${share?'.btn--ghost':''}`,{type:'button',onclick:()=>copy(url,field)},icon('copy'),'Copia link')),
          h('p.muted.small','Copialo adesso: per sicurezza non si può rivedere dopo. Se lo perdi, disattivalo e creane un altro.'));
        out.hidden=false;list.load();field.select();
      }catch(e){err.textContent=e.message;err.hidden=false;}
      finally{make.disabled=false;}
    }},icon('link'),'Crea link');
    const form=h('div.col',isLive?null:h('div.col',h('span.fld__l','Quanto dura'),W.segmented(TTLS.map(([v,l])=>[v,l]),hours,v=>{hours=v;})),make,err);
    const heading=h('h3','Link attivi'),list=links({only:x=>isLive?x.kind==='live':x.kind==='trip'&&x.trip_id===trip,changed:n=>{heading.hidden=!n;list.el.hidden=!n;}});
    heading.hidden=list.el.hidden=true;
    const box=h('div.share-box',h('div.card__head',icon('share'),h('h2',isLive?'Condividi la diretta':'Condividi il viaggio')),
      h('p.muted',isLive?'Chi ha il link segue posizione, percorso e velocità di questo viaggio. Si chiude da solo quando il viaggio è concluso, e non apre altro del sito.'
        :'Chi ha il link vede la mappa e i numeri di questo viaggio (distanza, durata, velocità, consumo). Non apre altro del sito: niente costi, commenti o altri viaggi.'),form,out,heading,list.el);
    W.overlay(box,{sheet:ctx.mode==='mobile'});list.load();
  }
  /** Pulsante a icona con etichetta accessibile. */
  const button=(label,onclick,cls='')=>h(`button.icon-btn.share-btn${cls}`,{type:'button',title:label,'aria-label':label,onclick},icon('share'));
  root.WaveNext=Object.assign(root.WaveNext||{},{share:{open,links,button}});
})(globalThis);
