import csv
from dataclasses import dataclass
import hashlib
import math
import os
from pathlib import Path

import cantools

from backend.generated import telemetry_pb2 as pb
from backend.ingest.signal_policy import is_integrity_field
from backend.ingest.vehicle_signal_extensions import apply_vehicle_extensions
from backend.core.paths import ROOT


RAW_CAN_IDS = (
    0x208, 0x2F5, 0x305, 0x30D, 0x348, 0x38D, 0x3AD, 0x3CD, 0x3F2,
    0x412, 0x50D, 0x552, 0x52E, 0x56E, 0x572, 0x588, 0x5B2, 0x612,
    0x452, 0x5F8,
)
SEMANTIC_SIGNAL_IDS = {
    "engine_rpm": pb.SIGNAL_ID_ENGINE_RPM,
    "vehicle_speed_kmh": pb.SIGNAL_ID_VEHICLE_SPEED_KMH,
    "throttle_position_pct": pb.SIGNAL_ID_THROTTLE_POSITION_PCT,
    "gear_position": pb.SIGNAL_ID_GEAR_POSITION,
    "accelerator_pedal_pct": pb.SIGNAL_ID_ACCELERATOR_PEDAL_PCT,
}
# Shared fallback; CSV timing and DBC period comments are not on-vehicle evidence.
STALE_AFTER_MS = 2000


@dataclass(frozen=True)
class DecodedDbcMeasurement:
    can_id: int
    signal_name: str
    unit: str
    value: float
    quality: int
    age_ms: int


@dataclass(frozen=True)
class DbcFrameDiagnostic:
    can_id: int
    actual_dlc: int
    expected_dlc: int | None
    status: str


@dataclass(frozen=True)
class DbcDecodeResult:
    measurements: tuple[DecodedDbcMeasurement, ...]
    semantic_measurements: tuple[pb.Measurement, ...]
    dbc_sha256: str
    diagnostics: tuple[DbcFrameDiagnostic, ...] = ()

    def diagnostics_dict(self) -> dict[str, object]:
        # Per-call counters: no growing global map or device/ID cardinality.
        statuses = ("decoded", "trailing_bytes", "short_dlc", "unknown_id",
                    "decode_failed", "invalid_dlc", "invalid_dbc_layout")
        return {
            "counts": {status: sum(item.status == status for item in self.diagnostics)
                       for status in statuses},
            "frames": [
                {"can_id": item.can_id, "actual_dlc": item.actual_dlc,
                 "expected_dlc": item.expected_dlc, "status": item.status}
                for item in self.diagnostics
            ],
        }


