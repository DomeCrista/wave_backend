import re
import math

from google.protobuf.message import DecodeError

from backend.core.config import MAX_INGEST_HEX_BYTES
from backend.core.errors import IngestionError
from backend.ingest.dbc_decoder import RAW_CAN_IDS
from backend.generated import telemetry_pb2
from backend.ingest.mobile_network_contract import validate_mobile_network
from backend.ingest.device_health import validate_device_health
from backend.ingest.battery import validate_battery

TelemetrySnapshot = telemetry_pb2.TelemetryEnvelope | telemetry_pb2.TelemetryEnvelopeV4 | telemetry_pb2.TelemetryEnvelopeV5


def parse_wire_envelope(raw: bytes) -> TelemetrySnapshot:
    """Dispatch by the shared version tag, retaining unknown fields for checks."""
    envelope = telemetry_pb2.TelemetryEnvelope.FromString(raw)
    if envelope.schema_version == 5:
        return telemetry_pb2.TelemetryEnvelopeV5.FromString(raw)
    if envelope.schema_version == 4:
        return telemetry_pb2.TelemetryEnvelopeV4.FromString(raw)
    return envelope


DEVICE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")


def decode_hex_envelope(payload: str | bytes) -> tuple[TelemetrySnapshot, bytes]:
    if not isinstance(payload, (str, bytes)):
        raise IngestionError("invalid_payload_type", "payload must be HEX text or bytes")
    if len(payload) > MAX_INGEST_HEX_BYTES:
        raise IngestionError("payload_too_large", "HEX payload exceeds 8192 characters/bytes")
    if isinstance(payload, bytes):
        try:
            payload = payload.decode("ascii")
        except UnicodeDecodeError as exc:
            raise IngestionError("invalid_hex", "payload must be ASCII hexadecimal") from exc
    if not payload.isascii():
        raise IngestionError("invalid_hex", "payload must be ASCII hexadecimal")
    payload = payload.strip()
    if not payload or len(payload) % 2 != 0:
        raise IngestionError("invalid_hex", "payload must contain an even number of hex digits")
    if re.fullmatch(r"[0-9A-Fa-f]+", payload) is None:
        raise IngestionError("invalid_hex", "payload contains non-hexadecimal characters")
    try:
        raw = bytes.fromhex(payload)
    except ValueError as exc:
        raise IngestionError("invalid_hex", "payload contains non-hexadecimal characters") from exc
    try:
        envelope = parse_wire_envelope(raw)
    except DecodeError as exc:
        raise IngestionError("invalid_protobuf", "payload is not a TelemetryEnvelope") from exc
    validate_envelope(envelope)
    known = type(envelope)()
    known.CopyFrom(envelope)
    known.DiscardUnknownFields()
    if known.SerializeToString(deterministic=True) != envelope.SerializeToString(deterministic=True):
        raise IngestionError("invalid_schema_payload", "current schema does not accept retired or unknown fields")
    return envelope, raw


def validate_envelope(envelope: TelemetrySnapshot) -> None:
    if not isinstance(envelope, (telemetry_pb2.TelemetryEnvelope, telemetry_pb2.TelemetryEnvelopeV4, telemetry_pb2.TelemetryEnvelopeV5)):
        raise IngestionError("invalid_envelope_type", "envelope must be a TelemetryEnvelope")
    if envelope.schema_version not in (3, 4, 5):
        raise IngestionError("unsupported_schema", f"schema_version {envelope.schema_version} is not supported")
    if type(envelope) is not {3: telemetry_pb2.TelemetryEnvelope, 4: telemetry_pb2.TelemetryEnvelopeV4, 5: telemetry_pb2.TelemetryEnvelopeV5}[envelope.schema_version]:
        raise IngestionError("invalid_schema_payload", "message type does not match schema version")
    if not DEVICE_ID_PATTERN.fullmatch(envelope.device_id):
        raise IngestionError("invalid_device_id", "device_id is missing or malformed")
    if envelope.boot_id == 0:
        raise IngestionError("invalid_boot_id", "boot_id must be non-zero")
    if envelope.utc_valid and envelope.utc_timestamp_ms == 0:
        raise IngestionError("invalid_utc", "utc_valid requires a non-zero UTC timestamp")
    if envelope.schema_version == 5:
        from backend.ingest.can_v5 import validate_v5
        validate_v5(envelope)
    else:
        raw_ids = tuple(frame.can_id for frame in envelope.raw_frames)
        if raw_ids != RAW_CAN_IDS:
            raise IngestionError("invalid_raw_frames", "snapshot requires all 20 raw CAN IDs in order")
        if any(
            (frame.observed and not 1 <= len(frame.data) <= 8) or
            (not frame.observed and bool(frame.data))
            for frame in envelope.raw_frames
        ):
            raise IngestionError("invalid_raw_frames", "observed raw frames require 1-8 data bytes; unobserved frames must be empty")

    for name, max_bytes in (("device_id", 31), ("vehicle_id", 31),
                            ("firmware_version", 23), ("dbc_sha256", 64)):
        value = getattr(envelope, name)
        if len(value.encode("utf-8")) > max_bytes or any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise IngestionError("invalid_string_field", f"{name} exceeds producer bounds or contains control characters")
    if envelope.dbc_sha256 and re.fullmatch(r"[0-9a-fA-F]{64}", envelope.dbc_sha256) is None:
        raise IngestionError("invalid_dbc_hash", "dbc_sha256 must be empty or a SHA-256 hex digest")
    if envelope.uptime_ms > 0x7FFFFFFFFFFFFFFF or (
            envelope.utc_valid and envelope.utc_timestamp_ms > 0x7FFFFFFFFFFFFFFF):
        raise IngestionError("invalid_timestamp", "persisted timestamps must fit SQLite signed 64-bit integers")
    if envelope.network_health.state not in telemetry_pb2.NetworkState.values():
        raise IngestionError("invalid_network_state", "unknown network state enum")
    gps = envelope.gps
    for name in ("latitude", "longitude", "altitude_m", "speed_kmh", "course_deg", "pdop", "hdop", "vdop"):
        if not math.isfinite(getattr(gps, name)):
            raise IngestionError("invalid_gps", f"GPS {name} must be finite")
    if not (-90 <= gps.latitude <= 90 and -180 <= gps.longitude <= 180 and
            0 <= gps.course_deg <= 360 and gps.speed_kmh >= 0 and
            gps.pdop >= 0 and gps.hdop >= 0 and gps.vdop >= 0):
        raise IngestionError("invalid_gps", "GPS coordinates, course, speed or DOP are outside valid ranges")
    extended_gps = any(field.number >= 16 for field, _ in gps.ListFields())
    if gps.fix_valid and (not extended_gps or gps.fix_mode_valid) and gps.fix_mode not in (2, 3):
        raise IngestionError("invalid_gps", "a valid GPS fix requires mode 2 or 3")
    if envelope.schema_version >= 4 and envelope.HasField("mobile_network"):
        try:
            validate_mobile_network(envelope.mobile_network, envelope.uptime_ms)
        except ValueError as exc:
            raise IngestionError("invalid_mobile_network", str(exc)) from exc
    if envelope.schema_version >= 5 and envelope.HasField("device_health"):
        try:
            validate_device_health(envelope.device_health, envelope.uptime_ms)
        except ValueError as exc:
            raise IngestionError("invalid_device_health", str(exc)) from exc
    if envelope.schema_version >= 4 and envelope.HasField("battery"):
        try:
            validate_battery(envelope.battery, envelope.uptime_ms)
        except ValueError as exc:
            raise IngestionError("invalid_battery", str(exc)) from exc
