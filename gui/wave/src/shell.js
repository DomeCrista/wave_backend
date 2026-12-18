/* Sidebar behavior adapted from CoolAdmin initSidebarToggle with focus isolation. */
(() => {
  'use strict';
  const body=document.body,sidebar=document.getElementById('main-sidebar'),page=document.getElementById('wave-page');
  const trigger=document.getElementById('menu-toggle'),backdrop=document.querySelector('.sidebar-backdrop');
  const toggles=[...document.querySelectorAll('.js-sidebar-toggle')],mobile=matchMedia('(max-width: 991.98px)');
  const focusable=()=>[...sidebar.querySelectorAll('a[href],button:not(:disabled)')].filter(e=>e.getClientRects().length);
  let restoreFocus=null;
  function sync(){
    const open=mobile.matches?body.classList.contains('sidebar-open'):!body.classList.contains('sidebar-collapsed');
    trigger.setAttribute('aria-expanded',String(open));
    trigger.setAttribute('aria-label',mobile.matches?(open?'Chiudi menu':'Apri menu'):(open?'Collassa menu':'Espandi menu'));
    sidebar.inert=mobile.matches&&!open;
    page.inert=mobile.matches&&open;
    if(mobile.matches&&open){sidebar.setAttribute('role','dialog');sidebar.setAttribute('aria-modal','true');}
    else{sidebar.removeAttribute('role');sidebar.removeAttribute('aria-modal');}
  }
  function close(){
    body.classList.remove('sidebar-open');sync();
    if(restoreFocus?.isConnected)restoreFocus.focus();restoreFocus=null;
  }
  function toggle(){
    if(mobile.matches){
      if(body.classList.contains('sidebar-open'))close();
      else {restoreFocus=document.activeElement;body.classList.add('sidebar-open');sync();focusable()[0]?.focus();}
    }else{body.classList.toggle('sidebar-collapsed');sync();}
  }
  for(const button of toggles)button.addEventListener('click',toggle);
  backdrop.addEventListener('click',close);
  document.addEventListener('keydown',event=>{
    if(!mobile.matches||!body.classList.contains('sidebar-open'))return;
    if(event.key==='Escape'){event.preventDefault();close();}
    if(event.key==='Tab'){
      const items=focusable(),first=items[0],last=items.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    }
  });
  for(const link of sidebar.querySelectorAll('a'))link.addEventListener('click',()=>{if(mobile.matches)close();});
  mobile.addEventListener('change',()=>{
    if(mobile.matches)body.classList.remove('sidebar-collapsed');
    close();sync();
  });
  let tips=[];
  function initTips(){
    tips=[...document.querySelectorAll('[data-bs-toggle="tooltip"]')].map(element=>
      bootstrap.Tooltip.getOrCreateInstance(element,{trigger:'hover focus',container:body}));
  }
  window.addEventListener('pagehide',()=>{tips.forEach(tip=>tip.dispose());tips=[];});
  window.addEventListener('pageshow',initTips);
  initTips();
  sync();
})();
