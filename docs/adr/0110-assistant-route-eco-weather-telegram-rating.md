# ADR-0110 — Assistente: percorso, eco-guida, meteo e valutazione dal Telegram

Data: 2026-11-12. Stato: accettato (richiesta esplicita dell'utente, WI-132). **Sostituisce** la parte di [ADR-0107](0107-gemini-driving-assistant.md)
che vietava coordinate e luoghi verso Gemini; il resto di ADR-0107 resta valido.

## Contesto

Il testo dell'assistente era schematico («due notizie e amen»). L'utente vuole consigli che lo aiutino davvero: sul percorso, sul risparmio di
carburante e CO2, sul meteo. In più vuole valutare il viaggio (calmo, normale, sportivo) **dal messaggio Telegram**, senza aprire il sito.

## Decisione

| Tema | Decisione |
|---|---|
| Coordinate | Il digest del viaggio contiene `route.start` e `route.end` (lat, lon) **arrotondate a 2 decimali (~1 km)**, mai la traccia né coordinate esatte. Autorizzato dall'utente il 2026-11-12. Il prompt vieta al modello di riscriverle e di inventare percorso o strade. |
| Eco-guida | `trip_overview.calculate` aggiunge `eco` (secondi fermo a motore acceso, Start&Stop, rilascio con iniezione tagliata, oltre 130 km/h) e `ambient_c` (0x5B2 `P146_Com_tEnvT`). Il digest li espone in minuti, grammi di CO2 e percentuali (`eco`, `ambient_c`). |
| Start&Stop | Dedotto dai giri: `rpm < 300` con auto ferma, solo **dopo** il primo istante di motore acceso, ≥ 1 s. Non si usa il segnale PSA-RE `POWERTRAIN_STATE_CABIN_SIDE` **[V]**: non è confermato che l'auto lo invii. |
| CO2 | 2310 g/L (benzina, **[D]**); gli sprechi e i risparmi sono stime del modello di consumo dell'utente, non misure. |
| Percorso abituale | `similar_routes`: viaggi passati con partenza e arrivo entro ~3 km; confronto consumo e durata. |
| Meteo | `backend/weather.py` chiama Open-Meteo (senza chiave, solo in uscita, in cache 30 min) per la zona di arrivo e passa al modello un riassunto in italiano (`meteo_arrivo`). Qualsiasi errore lo lascia fuori. Spento con `WAVECAR_WEATHER=0`. Il traffico non ha una fonte gratuita affidabile: escluso. |
| Valutazione da Telegram | Il messaggio di fine viaggio ha una tastiera inline (😌 Calmo · 🙂 Normale · 🏎️ Sportivo). Il tocco passa dal bot (`callback_query`, solo dalla chat configurata) e usa lo stesso `trip_history.set_style` del sito: la nota dell'utente non viene toccata. Il bottone scelto riceve ✅ e si può cambiare. |
| 429 di Gemini | Distinto in «al minuto» (attesa e un solo nuovo tentativo; il modello non è esaurito) e «al giorno» (esaurito fino a mezzanotte del Pacifico). Se Google non lo specifica vale il significato prudente di prima. |

## Conseguenze

- `SCHEMA_VERSION` dei digest passa a 3 (si ricostruiscono da soli); `PROMPT_VERSION` a 4 (i testi salvati si riscrivono alla richiesta successiva).
- `notification_deliveries` ha la colonna `buttons` (migrazione additiva, automatica): ogni modifica del testo del messaggio rimanda la tastiera,
  altrimenti Telegram la toglierebbe.
- I digest leggono lo stile dell'utente dalla tabella delle valutazioni a ogni lettura: una valutazione data dopo la costruzione del digest conta subito.
- Con il piano gratuito di Gemini i contenuti inviati possono essere usati da Google per migliorare i propri prodotti **[V]**: per questo le coordinate sono
  grossolane e nessun identificativo del veicolo, targa o orario esatto viene inviato.
- Da verificare sui dati reali dopo il deploy **[V]**: che 0x5B2 arrivi con valori plausibili, che `rpm < 300` ad auto ferma coincida con gli arresti dello Start&Stop,
  e che la risposta di Open-Meteo sia raggiungibile dal container.
