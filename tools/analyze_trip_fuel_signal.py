"""Read-only Trip fuel audit: raw byte, DBC formula and archived values."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope

SIGNAL = 'P316_FlSys_volFlConsVirt'


def analyze(database, display_trip):
    decoder = DbcRawDecoder()
    message = decoder.messages[0x588]
    signal = next(s for s in message.signals if s.name == SIGNAL)
    layout = (signal.start, signal.length, signal.byte_order, signal.is_signed, signal.scale, signal.offset)
    if layout != (24, 8, 'little_endian', False, 80, 0):
        raise ValueError('DBC fuel layout changed; review the independent byte extraction')
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('PRAGMA query_only=ON')
        connection.execute('BEGIN')
        identities = connection.execute('SELECT DISTINCT device_id,boot_id,trip_number FROM messages WHERE trip_number=?',
                                        (display_trip - 1,)).fetchall()
        if len(identities) != 1:
            raise ValueError('Trip must identify exactly one device/boot')
        identity = tuple(identities[0])
        rows = connection.execute('SELECT id,sequence_number,uptime_ms,raw_payload FROM messages '
                                  'WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY sequence_number,id', identity).fetchall()
        if not rows or len(rows) > 100000:
            raise ValueError('Select a nonempty trip of at most 100000 publish')
        stored = {}
        for r in connection.execute('SELECT m.id,s.value,s.quality,s.age_ms FROM messages m '
                'JOIN dbc_samples s ON s.message_id=m.id JOIN dbc_signal_definitions d ON d.id=s.definition_id '
                'WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=? AND d.can_id=? AND d.signal_name=?',
                (*identity, 0x588, SIGNAL)):
            stored[r['id']] = (r['value'], r['quality'], r['age_ms'])
        raw_counts, quality_counts, frames = Counter(), Counter(), Counter()
        byte_counts = [Counter() for _ in range(8)]
        groups = {}; checks = 0; absent = 0; examples = []; extrema = {}
        for row in rows:
            envelope = parse_wire_envelope(bytes(row['raw_payload']))
            relevant = [f for f in envelope.raw_frames if f.can_id in (0x208, 0x30D, 0x588)]
            decoded = {(s.can_id, s.signal_name): s for s in decoder.decode(relevant).measurements}
            fuel = decoded.get((0x588, SIGNAL))
            actual = (fuel.value, fuel.quality, fuel.age_ms) if fuel else None
            if actual != stored.get(row['id']):
                raise AssertionError(f'Raw/persisted mismatch at SEQ{row["sequence_number"]}')
            checks += fuel is not None
            frame = next((f for f in relevant if f.can_id == 0x588), None)
            if frame is None or not frame.observed or len(frame.data) != 8:
                absent += 1
                continue
            raw = frame.data[3]
            unscaled = message.decode(frame.data, decode_choices=False, scaling=False)[SIGNAL]
            if fuel is None or raw != unscaled or fuel.value != raw * 80:
                raise AssertionError('Manual raw byte / unscaled / scaled decoder mismatch')
            raw_counts[raw] += 1; quality_counts[fuel.quality] += 1
            hex_frame = frame.data.hex(' ').upper(); frames[hex_frame] += 1
            for index, byte in enumerate(frame.data):
                byte_counts[index][byte] += 1
            rpm = decoded.get((0x208, 'P000_Com_nEng'))
            speed = decoded.get((0x30D, 'P263_VehV_VPsvValWhlFrtL'))
            fresh = fuel.quality == 1 and rpm and rpm.quality == 1 and speed and speed.quality == 1
            group = ('moving_engine_running' if rpm.value > 0 and speed.value > 0 else
                     'stationary_engine_running' if rpm.value > 0 and speed.value == 0 else
                     'stationary_engine_off' if rpm.value == 0 and speed.value == 0 else
                     'moving_engine_zero_rpm') if fresh else 'unknown_or_stale'
            example = {'sequence': row['sequence_number'], 'uptime_ms': row['uptime_ms'],
                       'frame_hex': hex_frame, 'raw_byte3_hex': f'{raw:02X}', 'raw_value': raw,
                       'physical_mm3': fuel.value, 'fuel_quality': fuel.quality, 'fuel_age_ms': fuel.age_ms,
                       'rpm': rpm.value if rpm else None, 'speed_kmh': speed.value if speed else None}
            if group not in groups:
                groups[group] = {'samples': 0, 'raw_values': Counter(), 'first': example, 'last': example}
            g = groups[group]; g['samples'] += 1; g['raw_values'][raw] += 1; g['last'] = example
            if fresh and group in ('moving_engine_running', 'stationary_engine_running'):
                if len(examples) < 6:
                    examples.append(example)
                for key, value in [('max_rpm', rpm.value), ('max_speed', speed.value)]:
                    if key not in extrema or value > extrema[key][0]:
                        extrema[key] = (value, example)
        sequences = {r['sequence_number'] for r in rows}
        return {'source': 'SQLite mode=ro/query_only/BEGIN; no storage constructor',
                'identity': dict(identities[0]), 'display_trip': display_trip, 'publish_count': len(rows),
                'sequence_range': [rows[0]['sequence_number'], rows[-1]['sequence_number']],
                'missing_sequences': sorted(set(range(rows[0]['sequence_number'], rows[-1]['sequence_number'] + 1)) - sequences),
                'dbc_sha256': decoder.dbc_sha256, 'layout': {'start': signal.start, 'length': signal.length,
                    'byte_order': signal.byte_order, 'scale': signal.scale, 'offset': signal.offset, 'unit': signal.unit,
                    'formula': 'physical_mm3 = data[3] * 80'},
                'raw_persisted_comparisons': checks, 'raw_persisted_result': 'PASS',
                'absent_or_invalid_frame_count': absent, 'raw_byte3_counts': dict(raw_counts),
                'quality_counts': dict(quality_counts), 'groups': groups, 'running_examples': examples,
                'running_extrema': {k: v[1] for k, v in extrema.items()},
                'frame_examples': [{'hex': h, 'count': count} for h, count in frames.most_common(8)],
                'byte_distinct_values': [len(c) for c in byte_counts]}
    finally:
        connection.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT / 'telemetry.sqlite3')
    parser.add_argument('--trip', type=int, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    protected = {args.database.resolve(), Path(str(args.database.resolve()) + '-wal'),
                 Path(str(args.database.resolve()) + '-shm')}
    if args.output.resolve() in protected:
        raise ValueError('Output must not overwrite database/journal')
    result = analyze(args.database, args.trip)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f"{result['publish_count']} publish; {result['raw_persisted_comparisons']} fuel comparisons PASS")
