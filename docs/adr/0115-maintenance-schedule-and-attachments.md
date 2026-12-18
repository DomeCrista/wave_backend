# ADR-0115 — Manutenzione programmata, intervalli, allegati e componenti sul modello 3D

Data: 2026-11-12. Stato: accettato (richiesta dell'utente, WI-137). Si appoggia a [ADR-0113](0113-fuel-refuels-and-costs.md) (pagina Costi) e [ADR-0106](0106-telegram-notifications.md) (notifiche).

## Contesto

Il sito conosce km e viaggi ma non dice quando fare tagliando, freni o gomme, e non conserva le fatture. Si vuole un promemoria per km e per tempo, uno storico di interventi con
fatture/foto, i costi nella pagina Costi (sezione separata dal carburante) e una pagina con il modello 3D già in uso, semitrasparente, dove i componenti da tenere d'occhio sono
colorati per stato e il clic li inquadra con i dettagli.

## Decisione

| Tema | Decisione |
|---|---|
| Km correnti | Ultimo valore valido del contachilometri CAN `0x552 P015_Com_lTotDst` (finestra degli ultimi 1 000 000 di messaggi, cache 60 s). Senza CAN: lettura manuale + km dei viaggi successivi (stima, dichiarata come tale). Mai un valore inventato: senza fonte la scadenza a km non si calcola e la nota lo dice. |
| Voci | Tabella `maintenance_items` per dispositivo, con 18 predefinite per la 208 II GT PureTech 100 (intervalli tipici da confermare sul libretto **[V]**). Intervallo in km e/o mesi: vince la scadenza più vicina. Una voce senza ultimo intervento è «Da configurare» e **non genera notifiche**; fanno eccezione cinghia (km da nuova) e revisione/cinghia a tempo, calcolate dalla data di immatricolazione se impostata. |
| Interventi | `maintenance_log`: l'ultimo registro attivo di una voce è il suo ultimo intervento. Nessun DELETE: «Annulla» marca `voided` (e ripristina), come per i viaggi. La voce madre «Tagliando completo» registra anche olio e filtro abitacolo (stesso gruppo); il costo resta sulla riga madre, così non si conta due volte. |
| Allegati | PDF, JPEG, PNG, WebP, HEIC, max 12 MB e 12 per intervento, 2 GB in totale. Il **contenuto** è riconosciuto dai primi byte (non dal nome né dal tipo dichiarato). File su disco in `attachments/` accanto al database, nome = hash del contenuto (stesso file = una copia), metadati in `maintenance_attachments`; mai percorsi dal client. Download con `nosniff` e, per le immagini, `Content-Security-Policy: sandbox` (il visualizzatore PDF del browser non funziona sotto sandbox, quindi il PDF non lo ha). Senza cartella (DB in memoria) gli allegati sono disattivati (503). |
| Upload | `POST` a corpo grezzo (non base64), con scadenza del corpo di 120 s invece dei 5 s dei JSON: una foto da telefono su rete mobile. Resta limitato in dimensione. |
| Costi | `/api/costs/summary` aggiunge `maintenance` (totale, serie per periodo, per voce, righe con allegati). La pagina `/costs` ha una sezione **separata**: i totali di carburante restano invariati. |
| Notifiche | Nuovo tipo `maintenance_due` (configurabile come gli altri). Un controllo ogni 10 minuti; una notifica per voce, per stato (`soon`/`overdue`) e per ultimo intervento: registrare l'intervento o annullarlo cambia la chiave. Testo con km/giorni e link a `/maintenance`. |
| Pagina | `/maintenance`: modello 3D con `WaveCar208` esteso (`stage`, `xray`, `focus`, `internals`) senza toccare il resto; componenti proxy (motore, filtro abitacolo, freni, gomme per asse, batteria, refrigerante, cambio) e marcatori cliccabili; chip e tabella equivalenti per tastiera e schermi senza WebGL. |

## Alternative scartate
- Allegati come BLOB in SQLite: una sola connessione condivisa con ingest e analisi, file da megabyte la rallenterebbero.
- Base64 in JSON: +33% di dati e il limite di 4 KB del corpo JSON.
- Km solo manuali: l'auto li pubblica già sul CAN.

## Conseguenze e limiti
- Il contachilometri CAN non è stato verificato sui dati reali dell'auto **[V]**; i valori predefiniti sono tipici, non del libretto **[V]**; la posizione dei componenti sul modello è approssimata **[D]**.
- Le notifiche Telegram non hanno bottoni «Fatto»/«Rimanda»: solo testo e link.
- Nessuna eliminazione fisica degli allegati (annullati, restano su disco).
