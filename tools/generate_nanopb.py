"""Generate legacy and unified telemetry Nanopb bindings from the canonical schema."""

import argparse
from pathlib import Path
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path,
                        default=ROOT / "deprecated" / "firmware" / "lib" / "TelemetryProto" / "src")
    args = parser.parse_args()
    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            sys.executable,
            "-m",
            "nanopb.generator.nanopb_generator",
            "-D",
            str(output_dir),
            "telemetry.proto",
            "radio_diagnostics.proto",
            "mobile_network.proto",
            "device_health.proto",
            "driving_events.proto",
        ],
        cwd=ROOT / "proto",
        check=True,
    )
    for generated in ("telemetry.pb.h", "telemetry.pb.c", "radio_diagnostics.pb.h", "radio_diagnostics.pb.c", "mobile_network.pb.h", "mobile_network.pb.c", "device_health.pb.h", "device_health.pb.c", "driving_events.pb.h", "driving_events.pb.c"):
        path = output_dir / generated
        path.write_bytes(path.read_bytes().replace(b"\r\n",b"\n").rstrip() + b"\n")


if __name__ == "__main__":
    main()
