#!/usr/bin/env python3
import os
import re
import hashlib
import math
from pathlib import Path

try:
    Import('env')
    root = Path(env.subst('$PROJECT_DIR')).resolve()
except (NameError, AttributeError):
    root = Path(__file__).resolve().parents[1]

candidate_names = [
    'psa_aee2010_r3.dbc',
    'aee2010_r3.dbc',
    'vehicle.dbc',
]

candidate_paths = []
configured_dbc = os.environ.get('DBC_PATH')
if configured_dbc:
    candidate_paths.append(Path(configured_dbc).expanduser())

for name in candidate_names:
    candidate_paths.append(root / 'dbc' / name)
    candidate_paths.append(root / name)

for child in (root / 'dbc').glob('*.dbc'):
    candidate_paths.append(child)

dbc_path = next((p for p in candidate_paths if p and p.exists() and p.is_file()), None)
configured_output = os.environ.get('DBC_OUTPUT_PATH')
out_path = Path(configured_output).expanduser() if configured_output else root / 'deprecated' / 'firmware' / 'include' / 'DbcSignalRegistry.h'

if dbc_path is None:
    search_hint = ' or set DBC_PATH to an external .dbc file.'
    raise FileNotFoundError(
        f'Missing DBC file in the project. Expected a .dbc file under {root / "dbc"}{search_hint}'
    )

source_bytes = dbc_path.read_bytes()
source_hash = hashlib.sha256(source_bytes).hexdigest()
text = source_bytes.decode('utf-8', errors='ignore').splitlines()
current_message = None
entries = []

message_pattern = re.compile(r'BO_\s+(\d+)\s+(\S+)\s*:\s*(\d+)')
signal_pattern = re.compile(
    r'SG_\s+(\S+)(?:\s+(?:M|m\d+M?))?\s*:\s*'
    r'(\d+)\|(\d+)@([01])([+-])\s*'
    r'\(\s*([^,]+)\s*,\s*([^\)]+)\)\s*'
    r'\[\s*([^|]+)\|\s*([^\]]+)\]\s*"([^"]*)"'
)

for line in text:
    stripped = line.strip()
    if stripped.startswith('BO_'):
        m = message_pattern.match(stripped)
        if m:
            raw_can_id = int(m.group(1))
            is_extended = (raw_can_id & 0x80000000) != 0
            can_id = raw_can_id & 0x1FFFFFFF if is_extended else raw_can_id
            current_message = {
                'raw_can_id': raw_can_id,
                'can_id': can_id,
                'name': m.group(2),
                'dlc': int(m.group(3)),
                'extended': is_extended,
            }
        else:
            current_message = None
        continue

    if not stripped.startswith('SG_') or current_message is None:
        continue

    m = signal_pattern.match(stripped)
    if not m:
        continue

    name, start, length, byte_order, sign, scale, offset, minimum, maximum, unit = m.groups()
    start_bit = int(start)
    bit_len = int(length)
    # DBC @1 is Intel/little-endian; @0 is Motorola/big-endian.
    little_endian = (byte_order == '1')
    signed_value = (sign == '-')
    try:
        scale_f = float(scale)
        offset_f = float(offset)
        minimum_f = float(minimum)
        maximum_f = float(maximum)
    except ValueError:
        continue

    if not all(math.isfinite(value) for value in (scale_f, offset_f, minimum_f, maximum_f)):
        continue

    entries.append({
        'source_order': len(entries),
        'name': name,
        'raw_can_id': current_message['raw_can_id'],
        'can_id': current_message['can_id'],
        'message_dlc': current_message['dlc'],
        'extended': current_message['extended'],
        'start_bit': start_bit,
        'length': bit_len,
        'little_endian': little_endian,
        'signed_value': signed_value,
        'scale': scale_f,
        'offset': offset_f,
        'minimum': minimum_f,
        'maximum': maximum_f,
        'unit': unit,
    })

filtered = []
seen = set()
for entry in entries:
    if entry['message_dlc'] <= 0:
        continue
    if entry['length'] <= 0 or entry['length'] > 32:
        continue
    if entry['start_bit'] >= entry['message_dlc'] * 8:
        continue
    key = (entry['name'], entry['can_id'])
    if key in seen:
        continue
    seen.add(key)
    filtered.append(entry)

filtered.sort(key=lambda entry: (entry['can_id'], entry['source_order']))

indexed_messages = []
first_signal_index = 0
while first_signal_index < len(filtered):
    first = filtered[first_signal_index]
    end_signal_index = first_signal_index + 1
    while end_signal_index < len(filtered) and filtered[end_signal_index]['can_id'] == first['can_id']:
        end_signal_index += 1
    indexed_messages.append({
        'can_id': first['can_id'],
        'dlc': first['message_dlc'],
        'extended': first['extended'],
        'first_signal_index': first_signal_index,
        'signal_count': end_signal_index - first_signal_index,
    })
    first_signal_index = end_signal_index


def cpp_string(value):
    return value.replace('\\', '\\\\').replace('"', '\\"')


def cpp_float(value):
    formatted = format(value, '.9g')
    if 'e' not in formatted.lower() and '.' not in formatted:
        formatted += '.0'
    return formatted + 'f'

out = [
    '#pragma once',
    '',
    '#include <DbcTypes.h>',
    '',
    'static constexpr uint32_t g_dbc_registry_format_version = 1u;',
    f'static constexpr const char g_dbc_source_sha256[] = "{source_hash}";',
    '',
    'static constexpr DbcSignalDescriptor g_dbc_signal_registry[] = {',
]

for entry in filtered:
    line = (
        '    {"' + cpp_string(entry['name']) + '", '
        + f'0x{entry["can_id"]:03X}u, '
        + f'{entry["start_bit"]}u, '
        + f'{entry["length"]}u, '
        + ('true' if entry['little_endian'] else 'false') + ', '
        + ('true' if entry['signed_value'] else 'false') + ', '
        + cpp_float(entry['scale']) + ', '
        + cpp_float(entry['offset']) + ', '
        + f'{entry["message_dlc"]}u, '
        + cpp_float(entry['minimum']) + ', '
        + cpp_float(entry['maximum']) + ', '
        + '"' + cpp_string(entry['unit']) + '"},'
    )
    out.append(line)

out.extend([
    '};',
    '',
    'static constexpr size_t g_dbc_signal_registry_count =',
    '    sizeof(g_dbc_signal_registry) / sizeof(g_dbc_signal_registry[0]);',
    '',
    'static constexpr DbcMessageDescriptor g_dbc_message_registry[] = {',
])

for message in indexed_messages:
    out.append(
        f'    {{0x{message["can_id"]:03X}u, '
        f'{message["first_signal_index"]}u, '
        f'{message["signal_count"]}u, '
        f'{message["dlc"]}u, '
        + ('true' if message['extended'] else 'false') + '},'
    )

out.extend([
    '};',
    '',
    'static constexpr size_t g_dbc_message_registry_count =',
    '    sizeof(g_dbc_message_registry) / sizeof(g_dbc_message_registry[0]);',
    '',
])

out_path.parent.mkdir(parents=True, exist_ok=True)
out_path.write_text('\n'.join(out), encoding='utf-8')
print(
    f'Generated {out_path} with {len(filtered)} signals, '
    f'{len(indexed_messages)} messages, DBC sha256={source_hash}'
)