class DbcRawDecoder:
    def __init__(self, dbc_path: str | Path | None = None,
                 catalog_path: str | Path | None = None,
                 include_vehicle_extensions: bool = True):
        configured_path = dbc_path or os.getenv("TELEMETRY_DBC_PATH")
        self.dbc_path = Path(configured_path) if configured_path else ROOT / "dbc" / "psa_aee2010_r3.dbc"
        self.catalog_path = Path(catalog_path) if catalog_path else ROOT / "config" / "telemetry-signals.csv"
        source_bytes = self.dbc_path.read_bytes()
        self.dbc_sha256 = hashlib.sha256(source_bytes).hexdigest()
        source = source_bytes.decode("utf-8")
        parse_source = source.replace("0_COUNTER", "S_0_COUNTER").replace("0_CHECKSUM", "S_0_CHECKSUM")
        database = cantools.database.load_string(
            parse_source, database_format="dbc", strict=False)
        self.messages = {
            message.frame_id: message
            for message in database.messages
            if not message.is_extended_frame
        }
        if include_vehicle_extensions:
            apply_vehicle_extensions(self.messages, self.dbc_sha256)
        self.extended_messages = {message.frame_id: message for message in database.messages
                                  if message.is_extended_frame}
        self.semantic_mappings = self._load_semantic_mappings()
        self.display_metadata = self._load_display_metadata()
        self.invalid_layout_ids = {
            can_id for can_id, message in self.messages.items()
            if not 1 <= message.length <= 8 or any(
                signal.start < 0 or signal.length <= 0 or
                self._signal_end_bit(signal) > message.length * 8
                for signal in message.signals)
        }

    @staticmethod
    def _signal_end_bit(signal) -> int:
        # DBC Motorola start uses sawtooth numbering; convert to MSB-first offset.
        start = (signal.start if signal.byte_order == "little_endian" else
                 (signal.start // 8) * 8 + 7 - signal.start % 8)
        return start + signal.length

    def _load_semantic_mappings(self) -> dict[tuple[int, str], int]:
        mappings = {}
        active_ids = set()
        with self.catalog_path.open(newline="", encoding="utf-8") as stream:
            for row in csv.DictReader(stream):
                if row["status"] != "verified" or row["target"] == "none":
                    continue
                signal_id = SEMANTIC_SIGNAL_IDS.get(row["target"])
                if signal_id is not None:
                    if signal_id in active_ids:
                        raise ValueError(f"Duplicate active semantic ID: {signal_id}")
                    active_ids.add(signal_id)
                    mappings[(int(row["can_id"], 0), row["dbc_signal"])] = signal_id
        return mappings

    def _load_display_metadata(self) -> dict[tuple[int, str], dict[str, str]]:
        reference_path = ROOT / "docs" / "telemetry" / "dbc-signal-reference.csv"
        if not reference_path.exists():
            return {}
        metadata = {}
        with reference_path.open(newline="", encoding="utf-8-sig") as stream:
            for row in csv.DictReader(stream):
                if row["dbc_sha256"] != self.dbc_sha256:
                    continue
                metadata[(int(row["can_id_decimal"]), row["signal_name"])] = row
        return metadata

    def decode(self, raw_frames) -> DbcDecodeResult:
        measurements = []
        semantic_by_id = {}
        diagnostics = []
        for frame in raw_frames:
            if not frame.observed or getattr(frame, "rtr", False):
                continue
            extended = getattr(frame, "extended", False)
            message = (self.extended_messages if extended else self.messages).get(frame.can_id)
            data = bytes(frame.data)
            expected = None if message is None else message.length
            def record(status):
                diagnostics.append(DbcFrameDiagnostic(frame.can_id, len(data), expected, status))
            if not 1 <= len(data) <= 8:
                record("invalid_dlc")
                continue
            if message is None:
                record("unknown_id")
                continue
            if len(data) < message.length:
                record("short_dlc")
                continue
            if (not extended and frame.can_id in self.invalid_layout_ids) or (extended and not 1 <= message.length <= 8):
                record("invalid_dbc_layout")
                continue
            try:
                values = message.decode(data[:message.length], decode_choices=False,
                                        scaling=True, allow_truncated=False, allow_excess=False)
            except (ValueError, cantools.database.errors.DecodeError):
                record("decode_failed")
                continue
            record("trailing_bytes" if len(data) > message.length else "decoded")

            for signal in message.signals:
                signal_name = self._original_signal_name(signal.name)
                if is_integrity_field(signal_name, signal.comment or ""):
                    continue
                value = values.get(signal.name)
                if value is None:
                    continue
                physical_value = float(value)
                if not math.isfinite(physical_value):
                    continue
                in_range = (
                    signal.minimum is None or signal.maximum is None or
                    signal.minimum >= signal.maximum or
                    signal.minimum <= physical_value <= signal.maximum
                )
                quality = (
                    pb.QUALITY_OUT_OF_RANGE if not in_range else
                    pb.QUALITY_STALE if frame.age_ms >= STALE_AFTER_MS else
                    pb.QUALITY_VALID
                )
                measurements.append(DecodedDbcMeasurement(
                    (frame.can_id | (0x80000000 if extended else 0)), signal_name, signal.unit or "", physical_value,
                    quality, frame.age_ms))
                signal_id = None if extended else self.semantic_mappings.get((frame.can_id, signal_name))
                if signal_id is not None:
                    semantic_by_id[signal_id] = pb.Measurement(
                        signal_id=signal_id,
                        value=physical_value,
                        quality=quality,
                        source=pb.SOURCE_DBC,
                        age_ms=frame.age_ms,
                    )

        return DbcDecodeResult(
            tuple(measurements),
            tuple(semantic_by_id[key] for key in sorted(semantic_by_id)),
            self.dbc_sha256,
            tuple(diagnostics),
        )

    @staticmethod
    def _original_signal_name(name: str) -> str:
        return {"S_0_COUNTER": "0_COUNTER", "S_0_CHECKSUM": "0_CHECKSUM"}.get(name, name)
