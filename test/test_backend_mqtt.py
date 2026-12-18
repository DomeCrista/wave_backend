from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from unittest.mock import patch

from backend.core.config import MqttConfiguration
from backend.ingest.dbc_decoder import RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from backend.ingest.mqtt import MqttSubscriber
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


ROOT = Path(__file__).resolve().parents[1]
GOLDEN = (ROOT / "test/data/telemetry_v3_golden.hex").read_bytes()


def raw_v3_payload() -> bytes:
    envelope = pb.TelemetryEnvelope(
        schema_version=3, device_id="human-friendly-001", boot_id=10,
        sequence_number=1, uptime_ms=1000, firmware_version="test",
        gps=pb.GpsData(
            latitude=45.5000, longitude=9.2500, altitude_m=128.4,
            speed_kmh=63.2, course_deg=178.5, pdop=1.3, hdop=0.9, vdop=1.1,
            sats_total=8, fix_mode=3, fix_valid=True,
        ))
    for can_id in RAW_CAN_IDS:
        envelope.raw_frames.add(can_id=can_id, age_ms=0xFFFFFFFF, observed=False)
    by_id = {frame.can_id: frame for frame in envelope.raw_frames}
    by_id[0x208].data = bytes((0x1A, 0x90, 0x31, 0, 0, 0, 0, 0))
    by_id[0x208].age_ms = 100
    by_id[0x208].observed = True
    by_id[0x2F5].data = bytes(7)
    by_id[0x2F5].age_ms = 100
    by_id[0x2F5].observed = True
    by_id[0x305].data = bytes(7)
    by_id[0x305].age_ms = 100
    by_id[0x305].observed = True
    by_id[0x348].data = bytes(8)
    by_id[0x348].age_ms = 100
    by_id[0x348].observed = True
    by_id[0x552].data = bytes(8)
    by_id[0x552].age_ms = 100
    by_id[0x552].observed = True
    by_id[0x52E].data = bytes((0x02, 0x6C, 0, 0, 0, 0, 0, 0))
    by_id[0x52E].age_ms = 100
    by_id[0x52E].observed = True
    by_id[0x5F8].data = bytes((0, 0, 1, 0x20, 0))
    by_id[0x5F8].age_ms = 100
    by_id[0x5F8].observed = True
    by_id[0x5B2].data = bytes(8)
    by_id[0x5B2].age_ms = 100
    by_id[0x5B2].observed = True
    by_id[0x612].data = bytes(8)
    by_id[0x612].age_ms = 100
    by_id[0x612].observed = True
    return envelope.SerializeToString().hex().encode("ascii")


class FakeClient:
    def __init__(self):
        self.on_connect = None
        self.on_message = None
        self.subscription = None
        self.connection = None
        self.loop_retry = None
        self.credentials = None
        self.tls = False
        self.reconnect = None

    def username_pw_set(self, username, password=None): self.credentials = (username, password)
    def tls_set(self): self.tls = True
    def reconnect_delay_set(self, min_delay, max_delay): self.reconnect = (min_delay, max_delay)
    def connect_async(self, host, port, keepalive): self.connection = (host, port, keepalive)
    def subscribe(self, topic, qos=0): self.subscription = (topic, qos)
    def loop_forever(self, retry_first_connection=False): self.loop_retry = retry_first_connection
    def disconnect(self): pass


class Message:
    topic = "telemetry/car/live"
    payload = GOLDEN


class BackendMqttTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "mqtt.sqlite3")
        service = IngestionService(self.storage)
        self.client = FakeClient()
        configuration = MqttConfiguration(
            "broker.example", 8883, "telemetry/car/live", "backend-test",
            "user", "secret", True)
        self.subscriber = MqttSubscriber(
            configuration, MqttIngestionAdapter(service, configuration.topic),
            lambda _: self.client, log_mode="full")
        self.subscriber.start(network=False)

    def tearDown(self):
        self.assertTrue(self.subscriber.stop())
        self.storage.close()
        self.temporary.cleanup()

    def test_mqtt_defaults_match_firmware_lab_configuration(self):
        with patch.dict("os.environ", {}, clear=True):
            configuration = MqttConfiguration.from_environment()
        self.assertEqual("broker.hivemq.com", configuration.host)
        self.assertEqual(1883, configuration.port)
        self.assertEqual("wavecar/v1/devices/+/telemetry", configuration.topic)
        self.assertFalse(configuration.tls)
        self.assertEqual("wave-backend-local", configuration.client_id)
        self.assertIsNone(configuration.username)
        self.assertIsNone(configuration.password)

    def test_connect_subscribe_and_ingest_use_shared_pipeline(self):
        self.assertTrue(self.client.tls)
        self.assertEqual(("user", "secret"), self.client.credentials)
        self.assertEqual((1, 120), self.client.reconnect)
        self.subscriber.run_forever()
        self.assertEqual(("broker.example", 8883, 60), self.client.connection)
        self.assertTrue(self.client.loop_retry)
        self.subscriber._on_connect(self.client, None, None, 0, None)
        self.assertEqual(([("telemetry/car/live", 0), ("telemetry/car/live/radio", 0), ("wavecar/v1/devices/+/driving/events", 0), ("wavecar/v1/devices/+/driving/maneuvers", 0)], 0), self.client.subscription)
        output = StringIO()
        with redirect_stdout(output):
            self.subscriber._on_message(self.client, None, Message())
            self.subscriber._on_message(self.client, None, Message())
            self.subscriber._queue.join()
            self.subscriber._logs.join()
        self.assertEqual((1, 1, 0),
                         (self.subscriber.accepted, self.subscriber.duplicates, self.subscriber.rejected))
        self.assertEqual(1, self.storage.count("messages"))
        self.assertIn('[MQTT RX] topic=telemetry/car/live status=accepted', output.getvalue())
        self.assertIn("device=esp32s3_telem_001", output.getvalue())
        self.assertIn("TELEMETRIA v3", output.getvalue())
        self.assertNotIn('status=duplicate', output.getvalue())

    def test_invalid_configuration_and_payload_are_rejected(self):
        with self.assertRaises(ValueError):
            MqttConfiguration("", 1883, "topic", "client").validate()
        message = Message()
        message.payload = b"ZZ"
        output = StringIO()
        with redirect_stdout(output):
            self.subscriber._on_message(self.client, None, message)
            self.subscriber._queue.join()
            self.subscriber._logs.join()
        self.assertEqual(1, self.subscriber.rejected)
        self.assertIn('[MQTT REJECTED] topic=telemetry/car/live', output.getvalue())
        with patch.dict("os.environ", {"TELEMETRY_MQTT_HOST": "broker", "TELEMETRY_MQTT_TLS": "maybe"}):
            with self.assertRaises(ValueError):
                MqttConfiguration.from_environment()

    def test_v3_prints_decoded_signals_by_dbc_message_and_classification(self):
        message = Message()
        message.payload = raw_v3_payload()
        output = StringIO()
        with redirect_stdout(output):
            self.subscriber._on_message(self.client, None, message)
            self.subscriber._queue.join()
            self.subscriber._logs.join()
        rendered = output.getvalue()
        self.assertIn("CATEGORIA: MOTORE E PROPULSIONE", rendered)
        from backend.core.label_config import load_labels
        labels=load_labels()['dbc']
        self.assertIn(labels[(0x208,'P000_Com_nEng')], rendered)
        self.assertIn("CATEGORIA: CARBURANTE E AUTONOMIA", rendered)
        self.assertIn(labels[(0x52E,'AUTONOMY_KM')], rendered)
        self.assertIn("620 km", rendered)
        self.assertIn("CATEGORIA: DISTANZA E CONTACHILOMETRI", rendered)
        self.assertIn(labels[(0x552,'P015_Com_lTotDst')], rendered)
        self.assertIn("P015_Com_lTotDst", rendered)
        self.assertIn("CATEGORIA: TEMPERATURE", rendered)
        self.assertIn(labels[(0x5B2,'P146_Com_tEnvT')], rendered)
        self.assertIn("CATEGORIA: TRASMISSIONE E MARCIA", rendered)
        self.assertIn(labels[(0x348,'P152_Gearbx_stGear')], rendered)
        self.assertIn("P152_Gearbx_stGear, 0x348", rendered)
        self.assertIn("codice DBC 0 (etichetta non definita)", rendered)
        self.assertIn("bloccato; DBC: Locked", rendered)
        self.assertIn(labels[(0x348,'P165_FlFCD_stWtLvlSensDebVal')], rendered)
        self.assertNotIn("CHECKSUM", rendered)
        self.assertNotIn("COUNTER", rendered)
        self.assertIn("POSIZIONE GPS", rendered)
        self.assertIn("45.50000", rendered)
        self.assertIn("9.25000", rendered)
        self.assertIn("fix=3", rendered)
        self.assertIn("Dati batteria; significato dei singoli byte non documentato", rendered)
        self.assertIn("ID NON OSSERVATI", rendered)
        self.assertIn("DASHBOARD TELEMETRIA", rendered)
        self.assertIn("Velocita", rendered)
        self.assertIn("Origine DBC/ID", rendered)

    def test_v3_dashboard_keeps_last_valid_values_when_signal_disappears(self):
        from backend.ingest.decoder import decode_hex_envelope
        from backend.ingest.human_friendly import format_v3_telemetry

        previous = {}
        envelope, _ = decode_hex_envelope(raw_v3_payload())
        decoded = self.subscriber.adapter.service.dbc_decoder.decode(envelope.raw_frames)
        first = format_v3_telemetry(envelope, decoded, self.subscriber.adapter.service.dbc_decoder, previous)
        self.assertIn("620 km", first)

        envelope2 = pb.TelemetryEnvelope()
        envelope2.CopyFrom(envelope)
        for frame in envelope2.raw_frames:
            if frame.can_id == 0x52E:
                frame.observed = False
                frame.data = b"\x00" * 8
        decoded2 = self.subscriber.adapter.service.dbc_decoder.decode(envelope2.raw_frames)
        second = format_v3_telemetry(envelope2, decoded2, self.subscriber.adapter.service.dbc_decoder, previous)
        self.assertIn("ULTIMO VALORE MANTENUTO", second)
        self.assertIn("620 km", second)


if __name__ == "__main__":
    unittest.main()
