from pathlib import Path
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
import hashlib
import re
import sqlite3
import tempfile
import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION


ROOT = Path(__file__).resolve().parents[1]
GOLDEN = (ROOT / "test/data/telemetry_v3_golden.hex").read_text(encoding="ascii")
GOLDEN_V2 = (ROOT / "test/data/telemetry_v2_golden.hex").read_text(encoding="ascii")
FULL_DBC_GOLDEN = (ROOT / "test/data/telemetry_v2_all_dbc_demo.hex").read_text(encoding="ascii")


def raw_v3_envelope(sequence_number: int = 1):
    envelope = pb.TelemetryEnvelope(
        schema_version=3,
        device_id="raw-device-001",
        boot_id=100,
        sequence_number=sequence_number,
        uptime_ms=5000,
        firmware_version="test",
        dbc_sha256="f" * 64,
    )
    for can_id in RAW_CAN_IDS:
        envelope.raw_frames.add(can_id=can_id, age_ms=0xFFFFFFFF, observed=False)
    by_id = {frame.can_id: frame for frame in envelope.raw_frames}
    by_id[0x208].data = bytes(8)
    by_id[0x208].age_ms = 100
    by_id[0x208].observed = True
    by_id[0x52E].data = bytes((0x02, 0x6C, 0, 0, 0, 0, 0, 0))
    by_id[0x52E].age_ms = 100
    by_id[0x52E].observed = True
    by_id[0x5F8].data = bytes((0, 0, 1, 0x20, 0))
    by_id[0x5F8].age_ms = 100
    by_id[0x5F8].observed = True
    return envelope


class BackendIngestionTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "telemetry.sqlite3")
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temporary.cleanup()

    def test_current_golden_is_decoded_and_persisted_without_raw_loss(self):
        result = self.service.ingest_hex(GOLDEN, received_at_ms=1700000000000)
        self.assertEqual("accepted", result["status"])
        self.assertEqual(1, self.storage.count("messages"))
        self.assertEqual(3, self.storage.count("measurements"))
        row = self.storage.connection.execute(
            "SELECT signal_id, value, quality, source, age_ms FROM measurements WHERE signal_id=5").fetchone()
        self.assertEqual((5, 1.0, pb.QUALITY_VALID, pb.SOURCE_DBC, 200), tuple(row))
        self.assertEqual(bytes.fromhex(GOLDEN), self.storage.connection.execute(
            "SELECT raw_payload FROM messages").fetchone()[0])

    def test_duplicate_is_idempotent(self):
        self.assertEqual("accepted", self.service.ingest_hex(GOLDEN)["status"])
        self.assertEqual("duplicate", self.service.ingest_hex(GOLDEN)["status"])
        self.assertEqual(1, self.storage.count("messages"))
        self.assertEqual(3, self.storage.count("measurements"))

    def test_same_boot_sequence_reset_does_not_create_a_trip(self):
        first = raw_v3_envelope(sequence_number=0)
        first_hex = first.SerializeToString().hex()
        self.assertEqual("accepted", self.service.ingest_hex(first_hex)["status"])
        self.assertEqual("accepted", self.service.ingest_hex(
            raw_v3_envelope(sequence_number=1).SerializeToString().hex())["status"])
        self.assertEqual("duplicate", self.service.ingest_hex(first_hex)["status"])

        second_trip_start = raw_v3_envelope(sequence_number=0)
        second_trip_start.uptime_ms = 6000
        result = self.service.ingest_hex(second_trip_start.SerializeToString().hex())
        self.assertEqual("duplicate", result["status"])

        next_message = raw_v3_envelope(sequence_number=1)
        next_message.uptime_ms = 6001
        result = self.service.ingest_hex(next_message.SerializeToString().hex())
        self.assertEqual("duplicate", result["status"])
        rebooted = raw_v3_envelope(sequence_number=0)
        rebooted.boot_id = 101
        result = self.service.ingest_hex(rebooted.SerializeToString().hex())
        self.assertEqual(1, result["trip_number"])
        rows = self.storage.connection.execute(
            "SELECT sequence_number, trip_number FROM messages ORDER BY id"
        ).fetchall()
        self.assertEqual([(0, 0), (1, 0), (0, 1)],
                         [tuple(row) for row in rows])

    def test_zero_only_trip_does_not_split_on_changed_payload(self):
        first = raw_v3_envelope(sequence_number=0)
        self.assertEqual("accepted", self.service.ingest_hex(
            first.SerializeToString().hex())["status"])
        second = raw_v3_envelope(sequence_number=0)
        second.uptime_ms += 1
        result = self.service.ingest_hex(second.SerializeToString().hex())
        self.assertEqual("duplicate", result["status"])

    def test_out_of_order_messages_and_sequence_gaps_remain_visible(self):
        for sequence_number in (0, 2):
            result = self.service.ingest_hex(
                raw_v3_envelope(sequence_number).SerializeToString().hex())
            self.assertEqual(0, result["trip_number"])
        messages = self.storage.list_trip_messages(
            "raw-device-001", "100", 0)
        self.assertEqual([0, 2], [item["sequence_number"] for item in messages])

        late_message = self.service.ingest_hex(
            raw_v3_envelope(sequence_number=1).SerializeToString().hex())
        self.assertEqual(0, late_message["trip_number"])
        messages = self.storage.list_trip_messages(
            "raw-device-001", "100", 0)
        self.assertEqual([0, 1, 2], [item["sequence_number"] for item in messages])

    def test_old_v2_is_rejected_without_storage_writes(self):
        for payload in (GOLDEN_V2, FULL_DBC_GOLDEN):
            with self.assertRaises(IngestionError) as caught:
                self.service.ingest_hex(payload)
            expected = "payload_too_large" if len(payload) > 8192 else "unsupported_schema"
            self.assertEqual(expected, caught.exception.code)
        self.assertEqual(0, self.storage.count("messages"))
        self.assertEqual(0, self.storage.count("dbc_measurements"))

    def test_current_raw_snapshot_omits_integrity_fields(self):
        result = self.service.ingest_hex(GOLDEN, received_at_ms=1700000000000)
        self.assertEqual("accepted", result["status"])
        self.assertGreater(self.storage.count("dbc_measurements"), 0)
        technical = self.storage.connection.execute(
            """SELECT COUNT(*) FROM dbc_measurements
               WHERE UPPER(signal_name) LIKE '%CHECKSUM%'
                  OR UPPER(signal_name) LIKE '%CHKSUM%'
                  OR UPPER(signal_name) LIKE '%COUNTER%'"""
        ).fetchone()[0]
        self.assertEqual(0, technical)

    def test_v3_recalculates_raw_frames_and_preserves_undefined_id(self):
        envelope = raw_v3_envelope()
        result = self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual("accepted", result["status"])
        self.assertEqual(11, self.storage.count("dbc_measurements"))

        autonomy = self.storage.connection.execute(
            """SELECT value, unit, quality, age_ms FROM dbc_measurements
               WHERE can_id=? AND signal_name=?""",
            (0x52E, "AUTONOMY_KM"),
        ).fetchone()
        self.assertEqual((620.0, "km", pb.QUALITY_VALID, 100), tuple(autonomy))

        rpm = self.storage.connection.execute(
            "SELECT value, quality, source FROM measurements WHERE signal_id=?",
            (pb.SIGNAL_ID_ENGINE_RPM,),
        ).fetchone()
        self.assertEqual((0.0, pb.QUALITY_VALID, pb.SOURCE_DBC), tuple(rpm))

        stored = self.storage.connection.execute(
            "SELECT raw_payload, decoder_dbc_sha256 FROM messages"
        ).fetchone()
        decoded_raw = pb.TelemetryEnvelope.FromString(stored["raw_payload"])
        battery_frame = next(frame for frame in decoded_raw.raw_frames if frame.can_id == 0x5F8)
        self.assertEqual(bytes((0, 0, 1, 0x20, 0)), battery_frame.data)
        self.assertEqual(
            hashlib.sha256((ROOT / "dbc" / "psa_aee2010_r3.dbc").read_bytes()).hexdigest(),
            stored["decoder_dbc_sha256"],
        )

    def test_v3_uses_updated_backend_dbc_without_changing_raw_payload(self):
        source_path = ROOT / "dbc" / "psa_aee2010_r3.dbc"
        source = source_path.read_text(encoding="utf-8")
        original_formula = "AUTONOMY_KM : 7|16@0+ (1,0)"
        changed_formula = "AUTONOMY_KM : 7|16@0+ (0.5,0)"
        self.assertIn(original_formula, source)
        alternate_dbc = Path(self.temporary.name) / "alternate.dbc"
        alternate_dbc.write_text(source.replace(original_formula, changed_formula, 1), encoding="utf-8")
        service = IngestionService(self.storage, DbcRawDecoder(alternate_dbc))

        result = service.ingest_hex(raw_v3_envelope(sequence_number=2).SerializeToString().hex())
        self.assertEqual("accepted", result["status"])
        value = self.storage.connection.execute(
            "SELECT value FROM dbc_measurements WHERE can_id=? AND signal_name=?",
            (0x52E, "AUTONOMY_KM"),
        ).fetchone()[0]
        self.assertEqual(310.0, value)

    def test_v3_requires_the_complete_raw_id_set(self):
        envelope = raw_v3_envelope()
        del envelope.raw_frames[-1]
        with self.assertRaises(IngestionError) as caught:
            self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual("invalid_raw_frames", caught.exception.code)


    def test_v3_rejects_retired_predecoded_fields_on_wire(self):
        raw = raw_v3_envelope().SerializeToString()
        # Retired field 11, length-delimited empty Measurement.
        with self.assertRaises(IngestionError) as caught:
            self.service.ingest_hex((raw + bytes([0x5A, 0])).hex())
        self.assertEqual("invalid_schema_payload", caught.exception.code)

    def test_v3_twenty_frame_envelope_fits_single_hex_publish(self):
        envelope = raw_v3_envelope()
        for frame in envelope.raw_frames:
            frame.data = bytes(range(8))
            frame.age_ms = 100
            frame.observed = True
        self.assertLessEqual(len(envelope.SerializeToString()) * 2, 3800)

    def test_existing_database_migrates_decoder_hash_column(self):
        legacy_path = Path(self.temporary.name) / "legacy.sqlite3"
        connection = sqlite3.connect(legacy_path)
        connection.execute(
            """CREATE TABLE messages (
                id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
                sequence_number INTEGER NOT NULL, uptime_ms INTEGER NOT NULL,
                utc_timestamp_ms INTEGER, firmware_version TEXT NOT NULL,
                dbc_sha256 TEXT NOT NULL, raw_payload BLOB NOT NULL,
                received_at_ms INTEGER NOT NULL,
                UNIQUE(device_id, boot_id, sequence_number))""")
        connection.execute(
            """CREATE TABLE measurements (
                   message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                   signal_id INTEGER NOT NULL, value REAL NOT NULL, quality INTEGER NOT NULL,
                   source INTEGER NOT NULL, age_ms INTEGER NOT NULL,
                   PRIMARY KEY(message_id, signal_id))""")
        connection.execute(
            """CREATE TABLE dbc_measurements (
                   message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                   can_id INTEGER NOT NULL, signal_name TEXT NOT NULL, unit TEXT NOT NULL,
                   value REAL NOT NULL, quality INTEGER NOT NULL, age_ms INTEGER NOT NULL,
                   PRIMARY KEY(message_id, can_id, signal_name))""")
        connection.executemany(
            """INSERT INTO messages
                   (device_id, boot_id, sequence_number, uptime_ms, utc_timestamp_ms,
                    firmware_version, dbc_sha256, raw_payload, received_at_ms)
               VALUES (?, ?, ?, ?, NULL, 'legacy', '', ?, ?)""",
            [("legacy-device", "10", 0, 0, b"a", 100),
             ("legacy-device", "10", 1, 1, b"b", 101),
             ("legacy-device", "20", 0, 0, b"c", 102),
             ("legacy-device", "20", 1, 1, b"d", 103)])
        connection.execute(
            "INSERT INTO measurements VALUES (1, 1, 1200, 1, 1, 0)")
        connection.execute(
            "INSERT INTO dbc_measurements VALUES (1, 520, 'P000_Com_nEng', '1/min', 1200, 1, 0)")
        connection.execute(
            "CREATE TABLE devices (device_id TEXT PRIMARY KEY, "
            "last_message_id INTEGER NOT NULL REFERENCES messages(id), "
            "last_boot_id TEXT NOT NULL, last_sequence_number INTEGER NOT NULL, "
            "last_seen_ms INTEGER NOT NULL)")
        connection.execute("INSERT INTO devices VALUES ('legacy-device', 4, '20', 1, 103)")
        connection.commit()
        connection.close()
        with closing(sqlite3.connect(legacy_path)) as connection:
            original = list(connection.iterdump())
        migrated = TelemetryStorage(legacy_path)
        columns = {
            row[1] for row in migrated.connection.execute("PRAGMA table_info(messages)")
        }
        self.assertIn("decoder_dbc_sha256", columns)
        self.assertIn("trip_number", columns)
        trips = migrated.connection.execute(
            "SELECT boot_id, trip_number FROM messages ORDER BY id").fetchall()
        self.assertEqual([("10", 0), ("10", 0), ("20", 1), ("20", 1)],
                         [tuple(row) for row in trips])
        self.assertEqual(1, migrated.count("measurements"))
        self.assertEqual(1, migrated.count("dbc_measurements"))
        self.assertEqual([], migrated.connection.execute("PRAGMA foreign_key_check").fetchall())
        self.assertEqual(4, migrated.connection.execute(
            "SELECT last_message_id FROM devices").fetchone()[0])
        self.assertEqual([b"a", b"b", b"c", b"d"], [row[0] for row in
            migrated.connection.execute("SELECT raw_payload FROM messages ORDER BY id")])
        with closing(sqlite3.connect(migrated.migration_backup_path)) as backup:
            self.assertEqual(original, list(backup.iterdump()))
        migrated.close()
        with closing(sqlite3.connect(legacy_path)) as connection:
            self.assertEqual(STORAGE_SCHEMA_VERSION, connection.execute("PRAGMA user_version").fetchone()[0])
        reopened = TelemetryStorage(legacy_path)
        self.assertIsNone(reopened.migration_backup_path)
        self.assertEqual(4, reopened.count("messages"))
        reopened.close()

    def test_existing_trip_numbers_are_backfilled_across_boots(self):
        legacy_path = Path(self.temporary.name) / "migrated.sqlite3"
        connection = sqlite3.connect(legacy_path)
        connection.execute(
            """CREATE TABLE messages (
                id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
                trip_number INTEGER NOT NULL DEFAULT 0, sequence_number INTEGER NOT NULL,
                uptime_ms INTEGER NOT NULL, utc_timestamp_ms INTEGER,
                firmware_version TEXT NOT NULL, dbc_sha256 TEXT NOT NULL,
                decoder_dbc_sha256 TEXT NOT NULL DEFAULT '', raw_payload BLOB NOT NULL,
                received_at_ms INTEGER NOT NULL)""")
        connection.executemany(
            """INSERT INTO messages
                   (device_id, boot_id, trip_number, sequence_number, uptime_ms,
                    firmware_version, dbc_sha256, raw_payload, received_at_ms)
               VALUES ('device', ?, 0, ?, ?, 'legacy', '', ?, ?)""",
            [("10", 0, 0, b"a", 100), ("10", 1, 1, b"b", 101),
             ("20", 0, 0, b"c", 102), ("20", 1, 1, b"d", 103)])
        connection.commit()
        connection.close()

        storage = TelemetryStorage(legacy_path)
        try:
            trips = storage.connection.execute(
                "SELECT boot_id, trip_number FROM messages ORDER BY id").fetchall()
            self.assertEqual([("10", 0), ("10", 0), ("20", 1), ("20", 1)],
                             [tuple(row) for row in trips])
        finally:
            storage.close()

    def test_concurrent_duplicates_are_atomic(self):
        with ThreadPoolExecutor(max_workers=8) as executor:
            statuses = list(executor.map(
                lambda _: self.service.ingest_hex(GOLDEN)["status"], range(16)))
        self.assertEqual(1, statuses.count("accepted"))
        self.assertEqual(15, statuses.count("duplicate"))
        self.assertEqual(1, self.storage.count("messages"))
        self.assertEqual(3, self.storage.count("measurements"))

    def test_full_uint64_boot_id_is_supported(self):
        envelope, _ = decode_hex_envelope(GOLDEN)
        envelope.boot_id = 0xFFFFFFFFFFFFFFFF
        result = self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual("accepted", result["status"])
        stored = self.storage.connection.execute("SELECT boot_id FROM messages").fetchone()[0]
        self.assertEqual(str(0xFFFFFFFFFFFFFFFF), stored)

    def test_invalid_hex_and_protobuf_are_structured_errors(self):
        for payload, code in [("ABC", "invalid_hex"), ("ZZ", "invalid_hex"), ("FF", "invalid_protobuf")]:
            with self.subTest(payload=payload):
                with self.assertRaises(IngestionError) as caught:
                    self.service.ingest_hex(payload)
                self.assertEqual(code, caught.exception.code)
                self.assertEqual(code, caught.exception.as_dict()["error"])

    def test_unsupported_schema_is_rejected(self):
        envelope, _ = decode_hex_envelope(GOLDEN)
        envelope.schema_version = 6
        with self.assertRaises(IngestionError) as caught:
            self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual("unsupported_schema", caught.exception.code)


if __name__ == "__main__":
    unittest.main()
