/* WAVE Next — spia motore e guasti (WI-165, GUI-089, ADR-0151): scheda «Spia motore e guasti» con lo stato delle spie, l'ultimo controllo e lo storico degli eventi.
   I dati li calcola il backend dai frame che l'auto trasmette da sola (`GET /api/engine-health`); qui solo lettura e testi. */
(function(root){
  'use strict';
  // ---- parte pura (test/frontend/next-health.test.cjs) -------------------------------------------------------------------------------
  const LAMP_NAME={mil:'Spia motore',service:'Spia service'};
  const STATE_TEXT={off:'Spenta',on:'Accesa',blink:'Lampeggia'};
  const AREA={P:'motore e trasmissione',C:'telaio',B:'carrozzeria e comfort',U:'comunicazione tra centraline'};
  const when=(ms,now=Date.now())=>{
    if(ms==null)return null;
    const d=new Date(ms),days=Math.floor((new Date(now).setHours(0,0,0,0)-new Date(ms).setHours(0,0,0,0))/864e5),hm=d.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'});
    return days===0?`oggi alle ${hm}`:days===1?`ieri alle ${hm}`:`${d.toLocaleDateString('it-IT',{day:'numeric',month:'short'})} alle ${hm}`;
  };
  const km=v=>v==null?null:`${Math.round(v).toLocaleString('it-IT')} km`;
  /** Lo stato complessivo da `status` della risposta: {level: ok|warn|bad|unknown, title, sub}. */
  function overall(status,now=Date.now()){
    if(!status||status.level==='unknown')return {level:'unknown',title:'Ancora nessun controllo',sub:'Le spie si controllano a motore avviato: compare dopo il prossimo viaggio.'};
    const {mil,service}=status.lamps;
    if(mil.state==='blink')return {level:'bad',title:'Spia motore lampeggiante',sub:`Da ${when(mil.since_ms,now)}`,advice:'Fermati appena puoi in sicurezza e fai controllare l’auto: di solito sono accensioni irregolari.'};
    if(mil.state==='on')return {level:'warn',title:'Spia motore accesa',sub:`Da ${when(mil.since_ms,now)}`,advice:'La spia indica un guasto al motore o alle emissioni: fai controllare l’auto. Se lampeggia, fermati.'};
    if(service.state==='on')return {level:'warn',title:'Spia service accesa',sub:`Da ${when(service.since_ms,now)}`,advice:'Controlla la scheda Manutenzione o fai leggere il registro guasti.'};
    return {level:'ok',title:'Nessuna spia accesa',sub:'Le spie sono spente e l’auto non segnala guasti nuovi.'};
  }
  /** Una riga di cronologia: {title, sub, tone, icon}. */
  function eventLine(e){
    const place=e.latitude!=null?'con posizione':null,odo=km(e.odometer_km);
    const extra=[odo,place].filter(Boolean).join(' · ');
    if(e.kind==='fault'){
      const letter=e.code?e.code[0]:'';
      return {title:`Guasto ${e.code}`,sub:[AREA[letter]||'area non nota',e.notified?null:'solo cronologia',extra].filter(Boolean).join(' · '),tone:e.notified?'warn':null,icon:'list'};
    }
    const lamp=LAMP_NAME[e.lamp]||'Spia';
    if(e.kind==='lamp_off')return {title:`${lamp} spenta`,sub:extra,tone:'ok',icon:'check'};
    return {title:e.kind==='lamp_blink'?`${lamp} lampeggiante`:`${lamp} accesa`,sub:extra,tone:e.kind==='lamp_blink'?'bad':'warn',icon:'bolt'};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={overall,eventLine,when,km,LAMP_NAME,STATE_TEXT};return;}

  const W=root.WaveNext,{h,icon,store,settle,get}=W,B=W.b;
  const PILL={ok:'ok',warn:'warn',bad:'bad',unknown:null};
  const ICON={ok:'check',warn:'alert',bad:'xcircle',unknown:'clock'};
  function card(){
    const el=B.card({title:'Spia motore e guasti',icon:'engine'},B.skeleton(120));
    let active=false,loading=false;
    function draw(data){
      const o=overall(data.status),lamps=data.status.lamps,events=data.events||[];
      B.fill(el,
        B.list(B.row({icon:ICON[o.level],tone:PILL[o.level],title:o.title,sub:o.sub})),o.advice?B.text(o.advice):null,
        B.kv([[LAMP_NAME.mil,STATE_TEXT[lamps.mil.state],lamps.mil.state==='off'?'ok':'bad'],[LAMP_NAME.service,STATE_TEXT[lamps.service.state],lamps.service.state==='off'?'ok':'warn'],
          ['Ultimo controllo',when(data.status.checked_ms)],['Contachilometri',km(data.status.odometer_km)]]),
        events.length?B.list(events.slice(0,8).map(e=>{const l=eventLine(e);return B.row({icon:l.icon,tone:l.tone,title:l.title,sub:l.sub,side:when(e.at_ms)});})):B.note('Nessun evento registrato.'),
        B.foot('Si controlla solo a motore avviato; il test delle spie all’accensione non conta. I codici U (comunicazione) restano solo qui.'));
    }
    async function load(){
      if(loading)return;loading=true;
      const r=await settle(get(store.withDevice('/api/engine-health')));loading=false;
      if(!active&&!el.isConnected)return;
      if(!r.ok){B.fill(el,B.empty('wrench',`Stato non disponibile: ${r.error.message}`));return;}
      if(!r.value.device_id)B.fill(el,B.empty('wrench','Ancora nessun dato dall’auto: compare dopo il primo viaggio.'));else draw(r.value);
    }
    return {el,show(){active=true;load();},hide(){active=false;},update(what){if(active&&['notes','car'].includes(what))load();}};
  }
  root.WaveNext=Object.assign(root.WaveNext||{},{health:{card}});
})(globalThis);
