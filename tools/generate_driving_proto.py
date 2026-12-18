"""Vendor the verified firmware schemas (v1 events, v3 maneuvers) and generate their Python bindings.

Uses protoc on PATH (tested 30.0), nanopb 0.4.9.1 options, protobuf 7.36.2.
No runtime dependency on the sibling repository. --check verifies pinned inputs
and reproducible output; --firmware explicitly updates the vendored schema(s).
"""
import argparse
import importlib.util
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]

# (proto name, manifest file, wire schema_version, transport note, verified on)
SCHEMAS = (
    ('driving_events', 'driving-source.json', 1, 'QoS0 RAM/PSRAM', '2026-11-01'),
    ('driving_v3', 'driving-v3-source.json', 3, 'QoS0 RAM/PSRAM, topic driving/maneuvers', '2026-11-04'),
)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--firmware', type=Path)
    p.add_argument('--check', action='store_true')
    p.add_argument('--only', choices=[s[0] for s in SCHEMAS],
                   help='limit the firmware copy and the generation to one schema')
    args = p.parse_args()
    compiler = shutil.which('protoc') or 'protoc'
    if subprocess.check_output([compiler, '--version'], text=True).strip() != 'libprotoc 30.0':
        raise RuntimeError('reproducible driving generation requires protoc 30.0')
    if importlib.util.find_spec('nanopb'):
        import nanopb
        options = Path(nanopb.__file__).parent / 'generator/proto'
    else:
        options = ROOT / '.pio/libdeps/esp32-s3-devkitc-1/Nanopb/generator/proto'
    for name, manifest_name, version, transport, verified in SCHEMAS:
        if args.only and args.only != name:
            continue
        schema = ROOT / 'proto' / (name + '.proto')
        manifest = ROOT / 'proto' / manifest_name
        if args.firmware:
            raw = (args.firmware / 'proto' / (name + '.proto')).read_bytes()
            schema.write_bytes(raw)
            manifest.write_text(json.dumps({'source': 'wave_test/proto/' + name + '.proto',
                'sha256': hashlib.sha256(raw).hexdigest(), 'schema_version': version,
                'transport': transport, 'verified_on': verified}, indent=2) + '\n')
        assert hashlib.sha256(schema.read_bytes()).hexdigest() == json.loads(manifest.read_text())['sha256'], name
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([compiler, '-I' + str(ROOT / 'proto'),
                            '-I' + str(options), '--python_out=' + tmp, str(schema)], check=True)
            content = (Path(tmp) / (name + '_pb2.py')).read_text().replace(
                'import nanopb_pb2 as', 'from . import nanopb_pb2 as')
            target = ROOT / 'backend/generated' / (name + '_pb2.py')
            if args.check:
                assert target.read_text() == content, 'stale binding: ' + name
            else:
                target.write_text(content, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
