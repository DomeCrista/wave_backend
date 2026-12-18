# Development Guidelines — Backend & Frontend

> Ricavate dal codice reale e da `AGENTS.md`. Dove il codice è incoerente,
> seguire lo stile del **file che si sta modificando**.

## 1. Regole non negoziabili (da AGENTS.md / ADR)

1. **Il codice è la fonte di verità**; i documenti vanno corretti se divergono.
2. **Non modificare file generati**: `backend/generated/`, `backend/static/live.html`,
   `trips.html`, `trip.html`, `backend/static/gui/**`, `docs/telemetry/dbc-signal-reference.*`.
   Cambiare il generatore/sorgente e rigenerare.
3. **DBC `dbc/psa_aee2010_r3.dbc` = fonte delle formule fisiche**. Le label
   possono rinominare, non cambiare scala/unità. Estensioni raw solo se confermate
   dall'utente e registrate in ADR (vedi `vehicle_signal_extensions.py`).
4. **Non inventare** pin, formule, comandi modem, requisiti backend. Le decisioni
   stabili vanno in `docs/adr/NNNN-*.md` (nuovo ADR, mai riscrivere un ADR accettato) e nell'indice.
5. **Mai segreti nel repo**: credenziali, APN, certificati, endpoint di produzione
   solo in file `*.local.*` gitignored o env.
6. **Non mischiare** in un task firmware, backend e frontend (AGENTS.md).
   Un lavoro GUI segue la serie `GUI-NNN`, backend `WI-NNN`.
7. **Dati acquisiti immutabili**: non scrivere mai su `messages.raw_payload`,
   `driving_packets`, evidenze, run storici. Le modifiche ai viaggi passano da
   preview/apply (ADR-0077). Nessun nuovo DELETE fisico.
8. **DB reale**: non aprire/migrare/cancellare `telemetry.sqlite3` nei test;
   usare DB temporanei o copie. Non cancellare WAL/SHM a mano.
   Restart del backend o modifiche al DB operativo solo su richiesta esplicita.
9. **GUI**: CoolAdmin obbligatorio (ADR-0049); icone solo dal template
   (Font Awesome incluso) tramite `docs/gui/live-icons.md`; non generare/scaricare
   nuove icone; conservare animazioni/skeleton/spinner collegati a stati reali;
   rispettare `prefers-reduced-motion`; mantenere `/debug` (Debug/Backup).
10. **Valori assenti ≠ zero**, stale ≠ valido, stime marcate come tali e mai
    presentate come misure; nessuna interpolazione silenziosa (gap visibili).

## 2. Python (backend)

### Struttura e naming
- Moduli in pacchetti per argomento (`backend/<pacchetto>/`, ADR-0144, tabella in CODEBASE_MAP §2), `snake_case`; un modulo nuovo va nel pacchetto del suo argomento; import assoluti `from backend.<pacchetto>.<modulo> import …`; cartelle del progetto solo da `backend.core.paths`. Classi servizio `XxxService`,
  storage `TelemetryStorage`; costanti `UPPER_SNAKE`.
- Moduli recenti (driving/trip) usano stile compatto (`;` su una riga, nomi
  brevi `c`, `p`, `e`); moduli core (`storage.py`, `api.py`, `mqtt.py`) usano
  stile esteso con type hints. Non riformattare file interi.
- Import locali dentro funzione usati per evitare cicli (es. `trip_api` ↔ `driving_api`).

### Accesso al DB
- Usare **sempre** `storage._lock`:
  - lettura: `with storage._lock: ...`
  - scrittura atomica: `with storage._lock, storage.connection: ...`
  - operazioni con check-then-write concorrenti: `BEGIN IMMEDIATE` (vedi `TripHistoryService.transaction`).
- Lavori lunghi: batch (250/1000 righe) rilasciando il lock tra un batch e l'altro.
- uint64 come stringa; confronti con `length(col), col`. Mai convertire a REAL.
- Nuove tabelle: migrazione additiva con `CREATE TABLE IF NOT EXISTS`,
  incremento `STORAGE_SCHEMA_VERSION`, aggiornare `validate_schema`, garantire backup.

### Errori
- Errori di input dati wire → `IngestionError(code, message)` (`errors.py`), code `snake_case` stabile.
- Errori di query/parametri → `ValueError` (mappato a 400 da api/routers).
- Conflitti logici viaggi → `ValueError` con testo contenente `conflict`/`expired`/`later modifications` (mappato a 409 in `trip_api`).
- Worker: catturare eccezioni per job, persistere errore (`driving_jobs.error`), non far morire il thread.

### Limiti
- Ogni endpoint/stream deve avere limiti espliciti (limit, offset, dimensione
  body, numero elementi). Riusare i pattern esistenti (`_page`, `min(limit,100)`).

