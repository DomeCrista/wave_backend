import unittest
from unittest.mock import patch

from backend.ingest.dbc_decoder import DecodedDbcMeasurement
from backend.generated import telemetry_pb2 as pb
from backend.core.storage import TelemetryStorage


class CurrentTripSummaryTest(unittest.TestCase):
    def setUp(self):
        self.storage = TelemetryStorage(":memory:")

    def tearDown(self):
        self.storage.close()

    def insert(self, seq, fuel=None, distance=None, *, boot=77, uptime=None,
               received=None, quality=1, age=0):
        uptime = seq * 500 + 10000 if uptime is None else uptime
        envelope = pb.TelemetryEnvelope(schema_version=3, device_id="trip-test", boot_id=boot,
            sequence_number=seq, uptime_ms=uptime, firmware_version="fixture", dbc_sha256="f" * 64)
        values = []
        if fuel is not None:
            values.append(DecodedDbcMeasurement(0x612, "INFO_NIV_CARB", "L", fuel, quality, age))
        if distance is not None:
            values.append(DecodedDbcMeasurement(0x38D, "DISTANCE_ROUES", "m", distance, quality, age))
        return self.storage.ingest(envelope, envelope.SerializeToString(),
            received if received is not None else uptime,
            semantic_measurements=[], dbc_measurements=values, decoder_dbc_sha256="f" * 64)

    def live(self, now=10000):
        return self.storage.get_live_snapshot("trip-test", now)

    def test_next_limit_hook(self):
        self.insert(0)
        self.assertIsNone(self.live()["current_trip"]["next_limit"])          # nessun servizio: campo presente e vuoto
        seen = []
        self.storage.next_limit = lambda device, publish, summary: seen.append(device) or {"kmh": 50, "distance_m": 400, "trips": 2}
        self.assertEqual(self.live()["current_trip"]["next_limit"]["kmh"], 50)
        self.assertEqual(seen, ["trip-test"])
        self.storage.next_limit = lambda *a: 1 / 0                            # una stima che fallisce non rompe la Live
        with self.assertLogs("backend.core.storage", "ERROR"):
            self.assertIsNone(self.live()["current_trip"]["next_limit"])

    def test_offline_only_after_two_seconds_without_new_telemetry(self):
        self.insert(0,received=10000)
        for age,online in [(1999,True),(2000,True),(2001,False)]:
            self.assertEqual(self.live(now=10000+age)['online'],online)
        self.insert(1,received=12002)
        self.assertTrue(self.live(now=12002)['online'])

    def test_message_arrival_resets_offline_timer_even_if_not_stored(self):
        self.insert(0,received=10000)
        self.assertFalse(self.live(now=12500)['online'])
        self.storage.touch("trip-test", 12400)
        snapshot = self.live(now=12500)
        self.assertTrue(snapshot['online'])
        self.assertEqual(100, snapshot['age_ms'])
        self.assertEqual(10000, snapshot['last_seen_ms'])
        self.assertFalse(self.live(now=14401)['online'])

    def test_title_rename_and_baseline_survive_refresh(self):
        self.insert(0, fuel=35, distance=100)
        self.insert(1, fuel=33, distance=115)
        snapshot = self.live()
        summary = snapshot["current_trip"]
        self.assertEqual("Trip 1", summary["title"])
        self.assertEqual(35, summary["fuel_baseline"]["value_L"])
        self.assertEqual(15, summary["distance"]["value_m"])
        self.assertEqual("partial", summary["distance"]["status"])
        self.storage.rename_trip("trip-test", "77", 0, "Casa → lavoro")
        self.assertEqual("Casa → lavoro", self.live()["current_trip"]["title"])
        self.storage._current_trip.cache.clear()
        self.assertEqual(35, self.live()["current_trip"]["fuel_baseline"]["value_L"])

    def test_invalid_then_valid_zero_is_not_absent(self):
        self.insert(0, fuel=35, quality=3)
        self.insert(1, fuel=34, quality=2)
        self.insert(2, fuel=0)
        self.assertEqual(0, self.live()["current_trip"]["fuel_baseline"]["value_L"])
        self.assertIsNone(self.live()["current_trip"]["distance"]["value_m"])

    def test_late_sequence_and_historical_boot_do_not_change_live_or_baseline(self):
        self.insert(1, fuel=35, received=10000)
        self.live()
        self.insert(0, fuel=40, received=20000)
        snapshot = self.live(now=20000)
        self.assertEqual(1, snapshot["sequence_number"])
        self.assertFalse(snapshot["online"])
        self.assertEqual(35, snapshot["current_trip"]["fuel_baseline"]["value_L"])
        self.insert(0, fuel=20, boot=88, received=21000)
        self.insert(2, fuel=34, boot=77, received=22000)
        snapshot = self.live(now=22000)
        self.assertEqual("88", snapshot["boot_id"])
        self.assertEqual(20, snapshot["current_trip"]["fuel_baseline"]["value_L"])

    def test_timestamp_ties_use_persisted_arrival_not_sequence(self):
        self.insert(3, fuel=35, received=10000)
        self.insert(1, fuel=40, received=10000)
        self.assertEqual(35, self.live()["current_trip"]["fuel_baseline"]["value_L"])

    def test_sweep_is_paged_and_repeated_poll_does_not_rescan(self):
        for seq in range(1002):
            self.insert(seq, fuel=35 if seq == 0 else None, distance=100 + seq / 10)
        snapshot = self.live()
        self.assertTrue(snapshot["current_trip"]["loading"])
        self.assertIsNone(snapshot["current_trip"]["fuel_baseline"])
        self.assertEqual(999, self.storage._current_trip.cache[("trip-test", "77", 0)]["cursor"])
        self.assertFalse(self.live()["current_trip"]["loading"])
        projection = self.storage._current_trip
        with patch.object(projection, "distance", wraps=projection.distance) as process:
            self.live()
            self.assertEqual(0, process.call_count)
        self.assertEqual(100.1, self.live()["current_trip"]["distance"]["value_m"])

    def test_wrap_gap_reset_and_repeated_can_observation(self):
        self.insert(0, distance=6550.3)
        self.insert(1, distance=6.4)
        self.insert(2, distance=6.4, age=500)  # same observed uptime as sequence 1
        self.insert(3, distance=7.4)
        result = self.live()["current_trip"]["distance"]
        self.assertEqual(10.7, result["value_m"])
        self.assertEqual(1, result["wrap_count"])
        self.insert(5, distance=10.4)  # hole cannot be bridged
        self.insert(6, distance=1)  # drop outside near-wrap bounds
        self.insert(7, distance=2)
        result = self.live()["current_trip"]["distance"]
        self.assertEqual(11.7, result["value_m"])
        self.assertEqual(2, result["omitted_intervals"])

    def test_late_distance_fills_gap_with_bounded_rebuild(self):
        self.insert(0, distance=10)
        self.insert(2, distance=12)
        self.assertEqual(0, self.live()["current_trip"]["distance"]["value_m"])
        self.insert(1, distance=11)
        self.assertEqual(2, self.live()["current_trip"]["distance"]["value_m"])

    def test_invalid_and_long_gap_distance_is_not_interpolated(self):
        self.insert(0, distance=10)
        self.insert(1, distance=11, quality=2)
        self.insert(2, distance=12)
        self.insert(3, distance=13, uptime=20000)
        result = self.live()["current_trip"]["distance"]
        self.assertEqual(0, result["value_m"])
        self.assertEqual(2, result["omitted_intervals"])

    def test_sweep_uses_existing_sequence_index_and_sample_primary_keys(self):
        self.insert(0, fuel=35, distance=10)
        queries = []
        self.storage.connection.set_trace_callback(queries.append)
        self.live()
        self.storage.connection.set_trace_callback(None)
        query = next(query for query in queries if "f.value AS fuel_value" in query)
        plan = self.storage.connection.execute("EXPLAIN QUERY PLAN " + query).fetchall()
        details = " ".join(row[3] for row in plan)
        self.assertIn("idx_messages_trip_sequence", details)
        self.assertIn("SEARCH f USING PRIMARY KEY", details)
        self.assertIn("SEARCH d USING PRIMARY KEY", details)
        self.assertNotIn("TEMP B-TREE", details)

    def test_unsafe_js_uptime_is_lossless_and_delete_invalidates(self):
        self.insert(0, fuel=35, uptime=9007199254740993)
        self.assertEqual("9007199254740993", self.live()["current_trip"]["uptime_ms"])
        self.assertEqual(1, self.storage.delete_trip("trip-test", "77", 0))
        self.assertIsNone(self.live())
        self.assertFalse(self.storage._current_trip.cache)

    def test_duplicate_ingest_is_idempotent_and_poll_does_not_reintegrate_fuel(self):
        self.insert(0, fuel=35, distance=10)
        self.assertIsNone(self.insert(0, fuel=35, distance=10))
        self.live()
        model=self.storage._current_trip.cache[("trip-test", "77", 0)]['fuel_model']
        with patch.object(model,'add',wraps=model.add) as add:
            self.live()
            self.assertEqual(0, add.call_count)


if __name__ == "__main__":
    unittest.main()
