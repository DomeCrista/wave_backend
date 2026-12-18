"""Durable change feed and normalized, unit-bearing Driving projections.

DEPRECATED (ADR-0090, 2026-11-04): Driving v2. Kept for stored data; not extended. Replacement: Driving v3 maneuvers (driving_v3_*.py).


No raw packet or historical score is rewritten. All cursors are scoped to filters.
"""
import base64
import json
import os
from backend.driving.driving_contract import EVENT_TYPES, SIGNAL_META, PROFILE, SUPPORTED_DETECTORS

PROJECTION_VERSION = 'driving-events-2'
GROUPS = {
    'accelerations': ('Accelerazioni e pedale', [1, 2, 9, 10]),
    'braking': ('Frenate', [3, 4, 19]),
    'lateral': ('Curve e sterzo', [5, 6, 11]),
    'jerk': ('Jerk', [7, 8]),
    'combined': ('Manovre combinate e traffico', [12, 13, 14, 15]),
    'engine': ('Motore e trasmissione', [16, 17, 18, 20, 23]),
    'wheels': ('Ruote e stabilità', [21, 22]),
}
METRIC_UNITS = {**{t: 'm/s²' for t in range(1, 7)}, 7: 'm/s³', 8: 'm/s³',
    9: '%/s', 10: '%/s', 11: '°/s', 12: 'normalized_index', 13: 'boolean_index',
    14: 'boolean_index', 15: 'transitions', 16: 'boolean_index', 17: 'weighted_rpm',
    18: 'm/s³', 19: 'boolean_index', 20: '%', 21: 'km/h', 22: 'boolean_index', 23: 'boolean_index'}


def features():
    return {'events_v2': os.getenv('WAVECAR_DRIVING_EVENTS_V2', '1') == '1',
            'score_v2': os.getenv('WAVECAR_DRIVE_SCORE_V2', '1') == '1'}


RUNS_KEPT = 2  # i lettori usano solo l'ultimo risultato per viaggio; il precedente resta come riserva


def prune_runs(c, trip_id=None):
    """Tiene le ultime RUNS_KEPT esecuzioni per viaggio (ogni risultato pesa ~75 KB). Ritorna le righe eliminate."""
    where = '' if trip_id is None else ' WHERE trip_id=%d' % int(trip_id)
    return c.execute('''DELETE FROM driving_v2_runs WHERE id IN (SELECT id FROM (
        SELECT id,ROW_NUMBER() OVER (PARTITION BY trip_id ORDER BY id DESC) AS n FROM driving_v2_runs'''
        + where + ') WHERE n>?)', (RUNS_KEPT,)).rowcount


def migrate(c):
    c.execute('''CREATE TABLE IF NOT EXISTS driving_v2_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, trip_id INTEGER NOT NULL REFERENCES physical_trips(id),
        boundary_version INTEGER NOT NULL, calculated_at_ms INTEGER NOT NULL,
        input_sha256 TEXT NOT NULL, result TEXT NOT NULL)''')
    c.execute('CREATE INDEX IF NOT EXISTS driving_v2_trip ON driving_v2_runs(trip_id,id DESC)')
    c.execute('''CREATE TABLE IF NOT EXISTS driving_event_feed (
        event_pk INTEGER PRIMARY KEY REFERENCES driving_events(id),
        first_received_at_ms INTEGER NOT NULL, first_packet_id INTEGER NOT NULL,
        last_received_at_ms INTEGER NOT NULL, change_seq INTEGER NOT NULL DEFAULT 0)''')
    c.execute('''CREATE TABLE IF NOT EXISTS driving_event_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_pk INTEGER NOT NULL REFERENCES driving_events(id),
        changed_at_ms INTEGER NOT NULL)''')
    c.execute('CREATE INDEX IF NOT EXISTS driving_feed_order ON driving_event_feed(first_received_at_ms DESC,first_packet_id DESC,event_pk DESC)')
    c.execute('CREATE INDEX IF NOT EXISTS driving_changes_event ON driving_event_changes(event_pk,id)')
    # Historical reception metadata comes from immutable packets; an expired orphan
    # has only its retained projection timestamp, explicitly labelled in the DTO.
    for row in c.execute('''SELECT e.id,e.updated_at_ms,MIN(p.received_at_ms),MIN(p.id),MAX(p.received_at_ms)
        FROM driving_events e LEFT JOIN driving_packets p ON p.device_id=e.device_id
        AND p.boot_id=e.boot_id AND p.session=e.session AND p.event_id=e.event_id
        WHERE NOT EXISTS(SELECT 1 FROM driving_event_feed f WHERE f.event_pk=e.id) GROUP BY e.id''').fetchall():
        c.execute('INSERT INTO driving_event_feed VALUES(?,?,?,?,0)',
            (row[0],row[2] if row[2] is not None else row[1],row[3] or -row[0],row[4] if row[4] is not None else row[1]))
        change = c.execute('INSERT INTO driving_event_changes(event_pk,changed_at_ms) VALUES(?,?)', (row[0],row[1])).lastrowid
        c.execute('UPDATE driving_event_feed SET change_seq=? WHERE event_pk=?',(change,row[0]))


