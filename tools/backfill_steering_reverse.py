"""Backfill ANGLE (0x305) and REVERSE_STATUS (0x572) into dbc_samples of already stored messages.

Each message is decoded from its own raw payload exactly as ingestion does (same frames, same age, same quality), so messages of every
schema are covered, not only the v5 snapshots. Only missing (message, signal) pairs are inserted; existing rows are never changed, and running
it again inserts nothing. Dry run unless --apply is given. Stop the backend and take a backup of the database first.
"""
import argparse
import sqlite3
import sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.can_v5 import decoder_frames
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope

TARGETS = frozenset({(0x305, 'ANGLE'), (0x572, 'REVERSE_STATUS')})
TARGET_IDS = frozenset(can_id for can_id, _ in TARGETS)


def frames_of(envelope):
    frames = decoder_frames(envelope) if envelope.schema_version == 5 else envelope.raw_frames
    return [f for f in frames if f.can_id in TARGET_IDS and not getattr(f, 'extended', False)]


def backfill(connection, decoder, apply=False, page=2000):
    """Returns {signal_name: rows inserted (or to insert)} plus 'unreadable', the payloads that could not be parsed."""
    counts = {name: 0 for _, name in TARGETS}
    counts['unreadable'] = 0
    marks = ' OR '.join('(d.can_id=? AND d.signal_name=?)' for _ in TARGETS)
    present = {(r[0], r[1], r[2]) for r in connection.execute(
        f'''SELECT s.message_id,d.can_id,d.signal_name FROM dbc_samples s JOIN dbc_signal_definitions d ON d.id=s.definition_id WHERE {marks}''',
        [value for target in sorted(TARGETS) for value in target])}
    cursor = 0
    while True:
        rows = connection.execute('SELECT id,raw_payload FROM messages WHERE id>? ORDER BY id LIMIT ?', (cursor, page)).fetchall()
        if not rows:
            return counts
        cursor = rows[-1][0]
        pending = []
        for message_id, payload in rows:
            try:
                envelope = parse_wire_envelope(payload)
            except Exception:
                counts['unreadable'] += 1
                continue
            for m in decoder.decode(frames_of(envelope)).measurements:
                if (m.can_id, m.signal_name) in TARGETS and (message_id, m.can_id, m.signal_name) not in present:
                    present.add((message_id, m.can_id, m.signal_name))
                    counts[m.signal_name] += 1
                    pending.append((message_id, m.can_id, m.signal_name, m.unit, m.value, m.quality, m.age_ms))
        if apply and pending:
            with connection:
                connection.executemany('''INSERT INTO dbc_measurements(message_id,can_id,signal_name,unit,value,quality,age_ms)
                    VALUES (?,?,?,?,?,?,?)''', pending)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--database', type=Path, required=True)
    p.add_argument('--apply', action='store_true', help='write the rows (default: dry run)')
    a = p.parse_args()
    if not a.database.is_file():
        p.error(f'database not found: {a.database}')
    connection = sqlite3.connect(a.database, timeout=30)
    try:
        counts = backfill(connection, DbcRawDecoder(), apply=a.apply)
    finally:
        connection.close()
    print(('inserted' if a.apply else 'would insert'), counts)


if __name__ == '__main__':
    main()
