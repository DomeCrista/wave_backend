# ADR-0109 — Drive Score 1.1.0

Data: 2026-11-12. Stato: accettato (richiesta e conferme esplicite dell'utente, WI-133). Aggiorna ADR-0092: stesso schema di punteggio, parametri nuovi.

## Contesto

Sui viaggi reali il modello `maneuver-score-1.0.0` dava **0** a ogni viaggio, anche a uno giudicato calmo (viaggi 15 e 17, 2026-11-12). Lo score lab
(WI-133) ha mostrato che nessuna combinazione di gravità e scala bastava: JERK scattava ≈ 300 volte ogni 100 km in modo uguale su un viaggio
calmo e su uno sportivo (313 contro 294) con accelerazione ricavata dalla velocità quasi nulla, cioè **vibrazione dell'accelerometro**; STEERING,
basato sul jerk laterale, valutava come aggressive le curve urbane normali (2,5-3 m/s²); la velocità in autostrada non è vista da nessun
rilevatore. Il viaggio calmo conteneva un'accelerazione con picco 7,1 m/s² a ≈ 60 km/h che l'utente non ricorda e che la media sulla durata
non conferma.

## Decisione

Il punteggio di produzione è il **modello `maneuver-score-1.1.0`** (`MODEL_11` in `driving_score_v3.py`). Stessa formula (punti per 100 km,
`100·exp(−tasso/scala)`), parametri nuovi:

| Elemento | 1.0.0 | 1.1.0 |
|---|---|---|
| JERK | peso 0,5 | **peso 0**: si conta e si mostra, non pesa |
| STEERING | severità dal jerk laterale del firmware | severità dall'**accelerazione laterale** massima: < 3 m/s² non conta (curva normale), 3 lieve, 4 media, 5 forte; peso 0,8 |
| ACCELERATION | severità dal picco filtrato | per le manovre di accelerazione, severità dalla **media sulla durata** (Δvelocità/tempo): < 2,0 non conta, 2,0 lieve, 2,8 media (0-100 in 10 s), 3,6 forte; peso 0,7 |
| ACCELERATION dentro altre manovre | severità del firmware | al massimo **lieve** (non c'è una media per giudicarla e il picco è inaffidabile) |
| BRAKING | picco | invariato |
| Velocità | assente | penalità cumulativa al minuto: 0,5 oltre 110 km/h, +2 oltre 130, +4 oltre 150 (categoria `speed`) |
| Scala | 60 | **120** |

- Lo stato resta `provisional`: valori scelti per ragioni fisiche e verificati su **due** viaggi giudicati (attesi 15 calmo ≈ 73 e 17 sportivo ≈ 36, contro 0 e 0);
  da ritarare con più giudizi. Il punteggio si ricalcola dai pacchetti immutabili, quindi cambiare i parametri non costa dati.
- Le soglie del firmware (jerk, sterzo) non cambiano in questa decisione: resta un lavoro separato nel repo `wave_firmware` (alzare la soglia JERK,
  filtrarlo di più, confermarlo con l'accelerazione dalla velocità; sterzo in accelerazione laterale).
- Lo **score lab** (`/api/insights/devices/{device}/score-lab`) confronta 1.1.0 con 1.0.0 e con varianti, a ogni viaggio.
- I digest di viaggio (ADR-0107) si ricalcolano (`schema_version` 2) e marcano `score_reliable` falso per i punteggi 1.0.0.

## Conseguenze

- I punteggi mostrati in Storico, Live, report Telegram e digest cambiano per tutti i viaggi (ricalcolati al volo): oggi «0 · Brusco» ovunque.
- La velocità è misurata con soglie assolute; il confronto con il **limite della strada** richiede i limiti OSM (non ancora disponibili).
- Con pochi viaggi giudicati i valori non sono tarati: servono viaggi calmi, normali e sportivi etichettati.