def record_change(c, key, now):
    row = c.execute('SELECT id FROM driving_events WHERE device_id=? AND boot_id=? AND session=? AND event_id=?',key).fetchone()
    pk = row[0]
    meta = c.execute('SELECT MIN(received_at_ms),MIN(id),MAX(received_at_ms) FROM driving_packets WHERE device_id=? AND boot_id=? AND session=? AND event_id=?',key).fetchone()
    c.execute('''INSERT INTO driving_event_feed VALUES(?,?,?,?,0) ON CONFLICT(event_pk)
        DO UPDATE SET last_received_at_ms=MAX(last_received_at_ms,excluded.last_received_at_ms)''', (pk,meta[0],meta[1],meta[2]))
    change = c.execute('INSERT INTO driving_event_changes(event_pk,changed_at_ms) VALUES(?,?)',(pk,now)).lastrowid
    c.execute('UPDATE driving_event_feed SET change_seq=? WHERE event_pk=?',(change,pk))


def normalize(c, row):
    p = dict(id=row['id'], **json.loads(row['projection']))
    e = p['event']
    meta = c.execute('SELECT * FROM driving_event_feed WHERE event_pk=?',(row['id'],)).fetchone()
    p.update(tile_id=':'.join(str(p['identity'][k]) for k in ('device_id','boot_id','acquisition_session','event_id')),
        first_received_at_ms=meta['first_received_at_ms'], last_received_at_ms=meta['last_received_at_ms'],
        first_receive_sequence=meta['first_packet_id'], change_seq=meta['change_seq'],
        projection_version=PROJECTION_VERSION,
        reception_provenance='immutable_packets' if meta['first_packet_id']>0 else 'retained_projection_fallback')
    known = p['signal_profile']==PROFILE and p['detector_version'] in SUPPORTED_DETECTORS
    t = e['type'] if e else None
    p['category'] = {'type':t, 'name':EVENT_TYPES.get(t),
        'group':next((k for k,(_,types) in GROUPS.items() if t in types),'pending'),
        'experimental':True, 'validation':'unavailable' if t in (20,22) else 'experimental'}
    p['severity_label'] = {1:'Elevata',2:'Moderata',3:'Severa'}.get(e['severity']) if e else None
    p['metric'] = {'value':e['peak_metric'], 'unit':METRIC_UNITS[t] if known else None,
        'source':'firmware_detector', 'peak_us':e.get('peak_us'),
        'threshold_entry':e.get('threshold_entry'), 'threshold_exit':e.get('threshold_exit'),
        'configuration_hash':p['configuration_hash']} if e else None
    p['boundary_metrics']={}
    if e and known:
        for side in ('before','after'):
            p['boundary_metrics'][side]=[dict(v,unit=SIGNAL_META[v['signal']]['unit'],source='firmware_context')
                for v in e.get(side,{}).get('values',[]) if v['quality']==1 and not SIGNAL_META[v['signal']]['candidate']]
    p['quality'] = {'signal':'unknown' if not e else 'reported_in_evidence',
        'detector':'experimental' if known else 'unsupported',
        'transport':'complete' if p['transport_complete'] else 'missing_chunks',
        'acquisition':'complete' if p['capture_complete'] else 'unknown_or_partial',
        'evidence':'complete_capture' if p['capture_complete'] else 'decimated_or_truncated'
            if any(r in p['reasons'] for r in ('ContextTruncated','RawEvidenceTruncated')) else 'missing',
        'analytics_usable':p['analytics_usable'], 'scoring_eligible':False,
        'scoring_reasons':['detector_not_physically_validated','score_model_uncalibrated'],
        'trip_coverage':'not_established_by_event', 'reasons':p['reasons']}
    p['trip_associations'] = []
    if e:
        for seg in c.execute('SELECT * FROM physical_trip_segments WHERE device_id=? AND boot_id=?',
                (p['identity']['device_id'],p['identity']['boot_id'])):
            if max(int(e['start_us']),int(seg['start_us'])) <= min(int(e['end_us']),int(seg['end_us'])):
                p['trip_associations'].append({'trip_id':seg['trip_id'],'role':'overlap',
                    'boundary_origin':seg['origin']})
    return p


