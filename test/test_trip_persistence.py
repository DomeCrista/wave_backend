from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from test_backend_ingestion import raw_v3_envelope
from support.storage_v1_fixture import restore_v1_fixture


class TripPersistenceTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.path = Path(self.temporary.name) / "trips.sqlite3"
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temporary.cleanup()

    def publish(self, boot=100, sequence=0, uptime=5000):
        envelope = raw_v3_envelope(sequence)
        envelope.boot_id = boot
        envelope.uptime_ms = uptime
        return self.service.ingest_hex(envelope.SerializeToString().hex())

    def reopen(self, *, legacy=False):
        self.storage.close()
        if legacy:
            with closing(sqlite3.connect(self.path)) as connection:
                restore_v1_fixture(connection, version=0)
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)

    def test_three_boots_rename_delete_restart_and_new_trip(self):
        for boot in (100, 101, 102):
            self.publish(boot)
        self.storage.rename_trip("raw-device-001", "102", 2, "Viaggio casa")
        self.storage.delete_trip("raw-device-001", "101", 1)
        # Exercise upgrading an actual unversioned schema with deleted trips.
        self.reopen(legacy=True)
        trips = self.storage.list_sessions("raw-device-001")
        self.assertEqual({0, 2}, {item["trip_number"] for item in trips})
        self.assertEqual("Viaggio casa", next(
            item["trip_name"] for item in trips if item["trip_number"] == 2))
        self.assertEqual(3, self.publish(103)["trip_number"])
        self.reopen()
        self.assertEqual("duplicate", self.publish(102)["status"])
        self.assertEqual([], self.storage.connection.execute("PRAGMA foreign_key_check").fetchall())

    def test_delete_all_preserves_counter_across_upgrade_and_restart(self):
        for boot in (100, 101, 102):
            self.publish(boot)
        for number, boot in enumerate((100, 101, 102)):
            self.storage.delete_trip("raw-device-001", str(boot), number)
        self.reopen(legacy=True)
        self.assertEqual(3, self.publish(103)["trip_number"])
        self.storage.delete_trip("raw-device-001", "103", 3)
        self.reopen()
        self.assertEqual(4, self.publish(104)["trip_number"])

    def test_same_boot_zero_and_late_messages_survive_restart_without_split(self):
        self.assertEqual(0, self.publish()["trip_number"])
        self.assertEqual("duplicate", self.publish(uptime=5001)["status"])
        self.reopen(legacy=True)
        self.assertEqual("duplicate", self.publish(uptime=5001)["status"])
        self.assertEqual(0, self.publish(sequence=2, uptime=5003)["trip_number"])
        self.reopen()
        self.assertEqual(0, self.publish(sequence=1, uptime=5002)["trip_number"])
        self.assertEqual([0, 1, 2], [item["sequence_number"] for item in
            self.storage.list_trip_messages("raw-device-001", "100", 0)])

    def test_migration_preserves_full_rows_and_repairs_low_counter(self):
        self.publish()
        self.publish(101)
        self.storage.rename_trip("raw-device-001", "101", 1, "Nome")
        tables = ("messages", "measurements", "dbc_measurements", "devices", "trip_metadata")
        before = {table: [tuple(row) for row in self.storage.connection.execute(
            f"SELECT * FROM {table}")] for table in tables}
        with self.storage.connection:
            self.storage.connection.execute("UPDATE trip_number_counters SET next_trip_number=1")
        self.reopen(legacy=True)
        for table in tables:
            self.assertEqual(before[table], [tuple(row) for row in
                self.storage.connection.execute(f"SELECT * FROM {table}")])
        self.assertEqual(2, self.publish(102)["trip_number"])

        self.assertEqual(STORAGE_SCHEMA_VERSION,
            self.storage.connection.execute("PRAGMA user_version").fetchone()[0])
        backup_path = self.storage.migration_backup_path
        self.assertIsNotNone(backup_path)
        with closing(sqlite3.connect(backup_path)) as backup:
            self.assertEqual(0, backup.execute("PRAGMA user_version").fetchone()[0])
            self.assertEqual(before["messages"], backup.execute("SELECT * FROM messages").fetchall())
            self.assertEqual("ok", backup.execute("PRAGMA integrity_check").fetchone()[0])

    def test_boot_without_first_publish_and_late_zero_are_one_trip(self):
        self.assertEqual(0, self.publish(sequence=5)["trip_number"])
        self.assertEqual(0, self.publish(sequence=9)["trip_number"])
        self.assertEqual(0, self.publish(sequence=0)["trip_number"])
        self.assertEqual("duplicate", self.publish(sequence=0)["status"])
        trips = self.storage.list_sessions("raw-device-001")
        self.assertEqual(1, len(trips))
        self.assertEqual(3, trips[0]["message_count"])
        self.assertEqual([0, 5, 9], [item["sequence_number"] for item in
            self.storage.list_trip_messages("raw-device-001", "100", 0)])

    def test_interleaved_boots_keep_trip_names_and_numbers_after_restart(self):
        self.assertEqual(0, self.publish(100, 5)["trip_number"])
        self.storage.rename_trip("raw-device-001", "100", 0, "Viaggio A")
        self.assertEqual(1, self.publish(101, 20)["trip_number"])
        self.reopen()
        self.assertEqual(0, self.publish(100, 6)["trip_number"])
        self.assertEqual(1, self.publish(101, 0)["trip_number"])
        self.assertEqual(0, self.publish(100, 0)["trip_number"])
        self.assertEqual(2, self.publish(102, 900)["trip_number"])
        trips = self.storage.list_sessions("raw-device-001")
        self.assertEqual({0, 1, 2}, {item["trip_number"] for item in trips})
        self.assertEqual("Viaggio A", next(item["trip_name"] for item in trips if item["boot_id"] == "100"))

    def test_boot_identity_is_scoped_by_device_and_preserves_uint64(self):
        boot = 2**64 - 1
        self.assertEqual(0, self.publish(boot, 30)["trip_number"])
        envelope = raw_v3_envelope(7)
        envelope.boot_id = boot
        envelope.device_id = "other-device"
        self.assertEqual(0, self.service.ingest_hex(envelope.SerializeToString().hex())["trip_number"])
        self.reopen()
        self.assertEqual(0, self.publish(boot, 31)["trip_number"])
        self.assertEqual(str(boot), self.storage.list_sessions("raw-device-001")[0]["boot_id"])
        self.assertEqual(1, len(self.storage.list_sessions("other-device")))

    def test_historical_splits_are_preserved_and_new_samples_use_last_split(self):
        self.publish(100, 5)
        self.storage.rename_trip("raw-device-001", "100", 0, "Storico A")
        envelope = raw_v3_envelope(9)
        envelope.boot_id = 100
        envelope.uptime_ms = 9000
        # Construct a historical split directly: new runtime cannot create it.
        with self.storage.connection:
            self.storage.connection.execute(
                """INSERT INTO messages(device_id,boot_id,trip_number,sequence_number,
                   uptime_ms,utc_timestamp_ms,firmware_version,dbc_sha256,decoder_dbc_sha256,raw_payload,received_at_ms)
                   SELECT device_id,boot_id,4,9,9000,utc_timestamp_ms,firmware_version,
                   dbc_sha256,decoder_dbc_sha256,?,received_at_ms FROM messages LIMIT 1""",
                (envelope.SerializeToString(),))
            self.storage.connection.execute("UPDATE trip_number_counters SET next_trip_number=5")
        self.storage.rename_trip("raw-device-001", "100", 4, "Storico B")
        before = [tuple(row) for row in self.storage.connection.execute("SELECT * FROM messages ORDER BY id")]
        self.reopen()
        self.assertEqual(4, self.publish(100, 7)["trip_number"])
        self.assertEqual(5, self.publish(101, 1)["trip_number"])
        self.assertEqual(before, [tuple(row) for row in self.storage.connection.execute(
            "SELECT * FROM messages ORDER BY id LIMIT 2")])
        names = {item["trip_number"]: item["trip_name"] for item in self.storage.list_sessions("raw-device-001")}
        self.assertEqual("Storico A", names[0])
        self.assertEqual("Storico B", names[4])

    def test_changed_zero_payload_cannot_replace_sample_or_allocate_number(self):
        self.publish(100, 0, 1)
        before = bytes(self.storage.connection.execute("SELECT raw_payload FROM messages").fetchone()[0])
        self.assertEqual("duplicate", self.publish(100, 0, 999)["status"])
        self.assertEqual(before, bytes(self.storage.connection.execute("SELECT raw_payload FROM messages").fetchone()[0]))
        self.assertEqual(1, self.publish(101, 0)["trip_number"])

    def test_known_boot_lookup_uses_existing_covering_index(self):
        self.publish(100, 5)
        plan = self.storage.connection.execute(
            """EXPLAIN QUERY PLAN SELECT trip_number FROM messages
               WHERE device_id=? AND boot_id=? ORDER BY trip_number DESC LIMIT 1""",
            ("raw-device-001", "100")).fetchall()
        self.assertTrue(any("SEARCH" in row[3] and "INDEX" in row[3] for row in plan))
        self.assertFalse(any("TEMP B-TREE" in row[3] for row in plan))
    def test_wal_backup_contains_committed_messages(self):
        self.storage.connection.execute("PRAGMA journal_mode=WAL")
        self.publish()
        self.storage.close()
        # Keep a reader open so the committed data remains in the WAL.
        with closing(sqlite3.connect(self.path)) as writer:
            restore_v1_fixture(writer, version=0)
            writer.execute("UPDATE messages SET firmware_version='in-wal'")
            writer.commit()
            self.assertTrue(Path(str(self.path) + "-wal").exists())
            self.storage = TelemetryStorage(self.path)
            with closing(sqlite3.connect(self.storage.migration_backup_path)) as backup:
                self.assertEqual("in-wal", backup.execute(
                    "SELECT firmware_version FROM messages").fetchone()[0])
                self.assertEqual([], backup.execute("PRAGMA foreign_key_check").fetchall())

    def test_versioned_startup_reads_no_message_rows_and_writes_nothing(self):
        self.publish()
        real_connect = sqlite3.connect
        statements = []
        def traced_connect(*args, **kwargs):
            connection = real_connect(*args, **kwargs)
            connection.set_trace_callback(statements.append)
            return connection
        with patch("backend.core.storage.sqlite3.connect", side_effect=traced_connect):
            self.reopen()
        self.assertEqual(["PRAGMA user_version", "PRAGMA foreign_keys = ON"], statements[:2])
        # Schema6 validates its additive columns and the immutable score configuration.
        self.assertFalse(any(s.split()[0].upper() in ('INSERT','UPDATE','DELETE','CREATE','DROP','ALTER') for s in statements))
        self.assertFalse(any('FROM messages' in s for s in statements))
        self.assertIn('PRAGMA journal_mode = WAL',statements)
        self.assertIn('PRAGMA synchronous = FULL',statements)
        self.assertIsNone(self.storage.migration_backup_path)

    def test_future_version_is_rejected_without_modifying_database(self):
        self.publish()
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as connection:
            connection.execute("PRAGMA user_version=99")
        before = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, "unsupported storage schema"):
            TelemetryStorage(self.path)
        self.assertEqual(before, self.path.read_bytes())
        self.assertEqual([], list(self.path.parent.glob("*.pre-wi040-*")))

    def test_migration_failure_rolls_back_schema_and_keeps_backup(self):
        self.publish()
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as connection:
            restore_v1_fixture(connection, version=0)
            connection.execute("DROP TABLE trip_metadata")
            connection.commit()
        with patch.object(TelemetryStorage, "_check_integrity",
                          side_effect=[None, sqlite3.IntegrityError("injected failure")]):
            with self.assertRaisesRegex(sqlite3.IntegrityError, "injected failure"):
                TelemetryStorage(self.path)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertEqual(0, connection.execute("PRAGMA user_version").fetchone()[0])
            self.assertIsNone(connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='trip_metadata'").fetchone())
            self.assertEqual(1, connection.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
        self.assertEqual(1, len(list(self.path.parent.glob("*.pre-wi040-*"))))
        self.storage = TelemetryStorage(self.path)
        self.assertEqual(STORAGE_SCHEMA_VERSION,
            self.storage.connection.execute("PRAGMA user_version").fetchone()[0])

    def test_foreign_key_violation_blocks_migration_before_writes(self):
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as connection:
            restore_v1_fixture(connection, version=0)
            connection.execute("PRAGMA foreign_keys=OFF")
            connection.execute("INSERT INTO measurements VALUES (999, 1, 2, 1, 1, 0)")
            connection.commit()
        before = self.path.read_bytes()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "foreign key"):
            TelemetryStorage(self.path)
        self.assertEqual(before, self.path.read_bytes())
        self.assertEqual([], list(self.path.parent.glob("*.pre-wi040-*")))


if __name__ == "__main__":
    unittest.main()
