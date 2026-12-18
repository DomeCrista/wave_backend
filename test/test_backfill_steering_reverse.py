import importlib.util
import tempfile
import unittest
from pathlib import Path

from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('backfill_tool', ROOT / 'tools/backfill_steering_reverse.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
DEVICE = 'drive-test'
STEERING = bytes.fromhex('13d70087700030')   # +507.9 deg, real frame
REVERSE = bytes.fromhex('9a80782001000000')  # reverse engaged, real frame
NO_REVERSE = bytes.fromhex('9880786001000000')
TARGET_SQL = "(can_id=773 AND signal_name='ANGLE') OR signal_name='REVERSE_STATUS'"


def v5(boot, sequence, frames):
    at = (sequence + 10) * 1000
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id=DEVICE, boot_id=boot, sequence_number=sequence, uptime_ms=at, snapshot_id=sequence + 1,
                               snapshot_uptime_ms=at, part_count=1, snapshot_frame_count=len(frames))
    e.can_health.frames_received = len(frames)
    e.store_health.capacity = 2304
    e.store_health.stored_ids = len(frames)
    for can_id, data, age in frames:
        e.raw_frames.add(can_id=can_id, dlc=len(data), data=data, last_seen_uptime_ms=at - age)
    return e


class BackfillTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 't.sqlite3'
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)
        self.service.ingest_hex(v5(7, 0, [(0x305, STEERING, 100), (0x572, REVERSE, 3000)]).SerializeToString().hex())
        self.service.ingest_hex(v5(7, 1, [(0x305, STEERING, 0), (0x572, NO_REVERSE, 0)]).SerializeToString().hex())
        self.service.ingest_hex(v5(7, 2, [(0x208, bytes.fromhex('1f40320000000000'), 0)]).SerializeToString().hex())
        self.c = self.storage.connection

    def tearDown(self):
        self.storage.close()
        self.temp.cleanup()

    def rows(self):
        return sorted(tuple(r) for r in self.c.execute(f'SELECT message_id,can_id,signal_name,unit,value,quality,age_ms FROM dbc_measurements WHERE {TARGET_SQL}'))

    def erase(self, where="1=1"):
        self.c.execute(f'''DELETE FROM dbc_samples WHERE {where} AND definition_id IN (SELECT id FROM dbc_signal_definitions WHERE {TARGET_SQL})''')
        self.c.commit()

    def test_rows_are_identical_to_what_ingestion_stores(self):
        original = self.rows()
        self.assertEqual(4, len(original))
        self.erase()
        self.assertEqual([], self.rows())
        counts = tool.backfill(self.c, DbcRawDecoder(), apply=True)
        self.assertEqual((2, 2, 0), (counts['ANGLE'], counts['REVERSE_STATUS'], counts['unreadable']))
        self.assertEqual(original, self.rows())

    def test_real_age_and_quality_are_kept(self):
        self.erase()
        tool.backfill(self.c, DbcRawDecoder(), apply=True)
        stale = [r for r in self.rows() if r[2] == 'REVERSE_STATUS' and r[4] == 1]
        self.assertEqual(1, len(stale))
        self.assertEqual((3000, pb.QUALITY_STALE), (stale[0][6], stale[0][5]))

    def test_dry_run_writes_nothing(self):
        self.erase()
        counts = tool.backfill(self.c, DbcRawDecoder(), apply=False)
        self.assertEqual((2, 2), (counts['ANGLE'], counts['REVERSE_STATUS']))
        self.assertEqual([], self.rows())

    def test_only_missing_rows_and_a_second_run_changes_nothing(self):
        first_id = self.c.execute('SELECT MIN(id) FROM messages').fetchone()[0]
        self.erase(f'message_id<>{first_id}')
        self.c.execute(f'''UPDATE dbc_samples SET value=-1 WHERE message_id={first_id} AND definition_id IN (SELECT id FROM dbc_signal_definitions WHERE can_id=773)''')
        self.c.commit()
        counts = tool.backfill(self.c, DbcRawDecoder(), apply=True)
        self.assertEqual((1, 1), (counts['ANGLE'], counts['REVERSE_STATUS']))
        kept = self.c.execute(f"SELECT value FROM dbc_measurements WHERE message_id={first_id} AND can_id=773 AND signal_name='ANGLE'").fetchone()[0]
        self.assertEqual(-1, kept, 'an existing row is never changed')
        before = self.rows()
        again = tool.backfill(self.c, DbcRawDecoder(), apply=True)
        self.assertEqual((0, 0), (again['ANGLE'], again['REVERSE_STATUS']))
        self.assertEqual(before, self.rows())

    def test_other_signals_of_the_same_frames_are_left_alone(self):
        names = lambda: {r[0] for r in self.c.execute('SELECT DISTINCT signal_name FROM dbc_measurements WHERE can_id=773')}
        self.erase()
        self.c.execute('DELETE FROM dbc_samples WHERE definition_id IN (SELECT id FROM dbc_signal_definitions WHERE can_id=773)')
        self.c.commit()
        tool.backfill(self.c, DbcRawDecoder(), apply=True)
        self.assertEqual({'ANGLE'}, names())

    def test_legacy_schema_messages_are_covered(self):
        e = pb.TelemetryEnvelopeV4(schema_version=4, device_id=DEVICE, boot_id=8, sequence_number=0, uptime_ms=5000)
        e.raw_frames.add(can_id=0x572, data=REVERSE, observed=True, age_ms=250)
        self.assertEqual(1, len(tool.frames_of(e)))
        measured = [m for m in DbcRawDecoder().decode(tool.frames_of(e)).measurements if m.signal_name == 'REVERSE_STATUS']
        self.assertEqual((1, 250, pb.QUALITY_VALID), (measured[0].value, measured[0].age_ms, measured[0].quality))


if __name__ == '__main__':
    unittest.main()
