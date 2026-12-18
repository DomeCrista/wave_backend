/* Nome leggibile di un modello Gemini: «gemini-3.1-flash-lite» → «Gemini 3.1 Flash Lite». Vale per ogni id, anche per i modelli
   aggiunti in futuro da WAVECAR_GEMINI_MODELS. Usato nella pagina Assistente e nel commento dei viaggi. */
(function(root){
  'use strict';
  const ACRONYM=/^(?:\d+b|a\d+b|it)$/i;   // 26b, a4b, it
  function label(id){
    if(typeof id!=='string'||!id.trim())return '';
    return id.trim().split('-').filter(Boolean).map(part=>/^[\d.]+$/.test(part)?part:ACRONYM.test(part)?part.toUpperCase():part[0].toUpperCase()+part.slice(1)).join(' ');
  }
  const api={label};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.WaveModelLabel=api;
})(globalThis);
