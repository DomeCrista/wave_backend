/* Campanella e toast delle notifiche: caricato in ogni pagina. Interroga /api/notifications ogni 5 s (solo a scheda visibile). */
(function(root){
  'use strict';
  const POLL_MS=5000,TOAST_MS=9000,MAX_TOASTS=3;
  const SEVERITY={info:{label:'Informazione',glyph:'fa-circle-info'},warning:{label:'Attenzione',glyph:'fa-triangle-exclamation'},critical:{label:'Critica',glyph:'fa-circle-exclamation'}};
  const when=ms=>new Date(ms).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const api={SEVERITY,when,badgeText:n=>n>99?'99+':String(n)};
  if(typeof document==='undefined'){if(typeof module!=='undefined')module.exports=api;return;}
  root.WaveNotify=api;

  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  let lastId=null,container=null,timer=null,busy=false;
  const badge=()=>document.getElementById('notif-badge');
  function setBadge(count){
    const b=badge();if(!b)return;
    b.hidden=!count;b.textContent=api.badgeText(count);
    document.getElementById('notif-bell')?.setAttribute('aria-label',count?`Notifiche: ${count} non lette`:'Notifiche');
  }
  function toast(item){
    if(!container){container=node('div','toast-container notif-toasts');container.setAttribute('role','region');container.setAttribute('aria-label','Nuove notifiche');document.body.append(container);}
    const sev=SEVERITY[item.severity]||SEVERITY.info;
    const el=node('div',`toast toast--info is-visible show notif-toast notif-toast--${item.severity}`);el.setAttribute('role',item.severity==='critical'?'alert':'status');
    const icon=node('span','toast__icon');icon.setAttribute('aria-hidden','true');icon.append(node('i',`fa-solid ${sev.glyph}`));
    const body=node('div','toast__body');
    body.append(node('p','toast__title',`${sev.label} · ${item.rule_name}`),node('p','toast__message',item.message),node('p','toast__message notif-toast__meta',`${item.device_id} · ${when(item.created_at_ms)}`));
    const actions=node('div','toast__actions');const open=node('a','m-btn m-btn--ghost','Apri notifiche');open.href='/notifications';actions.append(open);body.append(actions);
    const close=node('button','toast__close','×');close.type='button';close.setAttribute('aria-label','Chiudi notifica');
    const remove=()=>el.remove();close.addEventListener('click',remove);
    el.append(icon,body,close);container.prepend(el);
    while(container.children.length>6)container.lastChild.remove();
    if(item.severity!=='critical')setTimeout(remove,TOAST_MS);
  }
  async function poll(){
    if(busy||document.hidden)return;busy=true;
    try{
      const url=lastId===null?'/api/notifications?limit=1':`/api/notifications?limit=20&after_id=${lastId}`;
      const response=await fetch(url,{cache:'no-store'});if(!response.ok)return;
      const data=await response.json();setBadge(data.unread_count);
      if(lastId!==null&&data.items.length){
        const fresh=[...data.items].reverse();
        for(const item of fresh.slice(-MAX_TOASTS))toast(item);
        if(fresh.length>MAX_TOASTS)toast({severity:'info',rule_name:'Altre notifiche',message:`Altre ${fresh.length-MAX_TOASTS} notifiche nella cronologia`,device_id:'',created_at_ms:Date.now()});
      }
      if(lastId===null||data.last_id>lastId){
        const changed=lastId!==null;lastId=data.last_id;
        if(changed)document.dispatchEvent(new CustomEvent('wave:notifications',{detail:data}));
      }
    }catch{/* backend non raggiungibile: riprova al prossimo ciclo */}
    finally{busy=false;}
  }
  // Clic sulla campanella: popup con le ultime notifiche e il rimando alla pagina completa (senza lasciare la pagina corrente).
  let pop=null;
  const POP_LIMIT=6;
  function renderPop(items){
    const list=pop.querySelector('.notif-pop__list');list.replaceChildren();
    if(!items.length){list.append(node('li','notif-pop__empty','Nessuna notifica ricevuta.'));return;}
    for(const item of items){
      const li=node('li',`notif-pop__item notif-pop__item--${item.severity}${item.read_at_ms?' is-read':''}`);
      li.append(node('strong',undefined,item.rule_name),node('p',undefined,item.message),node('time',undefined,`${item.device_id||'sistema'} · ${when(item.created_at_ms)}`));
      list.append(li);
    }
  }
  async function loadPop(){
    try{
      const response=await fetch(`/api/notifications?limit=${POP_LIMIT}`,{cache:'no-store'});if(!response.ok)throw new Error('http');
      const data=await response.json();setBadge(data.unread_count);renderPop(data.items);
    }catch{pop.querySelector('.notif-pop__list').replaceChildren(node('li','notif-pop__empty','Notifiche non disponibili.'));}
  }
  const closePop=()=>{if(pop)pop.hidden=true;document.getElementById('notif-bell')?.setAttribute('aria-expanded','false');};
  function togglePop(){
    const bell=document.getElementById('notif-bell');
    if(!pop){
      pop=node('div','notif-pop');pop.id='notif-pop';pop.setAttribute('role','dialog');pop.setAttribute('aria-label','Ultime notifiche');
      const head=node('div','notif-pop__head');head.append(node('span',undefined,'Ultime notifiche'));
      const close=node('button','toast__close','×');close.type='button';close.setAttribute('aria-label','Chiudi');close.addEventListener('click',closePop);head.append(close);
      const foot=node('div','notif-pop__foot');const all=node('a','m-btn m-btn--primary','Vedi tutte le notifiche');all.href='/notifications';foot.append(all);
      pop.append(head,node('ul','notif-pop__list'),foot);document.body.append(pop);
    }
    if(!pop.hidden){closePop();return;}
    pop.hidden=false;bell?.setAttribute('aria-expanded','true');loadPop();
  }
  document.addEventListener('DOMContentLoaded',()=>{
    const bell=document.getElementById('notif-bell');if(!bell)return;
    bell.setAttribute('aria-haspopup','dialog');bell.setAttribute('aria-expanded','false');
    bell.addEventListener('click',event=>{if(event.ctrlKey||event.metaKey||event.shiftKey)return;event.preventDefault();togglePop();});
    document.addEventListener('click',event=>{if(pop&&!pop.hidden&&!pop.contains(event.target)&&!bell.contains(event.target))closePop();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&pop&&!pop.hidden){closePop();bell.focus();}});
  });
  document.addEventListener('wave:notifications',()=>{if(pop&&!pop.hidden)loadPop();});
  document.addEventListener('wave:notifications-read',event=>setBadge(event.detail?.unread_count??0));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
  poll();timer=setInterval(poll,POLL_MS);
  window.addEventListener('pagehide',()=>clearInterval(timer));
})(globalThis);
