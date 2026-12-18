#!/usr/bin/env python3
import csv
import os
import re
from pathlib import Path

try:
    Import('env')
    root = Path(env.subst('$PROJECT_DIR')).resolve()
except (NameError, AttributeError):
    root = Path(__file__).resolve().parents[1]

catalog_path = root / 'config' / 'telemetry-signals.csv'
registry_path = root / 'deprecated' / 'firmware' / 'include' / 'DbcSignalRegistry.h'
configured_output = os.environ.get('VEHICLE_SIGNAL_CATALOG_OUTPUT_PATH')
out_path = Path(configured_output).expanduser() if configured_output else root / 'deprecated' / 'firmware' / 'include' / 'VehicleSignalCatalog.h'

registry_pattern = re.compile(
    r'\{"(?P<name>[^"]+)",\s*0x(?P<can_id>[0-9A-Fa-f]+)u,\s*'
    r'\d+u,\s*\d+u,\s*(?:true|false),\s*(?:true|false),\s*'
    r'[-+0-9.eE]+f,\s*[-+0-9.eE]+f,\s*\d+u,\s*'
    r'[-+0-9.eE]+f,\s*[-+0-9.eE]+f,\s*"(?P<unit>[^"]*)"\},'
)

registry = []
for index, match in enumerate(registry_pattern.finditer(registry_path.read_text(encoding='utf-8'))):
    registry.append({
        'index': index,
        'name': match.group('name'),
        'can_id': int(match.group('can_id'), 16),
        'unit': match.group('unit'),
    })
registry_by_key = {(entry['can_id'], entry['name']): entry for entry in registry}

valid_statuses = {'observed', 'verified', 'unobserved'}
valid_targets = {
    'none',
    'engine_rpm',
    'vehicle_speed_kmh',
    'throttle_position_pct',
    'gear_position',
    'accelerator_pedal_pct',
}

with catalog_path.open(newline='', encoding='utf-8') as stream:
    rows = list(csv.DictReader(stream))

if not 15 <= len(rows) <= 30:
    raise ValueError(f'Telemetry catalog must contain 15-30 candidates, found {len(rows)}')

resolved = []
seen = set()
active_targets = set()
for row in rows:
    can_id = int(row['can_id'], 0)
    key = (can_id, row['dbc_signal'])
    if key in seen:
        raise ValueError(f'Duplicate telemetry catalog entry: {key}')
    seen.add(key)

    descriptor = registry_by_key.get(key)
    if descriptor is None:
        raise ValueError(f'Telemetry catalog signal not found in generated DBC registry: {key}')
    if row['unit'] != descriptor['unit']:
        raise ValueError(
            f'Unit mismatch for {key}: catalog={row["unit"]!r}, DBC={descriptor["unit"]!r}'
        )
    if row['status'] not in valid_statuses:
        raise ValueError(f'Invalid status for {key}: {row["status"]!r}')
    if row['target'] not in valid_targets:
        raise ValueError(f'Invalid target for {key}: {row["target"]!r}')
    if row['target'] != 'none' and row['status'] != 'verified':
        raise ValueError(f'Enabled mapping must be verified: {key}')
    if row['target'] != 'none':
        if row['target'] in active_targets:
            raise ValueError(f'Duplicate active semantic target: {row["target"]}')
        active_targets.add(row['target'])

    resolved.append({**row, **descriptor})

resolved.sort(key=lambda entry: entry['index'])


def cpp_string(value):
    return value.replace('\\', '\\\\').replace('"', '\\"')


out = [
    '#pragma once',
    '',
    '#include <VehicleSignalTypes.h>',
    '',
    'static constexpr uint32_t g_vehicle_signal_catalog_version = 2u;',
    '',
    'static constexpr VehicleSignalCatalogEntry g_vehicle_signal_catalog[] = {',
]

for entry in resolved:
    out.append(
        f'    {{{entry["index"]}u, 0x{entry["can_id"]:03X}u, '
        f'"{cpp_string(entry["name"])}", "{cpp_string(entry["unit"])}", '
        f'"{cpp_string(entry["semantic_key"])}", '
        f'VehicleSignalStatus::{entry["status"]}, '
        f'VehicleSignalTarget::{entry["target"]}}},'
    )

out.extend([
    '};',
    '',
    'static constexpr size_t g_vehicle_signal_catalog_count =',
    '    sizeof(g_vehicle_signal_catalog) / sizeof(g_vehicle_signal_catalog[0]);',
    '',
])

out_path.parent.mkdir(parents=True, exist_ok=True)
out_path.write_text('\n'.join(out), encoding='utf-8')
print(f'Generated {out_path} with {len(resolved)} telemetry signal candidates')
