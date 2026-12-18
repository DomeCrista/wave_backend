"""Driving v3 contract parity: vendored schema vs backend constants (and optionally the firmware repo).

Read-only. `python tools/check_driving_v3_parity.py [--firmware ../wave_test]` exits non-zero on drift.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def problems(firmware=None):
    from backend.driving import driving_v3_contract as contract
    pb = contract.pb
    found = []
    schema = ROOT / 'proto/driving_v3.proto'
    manifest = json.loads((ROOT / 'proto/driving-v3-source.json').read_text())
    if hashlib.sha256(schema.read_bytes()).hexdigest() != manifest['sha256']:
        found.append('vendored driving_v3.proto differs from its manifest')
    if firmware is not None:
        source = Path(firmware) / 'proto/driving_v3.proto'
        if not source.is_file():
            found.append('firmware schema not found: ' + str(source))
        elif source.read_bytes() != schema.read_bytes():
            found.append('vendored driving_v3.proto differs from the firmware schema')
    enums = {
        'ManeuverType': ({k: v for k, v in contract.TYPES.items()}, 'MANEUVER_TYPE_UNSPECIFIED'),
        'Severity': ({k: v for k, v in contract.SEVERITIES.items()}, 'SEVERITY_UNSPECIFIED')}
    for name, (expected, zero) in enums.items():
        actual = {v.number: v.name for v in pb.DESCRIPTOR.enum_types_by_name[name].values}
        if actual.pop(0, None) != zero:
            found.append(name + ': zero must be ' + zero)
        if actual != expected:
            found.append(name + ': backend constants differ from schema ' + str(actual))
    fields = pb.TraceChunk.DESCRIPTOR.fields_by_name
    for offset, (channel, _unit, _step) in enumerate(contract.TRACE_CHANNELS):
        field = fields.get(channel)
        if field is None or field.number != 6 + offset:
            found.append('trace channel ' + channel + ' is not tag ' + str(6 + offset))
    if fields['invalid_mask'].number != 15:
        found.append('invalid_mask must be tag 15')
    if contract.SCHEMA_VERSION != manifest['schema_version']:
        found.append('schema version differs from manifest')
    if contract.MAX_COMPONENTS != pb.ManeuverSummary.DESCRIPTOR.fields_by_name['components'].GetOptions().Extensions[
            __import__('backend.generated.nanopb_pb2', fromlist=['x']).nanopb].max_count:
        found.append('component bound differs from the nanopb max_count')
    return found


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--firmware', type=Path)
    result = problems(parser.parse_args().firmware)
    for line in result:
        print('DRIFT:', line)
    print('driving v3 parity:', 'FAILED' if result else 'ok')
    sys.exit(1 if result else 0)
