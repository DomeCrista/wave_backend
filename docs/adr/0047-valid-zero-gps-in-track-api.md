# ADR-0047 — Coordinate zero valide nell'API percorso

Data: 2026-10-04. Stato: accettata. Scope minimo WI-080.

## Contesto

Il publish API preserva coordinate (0,0) con fix valido, ma `/track`
le filtrava incondizionatamente. Questo impedisce di mantenere nel percorso
una posizione dichiarata valida dalla medesima fonte; zero è un valore valido
nel contratto. WI-078 ha dimostrato il gap durante l'integrazione.

## Decisione

Eliminare solo l'esclusione della coppia (0,0) in list_trip_track. Conservare
fix_valid e limiti latitudine/longitudine: no-fix continua a restituire
coordinate null. Nessuna conversione, range DBC, schema, migrazione, dato
storico o firmware modificato; solo la proiezione read-only dell'API.

## Verifica

Test ingest→track su DB temporaneo per fix valido(0,0) e no-fix(0,0).
Suite API12/12 PASS; test di routing Live/backup nello stesso modulo.
La qualità fisica dei fix resta responsabilità del producer, non di una
sentinella arbitraria aggiunta dal frontend o dal track.
