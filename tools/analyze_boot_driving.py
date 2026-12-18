"""Read-only boot audit and separate SavvyCAN snapshot/event-evidence exports."""
import argparse
import csv
import hashlib
import json
import sqlite3
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.decoder import parse_wire_envelope
from backend.driving.driving_contract import pb, as_json, EVENT_TYPES
from backend.driving.driving_analytics import normalized_events

HEADER = ['Time Stamp', 'ID', 'Extended', 'Dir', 'Bus', 'LEN'] + [f'D{i}' for i in range(1, 9)]


def write_can(path, frames):
    """Frames: monotonic us, ID, extended, DLC, data. Never invent missing bytes."""
    frames = sorted(set(frames))
    for stamp, cid, extended, dlc, data in frames:
        if stamp < 0 or not 0 <= cid <= (0x1fffffff if extended else 0x7ff) or not 0 <= dlc <= 8 or len(data) != dlc:
            raise ValueError('unrepresentable CAN data frame')
    with path.open('w', newline='', encoding='ascii') as stream:
        writer = csv.writer(stream)
        writer.writerow(HEADER)
        for stamp, cid, extended, dlc, data in frames:
            writer.writerow([stamp, f'{cid:08X}', str(bool(extended)).lower(), 'Rx', 0, dlc,
                             *[f'{b:02X}' for b in data], *['00']*(8-dlc)])
    # Independent parse/round-trip verifies every byte, timestamp, format and order.
    with path.open(newline='', encoding='ascii') as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != HEADER:
            raise ValueError('bad CSV header')
        decoded = [(int(r['Time Stamp']), int(r['ID'], 16), r['Extended'] == 'true',
                    int(r['LEN']), bytes(int(r[f'D{i}'], 16) for i in range(1, int(r['LEN'])+1))) for r in reader]
    if decoded != frames:
        raise ValueError('CAN export round-trip mismatch')
    return dict(rows=len(frames), ids=len({f[1] for f in frames}),
                time_range_us=[frames[0][0], frames[-1][0]] if frames else None,
                sha256=hashlib.sha256(path.read_bytes()).hexdigest(), round_trip='PASS')


