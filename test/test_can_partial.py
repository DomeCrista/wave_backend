import tempfile
import unittest
from pathlib import Path

from backend.ingest.can_policy import ALWAYS_SENT_CAN_IDS, retained
from backend.core.errors import IngestionError
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage

DEVICE = "partial-dev"
SENT_ON_CHANGE = 0x1CD  # in the DBC, not in the always-sent list


def snapshot(sequence, uptime, frames, *, mode=pb.CAN_SNAPSHOT_FULL, stored=None):
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id=DEVICE, boot_id=5, uptime_ms=uptime,
                               snapshot_uptime_ms=uptime, snapshot_id=sequence, part_index=0, part_count=1,
                               snapshot_frame_count=len(frames), sequence_number=sequence, can_snapshot_mode=mode)
    e.can_health.frames_received = 10
    e.store_health.capacity = 2304
    e.store_health.stored_ids = len(frames) if stored is None else stored
    for can_id, data, seen in frames:
        e.raw_frames.add(can_id=can_id, data=data, dlc=len(data), last_seen_uptime_ms=seen)
    return e


class PartialSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temp.name) / "p.sqlite3")
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temp.cleanup()

    def ingest(self, envelope, at):
        return self.service.ingest_hex_details(envelope.SerializeToString().hex(), received_at_ms=at).result

    def test_policy_matches_the_documented_list(self):
        self.assertEqual(26, len(ALWAYS_SENT_CAN_IDS))
        self.assertTrue(all(i in ALWAYS_SENT_CAN_IDS for i in (0x208, 0x38D, 0x468, 0x612, 0x42B, 0x54E)))
        self.assertTrue(retained(SENT_ON_CHANGE) and retained(0x208, extended=True) and not retained(0x208))

    def test_every_id_the_backend_reads_is_always_sent(self):
        from backend.trips.trip_replay import VEHICLE_CAN_IDS
        from backend.ingest.dbc_decoder import RAW_CAN_IDS
        self.assertFalse(set(VEHICLE_CAN_IDS) - ALWAYS_SENT_CAN_IDS)   # replay of doors, lights, lanes, speed
        self.assertFalse(set(RAW_CAN_IDS) - ALWAYS_SENT_CAN_IDS)       # v3/v4 contract IDs
        self.assertTrue({0x208, 0x38D, 0x468} <= ALWAYS_SENT_CAN_IDS)  # live fuel model

    def test_partial_snapshot_validation(self):
        frames = [(0x208, bytes(8), 900)]
        self.assertEqual("accepted", self.ingest(snapshot(1, 1000, frames, mode=pb.CAN_SNAPSHOT_PARTIAL, stored=75), 10_000)["status"])
        with self.assertRaises(IngestionError):  # a FULL snapshot must still contain every stored ID
            self.ingest(snapshot(2, 1100, frames, mode=pb.CAN_SNAPSHOT_FULL, stored=75), 10_100)
        with self.assertRaises(IngestionError):  # partial can never hold more frames than the store
            self.ingest(snapshot(3, 1200, frames * 1, mode=pb.CAN_SNAPSHOT_PARTIAL, stored=0), 10_200)
        with self.assertRaises(IngestionError):
            self.ingest(snapshot(4, 1300, frames, mode=7), 10_300)
        # Silent bus: partial with no frame at all is a valid, complete epoch.
        self.assertEqual("accepted", self.ingest(snapshot(5, 1400, [], mode=pb.CAN_SNAPSHOT_PARTIAL, stored=75), 10_400)["status"])

    def test_retained_ids_stay_valid_while_the_esp_is_alive_and_always_ids_do_not(self):
        always_frame = lambda seen: (0x208, bytes([0x10, 0x68, 0, 0, 0, 0, 0, 0]), seen)
        self.ingest(snapshot(1, 1000, [always_frame(1000), (SENT_ON_CHANGE, bytes(range(8)), 1000)]), 100_000)
        # Eight seconds later only the always-sent ID is refreshed; 0x1CD is unchanged and therefore omitted.
        self.ingest(snapshot(2, 9000, [always_frame(9000)], mode=pb.CAN_SNAPSHOT_PARTIAL, stored=2), 108_000)
        live = self.storage.get_live_snapshot(DEVICE, 108_300)["publish"]
        frames = {f["can_id"]: f for f in live["can_latest_frames"]}
        self.assertTrue(frames[SENT_ON_CHANGE]["retained"])
        self.assertGreaterEqual(frames[SENT_ON_CHANGE]["age_ms"], 8000)   # the real age is never rewritten
        self.assertFalse(frames[0x208]["retained"])
        by_id = {}
        for m in live["dbc_measurements"]:
            by_id.setdefault(m["can_id"], []).append(m)
        self.assertTrue(by_id[SENT_ON_CHANGE])
        for m in by_id[SENT_ON_CHANGE]:
            self.assertTrue(m["retained"])
            self.assertEqual(1, m["quality"])          # valid although 8 s old
            self.assertGreaterEqual(m["age_ms"], 8000)
        for m in by_id[0x208]:
            self.assertNotIn("retained", m)
            self.assertEqual(1, m["quality"])          # refreshed every epoch
        # Bus goes silent while the ESP keeps publishing: the always-sent ID goes stale exactly as before,
        # the retained one stays valid (nothing says it changed).
        self.ingest(snapshot(3, 14_000, [], mode=pb.CAN_SNAPSHOT_PARTIAL, stored=2), 114_000)
        later = self.storage.get_live_snapshot(DEVICE, 114_300)["publish"]
        self.assertTrue(all(m["quality"] == 2 for m in later["dbc_measurements"] if m["can_id"] == 0x208))
        self.assertTrue(all(m["quality"] == 1 for m in later["dbc_measurements"] if m["can_id"] == SENT_ON_CHANGE))

if __name__ == "__main__":
    unittest.main()