def _filters(device, filters):
    where, args = ['e.device_id=?'], [device]
    for name,col in [('type','event_type'),('severity','severity'),('boot_id','boot_id')]:
        if filters.get(name) not in (None,''):
            where.append('e.'+col+'=?');args.append(filters[name])
    for name,path in [('transport','transport_complete'),('analytics','analytics_usable')]:
        if filters.get(name) not in (None,''):
            if filters[name] not in ('true','false'): raise ValueError('invalid quality filter')
            where.append("json_extract(e.projection,'$."+path+"')=?");args.append(int(filters[name]=='true'))
    if filters.get('group'):
        if filters['group'] not in GROUPS and filters['group']!='pending': raise ValueError('invalid group')
        types=GROUPS.get(filters['group'],('',[]))[1]
        where.append('e.event_type IN ('+','.join('?' for _ in types)+')' if types else 'e.event_type IS NULL');args.extend(types)
    if filters.get('q'):
        where.append('(instr(e.event_id,?)>0 OR instr(e.boot_id,?)>0)');args.extend([str(filters['q'])[:64]]*2)
    if filters.get('trip_id'):
        where.append('''EXISTS(SELECT 1 FROM physical_trip_segments s WHERE s.trip_id=?
            AND s.device_id=e.device_id AND s.boot_id=e.boot_id AND e.start_us IS NOT NULL
            AND (length(e.start_us)<length(s.end_us) OR (length(e.start_us)=length(s.end_us) AND e.start_us<=s.end_us))
            AND (length(e.end_us)>length(s.start_us) OR (length(e.end_us)=length(s.start_us) AND e.end_us>=s.start_us)))''')
        args.append(int(filters['trip_id']))
    return ' AND '.join(where),args


def _cursor(value):
    return base64.urlsafe_b64encode(json.dumps(value,separators=(',',':'),sort_keys=True).encode()).decode()


def feed(storage, device, filters, limit=50, cursor=None):
    if not 1<=limit<=100: raise ValueError('feed limit 1..100')
    where,args = _filters(device,filters)
    scope = [device,filters]
    with storage._lock:
        c=storage.connection
        watermark=c.execute('SELECT COALESCE(MAX(id),0) FROM driving_event_changes').fetchone()[0]
        anchor=None
        if cursor:
            try:
                decoded=json.loads(base64.urlsafe_b64decode(cursor))
                if decoded['scope']!=scope: raise ValueError('cursor scope mismatch')
                anchor=decoded['anchor'];watermark=int(decoded['watermark'])
                if len(anchor)!=3 or not all(isinstance(x,int) for x in anchor): raise ValueError()
            except (ValueError,KeyError,TypeError): raise ValueError('invalid feed cursor')
        # Bound creation to the snapshot watermark, so new events never disturb pagination.
        where += ' AND EXISTS(SELECT 1 FROM driving_event_changes ch WHERE ch.event_pk=e.id AND ch.id<=?)';args.append(watermark)
        counts={str(r[0]) if r[0] is not None else 'pending':r[1] for r in c.execute(
            'SELECT e.event_type,COUNT(*) FROM driving_events e WHERE '+where+' GROUP BY e.event_type',args)}
        if anchor:
            where+=' AND (f.first_received_at_ms,f.first_packet_id,e.id)<(?,?,?)';args.extend(anchor)
        rows=c.execute('''SELECT e.*,f.first_received_at_ms,f.first_packet_id FROM driving_events e
            JOIN driving_event_feed f ON f.event_pk=e.id WHERE '''+where+
            ' ORDER BY f.first_received_at_ms DESC,f.first_packet_id DESC,e.id DESC LIMIT ?',(*args,limit+1)).fetchall()
        items=[normalize(c,r) for r in rows[:limit]]
        last=rows[limit-1] if len(rows)>limit else None
        next_cursor=_cursor({'scope':scope,'watermark':watermark,'anchor':[last['first_received_at_ms'],last['first_packet_id'],last['id']]}) if last else None
        return {'items':items,'next_cursor':next_cursor,'watermark':watermark,'counts':counts,
            'projection_version':PROJECTION_VERSION}


def changes(storage, device, filters, after=0, limit=100):
    if after<0 or not 1<=limit<=100: raise ValueError('invalid changes cursor')
    where,args=_filters(device,filters)
    with storage._lock:
        c=storage.connection
        high=c.execute('SELECT COALESCE(MAX(id),0) FROM driving_event_changes').fetchone()[0]
        if after>high: raise ValueError('cursor ahead of feed; reset required')
        rows=c.execute('''SELECT ch.id AS change_id,e.* FROM driving_event_changes ch
            JOIN driving_events e ON e.id=ch.event_pk WHERE ch.id>? AND ch.id<=? AND e.device_id=?
            ORDER BY ch.id LIMIT ?''',(after,high,device,limit)).fetchall()
        items=[]
        for row in rows:
            matches=c.execute('SELECT 1 FROM driving_events e WHERE e.id=? AND '+where,(row['id'],*args)).fetchone() is not None
            items.append({'change_id':row['change_id'],'id':row['id'],'matches':matches,
                'item':normalize(c,row) if matches else None})
        counts={str(r[0]) if r[0] is not None else 'pending':r[1] for r in c.execute('SELECT e.event_type,COUNT(*) FROM driving_events e WHERE '+where+' GROUP BY e.event_type',args)}
        return {'items':items,'counts':counts,'after':rows[-1]['change_id'] if len(rows)==limit else high,
            'has_more':len(rows)==limit,'watermark':high}