def audit(c, boot, output):
    rows = c.execute('SELECT * FROM messages WHERE boot_id=? ORDER BY sequence_number', (boot,)).fetchall()
    if not rows:
        raise ValueError('no telemetry for boot '+boot)
    devices = {r['device_id'] for r in rows}
    if len(devices) != 1:
        raise ValueError('ambiguous boot across devices')
    device = next(iter(devices))
    packets = c.execute('SELECT * FROM driving_packets WHERE device_id=? AND boot_id=? ORDER BY id', (device, boot)).fetchall()
    projections = [dict(id=r['id'], **json.loads(r['projection'])) for r in c.execute(
        'SELECT id,projection FROM driving_events WHERE device_id=? AND boot_id=?', (device, boot))]
    frames = []
    skipped = Counter()
    wire_hash = hashlib.sha256()
    gps = 0
    versions = Counter()
    for r in rows:
        raw = r['raw_payload']; wire_hash.update(len(raw).to_bytes(4, 'big')); wire_hash.update(raw)
        e = parse_wire_envelope(raw); versions[e.schema_version] += 1
        gps += bool(e.HasField('gps') and e.gps.fix_valid and not e.gps.stale and e.gps.age_ms <= 3000)
        for f in e.raw_frames:
            if e.schema_version == 5:
                if f.rtr:
                    skipped['snapshot_rtr'] += 1; continue
                frames.append((f.last_seen_uptime_ms*1000, f.can_id, f.extended, f.dlc, bytes(f.data)))
            elif f.observed:
                frames.append((max(0, e.uptime_ms-f.age_ms)*1000, f.can_id, False, len(f.data), bytes(f.data)))
    evidence = []
    health = []
    packet_hash = hashlib.sha256()
    for r in packets:
        raw = r['payload']; packet_hash.update(len(raw).to_bytes(4, 'big')); packet_hash.update(raw)
        b = pb.DrivingEventBatch.FromString(raw)
        if b.HasField('health'):
            health.append(dict(batch_sequence=str(b.batch_sequence), **as_json(b.health)))
        for f in b.source_frames:
            if f.flags:
                skipped['event_flagged'] += 1; continue
            evidence.append((f.acquired_us, f.can_id, False, f.dlc, bytes(f.data)))
    exports = {}
    for label, collection in [('savvycan', frames), ('event-evidence-savvycan', evidence)]:
        name = f'boot{boot}-{label}.csv'
        exports[name] = dict(write_can(output/name, collection), input_rows=len(collection),
                             exact_repeats_removed=len(collection)-len(set(collection)))
    credited = normalized_events(projections)
    credited_ids = {p['id'] for p in credited}
    timeline = []
    for p in sorted(projections, key=lambda p: int(p['event']['start_us']) if p['event'] else 2**64):
        e = p['event'] or {}
        timeline.append(dict(event_id=p['identity']['event_id'], session=p['identity']['acquisition_session'],
            type=EVENT_TYPES.get(e.get('type'), 'SUMMARY_MISSING'), severity=e.get('severity'),
            start_us=e.get('start_us'), end_us=e.get('end_us'), duration_us=e.get('duration_us'),
            peak_metric=e.get('peak_metric'), utc_start_us=p['utc_start_us'],
            analytics_usable=p['analytics_usable'], credited=p['id'] in credited_ids,
            transport_complete=p['transport_complete'], capture_complete=p['capture_complete'],
            received_chunks=p['received_chunks'], expected_chunks=p['expected_chunks'],
            reasons='|'.join(p['reasons'])))
    if timeline:
        with (output/f'boot{boot}-events.csv').open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=list(timeline[0])); writer.writeheader(); writer.writerows(timeline)
    analytics = []
    for row in c.execute('SELECT * FROM driving_analytics WHERE trip_id IN (SELECT trip_id FROM physical_trip_segments WHERE device_id=? AND boot_id=?)', (device, boot)):
        a = json.loads(row['result'])
        q = a['data_quality']
        analytics.append(dict(trip_id=row['trip_id'], calculated_at_ms=row['calculated_at_ms'],
            physical_trip=a['physical_trip'], score=a['score'], fuel=a['fuel'],
            metrics={k:v for k,v in a['metrics'].items() if k != 'categories'},
            features={k:v for k,v in a['features'].items() if k not in ('route',)},
            quality={k:v for k,v in q.items() if k != 'sequence_gaps'},
            gap_intervals=len(q['sequence_gaps'])))
    observations = c.execute('SELECT count(*),max(speed),max(rpm) FROM driving_trip_observations WHERE device_id=? AND boot_id=?', (device, boot)).fetchone()
    gaps = [dict(r) for r in c.execute('SELECT start_sequence,end_sequence FROM driving_sequence_gaps WHERE device_id=? AND boot_id=?', (device, boot))]
    categories = []
    for t, name in EVENT_TYPES.items():
        selected = [p for p in projections if p['event'] and p['event']['type'] == t]
        if not selected: continue
        categories.append(dict(type=t, name=name, summaries=len(selected), usable=sum(p['analytics_usable'] for p in selected),
            credited=sum(p['id'] in credited_ids for p in selected),
            severity=dict(Counter(p['event']['severity'] for p in selected)),
            peak_max=max(p['event']['peak_metric'] for p in selected)))
    return dict(boot_id=boot, device_id=device, firmware=sorted({r['firmware_version'] for r in rows}),
        legacy_trip_numbers=sorted({r['trip_number'] for r in rows}), messages=len(rows), schemas=dict(versions),
        uptime_ms=[min(r['uptime_ms'] for r in rows), max(r['uptime_ms'] for r in rows)],
        received_utc=[datetime.fromtimestamp(t/1000, timezone.utc).isoformat() for t in
                      (min(r['received_at_ms'] for r in rows), max(r['received_at_ms'] for r in rows))],
        telemetry_sequence_range=[rows[0]['sequence_number'], rows[-1]['sequence_number']],
        missing_telemetry_sequences=rows[-1]['sequence_number']-rows[0]['sequence_number']+1-len(rows),
        fresh_valid_gps_messages=gps, observations=observations[0], speed_max_kmh=observations[1], rpm_max=observations[2],
        driving_packets=len(packets), health=health, event_identities=len(projections),
        summaries=sum(p['event'] is not None for p in projections),
        transport_complete=sum(p['transport_complete'] for p in projections),
        capture_complete=sum(p['capture_complete'] for p in projections),
        analytics_usable=sum(p['analytics_usable'] for p in projections), credited_events=len(credited),
        categories=categories, reasons=dict(Counter(reason for p in projections for reason in p['reasons'])),
        driving_sequence_gap_intervals=len(gaps),
        unobserved_driving_sequences=sum(int(g['end_sequence'])-int(g['start_sequence'])+1 for g in gaps),
        telemetry_wire_sha256=wire_hash.hexdigest(), driving_wire_sha256=packet_hash.hexdigest(),
        exports=exports, skipped=dict(skipped), persisted_analytics=analytics)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT/'telemetry.sqlite3')
    parser.add_argument('--boot', action='append', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(args.database.resolve().as_uri()+'?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    try:
        c.execute('PRAGMA query_only=ON'); c.execute('BEGIN')
        result = dict(generated_at_utc=datetime.now(timezone.utc).isoformat(),
            source='operational SQLite, read-only consistent transaction',
            timestamp='boot monotonic microseconds; snapshots have millisecond source precision',
            limitations=['Snapshots are sampled latest frames, not full bus capture.',
                'Event evidence exported separately; overlapping windows deduplicated only by exact timestamp/ID/format/DLC/bytes.',
                'Bus 0 is the single-channel export convention; event summaries are not CAN frames.',
                'Flagged/RTR frames cannot be represented faithfully in native GVRET CSV; see skipped counts.',
                'Persisted analytics can lag ingestion; boot audit uses all rows in this snapshot.'],
            boots=[audit(c, boot, args.output) for boot in args.boot])
    finally:
        c.close()
    (args.output/'analysis.json').write_text(json.dumps(result, indent=2, ensure_ascii=False)+'\n', encoding='utf-8')
    for b in result['boots']:
        print(json.dumps({k:v for k,v in b.items() if k not in ('health','persisted_analytics')}, ensure_ascii=True))


if __name__ == '__main__':
    main()
