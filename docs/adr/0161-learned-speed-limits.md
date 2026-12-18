# ADR-0161 — Limite successivo: dalla linea del viaggio nel Replay, appreso dai viaggi nella Live

Data: 2026-12-02. Stato: accettato (decisione dell'integratore). Lavoro: WI-176, GUI-099. Base: [ADR-0159](0159-speed-limit-camera.md), [ADR-0149](0149-trip-signal-accumulators.md).

## Contesto
La telecamera frontale scrive solo il limite del cartello appena passato (0x5F2): non conosce il limite davanti. Nel Replay il futuro del viaggio è noto; nella Live no.

## Decisione
- **Replay**: `GET /driving/devices/{id}/trips/{trip}/speed-limits` restituisce solo i cambi del limite del viaggio sul tempo del Replay (`{t_ms, kmh, state, robust}`, ≤ 5000, `truncated`), una scansione dei frame 0x5F2 per boot, cache esatta come le altre letture del viaggio. Il browser calcola limite al cursore, prossimo cambio e metri (dalla distanza cumulata della velocità, `S.odo`), tratti oltre il limite (velocità > limite + tolleranza, limiti ≥ 30 km/h).
- **Live**: l'accumulatore `speed_limit-1.1.0` salva sotto `points` (privati, ADR-0149/0110) i punti dove il limite letto cambia (`kind: 'change'`, lat, lon, limite nuovo, direzione di marcia dal GPS, ≤ 120 per viaggio). `backend/trips/learned_limits.py` li raggruppa in celle di 30 m con direzione entro ±30° e stesso limite; vale un gruppo confermato da **almeno 2 viaggi** e non battuto da gruppi in disaccordo nello stesso punto. La Live riceve `current_trip.next_limit = {kmh, distance_m, trips, confidence, source:'learned'}`: primo cambio davanti entro 1 km (cono di ±30° e al massimo 50 m o un quarto della distanza di lato), mai lo stesso limite di adesso.
- Costo: l'indice si costruisce in un thread a parte dai riassunti salvati e si rinnova ogni 10 minuti; la risposta è una ricerca in poche celle da 250 m con cache a celle (256 voci). Nessun lavoro nell'ingest. Accumulatore sempre O(1) per campione (un'ancora e due moltiplicazioni, nessun dict).
- Testi: sempre «probabile 50 tra ~400 m (da 3 viaggi)», «stima dai tuoi viaggi». Senza dati sufficienti non si mostra nulla. Lo score non cambia; il limite resta fuori da Gemini (`GEMINI_HIDDEN_SIGNALS`), le posizioni non lasciano il backend (né `next_limit` né i link condivisi le contengono).

## Alternative scartate
- Limiti da OpenStreetMap (`maxspeed`): accordo dell'80 % con la telecamera, servirebbero dati e geometria esterni; resta un'idea per quando servirà la forma delle strade.
- Calcolo per richiesta dai frame dei viaggi passati: troppe letture sul home server per ogni dato della Live.
- Celle di 250 m (come la copertura): troppo grandi, due cartelli vicini si confonderebbero.

## Limiti
- Niente geometria delle strade: in curva stretta o a un incrocio il cambio «davanti» può essere su un'altra strada o mancare (KNOWN_ISSUES, 2026-12-02).
- Servono viaggi ricostruiti con `speed_limit-1.1.0`: la nuova versione fa ricostruire i riassunti, poco alla volta.
- Un limite cambiato da poco (cantiere) resta appreso finché i viaggi nuovi non superano quelli vecchi.
