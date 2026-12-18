"""Regenerate canonical artifacts in a temporary directory and detect drift."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]


def normalized(path):
    return path.read_bytes().replace(b"\r\n", b"\n")


def main():
    with tempfile.TemporaryDirectory(prefix="wave-generated-") as directory:
        output = Path(directory)
        environment = os.environ.copy()
        # Compare the canonical repository DBC, even if a developer configured
        # an alternate DBC for their local build.
        environment["DBC_PATH"] = str(ROOT / "dbc/psa_aee2010_r3.dbc")
        environment["DBC_OUTPUT_PATH"] = str(output / "DbcSignalRegistry.h")
        environment["VEHICLE_SIGNAL_CATALOG_OUTPUT_PATH"] = str(output / "VehicleSignalCatalog.h")
        pairs = [("DbcSignalRegistry.h", "deprecated/firmware/include/DbcSignalRegistry.h"),
                 ("VehicleSignalCatalog.h", "deprecated/firmware/include/VehicleSignalCatalog.h"),
                 ("telemetry.pb.h", "deprecated/firmware/lib/TelemetryProto/src/telemetry.pb.h"),
                 ("telemetry.pb.c", "deprecated/firmware/lib/TelemetryProto/src/telemetry.pb.c"),
                 ("nanopb_pb2.py", "backend/generated/nanopb_pb2.py"),
                 ("telemetry_pb2.py", "backend/generated/telemetry_pb2.py"),
                 ("telemetry_v3_golden.hex", "test/data/telemetry_v3_golden.hex"),
                 ("telemetry_v3_golden.json", "test/data/telemetry_v3_golden.json"),
                 ("dbc-signal-reference.csv", "docs/telemetry/dbc-signal-reference.csv"),
                 ("dbc-signal-reference.md", "docs/telemetry/dbc-signal-reference.md"),
                 ("radio_diagnostics.pb.h", "deprecated/firmware/lib/TelemetryProto/src/radio_diagnostics.pb.h"),
                 ("radio_diagnostics.pb.c", "deprecated/firmware/lib/TelemetryProto/src/radio_diagnostics.pb.c"),
                 ("radio_diagnostics_pb2.py", "backend/generated/radio_diagnostics_pb2.py"),
                 ("radio_v1_golden.hex", "test/data/radio_v1_golden.hex"),
                 ("radio_v1_golden.json", "test/data/radio_v1_golden.json"),
                 ("mobile_network.pb.h", "deprecated/firmware/lib/TelemetryProto/src/mobile_network.pb.h"),
                 ("mobile_network.pb.c", "deprecated/firmware/lib/TelemetryProto/src/mobile_network.pb.c"),
                 ("mobile_network_pb2.py", "backend/generated/mobile_network_pb2.py"),
                 ("device_health.pb.h", "deprecated/firmware/lib/TelemetryProto/src/device_health.pb.h"),
                 ("device_health.pb.c", "deprecated/firmware/lib/TelemetryProto/src/device_health.pb.c"),
                 ("device_health_pb2.py", "backend/generated/device_health_pb2.py"),
                 ("telemetry_v4_golden.hex", "test/data/telemetry_v4_golden.hex"),
                 ("telemetry_v4_golden.json", "test/data/telemetry_v4_golden.json")]
        for case in ("full", "absent", "maximum", "unverified"):
            for extension in ("hex", "json"):
                filename = f"radio_v2_{case}.{extension}"
                pairs.append((filename, f"test/data/{filename}"))
        for script in ("generate_dbc_registry.py", "generate_vehicle_signal_catalog.py",
                       "generate_nanopb.py", "generate_proto_python.py",
                       "generate_golden_payload.py", "generate_dbc_signal_reference.py",
                       "generate_radio_golden.py", "generate_mobile_network_golden.py", "generate_unified_golden.py"):
            args = [sys.executable, "-B", str(ROOT / "tools" / script)]
            if script not in ("generate_dbc_registry.py", "generate_vehicle_signal_catalog.py"):
                args.extend(["--output-dir", str(output)])
            subprocess.run(args, cwd=ROOT, env=environment, check=True)
        different = [target for generated, target in pairs
                     if normalized(output / generated) != normalized(ROOT / target)]
        if different:
            raise SystemExit("Generated artifacts differ: " + ", ".join(different))
        print(f"PASS: {len(pairs)} generated artifacts match the repository")


if __name__ == "__main__":
    main()
