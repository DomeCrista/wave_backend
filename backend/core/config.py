from dataclasses import dataclass
import os
import math


MAX_INGEST_HEX_BYTES = 8192


@dataclass(frozen=True)
class HttpRequestLimits:
    body_timeout_s: float = 5.0
    header_timeout_s: float = 5.0
    rename_max_bytes: int = 4096

    def validate(self) -> None:
        if any(isinstance(value, bool) or not isinstance(value, (int, float)) or
               not math.isfinite(value) or value <= 0 for value in
               (self.body_timeout_s, self.header_timeout_s)):
            raise ValueError("HTTP timeouts must be finite and positive")
        if type(self.rename_max_bytes) is not int or not 1 <= self.rename_max_bytes <= 4096:
            raise ValueError("rename body bound must be between 1 and 4096 bytes")


@dataclass(frozen=True)
class MqttConfiguration:
    host: str
    port: int
    topic: str
    client_id: str
    username: str | None = None
    password: str | None = None
    tls: bool = False
    keepalive: int = 60

    @classmethod
    def from_environment(cls) -> "MqttConfiguration":
        host = os.getenv("TELEMETRY_MQTT_HOST", "broker.hivemq.com").strip()
        topic = os.getenv("TELEMETRY_MQTT_TOPIC", "wavecar/v1/devices/+/telemetry").strip()
        client_id = os.getenv("TELEMETRY_MQTT_CLIENT_ID", "wave-backend-local").strip()
        try:
            port = int(os.getenv("TELEMETRY_MQTT_PORT", "1883"))
        except ValueError as exc:
            raise ValueError("TELEMETRY_MQTT_PORT must be an integer") from exc
        tls_text = os.getenv("TELEMETRY_MQTT_TLS", "false").lower()
        if tls_text not in {"0", "1", "false", "true", "no", "yes"}:
            raise ValueError("TELEMETRY_MQTT_TLS must be a boolean")
        tls = tls_text in {"1", "true", "yes"}
        configuration = cls(
            host=host, port=port, topic=topic, client_id=client_id,
            username=os.getenv("TELEMETRY_MQTT_USERNAME"),
            password=os.getenv("TELEMETRY_MQTT_PASSWORD"), tls=tls)
        configuration.validate()
        return configuration

    def validate(self) -> None:
        if not self.host or not self.topic or not self.client_id:
            raise ValueError("MQTT host, topic and client ID are required")
        if not 1 <= self.port <= 65535:
            raise ValueError("MQTT port must be between 1 and 65535")
        if self.password and not self.username:
            raise ValueError("MQTT password requires a username")
        if not 1 <= self.keepalive <= 3600:
            raise ValueError("MQTT keepalive must be between 1 and 3600 seconds")
