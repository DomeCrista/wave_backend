from paho.mqtt.client import topic_matches_sub

from backend.ingest.decoder import decode_hex_envelope
from backend.ingest.service import IngestionService, IngestionOutcome


class MqttIngestionAdapter:
    """Route binary wave_test MQTT streams and legacy HEX transports."""

    def __init__(self, service: IngestionService, expected_topic: str):
        self.service = service
        self.expected_topic = expected_topic
        self.binary_transport = (expected_topic.startswith("wavecar/v1/devices/") and
                                 expected_topic.endswith("/telemetry"))
        self.radio_topic = (expected_topic.removesuffix("/telemetry") + "/diagnostics/radio"
                            if self.binary_transport else expected_topic + "/radio")
        self.subscriptions = [(expected_topic, 0), (self.radio_topic, 1 if self.binary_transport else 0)]
        self.driving_topic = 'wavecar/v1/devices/+/driving/events'
        self.subscriptions.append((self.driving_topic, 0))
        self.maneuver_topic = 'wavecar/v1/devices/+/driving/maneuvers'
        self.subscriptions.append((self.maneuver_topic, 0))

    def stream(self, topic: str) -> str | None:
        if topic_matches_sub(self.driving_topic, topic):
            return 'driving'
        if topic_matches_sub(self.maneuver_topic, topic):
            return 'maneuvers'
        if topic_matches_sub(self.expected_topic, topic):
            return "telemetry"
        if topic_matches_sub(self.radio_topic, topic):
            return "radio"
        return None

    def payload_limit(self, topic: str) -> int:
        if self.stream(topic) in ('driving', 'maneuvers'):
            return 1100
        from backend.core.config import MAX_INGEST_HEX_BYTES
        from backend.ingest.radio import MAX_RADIO_HEX_BYTES
        limit = MAX_RADIO_HEX_BYTES if self.stream(topic) == "radio" else MAX_INGEST_HEX_BYTES
        return limit // 2 if self.binary_transport else limit

    def on_message(self, topic: str, payload: bytes) -> dict[str, object]:
        return self.on_message_details(topic, payload).result

    def on_message_details(self, topic: str, payload: bytes,
                           received_at_ms: int | None = None) -> IngestionOutcome:
        stream = self.stream(topic)
        if stream is None:
            raise ValueError("unexpected MQTT topic")
        if len(payload) > self.payload_limit(topic):
            from backend.core.errors import IngestionError
            raise IngestionError("payload_too_large", "MQTT payload exceeds stream bound")
        if stream == 'driving':
            return self.service.ingest_driving_details(payload, received_at_ms, topic)
        if stream == 'maneuvers':
            return self.service.ingest_maneuver_details(payload, received_at_ms, topic)
        if self.binary_transport:
            payload = payload.hex().encode("ascii")
            if stream == "telemetry":
                envelope, _ = decode_hex_envelope(payload)
            else:
                from backend.ingest.radio import decode_radio
                envelope, _ = decode_radio(payload)
            if envelope.device_id != topic.split("/")[3]:
                raise ValueError("MQTT topic device does not match envelope device_id")
        if stream == "radio":
            return self.service.ingest_radio_details(payload, received_at_ms)
        return self.service.ingest_hex_details(payload, received_at_ms)
