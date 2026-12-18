# ADR-0142 — Uso dei freni, percorsi abituali e punti critici

Data: 2026-11-26. Stato: accettato (richiesta dell'utente: «Implementa questi: uso del freno, percorsi abituali, mappa dei punti critici»; «per i valori CAN, basati sul repo PSA-RE di OpenLeo … AEE2010.FULL o .EV»). Lavoro: WI-151, WI-152, WI-153, interfaccia GUI-071.

## Contesto
- `0x3CD` arriva in ogni snapshot (`can_policy.ALWAYS_SENT_CAN_IDS`), ma il DBC del repo chiama il campo `BRAKE_PRESSURE` con fattore 1 e nessuna unità. Il firmware (signal bank del Driving v3) lo legge già in bar.
- PSA-RE (`buses/AEE2010.full/HS.IS/3CD.yml`, BRAKE_IN_PROGRESS_STATUS) lo chiama MASTER_CYLINDER_PRESSURE: bit 6.7–7.4 contati da 1, fattore 0,1, offset −55, bar, min −55, max 354,4, non valido `0xFFF`, default `0x226` (= 0 bar). L'estrazione coincide con il valore grezzo di cantools su 3000/3000 messaggi della copia di analisi.
- Sui dati reali (copia al 05/11): 356 frenate in marcia, picco mediano 9 bar, p90 18, p99 42; da fermi si tengono circa 12 bar; campioni ogni 0,5–1 s.
- I digest hanno già partenza e arrivo arrotondati a ~1 km (ADR-0110); le manovre v3 hanno la posizione di inizio dal firmware. Di queste 319 su 408 sono JERK, che su quest'auto misura la vibrazione (KNOWN_ISSUES F1).

## Decisione
- **Scala PSA-RE in Python** (`backend/brake_usage.py`), senza modificare il DBC: il suo hash protegge le estensioni del veicolo (KNOWN_ISSUES B0).
- **Frenate** (parametri `brake-usage-1.0.0`, provvisori):
  - una frenata parte a 2 bar con l'auto oltre 3 km/h e finisce sotto 1 bar o a auto ferma (< 1 km/h);
  - la pressione tenuta da fermi non è frenata;
  - una pausa oltre 2 s chiude la frenata e non si integra;
  - dolce sotto 10 bar di picco, forte da 25 bar;
  - indice di usura = ∫ pressione × velocità (bar·km), ogni 100 km osservati;
  - niente velocità di salita della pressione: con un campione al secondo sarebbe rumore.
- **Calcolo** nel riepilogo del viaggio (`trip_overview.calculate`, chiave `brake`) e nel digest: schema **4**, chiavi `brake` e `brake_points`. Le posizioni delle frenate forti (al massimo 40 per viaggio, 4 decimali) restano fuori dal digest pubblico (`PRIVATE_KEYS`) e non vanno mai all'assistente.
- **Manutenzione**: `status.brake_use` confronta gli ultimi 30 giorni con i viaggi precedenti, pesando i km. È un indice relativo: non cambia scadenze né avvisi `maintenance_due`. Lo mostrano le voci `brake_pads` e `brake_discs`.
- **Percorsi abituali** (`backend/usual_routes.py`):
  - **Raggruppamento**: deterministico, dal viaggio più vecchio. Un viaggio entra nel primo percorso che ha partenza e arrivo nella stessa cella da 0,01° o in quella accanto; la direzione conta.
  - **Identità**: l'id è un hash delle estremità del viaggio che ha aperto il percorso. Servono almeno 2 viaggi da 1 km.
  - **Statistiche**: mediane solo sui viaggi con copertura CAN ≥ 50 %.
  - **Orario migliore**: un'ora di partenza si confronta solo se vista in due giorni diversi, e solo se le ore confrontabili sono almeno due.
  - **Nomi**: la zona più vicina che copre l'estremità (raggio + 700 m), altrimenti «Luogo A, B…» per frequenza.
- **Punti critici** (`backend/hotspots.py`): griglia da ~150 m con due fonti.
  - **Fonti**: le manovre con posizione propria (fix ≤ 3 s, HDOP ≤ 5, tipi dai componenti) e le frenate forti misurate dalla pressione.
  - **Filtri**: JERK è escluso di default e si chiama «Vibrazioni (sperimentale)». Periodo 30/90/365 giorni o sempre, gravità minima.
  - **Ordine**: prima le celle che tornano in giorni diversi.
- **API** in `insight_api.py`: `GET /api/insights[/devices/{d}]/routes`, `…/routes/{id}`, `…/hotspots`. Ogni richiesta ricostruisce al massimo 3 digest mancanti (`BACKFILL`) e dice quanti ne restano.
- **Interfaccia**:
  - Guida: schede «Percorsi» e «Punti critici»; la striscia delle 24 ore di partenza è il centro del dettaglio di un percorso.
  - Viaggio: scheda «Freni».
  - Manutenzione: riga «Uso dei freni» sulle voci Pastiglie e Dischi.

## Conseguenze
- **Picchi**: sono sottostimati (un campione al secondo, bus a 10 ms). Le soglie vanno riviste con altri dati e con il giudizio dell'utente.
- **Ricostruzione dei digest**: lo schema 4 rifà tutti i digest, al massimo 3 per richiesta (5 per l'assistente, 3 per i costi). Finché non sono rifatti, freni e frenate forti mancano su quei viaggi e le pagine lo dicono.
- **Precisione dei percorsi**: partenza e arrivo sono a ~1 km. Due posti vicini (meno di ~2 km) possono finire nello stesso percorso, uno lontano 2 km no.
- **Riservatezza**: le posizioni delle frenate sono a ~11 m e stanno solo nel database e nelle pagine con login. Non vanno all'assistente, ai link condivisi né a Telegram.
