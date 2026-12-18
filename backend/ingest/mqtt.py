import queue
import threading
import time
from collections import OrderedDict
from typing import Callable, Protocol

from backend.core.config import MqttConfiguration, MAX_INGEST_HEX_BYTES
from backend.core.errors import IngestionError
from backend.ingest.human_friendly import format_v3_telemetry
from backend.ingest.mqtt_adapter import MqttIngestionAdapter


class MqttClient(Protocol):
    on_connect: object
    on_connect_fail: object
    on_message: object
    on_disconnect: object
    on_subscribe: object

    def username_pw_set(self, username: str, password: str | None = None): ...
    def tls_set(self): ...
    def reconnect_delay_set(self, min_delay: int, max_delay: int): ...
    def connect_async(self, host: str, port: int, keepalive: int): ...
    def subscribe(self, topic: str | list[tuple[str, int]], qos: int = 0): ...
    def disconnect(self): ...
    def loop_forever(self, retry_first_connection: bool = False): ...


class MqttSubscriber:
    def __init__(self, configuration: MqttConfiguration, adapter: MqttIngestionAdapter,
                 client_factory: Callable[[str], MqttClient] | None = None, *,
                 queue_size: int = 64, log_queue_size: int = 32,
                 log_mode: str = "summary", log_max_chars: int = 65536,
                 log_sink: Callable[[str], None] = print, max_payload_bytes: int = MAX_INGEST_HEX_BYTES,
                 lag_budget_ms: int = 1000):
        configuration.validate()
        if log_mode not in {"off", "summary", "full"}:
            raise ValueError("invalid MQTT log mode")
        if min(queue_size, log_queue_size, log_max_chars, max_payload_bytes, lag_budget_ms) < 1:
            raise ValueError("MQTT runtime bounds must be positive")
        self.configuration = configuration
        self.adapter = adapter
        self.log_mode = log_mode
        self.log_max_chars = log_max_chars
        self.log_sink = log_sink
        self.max_payload_bytes = max_payload_bytes
        self.lag_budget_ms = lag_budget_ms
        self._queue = queue.Queue(maxsize=queue_size)
        self._logs = queue.Queue(maxsize=log_queue_size)
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._logger_stop = threading.Event()
        self._worker = None
        self._logger = None
        self._network = None
        self._accepting = False
        self._connected = False
        self._subscribed = False
        self._network_running = False
        self._active_since = None
        self._log_active_since = None
        self._worker_error = None
        self._log_error = None
        self._network_error = None
        self._last_connect_reason = None
        self._last_disconnect_reason = None
        self._overflow = False
        self.accepted = self.duplicates = self.rejected = 0
        self.dropped_full = self.dropped_stopped = self.dropped_oversize = 0
        self.storage_errors = self.log_errors = self.log_dropped = 0
        self.connect_failures = self.disconnects = self.reconnects = 0
        self.callback_count = self.callback_max_ms = self.callback_last_ms = 0
        self.processing_last_ms = self.processing_max_ms = self.lag_last_ms = 0
        self._ever_connected = False
        if client_factory is None:
            client_factory = self._paho_factory
        self.client = client_factory(configuration.client_id)
        self.client.on_connect = self._on_connect
        self.client.on_connect_fail = self._on_connect_fail
        self.client.on_message = self._on_message
        self.client.on_disconnect = self._on_disconnect
        self.client.on_subscribe = self._on_subscribe
        if configuration.username:
            self.client.username_pw_set(configuration.username, configuration.password)
        if configuration.tls:
            self.client.tls_set()
        self.client.reconnect_delay_set(min_delay=1, max_delay=120)

    @staticmethod
    def _paho_factory(client_id: str) -> MqttClient:
        import paho.mqtt.client as mqtt
        return mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)

    def _on_connect(self, client, userdata, flags, reason_code, properties) -> None:
        with self._lock:
            self._last_connect_reason = str(reason_code)[:160]
            self._connected = reason_code == 0
            self._subscribed = False
            if not self._connected:
                self.connect_failures += 1
                self._network_error = "connect_failed"
                return
            self.reconnects += int(self._ever_connected)
            self._ever_connected = True
            self._network_error = None
        try:
            result = client.subscribe(self.adapter.subscriptions)
            if result is not None and result[0] != 0:
                raise RuntimeError("subscribe_failed")
        except Exception as exc:
            with self._lock:
                self._network_error = type(exc).__name__

    def _on_connect_fail(self, client, userdata) -> None:
        with self._lock:
            self._connected = self._subscribed = False
            self.connect_failures += 1
            self._network_error = "connection_attempt_failed"

    def _on_subscribe(self, client, userdata, mid, reason_codes, properties) -> None:
        # One SUBACK result for each requested stream.
        failed = len(reason_codes) != len(self.adapter.subscriptions) or any(getattr(code, "is_failure", False) or
                     (isinstance(code, int) and code >= 128) for code in reason_codes)
        with self._lock:
            self._subscribed = self._connected and not failed
            self._network_error = "subscribe_failed" if failed else None

    def _on_disconnect(self, client, userdata, disconnect_flags, reason_code, properties) -> None:
        with self._lock:
            self._connected = self._subscribed = False
            self.disconnects += 1
            self._last_disconnect_reason = str(reason_code)[:160]
            self._network_error = "disconnected" if not self._stop.is_set() else None

    def _on_message(self, client, userdata, message) -> None:
        start = time.monotonic()
        with self._lock:
            self.callback_count += 1
            if not self._accepting:
                self.dropped_stopped += 1
            elif self.adapter.stream(message.topic) is None:
                self.rejected += 1
            elif len(message.payload) > min(self.max_payload_bytes, self.adapter.payload_limit(message.topic)):
                self.dropped_oversize += 1
            else:
                item = (message.topic, bytes(message.payload), time.time_ns() // 1_000_000, start)
                try:
                    self._queue.put_nowait(item)
                    self._overflow = False
                except queue.Full:
                    self.dropped_full += 1
                    self._overflow = True
            self.callback_last_ms = (time.monotonic() - start) * 1000
            self.callback_max_ms = max(self.callback_max_ms, self.callback_last_ms)

    def start(self, *, network: bool = True) -> None:
        with self._lock:
            if self._stop.is_set():
                raise RuntimeError("stopped MQTT subscriber cannot be restarted")
            if self._worker is None:
                self._accepting = True
                self._worker = threading.Thread(target=self._work, name="mqtt-ingest", daemon=True)
                self._logger = threading.Thread(target=self._log, name="mqtt-log", daemon=True)
                self._worker.start()
                self._logger.start()
            if network and self._network is None:
                self._network = threading.Thread(target=self.run_forever, name="mqtt-network", daemon=True)
                self._network.start()

    def _enqueue_log(self, topic, outcome=None, error=None) -> None:
        if self.log_mode == "off":
            return
        try:
            self._logs.put_nowait((topic, outcome, error))
        except queue.Full:
            with self._lock:
                self.log_dropped += 1

    def _work(self) -> None:
        while not (self._stop.is_set() and self._queue.empty()):
            try:
                topic, payload, received_at_ms, enqueued = self._queue.get(timeout=0.05)
            except queue.Empty:
                continue
            start = time.monotonic()
            with self._lock:
                self._active_since = enqueued
                self.lag_last_ms = (start - enqueued) * 1000
            try:
                outcome = self.adapter.on_message_details(topic, payload, received_at_ms)
                with self._lock:
                    if outcome.result["status"] == "accepted":
                        self.accepted += 1
                    else:
                        self.duplicates += 1
                    self._worker_error = None
                if outcome.result["status"] == "accepted":
                    self._enqueue_log(topic, outcome=outcome)
            except (IngestionError, ValueError) as exc:
                with self._lock:
                    self.rejected += 1
                self._enqueue_log(topic, error=getattr(exc, "code", type(exc).__name__))
            except Exception as exc:
                with self._lock:
                    self.storage_errors += 1
                    self._worker_error = type(exc).__name__
                self._enqueue_log(topic, error=type(exc).__name__)
            finally:
                with self._lock:
                    self.processing_last_ms = (time.monotonic() - start) * 1000
                    self.processing_max_ms = max(self.processing_max_ms, self.processing_last_ms)
                    self._active_since = None
                self._queue.task_done()

    def _log(self) -> None:
        states = OrderedDict()
        while not (self._logger_stop.is_set() and self._logs.empty()):
            try:
                topic, outcome, error = self._logs.get(timeout=0.05)
            except queue.Empty:
                continue
            with self._lock:
                self._log_active_since = time.monotonic()
            try:
                if error is not None:
                    rendered = f"[MQTT REJECTED] topic={topic} error={error}"
                else:
                    result = outcome.result
                    rendered = (f"[MQTT RX] topic={topic} status={result['status']} "
                                f"device={result['device_id']} boot={result['boot_id']} "
                                f"trip={result['trip_number']} " +
                                (f"radio={result['diagnostic_id']}" if result.get("stream")=="radio_v1" else f"seq={result['sequence_number']}"))
                    if self.log_mode == "full" and not result.get("stream"):
                        identity = (result["device_id"], result["boot_id"], result["trip_number"])
                        previous = states.setdefault(identity, {})
                        states.move_to_end(identity)
                        if len(states) > 64:
                            states.popitem(last=False)
                        rendered += "\n" + format_v3_telemetry(
                            outcome.envelope, outcome.decoded,
                            self.adapter.service.dbc_decoder, previous)
                self.log_sink(rendered[:self.log_max_chars])
                with self._lock:
                    self._log_error = None
            except Exception as exc:
                with self._lock:
                    self.log_errors += 1
                    self._log_error = type(exc).__name__
            finally:
                with self._lock:
                    self._log_active_since = None
                self._logs.task_done()

    def run_forever(self) -> None:
        with self._lock:
            if self._stop.is_set():
                return
            self.start(network=False)
        with self._lock:
            if self._stop.is_set():
                return
            self._network_running = True
        try:
            self.client.connect_async(
                self.configuration.host, self.configuration.port, self.configuration.keepalive)
            self.client.loop_forever(retry_first_connection=True)
        except Exception as exc:
            with self._lock:
                self._network_error = type(exc).__name__
        finally:
            with self._lock:
                self._network_running = self._connected = self._subscribed = False

    def stop(self, timeout: float = 5.0) -> bool:
        deadline = time.monotonic() + timeout
        with self._lock:
            self._accepting = False
            self._stop.set()
        try:
            self.client.disconnect()
        except Exception as exc:
            with self._lock:
                self._network_error = type(exc).__name__
        for thread in (self._network, self._worker):
            if thread is not None:
                thread.join(max(0, deadline - time.monotonic()))
        worker_stopped = self._worker is None or not self._worker.is_alive()
        if worker_stopped:
            self._logger_stop.set()
            if self._logger is not None:
                self._logger.join(max(0, deadline - time.monotonic()))
        # Caller may close SQLite only when the ingestion worker has stopped.
        return worker_stopped

    def health(self) -> dict[str, object]:
        with self._lock:
            now = time.monotonic()
            with self._queue.mutex:
                oldest = self._queue.queue[0][3] if self._queue.queue else None
                queued = len(self._queue.queue)
            times = [stamp for stamp in (oldest, self._active_since) if stamp is not None]
            lag_ms = max(0, (now - min(times)) * 1000) if times else 0
            worker_alive = self._worker is not None and self._worker.is_alive()
            logger_alive = self._logger is not None and self._logger.is_alive()
            log_lag_ms = (now - self._log_active_since) * 1000 if self._log_active_since else 0
            healthy = (self._accepting and self._network_running and self._connected and
                       self._subscribed and worker_alive and not self._worker_error and
                       not self._network_error and not self._overflow and lag_ms <= self.lag_budget_ms)
            return {
                "enabled": True, "healthy": bool(healthy), "connected": self._connected,
                "subscribed": self._subscribed, "network_running": self._network_running,
                "worker_alive": worker_alive, "accepting": self._accepting,
                "logger_alive": logger_alive,
                "logging_healthy": logger_alive and not self._log_error and log_lag_ms <= self.lag_budget_ms,
                "log_active_ms": log_lag_ms,
                "queue_depth": queued, "queue_capacity": self._queue.maxsize,
                "log_queue_depth": self._logs.qsize(), "log_queue_capacity": self._logs.maxsize,
                "lag_ms": lag_ms, "lag_last_ms": self.lag_last_ms,
                "lag_budget_ms": self.lag_budget_ms,
                "accepted": self.accepted, "duplicates": self.duplicates, "rejected": self.rejected,
                "dropped_full": self.dropped_full, "dropped_stopped": self.dropped_stopped,
                "dropped_oversize": self.dropped_oversize, "storage_errors": self.storage_errors,
                "log_errors": self.log_errors, "log_dropped": self.log_dropped,
                "connect_failures": self.connect_failures, "disconnects": self.disconnects,
                "reconnects": self.reconnects, "worker_error": self._worker_error,
                "log_error": self._log_error, "network_error": self._network_error,
                "last_connect_reason": self._last_connect_reason,
                "last_disconnect_reason": self._last_disconnect_reason,
                "callback_count": self.callback_count, "callback_last_ms": self.callback_last_ms,
                "callback_max_ms": self.callback_max_ms, "processing_last_ms": self.processing_last_ms,
                "processing_max_ms": self.processing_max_ms,
            }
