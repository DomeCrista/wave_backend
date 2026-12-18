# ADR-0088 — Stream manovre Driving v3

Data: 2026-11-04. Stato: accettata su richiesta utente. WI-122, GUI-035.

**Contesto.** Il firmware ha sostituito Driving v2 (23 tipi evento, `DrivingEventBatch`, evidenze raw) con il motore «Driving Maneuvers v3»: 4 tipi (frenata, accelerazione, sterzata, strattone), un arbitro che fonde le rilevazioni vicine in una manovra, qualità limitata ai segnali usati e invio a fine manovra di un riepilogo più una traccia a 20 Hz. Il contratto è `driving_v3.proto` (`DrivingPacket`, schema 3, detector 3), topic `…/driving/maneuvers`.

**Decisioni.**
1. **Flusso separato**: nuove tabelle (schema 9) e nuova pipeline `ManeuverService`; il flusso e le tabelle v2 non cambiano e continuano a servire i dati storici. Nessun doppio invio dal firmware.
2. **Pacchetti grezzi immutabili + proiezione ricostruibile** (stessa regola del raw di telemetria): `maneuver_packets` conserva ogni pacchetto valido; `maneuvers` si ricalcola.
3. **Il backend non rileva né ricalcola**: valida, conserva, riassembla e presenta. Le soglie in vigore arrivano negli Health (`maneuver_configs` per `config_hash`).
4. **Un riepilogo senza traccia è comunque accettato** (`trace.status = absent`): perdere il riepilogo sarebbe peggio. Chunk arrivati prima del riepilogo restano in attesa; un chunk in ritardo ripara la proiezione.
5. **Qualità per manovra**: `data_incomplete` = `SIGNAL_GAP`/`QUEUE_LOSS`; `missed_samples` per i soli segnali usati. Gli overflow del controller CAN non diventano un flag (quasi sempre acceso): restano un contatore negli Health.
6. **Nessun punteggio**: soglie non calibrate. Il viaggio mostra conteggi tipo × severità; `score: null`.
7. **Schema vendorizzato dal firmware** con sha256 (`proto/driving-v3-source.json`) e verifica di parità (`tools/check_driving_v3_parity.py`).
8. uint64 come stringa (JSON, DB TEXT, `start_key` a 20 cifre per ordinare e filtrare intervalli).

**Conseguenze.** Il database passa a `user_version = 9` con backup `.pre-wi122-`. Prima di usare un dispositivo con firmware v3 il backend deve essere aggiornato e riavviato (altrimenti i pacchetti non vengono sottoscritti). I dati v2 non vengono migrati: sono un altro modello. Il punteggio resta rinviato alla calibrazione su guide reali.
