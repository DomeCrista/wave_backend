# ADR-0107 — Assistente di guida con Gemini: il backend calcola, Gemini racconta

Data: 2026-11-12. Stato: accettato (fase 2 implementata; fasi 3-5 da fare). Richiesta esplicita dell'utente (WI-132). **Parzialmente sostituito da [ADR-0110](0110-assistant-route-eco-weather-telegram-rating.md)**: coordinate di partenza e arrivo (arrotondate) e meteo ora possono andare verso Gemini.

## Contesto

L'utente vuole un assistente che conosca tutti i viaggi, scriva un report breve e dia consigli **predittivi** (consumo, stile di guida,
viaggi futuri, auto). Ha una chiave dell'API Gemini sul **free tier**: Flash pieni 20 richieste al giorno, Flash Lite 500, Gemma 14.400,
Pro nessuna quota. Sul free tier i contenuti possono essere usati da Google (in SEE si applicano i termini a pagamento **[V]**).

## Decisione

- **Il backend calcola tutti i numeri**: digest per viaggio, profilo di guida, previsioni deterministiche (`backend/trip_digest.py`).
  Gemini riceve numeri già calcolati e li racconta in italiano, pochi e predittivi; non calcola né inventa cifre.
- **Digest**: proiezione compatta e ricalcolabile di un viaggio (tabella `trip_digests`, chiave `boundary_version`): quando
  (giorno/fascia oraria locale), distanza, durata, velocità, quote di tempo urbano/extraurbano/veloce (proxy sulla velocità, non
  ancora OSM), manovre per 100 km, punteggio per categoria, consumo stimato dal modello utente e riferimento MyPeugeot, giudizio utente.
- **Cosa lascia il backend**: solo la forma pubblica del digest. **Niente coordinate, id del dispositivo, id del viaggio o timestamp
  esatti.**
- **Previsioni** (`build_forecasts`): prossimo viaggio tipico (fascia oraria abituale), tendenza del consumo e dello stile, litri e km
  residui da livello carburante (% dell'auto, altrimenti litri; serbatoio 44 L, riserva 5 L **assunta**), autonomia dell'auto come
  confronto. Ogni previsione ha **confidenza** (bassa < 3 viaggi, media < 10, alta) e dice su quanti viaggi si basa: nessun blocco, ma
  mai numeri senza base. Il modello consumi del backend è dichiarato affidabile dall'utente (±0,1-0,2 L/100 km sul riferimento).
- **Ora locale** Europe/Rome calcolata a mano (regole UE dell'ora legale): l'immagine Docker `slim` non ha tzdata.
- **Modelli** (fase 3): catena `gemini-3.5-flash` → `gemini-3.1-flash-lite` (Gemma come ultima rete), nomi fissi e configurabili,
  budget giornaliero per modello (tetto 80 % dell'RPD), distanza minima tra chiamate, cache per hash, ripiego sul report numerico.
  Errori: 503 ritenta e passa oltre, 429 modello esaurito per oggi, 404 modello disattivato.
- **Superfici**: report su Telegram (stesso messaggio modificato, ADR-0106), card «Previsioni» in `/trip`, pannello nella Live home.

## Correzioni dai dati reali (2026-11-12)

Prima prova sul DB reale (2 viaggi): gli slot orari contano giorni distinti (minimo 2); con confidenza bassa l'autonomia usa quella
dell'auto e il modello solo da «media»; un device sconosciuto è `404`; **il Drive Score v3 è saturo** (0/100, 922 manovre ogni 100 km
su un viaggio «calmo»): le previsioni di stile lo segnalano `score_reliable: false` e Gemini non deve giudicare lo stile dal punteggio
finché non viene ricalibrato (work item a parte).

## Fase 2 (questa)

Nessuna chiamata di rete. Rotte di sola lettura `GET /api/insights/devices/{device}` (profilo, previsioni, ultimo livello carburante)
e `GET /api/insights/devices/{device}/trips/{id}` (digest pubblico). La tabella `trip_digests` è una cache derivata, ricalcolabile.

## Conseguenze

- Con pochi viaggi (oggi circa 2 giorni di dati carburante) le previsioni hanno confidenza bassa o mancano; migliorano da sole.
- L'audit dei segnali carburante (`tools/fuel_audit.py`) va rieseguito tra 2-3 settimane.
- Il contesto stradale resta un proxy sulla velocità finché non si aggancia l'estratto OSM locale (WI-130).
