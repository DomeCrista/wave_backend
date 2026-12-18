from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from support.storage_v1_fixture import restore_v1_fixture
from test_backend_ingestion import raw_v3_envelope


class StorageBudgetTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.path = Path(self.temporary.name) / "budget.sqlite3"
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temporary.cleanup()

    def publish(self, sequence, stamp=1000, boot=100):
        envelope = raw_v3_envelope(sequence)
        envelope.boot_id = boot
        return self.service.ingest_hex(envelope.SerializeToString().hex(), received_at_ms=stamp)

    def snapshot(self):
        return {table: sorted(tuple(row) for row in self.storage.connection.execute(f"SELECT * FROM {table}"))
                for table in ("messages", "measurements", "dbc_measurements", "devices",
                              "trip_metadata", "trip_number_counters")}

    def test_v1_copy_migrates_losslessly_with_backup(self):
        for sequence in (1, 2, 3):
            self.publish(sequence)
        self.storage.rename_trip("raw-device-001", "100", 0, "Nome persistente")
        before = self.snapshot()
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as connection:
            restore_v1_fixture(connection)
        copy = self.path.with_name("v1-copy.sqlite3")
        with closing(sqlite3.connect(self.path)) as source, closing(sqlite3.connect(copy)) as target:
            source.backup(target)
        self.storage = TelemetryStorage(copy)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(STORAGE_SCHEMA_VERSION, self.storage.connection.execute("PRAGMA user_version").fetchone()[0])
        self.assertIn(".pre-wi042-", self.storage.migration_backup_path.name)
        with closing(sqlite3.connect(self.storage.migration_backup_path)) as backup:
            self.assertEqual(1, backup.execute("PRAGMA user_version").fetchone()[0])
            self.assertEqual(before["dbc_measurements"], sorted(backup.execute("SELECT * FROM dbc_measurements").fetchall()))
        self.assertEqual([], self.storage.connection.execute("PRAGMA foreign_key_check").fetchall())
        self.assertEqual(3, self.storage.list_sessions("raw-device-001")[0]["message_count"])

    def test_v1_failed_migration_rolls_back_tables_and_version(self):
        self.publish(1)
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as connection:
            restore_v1_fixture(connection)
        with patch.object(TelemetryStorage, "_check_integrity", side_effect=[None, sqlite3.IntegrityError("injected")]):
            with self.assertRaises(sqlite3.IntegrityError):
                TelemetryStorage(self.path)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertEqual(1, connection.execute("PRAGMA user_version").fetchone()[0])
            self.assertEqual("table", connection.execute(
                "SELECT type FROM sqlite_master WHERE name='dbc_measurements'").fetchone()[0])
            self.assertIsNone(connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='dbc_samples'").fetchone())
        self.storage = TelemetryStorage(self.path)

    def test_trip_statistics_keep_late_messages_duplicates_and_delete_consistent(self):
        self.publish(1, 1000)
        self.publish(3, 3000)
        self.publish(2, 2000)
        self.assertEqual("duplicate", self.publish(2, 4000)["status"])
        trip = self.storage.list_sessions("raw-device-001")[0]
        self.assertEqual((1000, 3000, 3, 1, 3), tuple(trip[key] for key in
            ("started_at_ms", "ended_at_ms", "message_count", "first_sequence", "last_sequence")))
        self.publish(0, 5000)
        self.publish(5, 6000, boot=101)
        self.assertEqual(4, self.storage.delete_trip("raw-device-001", "100", 0))
        self.assertEqual([1], [trip["trip_number"] for trip in self.storage.list_sessions("raw-device-001")])
        self.assertEqual(1, self.storage.connection.execute("SELECT COUNT(*) FROM trip_stats").fetchone()[0])
        self.assertEqual(11, self.storage.count("dbc_measurements"))

    def test_pooling_preserves_changed_values_quality_age_and_unit(self):
        self.publish(1)
        with self.storage.connection:
            self.storage.connection.execute("INSERT INTO dbc_measurements VALUES (1, 999, 'synthetic', 'km', 10, 1, 0)")
        self.publish(2)
        with self.storage.connection:
            self.storage.connection.execute("INSERT INTO dbc_measurements VALUES (2, 999, 'synthetic', 'km', 10, 2, 500)")
        self.publish(3)
        with self.storage.connection:
            self.storage.connection.execute("INSERT INTO dbc_measurements VALUES (3, 999, 'synthetic', 'm', 11, 1, 0)")
        rows = self.storage.list_dbc_measurements("raw-device-001", signal_name="synthetic")
        self.assertEqual([(10.0, 1, 0, "km"), (10.0, 2, 500, "km"), (11.0, 1, 0, "m")],
                         [(row["value"], row["quality"], row["age_ms"], row["unit"]) for row in rows])
        self.assertEqual(2, self.storage.connection.execute(
            "SELECT COUNT(*) FROM dbc_signal_definitions WHERE signal_name='synthetic'").fetchone()[0])
        self.assertEqual(3, len(rows))

    def test_view_constraints_and_foreign_keys_remain_enforced(self):
        self.publish(1)
        for row in ((1, 999, "x", None, 1, 1, 0), (999, 999, "x", "", 1, 1, 0)):
            with self.subTest(row=row), self.assertRaises(sqlite3.IntegrityError), self.storage.connection:
                self.storage.connection.execute("INSERT INTO dbc_measurements VALUES (?,?,?,?,?,?,?)", row)
        existing = tuple(self.storage.connection.execute("SELECT * FROM dbc_measurements LIMIT 1").fetchone())
        changed_unit = list(existing)
        changed_unit[3] = "different-unit"
        with self.assertRaises(sqlite3.IntegrityError), self.storage.connection:
            self.storage.connection.execute("INSERT INTO dbc_measurements VALUES (?,?,?,?,?,?,?)", changed_unit)
        self.assertEqual(11, self.storage.count("dbc_measurements"))

    def test_ingest_rollback_also_rolls_back_trip_stats_and_definitions(self):
        from dataclasses import replace
        outcome = self.service.ingest_hex_details(raw_v3_envelope(1).SerializeToString().hex())
        before = self.snapshot()
        before_stats = [tuple(row) for row in self.storage.connection.execute("SELECT * FROM trip_stats")]
        envelope = raw_v3_envelope(2)
        measurements = list(outcome.decoded.measurements)
        measurements.append(replace(measurements[0], can_id=999, signal_name="new-definition"))
        measurements.append(replace(measurements[0], can_id=999, signal_name="new-definition"))
        with self.assertRaises(sqlite3.IntegrityError):
            self.storage.ingest(envelope, envelope.SerializeToString(), 2000,
                semantic_measurements=outcome.decoded.semantic_measurements,
                dbc_measurements=measurements, decoder_dbc_sha256=outcome.decoded.dbc_sha256)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(before_stats, [tuple(row) for row in self.storage.connection.execute("SELECT * FROM trip_stats")])
        self.assertIsNone(self.storage.connection.execute(
            "SELECT 1 FROM dbc_signal_definitions WHERE signal_name='new-definition'").fetchone())

    def test_pure_reads_do_not_wait_for_the_write_lock_that_ingest_holds(self):
        """P3: a long write (ingest, analytics) must not stall the read-only endpoints: they use the reader pool, not the shared lock."""
        for sequence in range(1, 6):
            self.publish(sequence, sequence * 500)
        reads = {
            'list_sessions': lambda: self.storage.list_sessions("raw-device-001"),
            'count': lambda: self.storage.count("messages"),
            'list_trip_messages': lambda: self.storage.list_trip_messages("raw-device-001", "100", 0),
            'get_trip_message': lambda: self.storage.get_trip_message("raw-device-001", "100", 0, 1),
            'list_measurements': lambda: self.storage.list_measurements("raw-device-001"),
            'list_dbc_measurements': lambda: self.storage.list_dbc_measurements("raw-device-001")}
        results, errors = {}, []

        def run(name, call):
            try:
                results[name] = call()
            except Exception as exc:  # noqa: BLE001
                errors.append((name, exc))
        with self.storage._lock:                       # the "ingest" holds the shared connection...
            workers = [threading.Thread(target=run, args=item, daemon=True) for item in reads.items()]
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=5)                 # ...and the readers still answer
            blocked = [w for w in workers if w.is_alive()]
        self.assertEqual((errors, len(blocked)), ([], 0))
        self.assertEqual(results['count'], 5)
        self.assertEqual(len(results['list_sessions']), 1)
        self.assertIsNotNone(results['get_trip_message'])

    def test_query_plans_use_device_time_and_materialized_trip_indexes(self):
        for sequence in range(1, 101):
            self.publish(sequence, sequence * 500)
        statements = []
        with self.storage.reader() as reader:   # the reads run on the read-only pool, so that is the connection to trace
            reader.set_trace_callback(statements.append)
        self.storage.list_sessions("raw-device-001")
        self.storage.list_measurements("raw-device-001", signal_id=1, from_ms=1000, to_ms=2000)
        self.storage.list_dbc_measurements("raw-device-001", signal_name="AUTONOMY_KM", from_ms=1000, to_ms=2000)
        self.storage.list_measurements("raw-device-001", boot_id="100", trip_number=0, signal_id=1)
        with self.storage.reader() as reader:
            reader.set_trace_callback(None)
        selects = [sql for sql in statements if sql.lstrip().startswith("SELECT")]
        plans = [[row[3] for row in self.storage.connection.execute("EXPLAIN QUERY PLAN " + sql)] for sql in selects]
        self.assertTrue(any("idx_trip_stats_end" in step for step in plans[0]))
        for plan in plans[1:]:
            self.assertTrue(any("idx_messages_time" in step or "idx_messages_trip_time" in step for step in plan))
            self.assertFalse(any(step.startswith("SCAN") for step in plan))
        for sql, values, index in (
            ("SELECT 1 FROM messages WHERE device_id=? AND boot_id=? AND sequence_number=? AND raw_payload=? LIMIT 1",
             ("raw-device-001", "100", 1, b"raw"), "idx_messages_replay"),
            ("SELECT boot_id, trip_number, sequence_number FROM messages WHERE device_id=? ORDER BY id DESC LIMIT 1",
             ("raw-device-001",), "idx_messages_device_id")):
            plan = [row[3] for row in self.storage.connection.execute("EXPLAIN QUERY PLAN " + sql, values)]
            self.assertTrue(any(index in step for step in plan))

    def test_wal_full_writer_commits_while_external_reader_holds_snapshot(self):
        self.publish(1)
        self.assertEqual("wal", self.storage.connection.execute("PRAGMA journal_mode").fetchone()[0])
        self.assertEqual(2, self.storage.connection.execute("PRAGMA synchronous").fetchone()[0])
        with closing(sqlite3.connect(self.path)) as reader:
            reader.execute("BEGIN")
            self.assertEqual(1, reader.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
            self.assertEqual("accepted", self.publish(2)["status"])
            self.assertEqual(1, reader.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
            reader.rollback()
            self.assertEqual(2, reader.execute("SELECT COUNT(*) FROM messages").fetchone()[0])


if __name__ == "__main__":
    unittest.main()
