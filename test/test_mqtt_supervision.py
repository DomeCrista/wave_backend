from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import socket
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from backend.core.config import MqttConfiguration
from backend.ingest.mqtt import MqttSubscriber
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_backend_mqtt import FakeClient, Message, GOLDEN


class RuntimeClient(FakeClient):
    def __init__(self):
        super().__init__()
        self.ready = threading.Event()
        self.done = threading.Event()

    def loop_forever(self, retry_first_connection=False):
        super().loop_forever(retry_first_connection)
        self.on_connect(self, None, None, 0, None)
        self.on_subscribe(self, None, 1, [0 for _ in self.subscription[0]], None)
        self.ready.set()
        self.done.wait(10)

    def disconnect(self):
        self.on_disconnect(self, None, None, 0, None)
        self.done.set()


class MqttSupervisionTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temporary.name) / "runtime.sqlite3")
        self.service = IngestionService(self.storage)
        self.client = RuntimeClient()
        self.subscriber = None

    def tearDown(self):
        if self.subscriber is not None:
            self.assertTrue(self.subscriber.stop())
        self.storage.close()
        self.temporary.cleanup()

    def start(self, **kwargs):
        kwargs.setdefault("log_mode", "off")
        self.subscriber = MqttSubscriber(
            MqttConfiguration("example", 1883, Message.topic, "runtime-test"),
            MqttIngestionAdapter(self.service, Message.topic), lambda _: self.client, **kwargs)
        self.subscriber.start()
        self.assertTrue(self.client.ready.wait(2))
        return self.subscriber

    def send(self, payload=GOLDEN):
        message = Message()
        message.payload = payload
        self.subscriber._on_message(None, None, message)

    def wait_for(self, predicate):
        deadline = time.monotonic() + 2
        while not predicate():
            if time.monotonic() >= deadline:
                self.fail("worker did not reach expected state")
            time.sleep(0.005)

    def test_shared_decode_once_and_duplicate_has_no_log_or_dbc_work(self):
        import backend.ingest.service as service_module
        logs = []
        sub = self.start(log_mode="full", log_sink=logs.append)
        with patch("backend.ingest.service.decode_hex_envelope", wraps=service_module.decode_hex_envelope) as proto, \
             patch.object(self.service.dbc_decoder, "decode", wraps=self.service.dbc_decoder.decode) as dbc:
            self.send()
            self.send()
            sub._queue.join()
            sub._logs.join()
        self.assertEqual(2, proto.call_count)
        self.assertEqual(1, dbc.call_count)
        self.assertEqual((1, 1), (sub.accepted, sub.duplicates))
        self.assertEqual(1, len(logs))
        self.assertIn("TELEMETRIA v3", logs[0])
        self.assertTrue(sub.health()["healthy"])

    def test_cached_decode_does_not_cache_duplicate_decision_after_delete(self):
        sub = self.start()
        self.send()
        sub._queue.join()
        result = self.service.ingest_hex(GOLDEN)
        self.storage.delete_trip(result["device_id"], str(result["boot_id"]), 0)
        self.send()
        sub._queue.join()
        self.assertEqual(2, sub.accepted)
        self.assertEqual(1, self.storage.list_sessions(result["device_id"])[0]["trip_number"])

    def test_sqlite_failure_is_visible_and_next_message_recovers(self):
        sub = self.start()
        with patch.object(self.storage, "ingest", side_effect=sqlite3.OperationalError("disk full")):
            self.send()
            sub._queue.join()
        health = sub.health()
        self.assertEqual(1, health["storage_errors"])
        self.assertEqual("OperationalError", health["worker_error"])
        self.assertFalse(health["healthy"])
        self.assertTrue(health["worker_alive"])
        self.send()
        sub._queue.join()
        self.assertTrue(sub.health()["healthy"])
        self.assertEqual(1, sub.accepted)

    def test_log_io_failure_is_visible_without_stopping_ingestion(self):
        sub = self.start(log_mode="summary", log_sink=lambda _: (_ for _ in ()).throw(OSError("broken pipe")))
        self.send()
        sub._queue.join()
        sub._logs.join()
        health = sub.health()
        self.assertEqual(1, health["log_errors"])
        self.assertFalse(health["logging_healthy"])
        self.assertTrue(health["healthy"])
        self.assertEqual(1, sub.accepted)

    def test_slow_log_is_isolated_and_saturation_is_counted(self):
        entered, release = threading.Event(), threading.Event()
        def slow_log(value):
            entered.set()
            release.wait(3)
        sub = self.start(log_mode="summary", log_sink=slow_log, log_queue_size=1, lag_budget_ms=1)
        try:
            self.send()
            self.assertTrue(entered.wait(2))
            for bad in (b"ZZ", b"YY", b"XX"):
                self.send(bad)
            sub._queue.join()
            self.assertEqual(3, sub.rejected)
            self.assertGreaterEqual(sub.log_dropped, 2)
            self.assertLessEqual(sub.health()["log_queue_depth"], 1)
            self.wait_for(lambda: not sub.health()["logging_healthy"])
            self.assertTrue(sub.health()["worker_alive"])
        finally:
            release.set()
        sub._logs.join()

    def test_concurrent_callbacks_full_queue_and_lag_are_bounded(self):
        entered, release = threading.Event(), threading.Event()
        original = self.storage.ingest
        def slow_storage(*args, **kwargs):
            entered.set()
            release.wait(3)
            return original(*args, **kwargs)
        sub = self.start(queue_size=1, lag_budget_ms=1)
        with patch.object(self.storage, "ingest", side_effect=slow_storage):
            try:
                self.send()
                self.assertTrue(entered.wait(2))
                with ThreadPoolExecutor(max_workers=8) as pool:
                    list(pool.map(lambda _: self.send(), range(16)))
                self.assertEqual(15, sub.dropped_full)
                self.assertEqual(1, sub.health()["queue_depth"])
                self.wait_for(lambda: sub.health()["lag_ms"] > 1)
                self.assertFalse(sub.health()["healthy"])
                self.assertEqual(17, sub.callback_count)
            finally:
                release.set()
            sub._queue.join()
        self.assertEqual((1, 1), (sub.accepted, sub.duplicates))

    def test_shutdown_timeout_never_authorizes_closing_active_storage(self):
        entered, release = threading.Event(), threading.Event()
        original = self.storage.ingest
        def slow_storage(*args, **kwargs):
            entered.set()
            release.wait(3)
            return original(*args, **kwargs)
        sub = self.start()
        with patch.object(self.storage, "ingest", side_effect=slow_storage):
            try:
                self.send()
                self.assertTrue(entered.wait(2))
                self.assertFalse(sub.stop(timeout=0.01))
                self.assertEqual(0, self.storage.count("messages"))
                self.send()
                self.assertEqual(1, sub.dropped_stopped)
            finally:
                release.set()
            self.assertTrue(sub.stop())
        self.assertEqual(1, self.storage.count("messages"))
        self.assertFalse(sub.health()["worker_alive"])

    def test_disconnect_reconnect_and_suback_failure(self):
        sub = self.start()
        self.assertTrue(sub.health()["healthy"])
        sub._on_disconnect(self.client, None, None, 1, None)
        self.assertFalse(sub.health()["healthy"])
        self.assertEqual("disconnected", sub.health()["network_error"])
        self.assertEqual("1", sub.health()["last_disconnect_reason"])
        sub._on_connect(self.client, None, None, 0, None)
        self.assertFalse(sub.health()["healthy"])
        sub._on_subscribe(self.client, None, 2, [128], None)
        self.assertEqual("subscribe_failed", sub.health()["network_error"])
        sub._on_connect(self.client, None, None, 0, None)
        sub._on_subscribe(self.client, None, 3, [0, 0, 0, 0], None)
        self.assertTrue(sub.health()["healthy"])
        self.assertEqual(2, sub.reconnects)
        sub._on_connect(self.client, None, None, 5, None)
        self.assertEqual(1, sub.connect_failures)
        self.assertFalse(sub.health()["connected"])
        self.assertEqual("5", sub.health()["last_connect_reason"])

    def test_suback_matches_all_requested_topics_and_rejects_partial_failures(self):
        sub = self.start()
        self.assertEqual([(Message.topic, 0), (Message.topic + "/radio", 0), ('wavecar/v1/devices/+/driving/events',0),
                         ('wavecar/v1/devices/+/driving/maneuvers',0)],
                         self.client.subscription[0])
        from paho.mqtt.reasoncodes import ReasonCode
        from paho.mqtt.packettypes import PacketTypes
        failure = ReasonCode(PacketTypes.SUBACK, identifier=128)
        success = ReasonCode(PacketTypes.SUBACK, identifier=0)
        for codes in ([], [0], [0, 0], [0, 128, 0], [success, failure, success]):
            with self.subTest(codes=codes):
                sub._on_subscribe(self.client, None, 1, codes, None)
                self.assertFalse(sub.health()["subscribed"])
                self.assertEqual("subscribe_failed", sub.health()["network_error"])
        sub._on_subscribe(self.client, None, 1, [success, success, success, success], None)
        self.assertTrue(sub.health()["healthy"])

    def test_connection_attempt_failure_visible_and_reconnect_recovers(self):
        sub = self.start()
        sub._on_connect_fail(self.client, None)
        health = sub.health()
        self.assertEqual(1, health["connect_failures"])
        self.assertEqual("connection_attempt_failed", health["network_error"])
        self.assertFalse(health["connected"])
        sub._on_connect(self.client, None, None, 0, None)
        sub._on_subscribe(self.client, None, 1, [0, 0, 0, 0], None)
        self.assertTrue(sub.health()["healthy"])

    def test_400_publishes_continue_after_disconnect_and_resubscribe(self):
        from backend.generated.telemetry_pb2 import TelemetryEnvelope
        sub = self.start()
        envelope = TelemetryEnvelope.FromString(bytes.fromhex(GOLDEN.decode()))
        for sequence in range(400):
            if sequence == 20:
                sub._on_disconnect(self.client, None, None, 1, None)
                sub._on_connect(self.client, None, None, 0, None)
                sub._on_subscribe(self.client, None, 2, [0, 0, 0, 0], None)
            envelope.sequence_number = sequence
            self.send(envelope.SerializeToString().hex().encode("ascii"))
            # Drain realistic bounded batches; transport loss is not simulated.
            if (sequence + 1) % 20 == 0:
                sub._queue.join()
        health = sub.health()
        self.assertEqual(400, health["accepted"])
        self.assertEqual(400, self.storage.count("messages"))
        self.assertEqual(400, health["callback_count"])
        self.assertEqual(0, health["dropped_full"])
        self.assertTrue(health["healthy"])

    def test_real_paho_loopback_connect_subscribe_and_publish(self):
        # Exercise actual socket/Paho callbacks, not the fake client.
        errors = []
        delivered = threading.Event()
        def packet(connection):
            first = connection.recv(1)
            if not first:
                return None, b""
            length, shift = 0, 0
            while True:
                part = connection.recv(1)[0]
                length += (part & 127) << shift
                if not part & 128:
                    break
                shift += 7
            body = b""
            while len(body) < length:
                chunk = connection.recv(length - len(body))
                if not chunk:
                    raise EOFError("incomplete local MQTT packet")
                body += chunk
            return first[0], body

        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(1)
            listener.settimeout(3)
            def broker():
                try:
                    with listener.accept()[0] as connection:
                        connection.settimeout(3)
                        self.assertEqual(0x10, packet(connection)[0])
                        connection.sendall(b"\x20\x02\x00\x00")
                        kind, body = packet(connection)
                        self.assertEqual(0x82, kind)
                        connection.sendall(b"\x90\x06" + body[:2] + b"\x00\x00\x00\x00")
                        topic = Message.topic.encode()
                        payload = len(topic).to_bytes(2, "big") + topic + GOLDEN
                        remaining, encoded = len(payload), bytearray()
                        while True:
                            digit, remaining = remaining % 128, remaining // 128
                            encoded.append(digit | (128 if remaining else 0))
                            if not remaining:
                                break
                        connection.sendall(b"\x30" + bytes(encoded) + payload)
                        delivered.set()
                        packet(connection)  # Wait for subscriber DISCONNECT.
                except Exception as exc:
                    errors.append(exc)
            thread = threading.Thread(target=broker, daemon=True)
            thread.start()
            self.subscriber = MqttSubscriber(
                MqttConfiguration("127.0.0.1", listener.getsockname()[1], Message.topic, "loopback-test"),
                MqttIngestionAdapter(self.service, Message.topic), log_mode="off")
            self.subscriber.start()
            self.assertTrue(delivered.wait(3))
            self.wait_for(lambda: self.subscriber.accepted == 1)
            self.assertTrue(self.subscriber.health()["healthy"])
            self.assertEqual("Success", self.subscriber.health()["last_connect_reason"])
            self.assertEqual(1, self.storage.count("messages"))
            self.assertTrue(self.subscriber.stop())
            thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertEqual([], errors)

    def test_unexpected_network_exit_is_observable(self):
        with patch.object(self.client, "loop_forever", side_effect=OSError("network")):
            self.subscriber = MqttSubscriber(
                MqttConfiguration("example", 1883, Message.topic, "test"),
                MqttIngestionAdapter(self.service, Message.topic), lambda _: self.client, log_mode="off")
            self.subscriber.start()
            self.subscriber._network.join(2)
        health = self.subscriber.health()
        self.assertFalse(health["network_running"])
        self.assertFalse(health["healthy"])
        self.assertEqual("OSError", health["network_error"])

    def test_receive_timestamp_bounds_and_log_truncation(self):
        logs = []
        sub = self.start(log_mode="summary", log_sink=logs.append, log_max_chars=40)
        with patch("backend.ingest.mqtt.time.time_ns", return_value=123456789000000):
            self.send()
            sub._queue.join()
        sub._logs.join()
        self.assertEqual(123456789, self.storage.connection.execute(
            "SELECT received_at_ms FROM messages").fetchone()[0])
        self.assertEqual(40, len(logs[0]))
        self.send(b"X" * 8193)
        wrong = Message()
        wrong.topic = "wrong"
        sub._on_message(None, None, wrong)
        self.assertEqual(1, sub.dropped_oversize)
        self.assertEqual(1, sub.rejected)

    def test_decode_cache_is_bounded(self):
        from backend.generated.telemetry_pb2 import TelemetryEnvelope
        envelope = TelemetryEnvelope.FromString(bytes.fromhex(GOLDEN.decode()))
        for sequence in range(70):
            envelope.sequence_number = sequence
            self.service.ingest_hex(envelope.SerializeToString().hex())
        self.assertEqual(64, len(self.service._decoded_cache))

    def test_main_keeps_sqlite_open_if_worker_shutdown_times_out(self):
        from backend.main import main
        with patch("sys.argv", ["backend", "--mqtt"]), \
             patch("backend.main.TelemetryStorage") as storage_type, \
             patch("backend.main.IngestionService"), \
             patch("backend.main.MqttSubscriber") as sub_type, \
             patch("backend.main.serve", side_effect=KeyboardInterrupt):
            sub_type.return_value.stop.return_value = False
            with self.assertRaisesRegex(RuntimeError, "SQLite left open"):
                main()
            storage_type.return_value.close.assert_not_called()


if __name__ == "__main__":
    unittest.main()
