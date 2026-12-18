import tempfile
import threading
import unittest
from pathlib import Path

from backend.core.storage import TelemetryStorage


class StorageReaderTest(unittest.TestCase):
    def test_reader_is_not_blocked_by_the_global_lock_and_is_read_only(self):
        with tempfile.TemporaryDirectory() as folder:
            storage = TelemetryStorage(Path(folder) / "t.sqlite3")
            try:
                result = []
                with storage._lock:  # simula ingest/job che tiene il lock globale
                    worker = threading.Thread(target=lambda: result.append(self._read(storage)))
                    worker.start()
                    worker.join(5)
                    self.assertFalse(worker.is_alive(), "reader bloccato dal lock globale")
                self.assertEqual([0], result)
                with storage.reader() as c:
                    with self.assertRaises(Exception):
                        c.execute("DELETE FROM messages")
            finally:
                storage.close()

    def test_reader_sees_committed_writes_and_reuses_connections(self):
        with tempfile.TemporaryDirectory() as folder:
            storage = TelemetryStorage(Path(folder) / "t.sqlite3")
            try:
                with storage.reader() as first:
                    pass
                with storage._lock, storage.connection:
                    storage.connection.execute(
                        "INSERT INTO trip_number_counters(device_id,next_trip_number) VALUES('d',5)")
                with storage.reader() as second:
                    self.assertIs(first, second)
                    self.assertEqual(5, second.execute("SELECT next_trip_number FROM trip_number_counters").fetchone()[0])
            finally:
                storage.close()

    def test_memory_database_falls_back_to_main_connection(self):
        storage = TelemetryStorage(":memory:")
        try:
            with storage.reader() as c:
                self.assertIs(storage.connection, c)
        finally:
            storage.close()

    @staticmethod
    def _read(storage):
        with storage.reader() as c:
            return c.execute("SELECT COUNT(*) FROM messages").fetchone()[0]


if __name__ == "__main__":
    unittest.main()
