/* WAVE Next — pagina di accesso e pagina 401 (WI-146, ADR-0132). Stessa grafica su desktop e telefono:
   a destra (o sotto) il modulo, a sinistra (o sopra) il marchio. `body[data-page]` dice quale delle due mostrare. */
(function(root){
  'use strict';
  const W=root.WaveNext,{h,icon}=W;
  const inApp=location.pathname.startsWith('/next/app');
  const home=inApp?'/next/app/':'/next/';
  const loginPath=inApp?'/next/app/login':'/next/login';
  /** Solo pagine di questo sito (niente redirect verso l'esterno, verso la pagina di accesso o verso le API). */
  function safeTarget(value){
    if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||value.includes('\\'))return null;
    try{
      const url=new URL(value,location.origin);
      if(url.origin!==location.origin||/\/login$/.test(url.pathname)||/^\/(api|ingest|health)(\/|$)/.test(url.pathname))return null;
      return url.pathname+url.search+url.hash;
    }catch{return null;}
  }
  const target=safeTarget(new URLSearchParams(location.search).get('next'))||home;
  const REMEMBER_KEY='wave-remember';
  const remembered=()=>{try{const v=localStorage.getItem(REMEMBER_KEY);return v==null?inApp:v==='1';}catch{return inApp;}};

  const brand=h('aside.auth__brand',
    h('div.auth__logo',h('span.auth__mark',icon('pulse')),h('span','WAVE')),
    h('div.auth__pitch',h('h1','La tua 208,',h('br'),'sempre sotto controllo.'),h('p','Stato dell\'auto, Live, viaggi, costi e assistente in un\'unica interfaccia.')),
    h('ul.auth__points',[['gauge','Dati in tempo reale dall\'auto'],['route','Ogni viaggio, con stile di guida e costo'],['shield','Accesso riservato al tuo account']].map(([ic,t])=>h('li',icon(ic),h('span',t)))));

  function loginView(){
    const user=h('input.field#auth-user',{type:'text',name:'username',autocomplete:'username',autocapitalize:'none',autocorrect:'off',spellcheck:false,required:true,maxlength:40,enterkeyhint:'next'});
    const pass=h('input.field#auth-pass',{type:'password',name:'password',autocomplete:'current-password',required:true,maxlength:256,enterkeyhint:'go'});
    const eye=h('button.auth__eye',{type:'button','aria-label':'Mostra la password','aria-pressed':'false',onclick(){
      const show=pass.type==='password';pass.type=show?'text':'password';eye.setAttribute('aria-pressed',String(show));eye.setAttribute('aria-label',show?'Nascondi la password':'Mostra la password');
      eye.replaceChildren(icon(show?'eyeoff':'eye'));pass.focus({preventScroll:true});
    }},icon('eye'));
    const remember=h('input.switch#auth-remember',{type:'checkbox',checked:remembered()});
    const err=h('p.auth__error',{role:'alert',hidden:true});
    const submit=h('button.btn.btn--block.auth__submit',{type:'submit'},h('span','Accedi'),icon('right'));
    const form=h('form.auth__form',{novalidate:true,async onsubmit(e){
      e.preventDefault();err.hidden=true;
      if(!user.value.trim()||!pass.value){fail('Scrivi username e password.');(user.value.trim()?pass:user).focus();return;}
      submit.disabled=true;form.classList.add('is-busy');
      try{
        const r=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({username:user.value.trim(),password:pass.value,remember:remember.checked})});
        let d=null;try{d=await r.json();}catch{d=null;}
        if(!r.ok){fail(r.status===401?'Username o password non corretti.':d?.message||`Accesso non riuscito (errore ${r.status}).`);pass.select();return;}
        try{localStorage.setItem(REMEMBER_KEY,remember.checked?'1':'0');}catch{/* facoltativo */}
        form.classList.add('is-done');submit.replaceChildren(icon('check'),h('span','Accesso eseguito'));
        setTimeout(()=>location.replace(target),250);
      }catch{fail('Il server non risponde: controlla la connessione e riprova.');}
      finally{if(!form.classList.contains('is-done')){submit.disabled=false;form.classList.remove('is-busy');}}
    }},
      h('div.auth__head',h('h2','Accedi'),h('p.muted','Entra con il tuo account per aprire WAVE.')),
      h('label.auth__fld',{for:'auth-user'},h('span','Username'),h('span.auth__input',icon('user'),user)),
      h('label.auth__fld',{for:'auth-pass'},h('span','Password'),h('span.auth__input',icon('lock'),pass,eye)),
      h('label.auth__remember',{for:'auth-remember'},h('span',h('strong','Ricordami'),h('small','Resta collegato su questo dispositivo per 30 giorni')),remember),
      err,submit);
    function fail(text){err.textContent=text;err.hidden=false;form.classList.remove('shake');void form.offsetWidth;form.classList.add('shake');}
    setTimeout(()=>user.focus({preventScroll:true}),inApp?400:50);
    return form;
  }

  function deniedView(){
    const next=encodeURIComponent(location.pathname+location.search+location.hash);
    return h('div.auth__form.auth__denied',
      h('div.auth__code','401'),
      h('div.auth__head',h('h2','Accesso richiesto'),h('p.muted','Questa pagina è riservata. Accedi con il tuo account per continuare: dopo l\'accesso torni qui.')),
      h('a.btn.btn--block.auth__submit',{href:`${loginPath}?next=${next}`},icon('lock'),h('span','Accedi')),
      h('p.auth__alt',h('span.muted','Errore HTTP 401 · non autorizzato')));
  }

  const denied=document.body.dataset.page==='denied';
  const panel=h('main.auth__panel',h('div.auth__card',denied?deniedView():null));
  document.body.append(h('div.auth',brand,panel),h('p.auth__foot','WAVE · accesso riservato'));
  if(denied)return;
  // già collegato: si va direttamente alla destinazione
  fetch('/api/auth/me',{cache:'no-store',credentials:'same-origin'}).then(r=>{if(r.ok)location.replace(target);else panel.firstChild.append(loginView());})
    .catch(()=>panel.firstChild.append(loginView()));
})(globalThis);
