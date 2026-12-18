# ADR-0134 — Monitoraggio con Prometheus e Grafana

Data: 2026-11-19. Stato: accettato (richiesta dell'utente: Grafana «in tutto il backend», tutto gratuito, raggiungibile da fuori con un percorso). Lavoro: WI-148.

## Contesto
Lo stato del sistema era visibile solo in `/system` (ADR-0123): un campione al minuto in SQLite, 14 giorni, poche grandezze. Mancavano latenze HTTP, esiti dell'ingest per stream, segnali dell'auto nel tempo, container e proxy.

## Decisione
- **Prometheus + Grafana OSS** (Apache 2.0 / AGPL, gratuiti), più **cAdvisor** e **node-exporter** per container e macchina; immagini con versione fissata nel compose di `<stack-dir>`. Watchtower non li aggiorna (manca l'etichetta).
- **Esposizione nel backend senza dipendenze**: registro minimo in `backend/metrics.py` (formato testo 0.0.4), non `prometheus_client`.
- **Porta separata 9464** per `/metrics`, non pubblicata e non dietro Caddy, invece di una rotta sulla 8080: la 8080 resta tutta dietro la sessione (ADR-0132) e Prometheus non ha bisogno di credenziali.
- **Metriche dirette dove succede la cosa** (HTTP, ingest, login); **stato calcolato allo scrape** da collettori in sola lettura con cache, così il backend non tiene thread o storico in più.
- **Cardinalità limitata**: rotte normalizzate, esiti filtrati da un alfabeto, al massimo 2000 serie per metrica; dispositivi al massimo 20; segnali DBC limitati al DBC.
- **Grafana su `https://<dominio>/grafana/`** (`serve_from_sub_path`): stesso host e stesso certificato, nessun DNS in più. Login di Grafana (admin in `runtime/grafana.env`, iscrizione e anonimo spenti, cookie Secure/SameSite strict), `/grafana/metrics` bloccato da Caddy.
- **Dashboard e datasource come codice** (`deploy/monitoring/`, generate da `build_dashboards.py`), provisionate in sola lettura.
- **Avvisi come regole di Grafana** (non di Prometheus) con contact point **Telegram** (stesso bot del backend, token in `runtime/grafana.env`): indipendenti dal backend, quindi arrivano anche se è fermo. Niente Alertmanager. Un PC o un collegamento Internet fermi non sono coperti: serve un controllo esterno di `/health` (fuori dal repo).

## Alternative scartate
- **Grafana direttamente sullo SQLite** (plugin): query pesanti sulla stessa connessione dell'ingest, file del DB di produzione montato in un altro container.
- **`/metrics` sulla 8080 con token o eccezione al login**: un segreto in più o una rotta pubblica sul dominio.
- **Sottodominio per Grafana**: richiede DNS e certificato nuovi, fuori dal controllo dell'agente.
- **InfluxDB/Loki**: non servono per metriche numeriche; i log restano `docker logs`.

## Conseguenze
- La storia delle metriche vive nel volume `prometheus_data` (180 giorni, max 8 GB); `/system` resta com'è.
- Uno scrape ogni 15 s legge alcune tabelle (cache 1–10 min); i segnali live sono letti solo con ESP attivo negli ultimi 2 minuti.
- Grafana esposto su Internet con il solo login di Grafana: password forte, protezione brute force predefinita.
