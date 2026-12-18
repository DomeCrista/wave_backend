/* WAVE Next — account (WI-146, ADR-0132): sessione, uscita e pagina Profilo. Vale per /next e /next/app/.
   Le pagine arrivano solo con una sessione valida (401 visuale dal server); qui si ricontrolla all'avvio perché la webapp
   può aprirsi dalla copia salvata dal service worker. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon,fmt,send,settle,toast}=W;
  const inApp=()=>location.pathname.startsWith('/next/app');
  const loginPath=()=>inApp()?'/next/app/login':'/next/login';
  const ROLE={admin:'Amministratore',user:'Utente'};

  /** Copie salvate della webapp: dopo l'uscita (o a sessione scaduta) non devono restare né la pagina né i dati. */
  async function dropCaches(all){
    if(!root.caches)return;
    try{
      for(const key of await caches.keys()){
        if(all&&key.startsWith('wave-')){await caches.delete(key);continue;}   // all'uscita anche le cache della webapp classica
        if(!key.startsWith('wave-next-'))continue;
        if(!key.startsWith('wave-next-shell-'))await caches.delete(key);
        else{const c=await caches.open(key);await c.delete('/next/app/',{ignoreSearch:true});}
      }
    }catch{/* senza Cache Storage non c'è niente da togliere */}
  }

  const auth={
    user:null,listeners:new Set(),
    set(user){auth.user=user;auth.listeners.forEach(f=>f(user));},
    /** All'avvio: se la sessione non vale più si ricarica la pagina, che dal server arriva come 401. Offline si resta sulla copia salvata. */
    async check(){
      let r;
      try{r=await fetch('/api/auth/me',{cache:'no-store',credentials:'same-origin'});}catch{return null;}
      if(r.status===401){
        await dropCaches(false);
        let recent=false;try{recent=Date.now()-Number(sessionStorage.getItem('wave-auth-reload')||0)<15000;sessionStorage.setItem('wave-auth-reload',String(Date.now()));}catch{/* facoltativo */}
        if(recent)location.replace(`${loginPath()}?next=${encodeURIComponent(location.pathname+location.hash)}`);else location.reload();
        return null;
      }
      if(!r.ok)return null;
      try{const d=await r.json();auth.set(d.user);return d.user;}catch{return null;}
    },
    async logout(){
      await settle(send('POST','/api/auth/logout',{}));
      await dropCaches(true);
      location.replace(loginPath());
    },
    name:u=>u?[u.first_name,u.last_name].filter(Boolean).join(' ')||u.username:'',
    initials:u=>{if(!u)return '';const n=[u.first_name,u.last_name].filter(Boolean);return (n.length?n.map(x=>x[0]):[u.username[0]]).join('').slice(0,2).toUpperCase();},
    role:u=>ROLE[u?.role]||u?.role||''
  };

  /** Avatar con le iniziali (si aggiorna da solo quando cambia il profilo). */
  function avatar(cls=''){
    const el=h(`span.avatar${cls}`,{'aria-hidden':'true'});
    const draw=u=>{const t=auth.initials(u);if(t)el.textContent=t;else el.replaceChildren(icon('user'));};draw(auth.user);auth.listeners.add(draw);
    return el;
  }

  // ---- dispositivo dalla stringa del browser (solo per riconoscere gli accessi) --------------------------------------------
  function device(ua){
    ua=ua||'';
    const os=/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/.test(ua)?'Android':/Windows/.test(ua)?'Windows':/Mac OS X/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':'Dispositivo';
    const br=/Edg\//.test(ua)?'Edge':/OPR\//.test(ua)?'Opera':/Firefox\/|FxiOS/.test(ua)?'Firefox':/CriOS|Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':/curl|python|Wget/i.test(ua)?'script':'browser';
    return {label:`${os} · ${br}`,phone:/iPhone|Android.*Mobile|Mobile/.test(ua)};
  }
  const when=ms=>ms?new Date(ms).toLocaleString('it-IT',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';

  // ---- pagina Profilo --------------------------------------------------------------------------------------------------------
  function profile(ctx){
    const {fld}=W.pages;
    const head=(title,ic,...right)=>h('div.card__head',ic?icon(ic):null,h('h2',title),...right);
    // scheda d'identità
    const nameEl=h('h2.profile__name'),metaEl=h('div.profile__meta'),mailEl=h('p.profile__mail'),lastEl=h('p.muted.small');
    const logoutBtn=h('button.btn.btn--ghost',{type:'button',onclick:()=>confirmLogout()},icon('logout'),'Esci');
    const hero=h('section.card.profile-hero',avatar('.avatar--xl'),h('div.profile__id',nameEl,metaEl,mailEl,lastEl),h('div.profile__acts',logoutBtn));

    // dati personali
    const first=h('input.field',{type:'text',autocomplete:'given-name',maxlength:80,required:true});
    const last=h('input.field',{type:'text',autocomplete:'family-name',maxlength:80,required:true});
    const mail=h('input.field',{type:'email',autocomplete:'email',maxlength:254,inputmode:'email',autocapitalize:'none',spellcheck:false});
    const userField=h('input.field',{type:'text',readonly:true,disabled:true,'aria-readonly':'true'});
    const infoErr=h('p.form-error',{hidden:true,role:'alert'});
    const infoSave=h('button.btn',{type:'submit'},icon('check'),'Salva');
    const infoForm=h('form.form',{novalidate:true,async onsubmit(e){
      e.preventDefault();infoErr.hidden=true;infoSave.disabled=true;
      try{const d=await send('PATCH','/api/auth/profile',{first_name:first.value,last_name:last.value,email:mail.value});auth.set(d.user);toast('Profilo aggiornato');}
      catch(x){infoErr.textContent=x.message;infoErr.hidden=false;}
      finally{infoSave.disabled=false;}
    }},h('div.fgrid',fld('Nome',first),fld('Cognome',last),fld('Email',mail),fld('Username',userField,"L'username non si cambia da qui.")),infoErr,h('div.row.wrap.form__acts',infoSave));
    const infoCard=h('section.card',head('Dati personali','user'),infoForm);

    // password
    const pwUser=h('input',{type:'text',autocomplete:'username',hidden:true,tabindex:-1,'aria-hidden':'true'});
    const cur=h('input.field',{type:'password',autocomplete:'current-password',required:true});
    const pw1=h('input.field',{type:'password',autocomplete:'new-password',minlength:6,required:true});
    const pw2=h('input.field',{type:'password',autocomplete:'new-password',minlength:6,required:true});
    const pwErr=h('p.form-error',{hidden:true,role:'alert'}),pwSave=h('button.btn',{type:'submit'},icon('lock'),'Cambia password');
    const pwForm=h('form.form',{novalidate:true,async onsubmit(e){
      e.preventDefault();pwErr.hidden=true;
      const fail=t=>{pwErr.textContent=t;pwErr.hidden=false;};
      if(!cur.value)return fail('Scrivi la password attuale.');
      if(pw1.value.length<6)return fail('La nuova password deve avere almeno 6 caratteri.');
      if(pw1.value!==pw2.value)return fail('Le due password nuove non coincidono.');
      pwSave.disabled=true;
      try{
        const d=await send('POST','/api/auth/password',{current_password:cur.value,new_password:pw1.value});
        pwForm.reset();toast(d.closed_sessions?`Password cambiata: ${d.closed_sessions===1?'chiuso 1 altro accesso':`chiusi ${d.closed_sessions} altri accessi`}`:'Password cambiata');loadSessions();
      }catch(x){fail(x.message);}
      finally{pwSave.disabled=false;}
    }},pwUser,h('div.fgrid',fld('Password attuale',cur),fld('Nuova password',pw1,'Almeno 6 caratteri.'),fld('Ripeti la nuova password',pw2)),pwErr,
      h('p.muted.small','Dopo il cambio restano aperti solo gli accessi di questo dispositivo.'),h('div.row.wrap.form__acts',pwSave));
    const pwCard=h('section.card',head('Password','lock'),pwForm);

    // accessi attivi
    const others=h('button.btn.btn--soft.btn--sm',{type:'button',hidden:true,async onclick(){
      const r=await settle(send('POST','/api/auth/sessions/revoke-others',{}));
      if(r.ok){toast(r.value.closed_sessions?'Altri accessi chiusi':'Nessun altro accesso aperto');loadSessions();}else toast(r.error.message,true);
    }},icon('logout'),'Esci dagli altri');
    const sessList=h('div.list',W.skel('100%','56px'));
    const sessCard=h('section.card',head('Accessi attivi','shield',others),h('p.muted.small.profile__hint','Browser e app in cui sei collegato. «Ricordami» tiene aperto l\'accesso per 30 giorni dall\'ultimo uso.'),sessList);
    async function loadSessions(){
      const r=await settle(W.get('/api/auth/sessions'));
      if(!r.ok){sessList.replaceChildren(h('div.empty',icon('shield'),`Accessi non disponibili: ${r.error.message}`));return;}
      const items=r.value.items||[];others.hidden=!items.some(s=>!s.current);
      sessList.replaceChildren(...items.map(s=>{
        const d=device(s.user_agent);
        return h('div.item',h('span.item__icon',{class:s.current?'is-ok':''},icon(d.phone?'phone':'desktop')),
          h('span.item__main',h('strong',d.label),h('span',`Ultimo uso ${fmt.ago(s.last_seen_ms)} · ${s.remember?`ricordato fino al ${fmt.short(s.expires_at_ms)}`:'fino alla chiusura del browser'}`)),
          h('span.item__side',s.current?h('span.pill.pill--ok','Questo dispositivo'):h('span.muted.small',`dal ${fmt.short(s.created_at_ms)}`)));
      }));
    }

    // link condivisi (WI-149)
    const shared=W.share.links({none:'Nessun link attivo. Si creano dal tasto «Condividi» della Live o di un viaggio.'});
    const shareCard=h('section.card',head('Link condivisi','share'),h('p.muted.small.profile__hint','Viaggi e dirette che altri possono vedere senza accedere al sito. Disattivare un link vale subito.'),shared.el);

    function confirmLogout(){
      const box=h('div.confirm',h('span.confirm__icon',icon('logout')),h('h2','Uscire da WAVE?'),h('p.muted','Su questo dispositivo dovrai accedere di nuovo con username e password.'),
        h('div.row.wrap.confirm__acts',h('button.btn.btn--ghost',{type:'button',onclick:()=>ov.close()},'Annulla'),h('button.btn.btn--danger',{type:'button',autofocus:true,onclick:()=>auth.logout()},icon('logout'),'Esci')));
      const ov=W.overlay(box,{sheet:ctx.mode==='mobile'});
    }

    function draw(u){
      if(!u)return;
      nameEl.textContent=auth.name(u);
      metaEl.replaceChildren(...[h('span.muted',`@${u.username}`),h(`span.pill.${u.role==='admin'?'pill--accent':'pill'}`,icon('shield'),auth.role(u)),u.remember?h('span.pill.pill--ok','Ricordato'):null].filter(Boolean));
      mailEl.replaceChildren(u.email?h('a',{href:`mailto:${u.email}`},u.email):h('span.muted','Nessuna email'));
      lastEl.textContent=`Ultimo accesso ${when(u.last_login_at_ms)} · password cambiata ${fmt.ago(u.password_changed_at_ms)}`;
      if(document.activeElement?.form!==infoForm){first.value=u.first_name||'';last.value=u.last_name||'';mail.value=u.email||'';}
      userField.value=u.username;pwUser.value=u.username;
    }
    auth.listeners.add(draw);
    const el=h('div.view.view-profile',hero,h('div.cols.profile__cols',infoCard,pwCard),h('div.cols.profile__cols',shareCard,sessCard));
    return {el,show(){draw(auth.user);auth.check();loadSessions();shared.load();},hide(){},reload(){auth.check();loadSessions();shared.load();}};
  }

  root.WaveNext=Object.assign(root.WaveNext||{},{auth,avatar,device,pages:Object.assign(W.pages||{},{profile})});
})(globalThis);
