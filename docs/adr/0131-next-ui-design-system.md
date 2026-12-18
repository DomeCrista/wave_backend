# ADR-0131 — Nuova interfaccia WAVE «Next» (design system proprio)

Data: 2026-11-16. Stato: accettato (richiesta dell'utente: «rifai tutta la UI, sito desktop e webapp mobile; la vecchia sempre accessibile come backup»). **Supera [ADR-0049](0049-cooladmin-gui-foundation.md)** solo per le pagine `/next`; la UI CoolAdmin resta invariata e operativa.

## Contesto
CoolAdmin (Bootstrap + template) ha dato una base veloce ma pesante e poco coerente su telefono. L'utente vuole un'interfaccia leggera alla vista, completa, con tema chiaro/scuro, animazioni e ottimizzata per ogni schermo.

## Decisione
- **Due interfacce separate**, entrambe nuove, in parallelo alla vecchia:
  | URL | Cos'è | Sorgenti |
  |---|---|---|
  | `/next` | sito desktop/tablet: sidebar, pagine, comandi da tastiera | `gui/wave/src/next/` (`next.pug`, `next.js`, `next.scss`) |
  | `/next/app/` | webapp per il telefono: tab bar, schede a tutto schermo, PWA con ambito `/next/app/` | `gui/wave/src/next/` (`nextapp.pug`, `nextapp.js`) |
  Le URL attuali (`/`, `/live`, `/trips`, `/app`, …) non cambiano: sono il **backup sempre accessibile** e restano linkate dal menu e da Altro. Quando l'utente approva, lo scambio (nuova UI su `/`, vecchia su `/legacy`) è un cambio di routing, non una riscrittura (una sola costante `BASE`).
- **Design system proprio** `next/ds.scss` → `gui/css/next.css`: token CSS (colore, raggio, ombra, spazio, movimento) con tema chiaro/scuro/automatico, font di sistema + Poppins locale, componenti (card, KPI, lista, chip, interruttore, foglio, toast, skeleton), grafici SVG animati senza librerie (`next/charts.js`). **Nessuna dipendenza da Bootstrap/CoolAdmin/Chart.js nelle pagine Next.**
- **Dati e regole invariati**: stesse API, stessi modelli puri già testati (`live-model.js`, `webapp-model.js`, `costs-model.js`, `trip-replay-model.js`); «assente ≠ zero», «stima», freschezza e uint64 come stringhe restano valide. Nessun endpoint nuovo.
- **Riuso**: three.js + `car208.js` per la 208 3D, Leaflet con le tile di `/map/tiles`, `push-client.js` (le notifiche push restano nella webapp attuale `/app` in questa fase: i service worker di `/app` e `/next/app/` hanno ambiti diversi e cache con prefisso diverso, `wave-shell-*` vs `wave-next-*`, così non si cancellano a vicenda).
- **Accessibilità e movimento**: ogni animazione rispetta `prefers-reduced-motion`; contrasti AA nei due temi; focus visibile; aree di tocco ≥ 44 px sul telefono.
- **Percorso di consegna**: 1.7.x fondamenta, Auto, Live, Viaggi, Costi, Assistente, Altro; 1.8.0 tutte le altre schermate (Guida = Driving + Coaching, Manutenzione, Notifiche, Sistema, Aiuto, impostazioni nei Costi). Restano nella UI classica solo il replay del viaggio (da studiare) e l'attivazione delle push (service worker separato).

## Alternative scartate
- **Restyling di CoolAdmin**: tiene Bootstrap (≈230 KB CSS) e il layout a template; meno margine su leggerezza e animazioni.
- **Framework (React/Vue/Svelte) + Vite**: dipendenze e build nuove per un'app con pochi stati condivisi; il JS vanilla con moduli pure-function testabili in Node è già la convenzione del progetto.
- **Un'unica app responsive**: scartata dall'utente (vuole desktop e webapp ottimizzati in modo indipendente).

## Conseguenze
- Un secondo set di file generati (`backend/static/next*.html`, `gui/css/next.css`, `gui/js/next-*.js`): mai modificarli a mano.
- Due interfacce da mantenere finché la vecchia non viene ritirata; ritiro solo su decisione esplicita dell'utente.
- Su iPhone la nuova webapp è un'altra PWA (altro `id`/`scope`): va aggiunta alla Home a parte.
- **Basic Auth**: l'eccezione di DEPLOYMENT §7 (manifest/sw/icone) riguarda oggi `/app`; per `/next/app/` va estesa nel proxy (`<stack-dir>`, fuori dal repository) **[V]**.
