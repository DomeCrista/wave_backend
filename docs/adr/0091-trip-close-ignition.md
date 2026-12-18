# ADR-0091 — Chiusura dei viaggi fisici: quadro spento o 15 minuti di stop

Data: 2026-11-05. Stato: accettata su richiesta utente. WI-123.

**Contesto.** La regola precedente chiudeva il viaggio dopo 120 s con `rpm==0 && speed<=1`. Nei dati reali (134 boot, 4 chiusure) ha chiuso solo a quadro acceso, ad esempio con lo Start&Stop a un semaforo, e mai a chiave spenta: dopo lo spegnimento gli rpm diventano nulli e il conteggio si azzera.

**Decisione.**
1. Il viaggio si chiude subito con `P372_T15_st` (0x348) fresco a 0 e auto non in movimento.
2. In alternativa si chiude dopo 15 min continui di `rpm==0 && speed<=1`, con fine all'inizio dello stop.
3. "Posizione ferma" è la velocità CAN, non il GPS, che oscilla di decine di metri da fermo.
4. I segmenti automatici di viaggi `COMPLETED` sono definitivi: il ricalcolo li salta.

**Evidenza sui segnali.**
| Segnale | Marcia | Motore fermo, quadro acceso | Spegnimento |
|---|---|---|---|
| `P372_T15_st` | -1 | -1 (3123 campioni fermo, nessun 0) | 0 (14 spegnimenti su 14) |
| `P134_Com_stEng` | 3 | 4 `Stopped` | 1 `Cut`, ma vale 1 anche prima dell'avviamento |
| `IGNITION` (0x572) | 1 | 1, con 0 sporadici | 0 con ritardo di alcuni secondi |

**Alternative scartate.** Colonna dedicata in `driving_trip_observations`: richiede una migrazione con copia di un DB da oltre 4 GB, mentre il dato è già in `dbc_samples`. Riunire i viaggi già divisi: escluso dall'utente.

**Conseguenze.** `P372_T15_st` è un bit senza descrizione nel DBC: il significato è dedotto dai dati **[D]**. Se manca o non è fresco resta solo la regola dei 15 min. Nessun segnale osservato distingue lo Start&Stop da altri arresti a quadro acceso. Le coppie 74/75, 75/76, 130/131 e 137/138 restano separate.
