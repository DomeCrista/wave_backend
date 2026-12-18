# Principi del contratto telemetrico

Questo documento fissa i requisiti; lo schema definitivo verrà prodotto in M3.

## Envelope minimo

- versione dello schema;
- device ID e vehicle ID;
- boot ID e sequence number;
- timestamp UTC e uptime;
- versione firmware e identificatore DBC;
- misure selezionate con qualità/freschezza;
- stato GPS;
- diagnostica CAN, modem e MQTT.

## Regole

- zero è un valore valido;
- assente, stale e fuori range non sono rappresentati come zero;
- il backend non deve dipendere dall'indice accidentale di un segnale nel registro generato;
- gli identificatori pubblici dei segnali devono essere stabili;
- non inviare tutti i segnali DBC per default;
- raw CAN, GPS, rete mobile e health condividono il singolo payload telemetrico v4; l'eccezione v3 è uno snapshot bounded degli ultimi 20 frame selezionati nello stesso envelope, non uno stream CAN generale;
- Protobuf binario è preferito; un eventuale encoding HEX deve essere dichiarato nel contratto;
- una modifica incompatibile richiede una nuova versione dello schema.

Estensione batteria V4 del2026-10-06: sezione opzionale tag19 nel singolo
publish, con tensione/SOC/rate MAX17048 e registri originali. Carica/scarica
stimata da CRATE; sorgente/caricatore non osservabili restano sconosciuti.
[Contratto/fonti/freschezza e ordine aggiornamento](battery-v4.md).

## GPS e UTC nel contratto v3

Il produttore usa un fix validato con TTL locale di 3 s. Fra le osservazioni,
UTC avanza secondo uptime monotono uint64; un timestamp GNSS ripetuto non
rinnova il TTL. No-fix, risposta invalida, errore AT o scadenza invalidano GPS
e UTC: i valori azzerati con flag false non sono una posizione/orario validi.
Non è una garanzia di clock sincronizzato né del formato della revisione fisica.
Schema, tag e golden v3 invariati; nessuna retrocompatibilità aggiunta.
Budget, mapping e gate fisici: [ADR-0023](../adr/0023-gnss-validation-freshness-and-idle-budget.md).

## Identità del viaggio v3

`boot_id` è l'ID opaco uint64 generato dall'ESP all'avvio, prima del task rete;
la chiave di sessione è `(device_id, boot_id)`. Errori/recovery di rete non
rigenerano l'ID. Il backend apre il trip al primo Boot ID sconosciuto, anche
senza seq0, e riusa l'associazione per messaggi tardivi dello stesso boot.
`trip_number` è soltanto numerazione locale dell'archivio. Il reset di sequenza
da solo non definisce più un viaggio; riavvio ESP/cambio Boot ID sì.
Nessun cambio di tag/schema o nuovo campo; ID e payload storici preservati.
Limiti, overflow e vecchi split: [ADR-0029](../adr/0029-producer-boot-id-is-trip-identity.md).
