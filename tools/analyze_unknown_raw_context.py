"""Read-only contextual audit of unknown raw fields; never assigns DBC units."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope
from tools.search_fuel_candidates import corr


TARGETS = {
    0x208: {'byte5': (5, 0, 255), 'byte6': (6, 0, 255)},
    0x3AD: {'byte0.high': (0, 4, 15), 'byte4': (4, 0, 255),
            'byte5.low': (5, 0, 3), 'byte5.high': (5, 4, 15),
            'byte6.bit1': (6, 1, 1), 'byte7.low': (7, 0, 15), 'byte7.high': (7, 4, 15)},
    0x3CD: {'byte0.high6': (0, 2, 63), 'byte1': (1, 0, 255),
            'byte2': (2, 0, 255), 'byte3': (3, 0, 255), 'byte6.bit0': (6, 0, 1)},
    0x412: {'byte1.bit1': (1, 1, 1), 'byte6.bit5': (6, 5, 1), 'byte6.bit6': (6, 6, 1)},
    0x50D: {'byte5': (5, 0, 255), 'byte7.low': (7, 0, 15), 'byte7.high': (7, 4, 15)},
    0x56E: {'byte0.bit3': (0, 3, 1)},
    0x572: {'byte0.bit1': (0, 1, 1), 'byte0.bit3': (0, 3, 1),
            'byte4.bit1': (4, 1, 1), 'byte4.bit3': (4, 3, 1)},
    0x588: {'byte2.bit1': (2, 1, 1)},
    0x5F8: {'byte3.bit3': (3, 3, 1), 'byte3.bit5': (3, 5, 1)},
}
REFERENCES = {
    0x208: ('P000_Com_nEng', 'P002_Com_rAPP', 'P003_Com_trqActOut', 'P198_ActMod_trqClthTraIntv'),
    0x2F5: ('ANGLE', 'RATE', 'DRIVER_TORQUE'),
    0x30D: ('P263_VehV_VPsvValWhlFrtL', 'P264_VehV_VPsvValWhlFrtR'),
    0x348: ('P134_Com_stEng', 'P091_ConvCD_stDebVal', 'P152_Gearbx_stGear'),
    0x38D: ('ACCEL_LONGI_ROUES', 'VITESSE_VEHICULE_ROUES'),
    0x3AD: ('P337_Com_stPrkBrk',),
    0x3CD: ('P226_Com_stBrkActv', 'BRAKE_PRESSURE', 'P319_FrmMng_rClthPos'),
    0x412: ('P103_Com_bRevGear', 'P013_MainBrake', 'DRIVER_DOOR', 'PASSENGER_DOOR'),
    0x56E: ('DRIVER_SELECTED_DRIVE_MODE',),
    0x572: ('DRIVER_SEATBELT', 'PASSENGER_SEATBELT', 'IGNITION'),
}


def modulo_rates(entries, values, modulus):
    """Use observation time, rejecting gaps/stale discontinuities and reversal."""
    pairs = []
    for a, b, va, vb in zip(entries, entries[1:], values, values[1:]):
        elapsed = b['clock'] - a['clock']
        if not 0 < elapsed <= 1500 or b['seq'] != a['seq'] + 1:
            continue
        pairs.append((b, ((vb - va) % modulus) * 1000 / elapsed))
    return pairs


def simple_checksum_probes(entries):
    """Limited sum/XOR nibble hypotheses, not a CRC search."""
    out = {}
    for half in ('low', 'high'):
        sums = Counter(); xors = Counter()
        for e in entries:
            data = e['data']; target = data[7] & 15 if half == 'low' else data[7] >> 4
            other = data[7] >> 4 if half == 'low' else data[7] & 15
            nibbles = [v for b in data[:7] for v in (b & 15, b >> 4)] + [other]
            xor = 0
            for v in nibbles: xor ^= v
            sums[(sum(nibbles) + target) % 16] += 1
            xors[xor ^ target] += 1
        out[half] = {'sum_constant_top': sums.most_common(1), 'xor_constant_top': xors.most_common(1),
                     'samples': len(entries)}
    return out


def summarize(entries, values, modulus):
    steps = Counter((b-a) % modulus for a, b in zip(values, values[1:]))
    reference_names = sorted({k for e in entries for k in e['refs']})
    correlations = {}
    for name in reference_names:
        pairs = [(v, e['refs'][name]) for v, e in zip(values, entries) if name in e['refs']]
        r = corr([v for v, _ in pairs], [v for _, v in pairs])
        if r is not None:
            correlations[name] = {'r': r, 'samples': len(pairs)}
    correlations = dict(sorted(correlations.items(), key=lambda kv: -abs(kv[1]['r']))[:6])
    changes = [{'seq': b['seq'], 'clock_ms': b['clock'], 'before': va, 'after': vb,
                'references': b['refs']} for a, b, va, vb in zip(entries, entries[1:], values, values[1:]) if va != vb]
    states = {}
    if len(set(values)) <= 4:
        for value in sorted(set(values)):
            subset = [e for v, e in zip(values, entries) if v == value]
            states[str(value)] = {'samples': len(subset), 'first_seq': subset[0]['seq'], 'last_seq': subset[-1]['seq'],
                'references': {name: dict(Counter(e['refs'][name] for e in subset if name in e['refs']))
                               for name in reference_names
                               if len({e['refs'][name] for e in entries if name in e['refs']}) <= 8}}
    return {'samples': len(values), 'range': [min(values), max(values)], 'distinct': len(set(values)),
            'changes': len(changes), 'modulo_steps_top': steps.most_common(8), 'correlations': correlations,
            'states': states, 'transitions': changes if len(changes) <= 30 else changes[:3] + changes[-3:]}


def analyze(database, boot):
    decoder = DbcRawDecoder()
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    entries = defaultdict(list); coverage = defaultdict(Counter); previous_speed = None
    try:
        connection.execute('PRAGMA query_only=ON'); connection.execute('BEGIN')
        identities = connection.execute('SELECT DISTINCT device_id,boot_id,trip_number FROM messages WHERE boot_id=?', (boot,)).fetchall()
        if len(identities) != 1: raise ValueError('Boot must identify exactly one session')
        identity = tuple(identities[0])
        rows = connection.execute('SELECT sequence_number,uptime_ms,raw_payload FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY sequence_number,id', identity).fetchall()
        if not rows or len(rows) > 100000: raise ValueError('Select 1..100000 publish')
        for row in rows:
            frames = parse_wire_envelope(bytes(row['raw_payload'])).raw_frames
            refs = {}
            for f in frames:
                if f.can_id not in REFERENCES or not f.observed or f.age_ms >= 2000: continue
                msg = decoder.messages[f.can_id]
                if len(f.data) < msg.length: continue
                values = msg.decode(bytes(f.data[:msg.length]), decode_choices=False)
                for name in REFERENCES[f.can_id]:
                    if name in values: refs[name] = values[name]
            speed = refs.get('P263_VehV_VPsvValWhlFrtL')
            if speed is not None:
                right = refs.get('P264_VehV_VPsvValWhlFrtR')
                if right is not None: refs['wheel_speed_difference_L_minus_R'] = speed-right
                if 'ANGLE' in refs:
                    refs['steering_times_speed'] = refs['ANGLE']*speed
                    refs['steering_times_speed_squared'] = refs['ANGLE']*speed*speed
                speed_frame = next(f for f in frames if f.can_id == 0x30D)
                now = row['uptime_ms']-speed_frame.age_ms
                if previous_speed and 0 < now-previous_speed[0] <= 1500 and row['sequence_number'] == previous_speed[2]+1:
                    refs['speed_derivative_m_s2'] = (speed-previous_speed[1])/3.6*1000/(now-previous_speed[0])
                previous_speed = (now, speed, row['sequence_number'])
            for f in frames:
                if f.can_id not in TARGETS: continue
                coverage[f.can_id]['snapshots'] += 1
                if not f.observed or f.age_ms >= 2000 or len(f.data) <= max(x[0] for x in TARGETS[f.can_id].values()):
                    coverage[f.can_id]['excluded'] += 1; continue
                clock = row['uptime_ms'] - f.age_ms
                if entries[f.can_id] and entries[f.can_id][-1]['clock'] == clock and entries[f.can_id][-1]['data'] == bytes(f.data):
                    coverage[f.can_id]['duplicate'] += 1; continue
                entries[f.can_id].append({'seq': row['sequence_number'], 'clock': clock, 'data': bytes(f.data), 'refs': refs})
        result = {'identity': dict(identities[0]), 'publish_count': len(rows), 'dbc_sha256': decoder.dbc_sha256,
                  'method': 'SQLite read-only transaction; fresh raw targets and fresh known DBC references in the same publish. Unknown values have no assigned physical units. Observation clock=uptime-age. Correlation is exploratory, not semantic confirmation.',
                  'ids': {}}
        for cid, selected in TARGETS.items():
            ee = entries[cid]
            if not ee: continue
            fields = {}
            for name, (byte, shift, mask) in selected.items():
                vv = [(e['data'][byte] >> shift) & mask for e in ee]
                fields[name] = summarize(ee, vv, mask+1)
            if cid == 0x208:
                for byte in (5, 6):
                    fields[f'byte{byte}']['vs_known_raw_byte7'] = {
                        'equal_fraction': sum(e['data'][byte] == e['data'][7] for e in ee)/len(ee),
                        'within_one_fraction': sum(abs(e['data'][byte]-e['data'][7]) <= 1 for e in ee)/len(ee)}
            if cid == 0x3CD:
                for start in (1, 2):
                    for endian in ('big', 'little'):
                        vv = [int.from_bytes(e['data'][start:start+2], endian) for e in ee]
                        fields[f'bytes{start}_{start+1}_{endian}'] = summarize(ee, vv, 65536)
                for start in (0, 2):
                    vv = [int.from_bytes(e['data'][start:start+2], 'big', signed=True) for e in ee]
                    fields[f'bytes{start}_{start+1}_BE_signed'] = summarize(ee, vv, 65536)
                both = [(int.from_bytes(e['data'][:2], 'big', signed=True),
                         int.from_bytes(e['data'][2:4], 'big', signed=True),
                         e['refs'].get('P263_VehV_VPsvValWhlFrtL')) for e in ee]
                turning = [(a, b, v) for a,b,v in both if v is not None and v > 10]
                fields['signed_word_relationship'] = {
                    'samples': len(turning),
                    'r_word23_vs_word01_times_speed': corr([b for a,b,v in turning], [a*v for a,b,v in turning]),
                    'r_word01_vs_word23_times_speed': corr([a for a,b,v in turning], [b*v for a,b,v in turning])}
            if cid == 0x50D:
                for start in (1, 3):
                    vv = [int.from_bytes(e['data'][start:start+2], 'big') & 32767 for e in ee]
                    pairs = modulo_rates(ee, vv, 32768)
                    paired = [(e, rate) for e, rate in pairs if 'P263_VehV_VPsvValWhlFrtL' in e['refs']]
                    rates = [rate for e, rate in paired]; speeds = [e['refs']['P263_VehV_VPsvValWhlFrtL'] for e, rate in paired]
                    slope = sum(x*y for x,y in zip(speeds,rates))/sum(x*x for x in speeds) if any(speeds) else None
                    fields[f'bytes{start}_{start+1}_BE15_rate'] = {
                        'samples': len(paired), 'r_speed': corr(rates, speeds), 'raw_per_second_per_kmh': slope,
                        'stationary_rate_range': [min(r for r,s in zip(rates,speeds) if s == 0), max(r for r,s in zip(rates,speeds) if s == 0)] if 0 in speeds else None}
            result['ids'][f'{cid:03X}'] = {'coverage': dict(coverage[cid]), 'fields': fields}
            if cid in (0x3AD, 0x50D): result['ids'][f'{cid:03X}']['checksum_probes'] = simple_checksum_probes(ee)
        return result
    finally:
        connection.close()


def validate_capture(path):
    samples = defaultdict(list)
    with path.open(encoding='utf-8-sig', newline='') as stream:
        for row in csv.DictReader(stream):
            if row['Dir'].strip().lower() != 'rx' or row['Extended'].strip().lower() != 'false': continue
            cid = int(row['ID'], 16)
            if cid not in (0x3AD, 0x50D) or int(row['LEN']) != 8: continue
            samples[cid].append({'data': bytes(int(row[f'D{i}'], 16) for i in range(1, 9))})
    return {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'ids': {
        f'{cid:03X}': {'samples': len(ee), 'checksum_probes': simple_checksum_probes(ee),
            'high_nibble_modulo_steps': Counter((b['data'][7]//16-a['data'][7]//16) % 16 for a,b in zip(ee, ee[1:])).most_common(8)}
        for cid, ee in samples.items()}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT/'telemetry.sqlite3')
    parser.add_argument('--boot', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--capture', type=Path, help='Independent CSV check of checksum/counter hypotheses')
    args = parser.parse_args()
    protected = {args.database.resolve(), Path(str(args.database.resolve())+'-wal'), Path(str(args.database.resolve())+'-shm')}
    if args.output.resolve() in protected: raise ValueError('Cannot overwrite database/journal')
    if args.capture and args.output.resolve() == args.capture.resolve(): raise ValueError('Cannot overwrite capture')
    result = analyze(args.database, args.boot)
    if args.capture: result['capture_validation'] = validate_capture(args.capture)
    args.output.write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
    print(f"{result['publish_count']} publish; {len(result['ids'])} target IDs")
