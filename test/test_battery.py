import math
from pathlib import Path
import tempfile
import unittest

from backend.ingest.battery import battery_summary, validate_battery
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from tools.generate_unified_golden import build_envelope


def with_battery():
    e = build_envelope()
    b = e.battery
    b.has_observation = b.has_attempt = True
    b.observed_uptime_ms = b.attempt_uptime_ms = e.uptime_ms
    b.read_status = pb.BATTERY_READ_OK
    b.vcell_raw, b.soc_raw, b.crate_raw = 51200, 12800, -10
    b.version_raw, b.config_raw, b.status_raw, b.mode_raw = 0x12, 0x973C, 0x1000, 0x1000
    b.voltage_v, b.state_of_charge_pct, b.rate_pct_per_hour = 4, 50, -2.08
    return e


class BatteryTest(unittest.TestCase):
    def test_roundtrip_optional_zero_and_trend(self):
        for rate, trend in [(-10, 'discharging'), (0, 'steady'), (10, 'charging')]:
            e = with_battery(); e.battery.crate_raw = rate; e.battery.rate_pct_per_hour = rate * .208
            e.battery.soc_raw = 0; e.battery.state_of_charge_pct = 0
            decoded, _ = decode_hex_envelope(e.SerializeToString().hex())
            s = battery_summary(decoded)
            self.assertEqual(0, s['state_of_charge_pct']); self.assertEqual(trend, s['trend'])
            self.assertIsNone(s['charger_connected']); self.assertEqual('unknown', s['power_source'])
            self.assertTrue(s['low_soc_alert']); self.assertTrue(s['hibernate'])
            self.assertTrue(s['alert_asserted']); self.assertEqual(4, s['low_soc_threshold_pct'])
            self.assertFalse(s['voltage_high_alert']); self.assertFalse(s['voltage_low_alert'])

    def test_absence_stale_errors_and_recovery(self):
        e = build_envelope(); self.assertFalse(battery_summary(e)['present'])
        e.battery.SetInParent(); validate_battery(e.battery, e.uptime_ms)
        self.assertFalse(battery_summary(e)['has_observation'])
        e = with_battery(); e.uptime_ms += 15000
        self.assertFalse(battery_summary(e)['fresh']); self.assertEqual('unknown', battery_summary(e)['trend'])
        e = with_battery(); e.battery.read_status = pb.BATTERY_READ_I2C_ERROR
        self.assertFalse(battery_summary(e)['fresh']); self.assertEqual(4, battery_summary(e)['voltage_v'])
        e.battery.read_status = pb.BATTERY_READ_OK
        self.assertTrue(battery_summary(e)['fresh'])

    def test_reject_incoherent_values_times_and_registers(self):
        for field, value in [('voltage_v', math.nan), ('state_of_charge_pct', 101),
                             ('rate_pct_per_hour', 10), ('crate_raw', 32768), ('soc_raw', 65536),
                             ('version_raw', 0xFFFF), ('read_status', 44),
                             ('observed_uptime_ms', 2**64-1), ('has_attempt', False)]:
            e = with_battery(); setattr(e.battery, field, value)
            with self.subTest(field=field), self.assertRaises(IngestionError):
                decode_hex_envelope(e.SerializeToString().hex())
        e = with_battery(); e.battery.ClearField('voltage_v')
        with self.assertRaises(ValueError): validate_battery(e.battery, e.uptime_ms)

    def test_raw_atomic_storage_reopen_and_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'battery.sqlite3'; e = with_battery()
            s = TelemetryStorage(path)
            self.assertEqual('accepted', IngestionService(s).ingest_hex(e.SerializeToString().hex(), received_at_ms=1000)['status'])
            s.close(); s = TelemetryStorage(path)
            try:
                record = s.get_trip_message(e.device_id, str(e.boot_id), 0, e.sequence_number)
                self.assertEqual(50, record['battery']['state_of_charge_pct'])
                self.assertEqual(20, len(record['raw_frames']))
                self.assertTrue(record['mobile_network']['present'])
                self.assertEqual(STORAGE_SCHEMA_VERSION, s.connection.execute('PRAGMA user_version').fetchone()[0])
            finally: s.close()
        legacy = pb.TelemetryEnvelope(schema_version=3)
        self.assertEqual('legacy_absent', battery_summary(legacy)['absence_reason'])
