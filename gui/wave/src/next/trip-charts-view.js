/* WAVE Next — scheda «Grafici» del viaggio (GUI-100, ADR-0162): la griglia dei grafici sul motore di trip-charts.js, sul sito e nell'app.
   Una lettura sola (/charts, serie già pronte nella panoramica salvata); la prima apertura di un viaggio non ancora ricalcolato può essere lenta:
   si riprova sui 502-504 del proxy come il Replay (KNOWN_ISSUES F26). Un clic su un grafico apre il Replay a quell'istante. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,store}=W,B=W.b,TC=()=>root.WaveTripCharts;
  const url=id=>`/driving/devices/${encodeURIComponent(store.device)}/trips/${id}/charts`;
  async function patient(ask,sig){
    for(let n=0;;n++){
      try{return await ask();}
      catch(e){if(e.name==='AbortError'||n>=5||!(e.status>=502&&e.status<=504))throw e;await new Promise(r=>setTimeout(r,900*(n+1)));if(sig.aborted)throw Object.assign(Error('annullato'),{name:'AbortError'});}
    }
  }
  async function json(u,signal){
    const r=await fetch(u,{cache:'no-store',signal,credentials:'same-origin'});
    if(!r.ok){let b=null;try{b=await r.json();}catch{b=null;}throw Object.assign(Error(b?.message||b?.error||`errore ${r.status}`),{status:r.status});}
    return r.json();
  }

  /** {el, show(id), hide(), update(what)}. */
  function create(ctx){
    let current=null,loaded=null,ctl=null,on=false,gridOn=false;
    const gridShow=()=>{if(!gridOn){gridOn=true;grid.show();}};
    const board=TC().board({reduced:W.reduced,segmented:W.segmented,openReplay:ms=>{if(current!=null)location.href=ctx.href(`trips/${current}/replay/${Math.max(0,Math.round(ms/1000))}`);}});
    const tl=TC().timeline(board);
    // le schede si costruiscono quando servono: il corpo si crea dentro build, non prima
    const lazy=(id,kind,title,icon,about)=>({title,icon,about,kind,group:'Grafici',build:()=>{const c=TC().card(board,id);return {el:B.card({title:c.title,icon:c.icon},...c.body)};}});
    const catalog={
      timeline:{title:'Cronologia',icon:'chart',about:'Tutti i valori del viaggio, uno sotto l’altro sullo stesso tempo: trascina per ingrandire',kind:'full',group:'Grafici',
        build:()=>({el:B.card({title:'Cronologia',icon:'chart',cls:'.tc-card'},tl.el),show(){tl.redraw();}})},
      range:lazy('range',undefined,'Il tratto in numeri','list','Durata, distanza, medie e consumo del tratto ingrandito'),
      gears:lazy('gears','chart','Marce: giri e velocità','gauge','Ogni punto è un secondo di guida, colorato per marcia'),
      engine:lazy('engine','chart','Mappa del motore','gauge','Giri × coppia: dove lavora il motore, per tempo o per consumo'),
      bands:lazy('bands','chart','Consumo per velocità','fuel','Litri per 100 km in ogni fascia di velocità'),
      dist:lazy('dist','chart','Distribuzioni','chart','Quanto tempo a ogni velocità, regime, pedale e marcia'),
      climb:lazy('climb','chart','Salite e consumo','route','Profilo della quota colorato dal consumo')};
    const grid=W.grid({id:'charts',catalog,ctx,defaults:['timeline','range','gears','engine','bands','dist','climb']});
    const msg=h('div.tc-state'),el=h('div.view-charts',msg,grid.el);
    function state(kind,text){
      msg.hidden=kind==='ready';grid.el.hidden=kind!=='ready';
      if(kind==='loading')msg.replaceChildren(B.card({title:'Preparo i grafici',icon:'chart'},B.skeleton(220),B.note(text||'Leggo i valori registrati nel viaggio…')));
      else if(kind!=='ready')msg.replaceChildren(B.card({title:'Grafici',icon:'chart'},B.empty('pulse',text)));
    }
    async function load(id){
      if(loaded===id&&board.d?.ok){state('ready');return;}
      ctl?.abort();ctl=new AbortController();const sig=ctl.signal;loaded=id;
      if(!store.device){state('empty','Scegli prima l’auto.');return;}
      state('loading');
      const slow=setTimeout(()=>{if(loaded===id&&!board.d?.ok)state('loading','Il server sta ricalcolando questo viaggio per la prima volta: può volerci qualche secondo.');},2500);
      try{
        const p=await patient(()=>json(url(id),sig),sig);if(loaded!==id)return;
        board.set(p);
        if(!board.d.ok){state('empty',p.status==='error'?'I grafici di questo viaggio non si possono calcolare.':'Nessun valore registrato in questo viaggio.');return;}
        state('ready');if(on)gridShow();requestAnimationFrame(()=>tl.redraw());
      }catch(e){if(e.name==='AbortError'||loaded!==id)return;loaded=null;state('error',`Grafici non disponibili: ${e instanceof TypeError?'il server non risponde.':e.message}`);}
      finally{clearTimeout(slow);}
    }
    return {el,board,
      show(id){current=id;const fresh=!on;on=true;if(fresh&&board.d?.ok&&loaded===id)gridShow();load(id);},
      hide(){if(!on)return;on=false;ctl?.abort();if(loaded!==null&&!board.d?.ok)loaded=null;if(gridOn){gridOn=false;grid.hide();}},
      update(what){if(what==='car'&&on&&current!=null&&!board.d?.ok){loaded=null;load(current);}grid.update(what);}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{tripCharts:{create}});
})(globalThis);
