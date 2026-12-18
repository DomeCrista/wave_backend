from pathlib import Path
import tempfile
import unittest

from backend.ingest.csv_replay import import_csv_capture
from backend.generated import telemetry_pb2 as pb
from backend.core.storage import TelemetryStorage


HEADER = "Time Stamp,ID,Extended,Dir,Bus,LEN,D1,D2,D3,D4,D5,D6,D7,D8\n"


class CsvReplayTest(unittest.TestCase):
    def test_import_uses_row_windows_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "capture.csv"
            database = root / "telemetry.sqlite3"
            source.write_text(
                HEADER
                + "999,00000348,false,Rx,0,8,10,32,37,32,01,01,11,00\n"
                + "1,00000208,false,Rx,0,8,00,00,00,00,00,00,00,00\n"
                + "5,00000348,false,Rx,0,8,20,32,37,32,01,01,11,00\n"
                + "2,0000030D,false,Rx,0,8,00,00,00,00,00,00,00,00\n",
                encoding="utf-8",
            )

            first = import_csv_capture(
                source, database, device_id="csv-test", rows_per_snapshot=2,
                received_at_ms=1700000000000)
            second = import_csv_capture(
                source, database, device_id="csv-test", rows_per_snapshot=2,
                received_at_ms=1800000000000)

            self.assertEqual(4, first["source_rows"])
            self.assertEqual(2, first["accepted"])
            self.assertEqual(0, second["accepted"])
            self.assertEqual(2, second["duplicates"])

            storage = TelemetryStorage(database)
            try:
                self.assertEqual(2, storage.count("messages"))
                rows = storage.connection.execute(
                    "SELECT value FROM measurements WHERE signal_id=? ORDER BY message_id",
                    (pb.SIGNAL_ID_GEAR_POSITION,),
                ).fetchall()
                self.assertEqual([1.0, 2.0], [row[0] for row in rows])
                messages = storage.list_trip_messages(
                    "csv-test", first["boot_id"], 0, limit=10)
                self.assertEqual([0, 1], [item["sequence_number"] for item in messages])
                self.assertTrue(all(item["utc_timestamp_ms"] is None for item in messages))
            finally:
                storage.close()


if __name__ == "__main__":
    unittest.main()