## 3. JavaScript (frontend)

- **Vanilla JS**, nessun bundler/framework; ogni file è un IIFE con `'use strict'`
  che espone un global (`root.WaveXxx=`); i moduli puri esportano anche
  `module.exports` per i test Node (`live-model.js`, `live-map.js`).
- Helper locali: `$=id=>document.getElementById(id)`, `node(tag,cls,text)`.
- Testi UI **in italiano**; numeri con `Intl.NumberFormat('it-IT')`.
- Richieste: `fetch` con `AbortController`, timeout (5 s in Live), contatore
  `generation` per scartare risposte tardive; `cache:'no-store'`.
- Durate/età uint64 con `BigInt` (`LiveModel.formatDuration`, `uint`).
- Preferenze solo in `localStorage` con chiavi versionate `wave.<nome>.v1`.
- Sorgenti in `gui/wave/src/` → `npm.cmd --prefix gui/wave run build`; i file
  in `backend/static/*.js` non generati si modificano direttamente.
- Per nuovi asset statici: aggiungerli al build (manifest) — il server serve
  **solo** path nell'allowlist.
- **Schede dell'interfaccia Next** (GUI-063, GUI-068, ADR-0137; blocchi e
  adattamento in `gui/wave/src/next/blocks.js` (`W.b`, `W.b.fitter`), regole in
  `next/cards.scss`, disposizione in `next/grid.js`): una scheda nuova si compone
  **solo** con i blocchi di `W.b` (`card`, `stat`, `value`, `list`/`row`, `kv`,
  `facts`, `chart`, `note`, `foot`, `text`, `acts`, `empty`, `slot`,
  `kpi`/`meter`/`tile`), mai con `section.card` scritto a mano; mai una dimensione
  scritta a mano (niente `size`): la griglia misura il contenuto e la scheda si
  adatta alla misura ricevuta (grafici con `svg.redraw`, righe che ci stanno,
  due colonne se larga, essenziale se piccola). Un blocco nuovo che può accorciarsi
  va aggiunto all'ordine di `fitter`; gli stili in linea di `fitter` riguardano
  solo la disposizione, mai colori o caratteri. Solo le schede senza larghezza
  naturale dichiarano `kind` (`hero`, `full`, `map`, `chart`, `scene` = 3D dentro
  la pagina); i moduli lunghi usano `full`. Ogni pagina con schede è una griglia
  (`W.grid`/`W.grid.of`): KPI come tessere singole (`W.pages.tileSet`), pagine a
  schede in alto con `W.pages.tabbed` (una griglia per scheda); le schede si
  costruiscono una volta e si riempiono con `B.fill`/`tile.set`. Due modi per
  pagina, scelti dall'utente in «Personalizza» (`W.grid.active()`): **Riempi**
  (file senza buchi) e **Libera** (posto scelto dall'utente: `x`/`w` in mezze
  celle, `y`/`h` in righe fisse di 24 px, minimo 84 px). Le funzioni di
  disposizione sono pure e provate in `test/frontend/next-grid.test.cjs`. Niente
  pulsanti sospesi in cima alla pagina: un'azione sta nell'intestazione della
  scheda che riguarda; i dati propri di una pagina si ricaricano con l'aggiorna
  generale (`reload()` della vista). Spazi solo dalla scala 4/8/12/16, bordo
  interno 16 px; caratteri a dimensione fissa (mai rimpicciolire un testo per
  farlo entrare: i testi su una riga si troncano con «…» o scorrono, `fitText`
  in `grid.js`); testi che vanno a capo esclusi dalla larghezza naturale.
  Zone che cambiano di continuo senza cambiare misura (replay): attributo
  `data-grid-still`, così la griglia non rimisura la scheda (dare loro una
  larghezza minima fissa). I valori scorrono da soli fra due dati (`soft.js`,
  ADR-0139): scrivere sempre il testo finale, mai animarlo a mano;
  `data-soft="off"` esclude una zona, `W.soft.drive` per archi e posizioni.

## 4. Testing

**Regola (WI-174, 2026-12-01)**: durante il lavoro si lancia solo ciò che serve, con `python tools/run_tests.py --changed` (confronta con `origin/develop` più le modifiche non committate, mostra quali test sceglie e perché; un file in `backend/core/`, `backend/web/api.py` o `backend/ingest/service.py` allarga alla suite Python intera; la scelta segue gli import a un livello, non è transitiva). La suite completa (`--all`: Python + Node unit, ~3,5 minuti) si lancia **una volta prima della PR**. Gli smoke browser (`*_browser.*`) non girano mai di default: solo quello dell'area toccata, con `--smoke NOME` (es. `--smoke next_browser`). `--dry-run` mostra la selezione senza eseguire. I test che dipendono da strumenti non installati usano `skipUnless` con il motivo; un test rosso non va ignorato né silenziato: o si corregge o si apre una voce in `KNOWN_ISSUES.md`. I file confrontati byte per byte o con hash (`.proto`, DBC, riferimenti generati) sono forzati a LF in `.gitattributes`: su Windows il checkout CRLF li romperebbe.

