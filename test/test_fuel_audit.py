import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import fuel_audit  # noqa: E402

from backend.core.storage import TelemetryStorage  # noqa: E402


class FuelAuditTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / 't.sqlite3'
        self.storage = TelemetryStorage(self.path)
        c = self.storage.connection
        c.execute('PRAGMA foreign_keys=OFF')
        self.defs = {}
        for key, (can_id, name, unit) in fuel_audit.SIGNALS.items():
            self.defs[key] = c.execute('INSERT INTO dbc_signal_definitions(can_id,signal_name,unit) VALUES(?,?,?)',
                                       (can_id, name, unit)).lastrowid
        self.message = 0
        self.now = int(time.time() * 1000)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def trip(self, number, start_ms, litres_from, litres_to, count=40, quality=1):
        c = self.storage.connection
        with self.storage._lock, c:
            for i in range(count):
                self.message += 1
                litres = litres_from + (litres_to - litres_from) * i / (count - 1)
                c.execute("""INSERT INTO messages(id,device_id,boot_id,trip_number,sequence_number,uptime_ms,firmware_version,
                             dbc_sha256,raw_payload,received_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                          (self.message, 'secret-device', '1', number, i, i * 1000, 'f', 'd', b'x', start_ms + i * 1000))
                for key, value in (('litres', round(litres * 2) / 2), ('percent', litres / 44 * 100), ('range_km', litres * 15)):
                    c.execute('INSERT INTO dbc_samples VALUES(?,?,?,?,?)', (self.message, self.defs[key], value, quality, 100))

    def run_audit(self):
        lines = []
        fuel_audit.audit(str(self.path), 30, out=lines.append)
        return '\n'.join(lines)

    def test_report_detects_refuel_and_quality_without_leaking_ids(self):
        hour = 3_600_000
        self.trip(1, self.now - 30 * hour, 30.0, 28.0)
        self.trip(2, self.now - 20 * hour, 28.0, 26.5)  # no refuel in between
        self.trip(3, self.now - 10 * hour, 40.0, 38.0)  # +13.5 L before it: refuel
        self.storage.connection.commit()
        text = self.run_audit()
        self.assertIn('Viaggi legacy (boot, numero) trovati: 3', text)
        self.assertIn('rifornimenti probabili (salita >= 3 L): 1', text)
        self.assertIn('+13.5 L', text)
        self.assertIn('litres', text)
        self.assertRegex(text, r'Coerenza litri e %: differenza media [0-9.]+ punti %')
        self.assertIn('km per litro', text)
        self.assertNotIn('secret-device', text)

    def test_invalid_samples_are_not_counted_and_missing_signals_are_reported(self):
        self.trip(1, self.now - 3_600_000, 30.0, 29.0, quality=3)
        self.storage.connection.commit()
        self.assertRegex(self.run_audit(), r'litres\s+validi 0/')
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('DELETE FROM dbc_samples')
            self.storage.connection.execute('DELETE FROM dbc_signal_definitions WHERE signal_name=?', ('FILTERED_FUEL_LEVEL',))
        self.assertIn('percent=NO', self.run_audit())

    def test_database_is_opened_read_only(self):
        connection = fuel_audit.open_readonly(str(self.path))
        with self.assertRaises(Exception):
            connection.execute('INSERT INTO devices(device_id) VALUES(1)')
        connection.close()

    def test_sampling_is_bounded_and_keeps_both_ends(self):
        ids = list(range(1, 5001))
        picked = fuel_audit.sample_ids(ids)
        self.assertLessEqual(len(picked), fuel_audit.MAX_SAMPLES_PER_TRIP)
        self.assertEqual((picked[0], picked[-1]), (1, 5000))


if __name__ == '__main__':
    unittest.main()
