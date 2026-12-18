"""Read-only persisted/raw ADAS audit. Never constructs TelemetryStorage.

Run from repository root with the backend virtual environment. The output
contains CAN evidence and uptime only, never coordinates or complete payloads.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.decoder import parse_wire_envelope
from backend.ingest.dbc_decoder import DbcRawDecoder


TRACKED = {
    1010: ('STATUS', 'LANE_DEPARTURE', 'DRIVE', 'LXA_ACTIVATION', 'TORQUE', 'TORQUE_FACTOR', 'SET_ANGLE'),
    1106: ('LONGITUDINAL_REGULATION_TYPE', 'RVV_ACC_ACTIVATION_REQ', 'SPEED_SETPOINT'),
    1173: ('EPS_STATE_LKA',),
    694: ('ACC_STATUS',),
    1042: ('DRIVER_DOOR', 'PASSENGER_DOOR'),
}


def runs(records, signal, nonzero_only=False):
    result = []
    for r in records:
        m = r['signals'].get(signal)
        if m is None or (nonzero_only and m['value'] == 0):
            continue
        # Separate runs by sequence holes, or neutral samples omitted above.
        if result and result[-1]['value'] == m['value'] and result[-1]['quality'] == m['quality'] and result[-1]['last_sequence'] + 1 == r['sequence']:
            block = result[-1]
            block['last_sequence'] = r['sequence']
            block['last_uptime_ms'] = r['uptime_ms']
            block['samples'] += 1
            block['speed_min_kmh'] = min(block['speed_min_kmh'], r['speed_kmh']) if r['speed_kmh'] is not None and block['speed_min_kmh'] is not None else None
            block['speed_max_kmh'] = max(block['speed_max_kmh'], r['speed_kmh']) if r['speed_kmh'] is not None and block['speed_max_kmh'] is not None else None
        else:
            result.append({'value':m['value'], 'quality':m['quality'], 'first_sequence':r['sequence'],
                'last_sequence':r['sequence'], 'first_uptime_ms':r['uptime_ms'], 'last_uptime_ms':r['uptime_ms'],
                'samples':1, 'speed_min_kmh':r['speed_kmh'], 'speed_max_kmh':r['speed_kmh']})
    return result


def analyze(database, boot_id):
    decoder = DbcRawDecoder(ROOT / 'dbc/psa_aee2010_r3.dbc')
    layout = {s.name:(s.start,s.length,s.byte_order,s.scale,s.offset) for s in decoder.messages[1010].signals}
    assert layout['STATUS'] == (36,3,'big_endian',1,0)
    assert layout['LANE_DEPARTURE'] == (33,2,'big_endian',1,0)
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('PRAGMA query_only=ON')
        assert connection.execute('PRAGMA query_only').fetchone()[0] == 1
        connection.execute('BEGIN')  # Consistent WAL snapshot; no writes.
        identity = connection.execute('SELECT DISTINCT device_id,trip_number FROM messages WHERE boot_id=?', (boot_id,)).fetchall()
        if len(identity) != 1:
            raise ValueError('Boot ID must identify exactly one device/trip in this database')
        device, trip = identity[0]
        rows = connection.execute('SELECT * FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY sequence_number,id', (device,boot_id,trip)).fetchall()
        persisted = {}
        query = '''SELECT s.message_id,d.can_id,d.signal_name,s.value,s.quality,s.age_ms
                   FROM dbc_samples s JOIN dbc_signal_definitions d ON d.id=s.definition_id
                   JOIN messages m ON m.id=s.message_id
                   WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=?
                   AND d.can_id IN (1010,1106,1173,694,1042)'''
        for m in connection.execute(query, (device,boot_id,trip)):
            if m['signal_name'] in TRACKED[m['can_id']]:
                persisted.setdefault(m['message_id'], {})[f"{m['can_id']:03X}:{m['signal_name']}"] = {
                    'value':m['value'], 'quality':m['quality'], 'age_ms':m['age_ms']}
        observed, declared, distributions, schemas = Counter(), Counter(), {}, Counter()
        records, wire_digest, comparisons, bit_checks, combos = [], hashlib.sha256(), 0, 0, Counter()
        for row in rows:
            wire = bytes(row['raw_payload'])
            wire_digest.update(row['sequence_number'].to_bytes(8,'big'))
            wire_digest.update(len(wire).to_bytes(4,'big')); wire_digest.update(wire)
            envelope = parse_wire_envelope(wire)
            schemas[envelope.schema_version] += 1
            declared.update(f.can_id for f in envelope.raw_frames)
            observed.update(f.can_id for f in envelope.raw_frames if f.observed)
            decoded = decoder.decode(envelope.raw_frames)
            selected = {f'{m.can_id:03X}:{m.signal_name}': {'value':m.value,'quality':m.quality,'age_ms':m.age_ms}
                for m in decoded.measurements if m.signal_name in TRACKED.get(m.can_id, ())}
            stored = persisted.get(row['id'], {})
            if selected != stored:
                raise ValueError(f"Raw/current DBC versus persisted mismatch at seq {row['sequence_number']}")
            comparisons += len(stored)
            frame = next((f for f in envelope.raw_frames if f.can_id == 1010 and f.observed),None)
            if frame is not None:
                # Independent direct bit extraction for this audit only. Layout
                # assertions above bind these masks to the unchanged source DBC.
                assert selected['3F2:STATUS']['value'] == ((frame.data[4] >> 2) & 7)
                assert selected['3F2:LANE_DEPARTURE']['value'] == (frame.data[4] & 3)
                bit_checks += 2
            speed = next((m.value for m in decoded.semantic_measurements if m.signal_id == 2 and m.quality == 1), None)
            record = {'sequence':row['sequence_number'], 'uptime_ms':row['uptime_ms'],
                'speed_kmh':speed, 'signals':stored,
                'raw_3f2':next((bytes(f.data).hex().upper() for f in envelope.raw_frames if f.can_id == 1010 and f.observed),None)}
            records.append(record)
            for name, m in stored.items():
                distributions.setdefault(name, Counter())[(m['value'],m['quality'])] += 1
            status, departure = stored.get('3F2:STATUS'), stored.get('3F2:LANE_DEPARTURE')
            if status and departure:
                combos[(status['value'],status['quality'],departure['value'],departure['quality'])] += 1
            if row['decoder_dbc_sha256'] != decoder.dbc_sha256:
                raise ValueError('Persisted DBC hash differs from current DBC')
        continuous = {'3F2:TORQUE','3F2:TORQUE_FACTOR','3F2:SET_ANGLE'}
        counts = {name:[{'value':v,'quality':q,'count':n} for (v,q),n in sorted(counter.items())]
                  for name,counter in distributions.items() if name not in continuous}
        statistics = {name:{'minimum':min(v for v,q in counter), 'maximum':max(v for v,q in counter),
            'sample_count':sum(counter.values()), 'quality_counts':{str(q):sum(n for (v,quality),n in counter.items() if quality==q)
                for q in sorted({q for v,q in counter})}}
            for name,counter in distributions.items() if name in continuous}
        gaps = sorted(set(range(rows[0]['sequence_number'],rows[-1]['sequence_number']+1))-{r['sequence'] for r in records})
        all_status = runs(records,'3F2:STATUS')
        events = runs(records,'3F2:LANE_DEPARTURE',True)
        indexes = set()
        for group in [all_status,events]:
            for block in group:
                for seq in (block['first_sequence']-1,block['first_sequence'],block['last_sequence'],block['last_sequence']+1):
                    indexes.add(seq)
        # Preserve first/last and meaningful door transitions, not every raw frame.
        indexes.update((records[0]['sequence'],records[-1]['sequence']))
        for name in ('412:DRIVER_DOOR','412:PASSENGER_DOOR'):
            for block in runs(records,name): indexes.add(block['first_sequence'])
        samples = [r for r in records if r['sequence'] in indexes]
        first_envelope,last_envelope = (parse_wire_envelope(bytes(r['raw_payload'])) for r in (rows[0],rows[-1]))
        return {
            'source':'telemetry.sqlite3 read-only consistent snapshot', 'boot_id':boot_id,
            'device_id':device, 'trip_number':trip, 'display_trip':trip+1,
            'publish_count':len(rows), 'schema_versions':dict(schemas),
            'first_sequence':records[0]['sequence'], 'last_sequence':records[-1]['sequence'],
            'missing_sequences':gaps, 'first_uptime_ms':records[0]['uptime_ms'], 'last_uptime_ms':records[-1]['uptime_ms'],
            'dbc_sha256':decoder.dbc_sha256, 'ordered_sequence_length_wire_sha256':wire_digest.hexdigest(),
            'raw_declared_counts':{f'{k:03X}':v for k,v in sorted(declared.items())},
            'raw_observed_counts':{f'{k:03X}':v for k,v in sorted(observed.items())},
            'raw_vs_persisted_comparisons':comparisons, 'raw_vs_persisted':'PASS',
            'independent_status_departure_bit_checks':bit_checks,
            'distributions':counts, 'continuous_statistics':statistics,
            'status_runs':all_status, 'departure_runs':events,
            'passenger_door_runs':runs(records,'412:PASSENGER_DOOR'),
            'status_departure_combinations':[{'status':s,'status_quality':q,'departure':d,'departure_quality':dq,'count':n}
                for (s,q,d,dq),n in sorted(combos.items())],
            'can_health_first':{'frames_received':first_envelope.can_health.frames_received,'controller_overflows':first_envelope.can_health.controller_overflows},
            'can_health_last':{'frames_received':last_envelope.can_health.frames_received,'controller_overflows':last_envelope.can_health.controller_overflows},
            'evidence_samples':samples,
            'limits':['Snapshot observations, not every CAN transition or exact event duration.',
                'LKA STATUS=4 is enum ACTIVE but persisted quality=3; do not promote to valid.',
                'Cruise 0x452 declared but never observed in this trip; 0x2B6/0x495 absent.',
                'No lane anchoring or measured lateral displacement documented.']}
    finally:
        connection.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database',type=Path,default=ROOT/'telemetry.sqlite3')
    parser.add_argument('--boot-id',default='1362594815427645375')
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    report = analyze(args.database,args.boot_id)
    # Explicit output only; reject overwriting the input DB or its sidecars.
    if args.output.resolve() in [args.database.resolve(), Path(str(args.database.resolve())+'-wal'),Path(str(args.database.resolve())+'-shm')]:
        parser.error('Output must not overwrite database or sidecars')
    args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f"Trip {report['display_trip']}: {report['publish_count']} publishes; {report['raw_vs_persisted_comparisons']} raw/persisted comparisons PASS; {len(report['departure_runs'])} observed departure runs")