| Suite | Comando | Note |
|---|---|---|
| Selezione per modifiche | `python tools/run_tests.py --changed [BASE]` | lavoro quotidiano; `--all` completa, `--smoke NOME...` solo smoke, `--dry-run` mostra la scelta; test in `test/test_run_tests_tool.py` |
| Python (tutto) | `.venv\Scripts\python.exe -B -m unittest discover -s test -p "test_*.py" -v` | DB temporanei (`tempfile`), fixture in `test/data` |
| Node unit | `node --test test/frontend/*.test.cjs` | in CI (Node 24) |
| GUI generata | `npm.cmd --prefix gui/wave run check` | verifica output aggiornati |
| Artefatti generati | `python -B tools/check_generated.py` | richiede toolchain nanopb |
| Binding driving v1/v3 | `python tools/generate_driving_proto.py [--firmware ../wave_firmware] [--only driving_v3] [--check]` | richiede `protoc 30.0` nel PATH; con `--firmware` copia lo schema dal firmware e aggiorna sha256 |
| Smoke home Live in Edge headless | `node test/frontend/live_home_browser.cjs` | manuale, serve Edge; backend seed isolato (`live_home_browser_server.py`), screenshot nella cartella temporanea |
| Smoke webapp telefono in Edge headless | `node test/frontend/webapp_browser.cjs [cartella]` | manuale, serve Edge; dati finti da `webapp_browser_server.py`, iPhone 16 Pro 402×874, chiaro e scuro, screenshot nella cartella |
| Smoke interfaccia Next in Edge headless | `node test/frontend/next_browser.cjs [cartella] [--finestra \| --gpu]` | manuale, serve Edge (di default senza finestra e con GPU emulata; `--finestra` lo apre visibile con la GPU reale, più veloce ma occupa lo schermo e va lasciato scoperto; `--gpu` usa la GPU reale senza finestra: consigliato); desktop, tablet e iPhone, chiaro e scuro, stessi dati finti di `webapp_browser_server.py` |
| Smoke GUI in Edge headless | `node test/frontend/maneuvers_browser.cjs` | manuale, serve Edge e il CDN MapLibre; avvia un backend seed (`maneuvers_browser_server.py`) |
| Parità contratto manovre | `python tools/check_driving_v3_parity.py [--firmware ../wave_firmware]` | sola lettura |
| Browser | `test/frontend/*_browser.py`, `smoke_*.py` | manuali (Edge), non in CI |

- Ogni modifica funzionale richiede test proporzionati (AGENTS.md).
- Naming: `test/test_<area>.py` con `unittest.TestCase`; `test/frontend/<area>.test.cjs` con `node:test`.
- Non dichiarare PASS un test non eseguito; documentare impedimenti nel work item.

## 5. Git

- Branch di lavoro: `develop`; `main` come base PR. Feature branch per PR (`refactoring-frontend`, …).
- Messaggi: prefisso stile conventional (`feat:`, `fix:`, `refactor:`), spesso in italiano.
- Commit/push solo su richiesta. Non committare DB, profili `*.local.*`, `node_modules`.
- `.gitattributes`: `gui/wave/**` LF; output generati `-text` (byte-reproducibili).

## 6. Documentazione di processo

- Prima di implementare: work item in `docs/work-items/` o `docs/gui/work-items/`
  con stato `ready`; passarlo a `in-progress`; a fine lavoro `done` con test eseguiti.
- Aggiornare `docs/project-status.md` (in testa, data e prossimo passo) e, se
  serve, ADR + indici.
- Aggiornare la knowledge base `docs/project-context/`.

## 7. Anti-pattern da evitare (osservati o vietati)

- Calcolare valori fisici nel frontend o reinterpretare byte CAN fuori dal DBC
  (eccezione documentata: modello carburante utente in `trip_overview.py`).
- Interpolare dati mancanti senza marcarli (le curve ricostruite sono rosse, ADR-0055/0058).
- Query non limitate o che caricano interi boot in memoria senza paginazione.
- Aggiungere SQL nei router senza lock.
- Cambiare parametri score senza nuova `version` (l'avvio fallisce apposta).
- Usare `tools/start_backend.py` con il firmware `wave_firmware` (carica il profilo TLS privato).
- Introdurre CDN/script esterni non già presenti.
