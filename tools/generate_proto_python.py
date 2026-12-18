"""Generate the Python reference decoder used by backend contract tests."""

from pathlib import Path
import argparse
import subprocess
import sys
import importlib.util
import shutil


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "backend" / "generated"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT)
    output = parser.parse_args().output_dir.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if importlib.util.find_spec("nanopb"):
        import nanopb
        nanopb_proto = Path(nanopb.__file__).parent / "generator" / "proto"
    else:
        nanopb_proto = ROOT / ".pio/libdeps/esp32-s3-devkitc-1/Nanopb/generator/proto"
    compiler = ([sys.executable, "-m", "grpc_tools.protoc"]
                if importlib.util.find_spec("grpc_tools") else [shutil.which("protoc") or "protoc"])
    subprocess.run(
        [
            *compiler,
            f"-I{ROOT / 'proto'}", f"-I{nanopb_proto}",
            f"--python_out={output}",
            str(nanopb_proto / "nanopb.proto"),
            str(ROOT / "proto" / "telemetry.proto"),
            str(ROOT / "proto" / "radio_diagnostics.proto"),
            str(ROOT / "proto" / "mobile_network.proto"),
            str(ROOT / "proto" / "device_health.proto"),
        ],
        check=True,
    )

    # Project schemas import one another; use package-relative Python imports.
    for filename in ("telemetry_pb2.py", "mobile_network_pb2.py", "device_health_pb2.py"):
        binding = output / filename
        content = binding.read_text()
        for module in ("mobile_network_pb2", "radio_diagnostics_pb2", "device_health_pb2"):
            content = content.replace(f"import {module} as", f"from . import {module} as")
        binding.write_text(content)



if __name__ == "__main__":
    main()
