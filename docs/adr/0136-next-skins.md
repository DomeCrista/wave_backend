# ADR-0136 — Stili dell'interfaccia (skin) per Next

Data: 2026-11-23. Stato: accettato (richiesta dell'utente: scegliere fra più stili su tutto il sito e sulla webapp `/next/app/`, con l'attuale fra le scelte).

## Contesto
Il design system di Next ([ADR-0131](0131-next-ui-design-system.md)) usa token CSS (`--bg`, `--surface*`, `--accent*`, raggi, font) e due temi, chiaro e scuro. L'utente ha provato in demo statiche cinque direzioni (vetro e dock, HUD mesh, vetro chiaro, mesh e vetro, aurora) e le vuole nel sito vero, commutabili.

## Decisione
- **Stile = attributo `html[data-skin]`**, valori `next` (attuale, predefinito), `c` Vetro e dock, `e` HUD mesh, `f` Vetro chiaro, `g` Mesh e vetro, `j` Aurora. Scelta in `localStorage` `wave-next-skin`, condivisa fra `/next` e `/next/app/` (stessa origine). `core.js`: `Skin`, `skinPicker()`; la UI classica non la legge.
- **Solo token + pochi override strutturali**, in un unico `gui/wave/src/next/skins.scss` incluso da desktop, mobile e login: ogni stile rimappa i token; in più vetro delle schede (`backdrop-filter`), sfondo `body::before` (mesh sfocata), navigazione. Nessun CSS per pagina: tutte le pagine ereditano.
- **Modo chiaro/scuro fisso per stile** (C, E, G, J scuri, F chiaro): `Theme.apply` lo impone senza riscrivere `wave-theme` (chiave condivisa con la UI classica). «Attuale» continua a seguire Auto/Chiaro/Scuro. L'interruttore Tema è disattivato quando lo stile impone il modo, con una nota. Lo script di primo disegno in `build.mjs` conosce gli stessi modi (nessun lampo).
- **Navigazione**: C, F, G, J su desktop usano un dock flottante a sole icone (etichetta solo sulla voce attiva, `title` per le altre), in basso (J in alto); E una barra in alto. Sul telefono la tab bar flottante esistente cambia solo aspetto; E su schermi stretti conserva la barra in basso.
- **Font solo di sistema** (come ADR-0131: offline-first, nessun download): gli stili si distinguono per palette, raggi, pesi e spaziatura, non per famiglia. I font delle demo (Geist, Plus Jakarta, Inter Tight) sono usati se installati.
- **Costo**: su telefono meno sfocatura e nessuna deriva dello sfondo. Se la GPU non regge basta tornare ad «Attuale».
- Scelta dal pannello «Aspetto» di Altro (anteprime a tre colori), dal pulsante palette nella barra in alto del sito e dai comandi Ctrl/⌘+K («Stile: …»).

## Conseguenze
- Aggiungere uno stile = una voce in `SKINS` (core.js), un blocco token in `skins.scss`, il modo in `themeBoot` (build.mjs).
- Grafici e mappe leggono i token o `--accent`: `Skin.set` emette `wave:theme` così mappe e scena 3D si ridisegnano.
- Colori fissi rimasti (palette extra dei grafici a torta, marker mappa) non seguono lo stile: debito minore.
- **Scena 3D**: la scheda Auto e il 3D della Manutenzione leggono i colori dai token dello stile (`--scene-glow-a/b`, `--scene-tint`, `--hero-warn/bad`, `--ok/--warn/--bad`) con `W.tokenColor`; cambiando stile si riapplicano senza ricaricare. L'auto (vernice, ruote, luci, meteo) non cambia.
