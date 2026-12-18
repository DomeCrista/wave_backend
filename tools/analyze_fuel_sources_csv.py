"""Inspect passive fuel candidates in a capture without inferring unknown scales."""
import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder


def analyze(path):
    decoder = DbcRawDecoder()
    candidates = {0x488: ('P021_Com_volFlCons', 1), 0x588: ('P316_FlSys_volFlConsVirt', 3),
                  0x612: ('INFO_NIV_CARB', 3)}
    counts = Counter(); details = {}; total = 0; rpm_min = None; rpm_max = None
    for cid, (name, index) in candidates.items():
        details[f'{cid:03X}'] = {'signal': name, 'byte_index': index, 'raw_counts': Counter(),
                               'physical_counts': Counter(), 'invalid_dlc': 0, 'examples': []}
    with path.open(newline='', encoding='utf-8-sig') as stream:
        for row in csv.DictReader(stream):
            total += 1
            if row['Dir'].strip().lower() != 'rx' or row['Extended'].strip().lower() != 'false':
                continue
            cid = int(row['ID'], 16); dlc = int(row['LEN'])
            if not 0 <= dlc <= 8:
                raise ValueError('Invalid capture DLC')
            data = bytes(int(row[f'D{i}'], 16) for i in range(1, dlc + 1))
            counts[cid] += 1
            if cid == 0x208 and dlc == 8:
                rpm = decoder.messages[cid].decode(data, decode_choices=False)['P000_Com_nEng']
                rpm_min = rpm if rpm_min is None else min(rpm_min, rpm)
                rpm_max = rpm if rpm_max is None else max(rpm_max, rpm)
            if cid not in candidates:
                continue
            d = details[f'{cid:03X}']; name, index = candidates[cid]
            if dlc != decoder.messages[cid].length:
                d['invalid_dlc'] += 1
                continue
            raw = data[index]
            physical = decoder.messages[cid].decode(data, decode_choices=False)[name]
            d['raw_counts'][raw] += 1; d['physical_counts'][physical] += 1
            if len(d['examples']) < 6:
                d['examples'].append({'timestamp_raw': int(row['Time Stamp']), 'frame_hex': data.hex(' ').upper(),
                                      'raw': raw, 'physical': physical})
    return {'capture_sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'rows': total,
            'timestamp_policy': 'capture order only; no verified time unit', 'distinct_rx_standard_ids': len(counts),
            'ids': {f'{cid:03X}': n for cid, n in sorted(counts.items())},
            'rpm_range': [rpm_min, rpm_max], 'fuel_candidates': details,
            'comfort_candidate_counts': {f'{cid:03X}': counts[cid] for cid in (0xB6,0x128,0x217,0x2A1)},
            'obd_response_counts': {f'{cid:03X}': counts[cid] for cid in range(0x7E8,0x7F0) if counts[cid]}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capture', type=Path, default=ROOT / 'test/data/test_log_completo.csv')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.capture.resolve() == args.output.resolve():
        raise ValueError('Do not overwrite capture')
    result = analyze(args.capture)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('rows','distinct_rx_standard_ids','rpm_range','fuel_candidates',
                                          'comfort_candidate_counts','obd_response_counts')}))
