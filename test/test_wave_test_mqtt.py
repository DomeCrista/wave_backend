"""Offline compatibility with wave_test binary MQTT and extended GNSS."""
from pathlib import Path
import tempfile
import unittest
from backend.core.config import MqttConfiguration
from backend.ingest.decoder import decode_hex_envelope
from backend.ingest.mqtt import MqttSubscriber
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.generated import telemetry_pb2 as pb
from test_backend_mqtt import FakeClient
from tools.generate_golden_payload import build_envelope


class WaveTestMqtt(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temp.name) / "test.sqlite3")
        self.service = IngestionService(self.storage)
        self.adapter = MqttIngestionAdapter(self.service, "wavecar/v1/devices/+/telemetry")
        self.topic = "wavecar/v1/devices/wc-aabbccddeeff/telemetry"
        self.envelope = pb.TelemetryEnvelopeV4.FromString(build_envelope().SerializeToString())
        self.envelope.schema_version = 4
        self.envelope.device_id = "wc-aabbccddeeff"
        self.envelope.gps.fix_mode = 0
        self.envelope.gps.fix_mode_valid = False
        self.envelope.gps.fix_uptime_ms = 900
        self.envelope.gps.received_uptime_ms = 900
        self.envelope.gps.age_ms = 100
        self.envelope.gps.speed_valid = True
        self.envelope.gps.utc_valid = True

    def tearDown(self):
        self.storage.close()
        self.temp.cleanup()

    def test_subscribe_binary_ingest_deduplicate_and_live_api(self):
        client = FakeClient()
        subscriber = MqttSubscriber(MqttConfiguration("example", 1883, self.adapter.expected_topic, "test"),
                                    self.adapter, lambda _: client, log_mode="off")
        subscriber.start(network=False)
        try:
            subscriber._on_connect(client, None, None, 0, None)
            self.assertEqual(([('wavecar/v1/devices/+/telemetry', 0),
                               ('wavecar/v1/devices/+/diagnostics/radio', 1), ('wavecar/v1/devices/+/driving/events', 0),
                               ('wavecar/v1/devices/+/driving/maneuvers', 0)], 0), client.subscription)
            message = type("Message", (), {"topic": self.topic, "payload": self.envelope.SerializeToString()})()
            self.assertIn(b'\x00', message.payload)
            subscriber._on_message(client, None, message)
            subscriber._on_message(client, None, message)
            subscriber._queue.join()
            self.assertEqual((1, 1, 0), (subscriber.accepted, subscriber.duplicates, subscriber.rejected))
            record = self.storage.get_trip_message(self.envelope.device_id, str(self.envelope.boot_id), 0,
                                                   self.envelope.sequence_number)
            self.assertEqual(100, record['gps']['age_ms'])
            self.assertTrue(record['gps']['speed_valid'])
            message.payload = bytes(4097)
            subscriber._on_message(client, None, message)
            self.assertEqual(1, subscriber.dropped_oversize)
        finally:
            self.assertTrue(subscriber.stop())

    def test_radio_binary_routing_and_concrete_device_filter(self):
        self.adapter.on_message(self.topic, self.envelope.SerializeToString())
        from tools.generate_radio_golden import build_envelope as radio_envelope
        radio = radio_envelope()
        radio.device_id = self.envelope.device_id
        radio.boot_id = self.envelope.boot_id
        topic = self.topic.replace('/telemetry', '/diagnostics/radio')
        self.assertEqual('accepted', self.adapter.on_message(topic, radio.SerializeToString())['status'])
        self.assertEqual('duplicate', self.adapter.on_message(topic, radio.SerializeToString())['status'])
        concrete = MqttIngestionAdapter(self.service, self.topic)
        self.assertEqual('telemetry', concrete.stream(self.topic))
        self.assertIsNone(concrete.stream(self.topic.replace('wc-aabbccddeeff', 'wc-000000000000')))

    def test_device_identity_and_reserved_topics(self):
        raw = self.envelope.SerializeToString()
        with self.assertRaises(ValueError):
            self.adapter.on_message(self.topic.replace('wc-aabbccddeeff', 'wc-112233445566'), raw)
        for suffix in ('status', 'commands', 'config'):
            topic = self.topic.replace('telemetry', suffix)
            self.assertIsNone(self.adapter.stream(topic))
        self.assertEqual(0, self.storage.count('messages'))

    def test_no_fix_and_stale_fix_preserve_wire(self):
        for fix, stale in ((False, False), (True, True)):
            self.envelope.gps.fix_valid = fix
            self.envelope.gps.stale = stale
            raw = self.envelope.SerializeToString()
            parsed, stored = decode_hex_envelope(raw.hex())
            self.assertEqual(raw, stored)
            self.assertEqual(stale, parsed.gps.stale)

    def test_extended_fix_mode_still_checked_when_present(self):
        self.envelope.gps.fix_mode_valid = True
        from backend.core.errors import IngestionError
        with self.assertRaises(IngestionError):
            decode_hex_envelope(self.envelope.SerializeToString().hex())


if __name__ == '__main__':
    unittest.main()
