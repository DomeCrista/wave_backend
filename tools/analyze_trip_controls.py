"""Read-only bounded trip controls audit; exports no GPS or complete payloads."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope


def summarize(samples):
    changes = []
    for before, after in zip(samples, samples[1:]):
        if before['value'] != after['value']:
            changes.append({'before_sequence': before['sequence'], **after})
    return {'samples': len(samples), 'values': dict(sorted(Counter(s['value'] for s in samples).items())),
            'first': samples[0] if samples else None, 'last': samples[-1] if samples else None,
            'transition_count': len(changes), 'transitions': changes if len(changes) <= 50 else changes[:25] + changes[-25:],
            'transitions_truncated': len(changes) > 50}


def analyze(database, display_trip, first, last, include_vehicle_extensions=False):
    if not 0 <= first <= last or last - first > 10000:
        raise ValueError('Select an inclusive range of at most 10001 sequences')
    # Historical audits retain their original decoder unless explicitly selected.
    decoder = DbcRawDecoder(include_vehicle_extensions=include_vehicle_extensions)
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('PRAGMA query_only=ON'); connection.execute('BEGIN')
        identities = connection.execute('SELECT DISTINCT device_id,boot_id,trip_number FROM messages WHERE trip_number=?',
                                        (display_trip - 1,)).fetchall()
        if len(identities) != 1:
            raise ValueError('Display trip must identify exactly one device/boot; do not mix sessions')
        identity = tuple(identities[0])
        rows = connection.execute('SELECT * FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? '
                                  'AND sequence_number BETWEEN ? AND ? ORDER BY sequence_number,id', (*identity, first, last)).fetchall()
        if not rows:
            raise ValueError('No records in range')
        persisted = defaultdict(dict)
        for row in connection.execute('SELECT m.id,d.can_id,d.signal_name,s.value,s.quality,s.age_ms FROM messages m '
                'JOIN dbc_samples s ON s.message_id=m.id JOIN dbc_signal_definitions d ON d.id=s.definition_id '
                'WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=? AND m.sequence_number BETWEEN ? AND ?',
                (*identity, first, last)):
            persisted[row['id']][(row['can_id'], row['signal_name'])] = (row['value'], row['quality'], row['age_ms'])
        signals = defaultdict(list); qualities = defaultdict(Counter); bit_samples = defaultdict(list)
        frame_counts = defaultdict(Counter); comparisons = 0
        raw_fields = defaultdict(list)
        light_byte_runs = []
        field_layouts = {
            '56E:byte1:bits7_6': (0x56E, 1, 6, 3),
            '412:byte6:bit6': (0x412, 6, 6, 1),
            '348:byte0:bit2': (0x348, 0, 2, 1),
            '412:byte0:bit6': (0x412, 0, 6, 1),
            '612:byte1': (0x612, 1, 0, 255),
            '612:byte1:bits7_6': (0x612, 1, 6, 3),
            '612:byte1:bit2': (0x612, 1, 2, 1),
            '612:byte1:bit1': (0x612, 1, 1, 1),
        }
        for row in rows:
            envelope = parse_wire_envelope(bytes(row['raw_payload']))
            decoded = decoder.decode(envelope.raw_frames)
            actual = {(s.can_id, s.signal_name): (s.value, s.quality, s.age_ms) for s in decoded.measurements}
            if actual != persisted[row['id']]:
                raise AssertionError(f"Raw/persisted mismatch at sequence {row['sequence_number']}")
            comparisons += len(actual)
            for s in decoded.measurements:
                key = f'{s.can_id:03X}:{s.signal_name}'
                qualities[key][s.quality] += 1
                if s.quality == 1 and s.age_ms < 2000:
                    signals[key].append({'sequence': row['sequence_number'], 'uptime_ms': row['uptime_ms'],
                                         'value': s.value, 'age_ms': s.age_ms,
                                         'observation_uptime_ms': row['uptime_ms'] - s.age_ms})
            for frame in envelope.raw_frames:
                frame_counts[f'{frame.can_id:03X}'][(frame.observed, len(frame.data), frame.age_ms < 2000)] += 1
                if not frame.observed or frame.age_ms >= 2000:
                    continue
                if frame.can_id == 0x612 and len(frame.data) == 8:
                    byte = frame.data[1]
                    if (not light_byte_runs or light_byte_runs[-1]['byte'] != byte or
                            light_byte_runs[-1]['last_sequence'] + 1 != row['sequence_number']):
                        light_byte_runs.append({'byte': byte, 'hex': f'{byte:02X}',
                            'direction_code': (byte >> 6) & 3, 'high_beam_bit': (byte >> 2) & 1,
                            'low_beam_bit': (byte >> 1) & 1, 'first_sequence': row['sequence_number'],
                            'first_uptime_ms': row['uptime_ms'], 'first_age_ms': frame.age_ms,
                            'observation_uptime_ms': row['uptime_ms'] - frame.age_ms, 'samples': 0})
                    light_byte_runs[-1]['last_sequence'] = row['sequence_number']
                    light_byte_runs[-1]['samples'] += 1
                for key, (can_id, byte, shift, mask) in field_layouts.items():
                    if frame.can_id == can_id and len(frame.data) > byte:
                        raw_fields[key].append({'sequence': row['sequence_number'], 'uptime_ms': row['uptime_ms'],
                            'age_ms': frame.age_ms, 'observation_uptime_ms': row['uptime_ms'] - frame.age_ms,
                            'value': (frame.data[byte] >> shift) & mask})
                for byte, value in enumerate(frame.data):
                    for bit in range(8):
                        bit_samples[(frame.can_id, byte, bit)].append({'sequence': row['sequence_number'],
                            'uptime_ms': row['uptime_ms'], 'age_ms': frame.age_ms, 'value': (value >> bit) & 1})
        layouts = {}
        coverage = defaultdict(list)
        for can_id, message in decoder.messages.items():
            for s in message.signals:
                key = f'{can_id:03X}:{decoder._original_signal_name(s.name)}'
                if key not in qualities:
                    continue
                layouts[key] = {'start': s.start, 'length': s.length, 'byte_order': s.byte_order,
                    'scale': s.scale, 'offset': s.offset, 'unit': s.unit, 'choices': {str(k):str(v) for k,v in (s.choices or {}).items()}}
                position = s.start
                for _ in range(s.length):
                    coverage[(can_id, position // 8, position % 8)].append(key)
                    position = position + 1 if s.byte_order == 'little_endian' else position + 15 if position % 8 == 0 else position - 1
        sparse = {}
        for key, samples in bit_samples.items():
            summary = summarize(samples)
            if 1 <= summary['transition_count'] <= 12:
                can_id, byte, bit = key
                sparse[f'{can_id:03X}:byte{byte}:bit{bit}'] = {'dbc_signals': coverage[key], **summary}
        selected = {}
        for key in sorted(qualities):
            summary = summarize(signals[key])
            selected[key] = {'layout': layouts[key], 'quality_counts': dict(qualities[key]),
                **summary} if len(summary['values']) <= 32 else {'layout': layouts[key],
                'quality_counts': dict(qualities[key]), 'samples': len(signals[key]), 'distinct_values': len(summary['values']),
                'transition_count': summary['transition_count']}
        sequences = {r['sequence_number'] for r in rows}
        return {'source': 'SQLite mode=ro/query_only=ON/BEGIN; no storage constructor',
            'display_trip': display_trip, 'identity': dict(identities[0]), 'requested_range': [first, last],
            'publish_count': len(rows), 'missing_sequences': sorted(set(range(first,last+1)) - sequences),
            'uptime_range_ms': [rows[0]['uptime_ms'], rows[-1]['uptime_ms']], 'dbc_sha256': decoder.dbc_sha256,
            'include_vehicle_extensions': include_vehicle_extensions,
            'raw_persisted_comparisons': comparisons, 'raw_persisted_result': 'PASS',
            'frame_coverage': {key:[{'observed':obs,'dlc':dlc,'fresh':fresh,'count':n} for (obs,dlc,fresh),n in counts.items()]
                               for key,counts in sorted(frame_counts.items())},
            'signals': selected, 'sparse_raw_bit_transitions': sparse, 'light_byte_runs': light_byte_runs,
            'raw_candidate_fields': {key: summarize(samples) for key, samples in sorted(raw_fields.items())}}
    finally:
        connection.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT / 'telemetry.sqlite3')
    parser.add_argument('--trip', type=int, required=True, help='Display trip number (wire number + 1)')
    parser.add_argument('--first', type=int, required=True); parser.add_argument('--last', type=int, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--vehicle-extensions', action='store_true',
                        help='Compare rows persisted with the ADR-0062 vehicle extensions')
    args = parser.parse_args()
    protected = {args.database.resolve(), Path(str(args.database.resolve())+'-wal'), Path(str(args.database.resolve())+'-shm')}
    if args.output.resolve() in protected:
        raise ValueError('Output must not overwrite the database or its journal')
    result = analyze(args.database, args.trip, args.first, args.last, args.vehicle_extensions)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(f"Trip {args.trip}: {result['publish_count']} publish, {result['raw_persisted_comparisons']} raw/persisted comparisons PASS")
