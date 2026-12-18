"""Export frontend Live inventory and bounded read-only door evidence.

No TelemetryStorage construction, migration, writes or complete payload export.
Generated files must be regenerated using this tool.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS, STALE_AFTER_MS
from backend.ingest.decoder import parse_wire_envelope
from backend.generated import telemetry_pb2 as pb
from backend.generated import mobile_network_pb2 as mobile_pb
from backend.generated import radio_diagnostics_pb2 as radio_pb
from backend.ingest.human_friendly import build_dbc_catalog
from backend.ingest.mobile_network import MOBILE_NETWORK_TTL_MS
from backend.core.storage import LIVE_DEVICE_TIMEOUT_MS


def door_audit(database):
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA query_only=ON')
    connection.execute('BEGIN')
    try:
        # Maximum 50 recent trips, 10,000 messages per trip, two door signals.
        trips = connection.execute('''SELECT device_id,boot_id,trip_number,COUNT(*) AS publish_count
            FROM messages GROUP BY device_id,boot_id,trip_number
            ORDER BY MAX(received_at_ms) DESC LIMIT 50''').fetchall()
        decoder = DbcRawDecoder()
        result = []
        comparisons = 0
        for trip in trips:
            identity = (trip['device_id'], trip['boot_id'], trip['trip_number'])
            rows = connection.execute('''SELECT m.id,m.sequence_number,m.uptime_ms,m.raw_payload
                FROM messages m WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=?
                ORDER BY m.sequence_number,m.id LIMIT 10000''', identity).fetchall()
            counts = {name: Counter() for name in ('DRIVER_DOOR', 'PASSENGER_DOOR')}
            transitions, previous, observed = [], {}, 0
            first, last = None, None
            for row in rows:
                envelope = parse_wire_envelope(bytes(row['raw_payload']))
                frame = next((f for f in envelope.raw_frames if f.can_id == 0x412 and f.observed), None)
                if frame is None:
                    continue
                observed += 1
                first = row['sequence_number'] if first is None else first
                last = row['sequence_number']
                decoded = decoder.decode(envelope.raw_frames)
                speed = next((m.value for m in decoded.semantic_measurements
                              if m.signal_id == pb.SIGNAL_ID_VEHICLE_SPEED_KMH and m.quality == pb.QUALITY_VALID), None)
                stored = {r['signal_name']: (r['value'], r['quality'], r['age_ms']) for r in connection.execute(
                    '''SELECT d.signal_name,s.value,s.quality,s.age_ms FROM dbc_samples s
                       JOIN dbc_signal_definitions d ON d.id=s.definition_id
                       WHERE s.message_id=? AND d.can_id=1042
                       AND d.signal_name IN ('DRIVER_DOOR','PASSENGER_DOOR') LIMIT 2''', (row['id'],))}
                for measurement in decoded.measurements:
                    if measurement.can_id != 0x412 or measurement.signal_name not in counts:
                        continue
                    name = measurement.signal_name
                    raw_value = (measurement.value, measurement.quality, measurement.age_ms)
                    if name in stored:
                        if stored[name] != raw_value:
                            raise ValueError(f'Door raw/persisted mismatch at trip {trip["trip_number"]} sequence {row["sequence_number"]}')
                        comparisons += 1
                    counts[name][(measurement.value, measurement.quality)] += 1
                    sample = {'sequence': row['sequence_number'], 'uptime_ms': row['uptime_ms'],
                              'value': measurement.value, 'quality': measurement.quality,
                              'age_ms': measurement.age_ms, 'speed_kmh': speed}
                    prior = previous.get(name)
                    if prior and prior['value'] != sample['value']:
                        transitions.append({'signal': name, 'before': prior, 'after': sample})
                    previous[name] = sample
            result.append({
                'device_id': trip['device_id'], 'boot_id': trip['boot_id'],
                'trip_number': trip['trip_number'], 'display_trip': trip['trip_number'] + 1,
                'publish_count': trip['publish_count'], 'scanned_count': len(rows),
                'truncated': trip['publish_count'] > len(rows), 'observed_0x412': observed,
                'first_observed_sequence': first, 'last_observed_sequence': last,
                'distributions': {name: [{'value': v, 'quality': q, 'count': n}
                    for (v, q), n in sorted(counter.items())] for name, counter in counts.items()},
                'transitions': transitions,
            })
        return {'trip_limit': 50, 'publish_limit_per_trip': 10000, 'raw_persisted_comparisons': comparisons,
                'trips': result, 'polarity': 'passenger_verified_driver_unverified',
                'passenger_mapping': {'can_id':1042,'signal_name':'PASSENGER_DOOR',
                    'open_value':1,'closed_value':0,'source':'User confirmed Trip38 SEQ1623..1646 door open for12s on2026-10-04',
                    'evidence':'docs/telemetry/door-polarity-evidence.md'},
                'rear_doors': 'not_mapped', 'limits': [
                    'Snapshot samples cannot establish every CAN transition or exact event duration.',
                    'Movement correlation alone is not proof of open/closed polarity.',
                    'Speed is the existing front-left wheel proxy, only quality VALID included.',
                    'No GPS coordinates, raw payloads or database paths exported.']}
    finally:
        connection.close()


def fields(descriptor, prefix, category):
    result = []
    for field in descriptor.fields:
        path = prefix + '.' + field.name
        if field.message_type:
            result.extend(fields(field.message_type, path, category))
        else:
            unit = ('ms' if field.name.endswith('_ms') else
                {'latitude': 'degrees latitude', 'longitude': 'degrees longitude',
                 'altitude_m': 'm', 'speed_kmh': 'km/h', 'course_deg': 'degrees',
                 'pdop': 'dimensionless DOP', 'hdop': 'dimensionless DOP', 'vdop': 'dimensionless DOP',
                 'dlc': 'bytes', 'rssi_dbm': 'dBm'}.get(field.name, ''))
            result.append({'api': path, 'category': category, 'protobuf_type': field.type,
                'unit': unit,
                'enum': {str(v.number): v.name for v in field.enum_type.values} if field.enum_type else {},
                'visualization': 'diagnostic field', 'confidence': 'contract',
                'freshness': 'publish-scoped; missing is unavailable',
                'uint64': field.type == field.TYPE_UINT64})
    return result


def build(database, door_evidence=None):
    decoder = DbcRawDecoder()
    catalog = build_dbc_catalog(decoder)
    for row in catalog:
        signal = next(s for s in decoder.messages[row['can_id']].signals
                      if decoder._original_signal_name(s.name) == row['signal_name'])
        row.update({'api': 'publish.dbc_measurements[]', 'key': f'{row["can_id"]}:{row["signal_name"]}',
                    'can_hex': f'0x{row["can_id"]:03X}', 'producer_raw_id': row['can_id'] in RAW_CAN_IDS,
                    'minimum': signal.minimum, 'maximum': signal.maximum,
                    'quality': '0 missing / 1 valid / 2 stale / 3 out-of-range; never coerce',
                    'visualization': 'interpolated number/gauge + sparkline' if row['classification'] == 'misura convertita'
                        else 'coded state/icon only with documented enum' if row['choices'] else 'diagnostic raw code/flag; no inferred polarity'})
    contract = []
    for message, prefix, category in ((pb.GpsData, 'publish.gps', 'GPS'),
            (pb.CanHealth, 'publish.can_health', 'CAN health'),
            (pb.NetworkHealth, 'publish.network_health', 'Network health'),
            (pb.RawCanFrame, 'publish.raw_frames[]', 'Raw CAN'),
            (pb.Measurement, 'publish.measurements[]', 'Semantic measurements'),
            (mobile_pb.MobileNetworkData, 'wire.mobile_network', 'Mobile wire diagnostics'),
            (radio_pb.RadioDiagnosticsEnvelope, 'legacy_radio.wire', 'Legacy radio separate API')):
        contract.extend(fields(message.DESCRIPTOR, prefix, category))
    for field in contract:
        if field['api'] == 'publish.raw_frames[].data':
            field['api'] = 'publish.raw_frames[].data_hex'
            field['unit'] = 'HEX bytes'
            field['protobuf_type'] = None  # API HEX text, not protobuf bytes.
    contract.append({'api': 'publish.raw_frames[].dlc', 'category': 'Raw CAN',
        'unit': 'bytes', 'enum': {}, 'confidence': 'contract', 'uint64': False,
        'freshness': 'publish-scoped', 'visualization': 'diagnostic number'})
    # API mobile shape is intentionally distinct from the wire enums.
    mobile_paths = ('present', 'absence_reason', 'schema_version', 'ttl_ms', 'power.csq_code',
        'power.rssi_dbm', 'power.relation', 'connection.cops_act', 'connection.technology')
    for part in ('power', 'connection'):
        mobile_paths += tuple(f'{part}.observation.{name}' for name in ('has_observation',
            'observed_uptime_ms', 'has_attempt', 'attempt_uptime_ms', 'attempt_status',
            'absence_reason', 'invalidated', 'age_ms', 'fresh'))
    for path in mobile_paths:
        contract.append({'api': 'publish.mobile_network.' + path, 'category': 'Mobile API',
            'unit': 'dBm' if path == 'power.rssi_dbm' else 'ms' if path.endswith('_ms') else '',
            'enum': ({'EXACT': '=', 'AT_MOST': '≤', 'AT_LEAST': '≥'} if path == 'power.relation'
                else {'2G': '2G', '3G': '3G', '4G': '4G'} if path == 'connection.technology'
                else {str(v): mobile_pb.QueryStatus.Name(v) for v in mobile_pb.QueryStatus.values()}
                    if path.endswith('.attempt_status')
                else {str(v): mobile_pb.AbsenceReason.Name(v) for v in mobile_pb.AbsenceReason.values()}
                    if path.endswith('.absence_reason') else {}),
            'confidence': 'contract', 'freshness': '15000 ms at publish, advance client age monotonically',
            'visualization': 'signal status; unavailable is not zero',
            'uint64': path.endswith(('observed_uptime_ms', 'attempt_uptime_ms', 'age_ms'))})
    for path in ('device_id', 'boot_id', 'trip_number', 'sequence_number', 'last_seen_ms', 'age_ms', 'online',
                 'publish.vehicle_id', 'publish.schema_version', 'publish.uptime_ms', 'publish.utc_timestamp_ms',
                 'publish.utc_valid', 'publish.received_at_ms', 'publish.firmware_version', 'publish.dbc_sha256', 'publish.decoder_dbc_sha256'):
        # These are on wire but absent from current get_trip_message API.
        contract.append({'api': path, 'category': 'Identity/live', 'unit': 'ms' if path.endswith('_ms') else '',
            'confidence': 'wire only; unavailable in API' if path in ('publish.vehicle_id', 'publish.utc_valid') else 'contract',
            'enum': {}, 'freshness': 'snapshot', 'visualization': 'status or diagnostic text',
            'uint64': path.endswith(('boot_id', 'uptime_ms', 'utc_timestamp_ms'))})
    semantic = [{'can_id': can_id, 'signal_name': name, 'signal_id': signal_id,
                 'enum_name': pb.SignalId.Name(signal_id),
                 'unit': next(s.unit or '' for s in decoder.messages[can_id].signals if s.name == name)}
                for (can_id, name), signal_id in sorted(decoder.semantic_mappings.items())]
    return {'generated_by': 'tools/export_live_inventory.py', 'dbc_sha256': decoder.dbc_sha256,
        'freshness': {'online_ms': LIVE_DEVICE_TIMEOUT_MS, 'dbc_ms': STALE_AFTER_MS,
            'mobile_ms': MOBILE_NETWORK_TTL_MS, 'dbc_policy': 'fallback not vehicle verified'},
        'raw_can_ids': [f'0x{i:03X}' for i in RAW_CAN_IDS], 'semantic_mappings': semantic,
        'contract_fields': contract, 'dbc_catalog': catalog,
        'door_evidence': door_audit(database) if door_evidence is None else door_evidence}


def markdown(report):
    rows = report['dbc_catalog']
    audit = report['door_evidence']
    lines = ['# Inventario Live e audit porte', '',
        'Generato da `tools/export_live_inventory.py`; non modificare manualmente.', '',
        'Rigenerare: `.venv/Scripts/python.exe -B tools/export_live_inventory.py`.', '',
        f"Catalogo completo: {len(rows)} segnali; {sum(r['producer_raw_id'] for r in rows)} nei 20 CAN ID del producer. "
        'Il catalogo comprende candidati non trasmessi: la UI mostra assenza, non valori simulati.', '',
        'Dettagli strutturati e campi completi: [JSON](live-data-inventory.json).', '',
        '## Regole per frontend', '',
        '- Online: ultimo ricevimento entro 1500 ms; non equivale a veicolo in moto.',
        '- DBC: 2000 ms fallback; qualità e age sono preservati e avanzati monotonicamente nel Live.',
        '- Mobile: TTL 15000 ms calcolato a publish; `fresh` va aggiornato col tempo locale.',
        '- `boot_id` rimane stringa; contatori uint64 numerici API potrebbero superare precisione JS. '
        'Non effettuare aritmetica inesatta; UTC invalido/assente resta indisponibile.',
        '- GPS: fix valido, coordinate e DOP; non inventare potenza GPS in dBm. Satelliti/DOP rappresentano qualità fix.',
        '- Marcia: codice DBC senza etichette; acceleratore e velocità conservano note di verifica fisica.',
        '- Enum e flag sconosciuti restano codice diagnostico. Integrità CRC/counter esclusa dal catalogo API, raw preservato.',
        '- Diagnostica contiene ogni campo API, frame raw con ID/DLC/age/observed e catalogo filtrabile per categoria.',
        '- Radio storico separato `/devices/{id}/radio` rimane Debug/Backup; non sostituisce rete v4 live. '
        'I campi wire legacy sono inventariati separatamente. `utc_valid` e `vehicle_id` non sono esposti nel publish API corrente.',
        '- LKA ACTIVE=4 resta fuori range: animazione qualitativa associata a evidenza Trip38 con avviso, '
        'mai promossa a dato valido; departure 1 destra/2 sinistra; niente ancoraggi o traiettoria misurata.',
        '- Porte: PASSENGER_DOOR1=aperta/0=chiusa confermato utente+Trip38; driver non verificato, posteriori non mappate; fari rinviati.', '',
        '## Audit read-only porte', '',
        f"SQLite `mode=ro`, `query_only=ON`, snapshot BEGIN; massimo 50 viaggi × 10000 publish. "
        f"Confronti raw/persistito porte: **{audit['raw_persisted_comparisons']} PASS**. Nessun payload/GPS esportato. "
        f"Trip con 0x412: {sum(t['observed_0x412'] > 0 for t in audit['trips'])}; "
        f"transizioni complessive: {sum(len(t['transitions']) for t in audit['trips'])}.", '',
        '| Trip | Boot ID | Publish/scansionati | Frame 0x412 | Transizioni |',
        '| --- | --- | --- | --- | --- |']
    for trip in audit['trips']:
        lines.append(f"| {trip['display_trip']} | `{trip['boot_id']}` | {trip['publish_count']}/{trip['scanned_count']} | "
                     f"{trip['observed_0x412']} | {len(trip['transitions'])} |")
    lines += ['', '### Transizioni osservate', '',
              '| Trip | Segnale | SEQ prima→dopo | Bit | Qualità prima/dopo | Velocità prima/dopo km/h |',
              '| --- | --- | --- | --- | --- | --- |']
    for trip in audit['trips']:
        for event in trip['transitions']:
            before, after = event['before'], event['after']
            lines.append(f"| {trip['display_trip']} | {event['signal']} | {before['sequence']}→{after['sequence']} | "
                f"{before['value']:g}→{after['value']:g} | {before['quality']}/{after['quality']} | "
                f"{before['speed_kmh']} / {after['speed_kmh']} |")
    lines += ['', 'Transizioni: coppie di osservazioni, non timestamp esatti apertura/chiusura. '
        'Gli estremi con velocità valida sono nel JSON. Correlazioni con movimento non costituiscono prova della polarità.', '',
        '**Evidenza semantica porte:** l\'utente ha confermato la porta passeggero aperta per12s '
        'nel Trip38 SEQ1623..1646: PASSENGER_DOOR1=aperta/0=chiusa, solo con qualità/freschezza valida. '
        '[Evidenza e limiti](door-polarity-evidence.md). DRIVER_DOOR richiede conferma separata; '
        'nessun mapping posteriore accettato.', '',
        '## Matrice completa DBC', '',
        '| CAN | Segnale | Unità | Categoria | Classe | Confidenza | Producer | Vista |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |']
    for row in rows:
        vals = [row['can_hex'], row['signal_name'], row['unit'], row['category'], row['classification'],
                row['confidence'], 'sì' if row['producer_raw_id'] else 'no', row['visualization']]
        lines.append('| ' + ' | '.join(str(v).replace('|', '\\|').replace('\n', ' ') for v in vals) + ' |')
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT / 'telemetry.sqlite3')
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--catalog-only', action='store_true', help='Regenerate catalog, preserving the recorded door audit without reading SQLite')
    args = parser.parse_args()
    door_evidence = None
    if args.catalog_only:
        previous = json.loads((ROOT / 'docs/telemetry/live-data-inventory.json').read_text(encoding='utf-8'))
        door_evidence = previous['door_evidence']
    report = build(args.database, door_evidence)
    outputs = {ROOT / 'docs/telemetry/live-data-inventory.json': json.dumps(report, ensure_ascii=False, indent=2) + '\n',
               ROOT / 'docs/telemetry/live-data-inventory.md': markdown(report)}
    for path, content in outputs.items():
        if args.check:
            if path.read_text(encoding='utf-8') != content:
                raise SystemExit(f'Out of date: {path.name}')
        else:
            path.write_text(content, encoding='utf-8')
    print(f"{len(report['dbc_catalog'])} DBC signals; {len(report['door_evidence']['trips'])} trips; "
          f"{report['door_evidence']['raw_persisted_comparisons']} door comparisons PASS")


if __name__ == '__main__':
    main()
