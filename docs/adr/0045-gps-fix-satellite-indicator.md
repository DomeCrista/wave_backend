# ADR-0045 - Tacche GPS del fix e satelliti usati

Data: 2026-10-04. Stato: accettata, richiesta utente WI-071.

## Decisione

Riutilizzare il visualizzatore a cinque tacche nella scheda Posizione,
con testo Fix2D/3D, satelliti usati e HDOP. La telemetria esistente non
contiene potenza GNSS o C/N0: le tacche rappresentano soltanto il numero
di satelliti coinvolti nel fix, non RSSI, percentuale o precisione in metri.

Mapping editoriale dichiarato in legenda, non standard o calibrazione RF:
3 satelliti->1 tacca;4..5->2;6..7->3;8..11->4;>=12->5.
Occorre fix_valid:true, mode2/3, conteggio intero coerente (>=3 per2D,
>=4 per3D,<=255) e coordinate valide, incluse latitude/longitude zero.
3D verde,2D ambra; il colore descrive il tipo di fix, non la precisione.
Assenza record/GPS/fix e dati incoerenti hanno testo distinto e zero tacche.
HDOP positivo mostrato separatamente; zero/assenza/valori invalidi non
diventano precisione perfetta. Piu satelliti non garantiscono migliore HDOP.

Fonti semantiche: [SIM767XX V1.01 sez.21.2.17](https://files.waveshare.com/wiki/SIM7670G-LTE-Cat-1-GNSS-HAT/SIM767XX_Series_AT_Command_Manual_V1.01.pdf)
definisce NoSV come satelliti usati e mode2/3;
[NovAtel GPGSA](https://docs.novatel.com/OEM7/Content/Logs/GPGSA.htm)
spiega DOP/geometria e limiti rispetto all'errore effettivo di posizione.

Solo dati del publish selezionato, nessuna API/query/cache aggiuntiva.
Replay immutabile; Live colora in grigio e indica ultima lettura quando
il publish e offline (>1,5s o online:false). Refresh anche nel banner su
poll duplicato/pendente. Non si inventa un'eta dell'osservazione GNSS:
il payload non trasmette un timestamp GNSS separato; TTL3s gia applicato
dal firmware prima del publish. NOFIX non distingue cause AT/parser/antenna.

Visuale condivisa con RSSI, barre decorative e aria-label con tipo fix,
conteggio/tacche/HDOP, legenda details da tastiera. Nessun cambiamento
di protocollo, firmware o backend.

## Verifica

WI-071:50 Node PASS, Edge1440x1000/390x844 PASS con legenda GPS aperta
e senza overflow; DOM/layout p95 0,5ms/1ms. Memoria/richieste bounded
preservate, mappa simulata nei test browser. Nessuna prova fisica.
