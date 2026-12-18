# ADR-0135 — Telegram su un supergruppo con argomenti (topic)

Data: 2026-11-19. Stato: accettato (richiesta dell'utente: un gruppo «CAN208» con argomenti separati invece di una chat unica). Lavoro: WI-148.

## Decisione
- Il bot scrive in un **supergruppo con i Topic attivi**; `WAVECAR_TELEGRAM_CHAT_ID` è l'id del gruppo (negativo, `-100…`) e `WAVECAR_TELEGRAM_TOPICS=release:<id>,viaggi:<id>,avvisi:<id>` dice dove va ogni tipo.
- **Instradamento per tipo dell'outbox** (`telegram.TOPIC_OF_KIND`): `release` → Release notes; viaggio partito/finito, parcheggio, commenti dell'assistente, riepilogo settimanale, rifornimento → Viaggi; tutto il resto (ESP offline/online, MQTT, disco, sovraccarico, manutenzione, regole, prove, risposte ai comandi) → Avvisi.
- **Grafana** ha il proprio topic «Alert Grafana» (`TG_THREAD_GRAFANA` in `runtime/grafana.env`, `messagethreadid` del contact point).
- **Compatibile**: senza `WAVECAR_TELEGRAM_TOPICS` il backend si comporta come prima (chat privata). Se un topic viene cancellato, il messaggio ripiega sulla conversazione principale invece di andare perso.
- Il bot risponde a chi scrive nel gruppo (controllo sull'id della chat): il gruppo deve avere **solo l'utente**.

## Alternative scartate
- **«Community» di Telegram**: non esiste come oggetto per i bot; il supergruppo con Topic è l'equivalente (un gruppo, sottogruppi per argomento).
- **Un gruppo per argomento**: più chat da seguire e un id per ognuna; i topic stanno in un posto solo.

## Conseguenze
- Le risposte ai comandi (`/chiedi`, `/id`…) vanno nel topic Avvisi, non in quello da cui sono partite **[D]**.
- Il gruppo e i topic si creano a mano in Telegram (il bot può creare i topic solo se è amministratore con «Gestisci argomenti»).
