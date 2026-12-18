# ADR-0029 — Il Boot ID ESP identifica il viaggio

Stato: accettato, 2026-10-03. Richiesta utente WI-055.
Sostituisce la segmentazione runtime ADR-0014/0024, non le migrazioni storiche.

Il contratto v3 ha già `uint64 boot_id`. L'ESP genera due parole `esp_random()`
all'avvio, evitando zero, prima di iniziare rete/modem, e inizializza una sola
volta `PublishIdentity`. Questo è un identificatore opaco, non una data o
credenziale; non è una garanzia crittografica di unicità. La chiave include il
device ID. Non si modifica lo schema Protobuf né si introduce persistenza NVS.

Errori modem/LTE/MQTT e assenza rete conservano il Boot ID. Ogni tentativo
riserva una sequenza prima dell'upload (ADR-0022): la prima osservata può essere
maggiore di zero. La rara saturazione uint32 richiede un nuovo Boot ID, come
già previsto; nessun riuso della sequenza sotto lo stesso Boot ID. Non si
inferiscono inizio/fine guida o nuovi viaggi finché l'ESP resta acceso.

Il backend cerca il trip per `(device_id, boot_id)`, indipendentemente da
sequenza zero e ultimo messaggio ricevuto. Un Boot ID sconosciuto assegna il
prossimo `trip_number` locale, anche se il primo publish è seq5 o seq900.
Il numero serve all'archivio/API; l'identità di sessione viene dal firmware.
Un messaggio tardivo del boot A dopo B ritorna ad A; seq0 tardiva non apre
un altro viaggio. La dedup protegge il campione già inserito: stesso boot/seq
con payload differente non crea una nuova sessione e non sovrascrive il raw.
Nessuna nuova colonna, versione storage, migrazione, scansione completa o merge.

I trip storici numerati con la regola precedente restano intatti. Se uno
stesso boot ha più trip storici, le nuove osservazioni vanno al numero maggiore
ancora presente; non c'è abbastanza informazione per attribuirle diversamente
senza inventare un confine. Nomi, raw, ID e contatori conservati. Dopo delete
totale di un boot, una nuova osservazione lo riapre con nuovo numero monotono,
come per altri dati reinviati: non vengono introdotte tombstone.

Il live continua a rappresentare l'ultimo arrivo accettato: un boot tardivo può
apparire nel live, ma non cambia l'associazione dei messaggi ai trip. Nessun
backlog/offline storage o ricostruzione dei campioni mai pubblicati è incluso.
DB utente non aperto: regressioni su DB temporanei, test native e wire C++.
