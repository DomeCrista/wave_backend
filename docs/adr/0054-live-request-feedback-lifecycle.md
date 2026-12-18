# ADR-0054 — Feedback Live legato alle richieste

Stato: accepted. Data: 2026-10-05. Ambito: GUI-005.

## Contesto

Il refresh demo CoolAdmin simula completamenti. La Live deve mantenere ultimo
dato, clock e focus quando una richiesta è pendente o fallisce.

## Decisione

Riutilizzare skeleton/spinner/toast del template con un adapter nel controller
Live: busy posseduto dalla richiesta, cleanup su esito/abort, nessuna percentuale
senza fonte. Retry conserva snapshot/history e può recuperare i metadati
falliti. Errori persistenti confinati agli endpoint; un toast riutilizzabile
solo per risposta accettata dopo retry manuale, chiusura esplicita e nessun
successo generato da timeout. Poll identici non generano toast.

Skeleton limitati a prima ricezione e aggregati in recupero. Preferenza
di movimento ridotto applicata anche se cambia durante un counter. Richieste
iniziali abortibili e protette dalla generazione; pagehide libera busy e
pageshow riavvia senza interferenze della vecchia inizializzazione.

## Conseguenze

Nessuna nuova API/formula, nessun JS demo completo. Tutti gli effetti
dell'inventario hanno un uso o esclusione motivata nella
matrice GUI-005.
Cartografia e bfcache reali restano verifiche finali GUI-006.
