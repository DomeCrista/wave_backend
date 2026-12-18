/* Il «pet» dell'assistente su ogni pagina (tranne Coaching, che ha già il suo): mascotte fissa in basso a destra che apre la chat.
   Ogni domanda parte con il CONTESTO della pagina (quale pagina, quale periodo è mostrato), così «e il mese scorso?» o «quanto ho speso?»
   si riferiscono a ciò che si sta guardando. Una pagina può dare il periodo con `WavePet.setContext(() => ({period}))`. */
(function(root){
  'use strict';
  const PAGES={'':'live',trips:'trips',costs:'costs',maintenance:'maintenance',system:'system',notifications:'notifications',assistant:'assistant',guide:'guide',settings:'settings',coaching:'coaching'};
  const pageOf=(pathname='/')=>{const parts=pathname.split('/').filter(Boolean);const first=parts[0]||'';return first==='trips'&&parts.length>1?'trip':PAGES[first]||null;};
  const SUGGESTIONS={
    costs:['Quanto ho speso di benzina?','A quanto ho pagato il carburante al litro?',"Quando è stato l'ultimo rifornimento?"],
    trips:['Quanti km ho fatto questa settimana?','Qual è stato il viaggio più lungo?','Quanti viaggi ho fatto questo mese?'],
    maintenance:["Cosa devo fare sull'auto e quando?","Quanto ho speso di manutenzione quest'anno?"],
    default:['Quanti km ho fatto questa settimana?','Quanto ho speso di benzina questo mese?','Su cosa devo lavorare?']};
  function outcome(status,body){
    const text=body&&typeof body.answer==='string'?body.answer:'';
    if(status===200)return {kind:body&&body.status==='ok'?'ok':'soft',text:text||'Non ho trovato una risposta.',model:body&&typeof body.model==='string'?body.model:null};
    if(status===409)return {kind:'error',text:"L'assistente è spento: manca la chiave di Gemini."};
    if(status===503)return {kind:'error',text:text||"L'assistente non risponde adesso: riprova tra poco."};
    if(status===400)return {kind:'error',text:'La domanda deve essere tra 3 e 300 caratteri.'};
    if(status===404)return {kind:'error',text:'Nessun dispositivo ha ancora inviato dati.'};
    return {kind:'error',text:'Non sono riuscito a rispondere: riprova tra poco.'};
  }
  /** The context sent with a question: always the page, plus what the page says it is showing. */
  function buildContext(page,provider){
    const context={page};
    try{const extra=provider&&provider();if(extra&&typeof extra.period==='string')context.period=extra.period;}catch{/* il contesto è facoltativo */}
    return context;
  }
  const api={pageOf,outcome,buildContext,SUGGESTIONS};
  let provider=null;
  api.setContext=fn=>{provider=fn;};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}
  root.WavePet=api;

  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  function icon(name){const i=node('i',`fa-solid ${name}`);i.setAttribute('aria-hidden','true');return i;}
  function paint(host){const face=node('span','co-pet__mood');face.append(icon('fa-face-smile'));host.replaceChildren(icon('fa-robot co-pet__body'),face);}
  function start(){
    const page=pageOf(location.pathname);
    if(!page||page==='coaching'||document.getElementById('co-pet-fab'))return;
    const fab=node('button','co-pet co-pet--neutro co-fab');fab.type='button';fab.id='pet-fab';fab.setAttribute('aria-expanded','false');fab.setAttribute('aria-controls','pet-chat');fab.setAttribute('aria-label',"Chiedi all'assistente");paint(fab);
    const panel=node('section','co-chat');panel.id='pet-chat';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',"Chiedi all'assistente");
    const head=node('header','co-chat__head'),mini=node('div','co-pet co-pet--sm co-pet--neutro');mini.setAttribute('aria-hidden','true');paint(mini);
    const title=node('div');title.append(node('h2',undefined,"Chiedi all'assistente"),node('p','subtle',`Risponde con i tuoi dati · pagina ${document.title.replace(/^WAVE · /,'')}`));
    const close=node('button','m-btn m-btn--ghost');close.type='button';close.setAttribute('aria-label','Chiudi');close.append(icon('fa-xmark'));
    head.append(mini,title,close);
    const log=node('ol','co-chat__log');log.setAttribute('aria-live','polite');
    const chips=node('div','co-chat__chips');chips.setAttribute('role','group');chips.setAttribute('aria-label','Domande suggerite');
    const form=node('form','co-chat__form');form.autocomplete='off';
    const input=node('input','form-control');input.type='text';input.maxLength=300;input.placeholder='Chiedi qualcosa su ciò che stai guardando';input.setAttribute('aria-label',"Domanda all'assistente");
    const send=node('button','m-btn');send.type='submit';send.setAttribute('aria-label','Invia');send.append(icon('fa-paper-plane'));
    form.append(input,send);panel.append(head,log,chips,form);document.body.append(fab,panel);
    const entries=[{from:'coach',text:'Ciao! Chiedimi pure dei tuoi dati: rispondo tenendo conto della pagina che stai guardando.'}];let busy=false;
    const render=()=>{log.replaceChildren();for(const e of entries){const li=node('li',`co-chat__msg co-chat__msg--${e.from}${e.kind==='error'?' is-error':''}`);li.append(node('p',undefined,e.pending?'Sto leggendo i tuoi dati…':e.text));if(e.model)li.append(node('small','co-chat__by',`Domanda letta da ${window.WaveModelLabel?.label(e.model)||e.model}`));log.append(li);}log.scrollTop=log.scrollHeight;};
    async function ask(text){
      text=(text||'').trim();if(busy||!text)return;
      const pending={from:'coach',pending:true};busy=true;send.disabled=true;entries.push({from:'you',text},pending);render();
      try{
        const response=await fetch('/api/insights/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:text,context:buildContext(page,provider)})});
        let body=null;try{body=await response.json();}catch{body=null;}
        Object.assign(pending,outcome(response.status,body));
      }catch{Object.assign(pending,outcome(0,null));}
      pending.pending=false;busy=false;send.disabled=false;render();
    }
    for(const text of SUGGESTIONS[page]||SUGGESTIONS.default){const chip=node('button','btn btn-sm btn-outline-secondary co-chip',text);chip.type='button';chip.addEventListener('click',()=>ask(text));chips.append(chip);}
    const toggle=open=>{panel.hidden=!open;fab.setAttribute('aria-expanded',String(open));if(open){render();input.focus();}else fab.focus();};
    fab.addEventListener('click',()=>toggle(panel.hidden));close.addEventListener('click',()=>toggle(false));
    form.addEventListener('submit',event=>{event.preventDefault();const text=input.value;if(text.trim()){input.value='';ask(text);}});
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!panel.hidden)toggle(false);});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})(globalThis);
