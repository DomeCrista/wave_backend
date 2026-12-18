import tempfile
import unittest
from pathlib import Path

from backend.ingest.decoder import decode_hex_envelope
from backend.ingest.device_health import health_summary
from backend.core.errors import IngestionError
from backend.generated import mobile_network_pb2 as mobile_pb
from backend.generated import telemetry_pb2 as pb
from backend.core.storage import TelemetryStorage


def v5(uptime=60000):
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id="test-device", boot_id=77, uptime_ms=uptime,
                               snapshot_uptime_ms=uptime - 100, snapshot_id=1, part_index=0, part_count=1,
                               sequence_number=1, firmware_version="6793080-dirty")
    e.store_health.capacity = 2304
    e.can_health.frames_received = 1
    h = e.device_health
    h.schema_version = 1
    esp = h.esp
    esp.cpu_freq_mhz = 240
    esp.cpu_load_core0_x10, esp.cpu_load_core1_x10 = 123, 0
    esp.temperature_c_x10 = 412
    esp.heap_total, esp.heap_free, esp.heap_min_free, esp.heap_largest_block = 300000, 120000, 90000, 80000
    esp.psram_total, esp.psram_free = 8388608, 6291456
    esp.flash_size, esp.app_partition_size, esp.app_image_size = 8388608, 3342336, 1500000
    esp.reset_reason = 1
    m = h.modem
    for o, at in ((m.supply, uptime - 1000), (m.temperature, uptime - 2000)):
        o.has_observation = o.has_attempt = True
        o.observed_uptime_ms = o.attempt_uptime_ms = at
        o.attempt_status = mobile_pb.OK
        o.absence_reason = mobile_pb.AVAILABLE
    m.supply_mv, m.temperature_c = 4248, 31
    return e


def decode(e):
    return decode_hex_envelope(e.SerializeToString().hex())[0]


class DeviceHealthTest(unittest.TestCase):
    def test_summary_values_and_firmware_version(self):
        s = health_summary(decode(v5()))
        self.assertTrue(s["present"])
        self.assertEqual("6793080-dirty", s["firmware_version"])
        esp = s["esp"]
        self.assertEqual(12.3, esp["cpu_load_core0_pct"])
        self.assertEqual(0.0, esp["cpu_load_core1_pct"])  # a real 0 % is not "absent"
        self.assertEqual(41.2, esp["temperature_c"])
        self.assertEqual(60.0, esp["heap_used_pct"])
        self.assertEqual(25.0, esp["psram_used_pct"])
        self.assertEqual(44.9, esp["flash_app_used_pct"])
        self.assertEqual("RESET_POWERON", esp["reset_reason"])
        modem = s["modem"]
        self.assertEqual(4248, modem["supply"]["mv"])
        self.assertEqual(4.248, modem["supply"]["volts"])
        self.assertEqual(31, modem["temperature"]["celsius"])
        self.assertTrue(modem["supply"]["observation"]["fresh"])
        self.assertEqual("1000", modem["supply"]["observation"]["age_ms"])

    def test_absent_values_are_none_not_zero(self):
        e = v5()
        e.device_health.esp.ClearField("cpu_load_core0_x10")
        e.device_health.esp.ClearField("cpu_load_core1_x10")
        e.device_health.esp.ClearField("temperature_c_x10")
        e.device_health.modem.ClearField("supply_mv")
        e.device_health.modem.supply.has_observation = False
        e.device_health.modem.supply.observed_uptime_ms = 0
        e.device_health.modem.supply.absence_reason = mobile_pb.NEVER_OBSERVED
        s = health_summary(decode(e))
        self.assertIsNone(s["esp"]["cpu_load_core0_pct"])
        self.assertIsNone(s["esp"]["temperature_c"])
        self.assertIsNone(s["modem"]["supply"]["mv"])
        self.assertFalse(s["modem"]["supply"]["observation"]["fresh"])

    def test_stale_and_invalidated_modem_values(self):
        e = v5()
        e.device_health.modem.supply.observed_uptime_ms = 1000  # 59 s old
        e.device_health.modem.supply.attempt_uptime_ms = 1000
        self.assertFalse(health_summary(decode(e))["modem"]["supply"]["observation"]["fresh"])
        e = v5()
        e.device_health.modem.temperature.invalidated = True
        s = health_summary(decode(e))["modem"]["temperature"]
        self.assertIsNone(s["celsius"])  # invalidated: physical value suppressed
        self.assertFalse(s["observation"]["fresh"])

    def test_missing_component_is_reported_not_zero_filled(self):
        e = v5()
        e.ClearField("device_health")
        self.assertEqual({"present": False, "absence_reason": "not_provided"}, health_summary(decode(e)))

    def test_contract_rejections(self):
        def mutate(change):
            e = v5()
            change(e.device_health)
            with self.assertRaises(IngestionError) as caught:
                decode(e)
            self.assertEqual("invalid_device_health", caught.exception.code)
        mutate(lambda h: setattr(h, "schema_version", 2))
        mutate(lambda h: setattr(h.esp, "cpu_load_core0_x10", 1001))
        mutate(lambda h: setattr(h.esp, "heap_free", h.esp.heap_total + 1))
        mutate(lambda h: setattr(h.esp, "psram_free", h.esp.psram_total + 1))
        mutate(lambda h: setattr(h.esp, "app_image_size", h.esp.app_partition_size + 1))
        mutate(lambda h: setattr(h.esp, "reset_reason", 99))
        mutate(lambda h: setattr(h.modem, "supply_mv", 9000))
        mutate(lambda h: setattr(h.modem, "temperature_c", 200))
        mutate(lambda h: setattr(h.modem.supply, "observed_uptime_ms", 10 ** 9))

    def test_pre_v5_firmware_without_component_still_decodes(self):
        e = v5()
        e.ClearField("device_health")
        e.ClearField("firmware_version")
        self.assertIsNone(health_summary(decode(e)).get("firmware_version"))

    def test_storage_message_exposes_device_health(self):
        with tempfile.TemporaryDirectory() as directory:
            storage = TelemetryStorage(Path(directory) / "t.sqlite3")
            try:
                from backend.ingest.service import IngestionService
                from backend.ingest.mqtt_adapter import MqttIngestionAdapter
                adapter = MqttIngestionAdapter(IngestionService(storage), "wavecar/v1/devices/+/telemetry")
                result = adapter.on_message("wavecar/v1/devices/test-device/telemetry", v5().SerializeToString())
                self.assertEqual("accepted", result["status"])
                self.assertEqual(1, result.get("accepted_count", 1) if isinstance(result, dict) else 1)
                row = storage.connection.execute(
                    "SELECT trip_number FROM messages WHERE device_id=? LIMIT 1", ("test-device",)).fetchone()
                latest = storage.get_trip_message("test-device", "77", row["trip_number"], 1)
                self.assertEqual(4248, latest["device_health"]["modem"]["supply"]["mv"])
                self.assertEqual("6793080-dirty", latest["firmware_version"])
            finally:
                storage.close()


if __name__ == "__main__":
    unittest.main()
