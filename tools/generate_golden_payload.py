"""Create only the deterministic current telemetry-v3 golden fixture."""
from pathlib import Path
import sys
import argparse
from google.protobuf.json_format import MessageToJson

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.generated import telemetry_pb2 as pb
from backend.ingest.dbc_decoder import RAW_CAN_IDS


def build_envelope():
    envelope = pb.TelemetryEnvelope(
        schema_version=3, device_id="esp32s3_telem_001", boot_id=0x0102030405060708,
        sequence_number=42, uptime_ms=123456, firmware_version="0.1.0-dev",
        gps=pb.GpsData(latitude=45.5, longitude=9.25, sats_total=8, fix_mode=2, fix_valid=True),
        can_health=pb.CanHealth(frames_received=1000, read_errors=2, queue_high_watermark=7),
        network_health=pb.NetworkHealth(
            state=pb.NETWORK_STATE_PUBLISH, action_attempts=20, action_failures=3,
            publish_attempts=10, publish_failures=1,
            last_publish_uptime_ms=120000, last_publish_latency_ms=45),
    )
    samples = {0x208: (bytes.fromhex("1a90310000000000"), 100),
               0x30D: (bytes(8), 2500),
               0x56E: (bytes.fromhex("9c200002000000"), 200)}
    for can_id in RAW_CAN_IDS:
        data, age = samples.get(can_id, (b"", 0xFFFFFFFF))
        envelope.raw_frames.add(can_id=can_id, data=data, age_ms=age, observed=bool(data))
    return envelope


def main():
    envelope = build_envelope()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "test/data")
    directory = parser.parse_args().output_dir
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "telemetry_v3_golden.hex").write_text(
        envelope.SerializeToString(deterministic=True).hex().upper() + "\n", encoding="ascii")
    (directory / "telemetry_v3_golden.json").write_text(
        MessageToJson(envelope, preserving_proto_field_name=True, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
