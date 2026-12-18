# ADR-0114 — Unione dei viaggi che condividono lo stesso boot

Data: 2026-11-12. Stato: accettato (richiesta dell'utente, WI-136). Usa le operazioni di gestione di ADR-0077 senza cambiarle.

## Contesto

Un viaggio fisico si chiude a quadro spento o dopo 15 minuti di sosta (ADR-0091). Se l'ESP resta acceso, i pezzi hanno lo stesso `boot_id`: un'uscita sola risulta spezzata in più viaggi
(per esempio la sosta per un rifornimento). I viaggi `COMPLETED` sono definitivi: una regola di chiusura nuova non li unirebbe.

## Decisione

| Tema | Decisione |
|---|---|
| Come | Operazione guidata **a richiesta**, non automatica: anteprima dei gruppi, conferma, esecuzione. Ogni unione usa l'operazione `merge` esistente (preview, apply, audit, undo): una operazione per viaggio unito. La regola di sessionizzazione non cambia, quindi notifiche di fine viaggio e commenti dell'assistente restano come sono. |
| Quali viaggi | Viaggi non in corso, attivi (né archiviati né rimossi), non già uniti e con dati, che condividono almeno un `boot_id`. In ordine di tempo ogni viaggio si lega al precedente se condividono un boot; il più vecchio del gruppo è il viaggio che resta. Boot diversi non si uniscono mai. |
| Limite di sosta | Parametro facoltativo `max_gap_minutes`: una sosta più lunga interrompe la catena. Senza limite si unisce tutto ciò che condivide il boot; l'anteprima mostra la sosta più lunga di ogni gruppo, perché un boot che resta acceso a lungo può contenere uscite diverse. |
| Errori | Un gruppo che fallisce si ferma e viene riportato; gli altri proseguono. Annullare: dalla cronologia, un'unione alla volta, dall'ultima (regola di undo di ADR-0077). |
| API | `GET /driving/devices/{d}/boot-merge[?max_gap_minutes]` (anteprima), `POST` con `target_ids?` e `max_gap_minutes?` (esecuzione). GUI: pannello «Unisci viaggi dello stesso boot» in `/trips`. |

## Conseguenze

- I dati acquisiti non cambiano; il viaggio unito ricalcola statistiche e digest (la versione dei confini sale).
- Un viaggio unito comprende la sosta: durata e consumo stimato non la escludono. Il rilevatore di rifornimenti (ADR-0113) non ne dipende: lavora sui cicli di accensione.
- I nuovi viaggi spezzati vanno uniti ripetendo l'operazione; l'unione automatica non c'è.
