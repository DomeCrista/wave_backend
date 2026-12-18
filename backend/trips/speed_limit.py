"""Speed limit read by the front camera (WI-173, reverse engineering in docs/analysis/speed-limit-camera-re.md).

Pure decoders of four passive HS1 frames, outside the repo DBC (its hash guards the vehicle extensions, KNOWN_ISSUES B0).
Layouts from PSA-RE (AEE2010.full, HS.HS1, bits counted from 1) checked on the real bytes of the analysis copy (20 boots,
2026-10-30..11-05) and of a production copy (57 boots, 2026-11-09..11-30):

- 0x5F2 FRONT_CAMERA_INFO: byte 3 = limit read by the camera (km/h), byte 4 = sign type + robustness, byte 5 = distance
  since the last speed sign (x20 m). This is the field to use: values 10..90 in steps of 10, same sequence on the same
  road across trips **[C]**; 80 % agreement with OSM `maxspeed` (96 % on the analysis copy, mostly one road at 90), the
  misses being low limits latched on fast roads until the next sign. Same value as the instrument cluster: [V].
- 0x59E TRAFFIC_SIGN_RECOGNITION_DATA: raw detections (class id + position). The id is a sign class, not a speed: one id is
  followed by different limits, so ids are returned as they are **[V]**.
- 0x596 CAMERA_LANE_TRACKING_DATA_5: conditional limit and implicit limit events per PSA-RE; on this car byte 1 rarely
  matches 0x5F2 and the context is always "unspecified" [V]; only bytes 1-4 are known.
- 0x5DE NAV_ROAD_CONTEXT_INFO_2: country, distance to the next junction and speed camera, road type, built-up area
  (navigation map; no map speed limit).

The backend sees about one snapshot per second and, in PARTIAL snapshot mode, 0x5F2 only when it changes: callers keep the
last payload. Nothing here scores or stores anything (phase 2).
"""
from __future__ import annotations

NO_VALUE, FAULT = 0xFE, 0xFF
SIGN_TYPES = ('zone', 'end', 'invalid', 'undefined')     # 0x5F2 byte 4 bits 7-6 (PSA-RE SPEED_SIGN_TYPE; 3 is not in PSA-RE)
DISTANCE_STEP_M = 20                                     # 0x5F2 byte 5 and 0x596 robustness distances, verified on wheel distance
LIMIT_RANGE_KMH = (5, 250)

SUPPLEMENTARY_PANELS = ('none', 'unknown', 'time', 'distance_arrow', 'distance', 'remind', None, None)
CONDITIONAL_CONTEXTS = {1: 'trailer', 2: 'rain', 3: 'snow', 4: 'school', 5: 'hours', 6: 'noise', 7: 'length', 14: 'unspecified'}
IMPLICIT_EVENTS = {1: 'shared_zone_entry', 2: 'shared_zone_exit', 3: 'town_entry', 4: 'town_exit',
                   5: 'motorway_entry', 6: 'motorway_exit', 7: 'motorway_entry', 8: 'motorway_exit'}
ROAD_TYPES = {0: 'unknown', 1: 'freeway', 2: 'dual_carriageway', 3: 'single_carriageway', 4: 'roundabout', 5: 'traffic_square',
              6: 'parallel_road', 7: 'motorway_ramp', 8: 'ramp', 9: 'service_road', 10: 'car_park_access',
              11: 'service_station_access', 12: 'pedestrian_zone'}
BUILT_UP = ('outside', 'inside', 'unknown', 'invalid')


def decode_5f2(data):
    """0x5F2 speed-sign fields, or None when the payload is too short.

    state: 'limit' (a number is shown), 'end' (end-of-limit sign read, no number), 'none' (nothing read yet), 'fault' (255:
    camera unavailable, byte 4 low bits 5)."""
    if data is None or len(data) < 5:
        return None
    raw, flags, step = data[2], data[3], data[4]
    sign = SIGN_TYPES[flags >> 6]
    if raw == FAULT:
        state = 'fault'
    elif raw == NO_VALUE:
        state = 'end' if sign == 'end' else 'none'
    elif sign == 'zone' and LIMIT_RANGE_KMH[0] <= raw <= LIMIT_RANGE_KMH[1]:
        state = 'limit'
    else:
        state = 'none'
    return {
        'state': state,
        'limit_kmh': raw if state == 'limit' else None,
        'raw': raw,
        'sign': sign,
        'robust': bool(flags & 0x20),
        'flag_0x08': bool(flags & 0x08),           # meaning unknown [V]: not overspeed, not conditional
        'code': flags & 0x07,                      # 5 only together with raw 255
        'distance_m': step * DISTANCE_STEP_M if step < NO_VALUE else None,   # counts while robust is set [D]
    }


def current_limit(data):
    """Limit in km/h read by the camera in a 0x5F2 payload, or None (end of zone, nothing read, camera fault, bad payload).

    Same rule as `decode_5f2`, without building a dict: the trip accumulator calls it at every new payload."""
    if data is None or len(data) < 5:
        return None
    raw = data[2]
    return raw if data[3] < 0x40 and LIMIT_RANGE_KMH[0] <= raw <= LIMIT_RANGE_KMH[1] else None


def _sint7(value):
    return value - 128 if value >= 64 else value


def decode_59e(data):
    """Raw detections of a 0x59E payload: up to two signs with class id, distance ahead and lateral offset (m), panel type.

    Ids 0 (no sign) and 255 (invalid) are dropped. The id is a sign class, not a speed value [V]."""
    if data is None or len(data) < 7:
        return None
    signs = []
    for at, panel in ((0, data[3] >> 5), (4, (data[3] >> 2) & 7)):
        sid = data[at]
        if sid in (0, 0xFF):
            continue
        signs.append({'id': sid, 'x_m': data[at + 1] * 0.5, 'y_m': _sint7(data[at + 2] >> 1) * 0.5,
                      'panel': SUPPLEMENTARY_PANELS[panel]})
    return {'signs': signs}


def decode_596(data):
    """Conditional and implicit limits of a 0x596 payload (bytes 1-4; bytes 5-8 of this car are not in PSA-RE)."""
    if data is None or len(data) < 4:
        return None
    value = data[0]
    context, implicit = data[1] & 15, data[2] & 15
    return {
        'conditional_kmh': value if 0 < value < NO_VALUE else None,
        'conditional_context': CONDITIONAL_CONTEXTS.get(context),
        'conditional_robustness_m': (data[1] >> 4) * DISTANCE_STEP_M,
        'conditional_robust': bool(data[3] & 0x80),
        'conditional_sign': SIGN_TYPES[(data[3] >> 4) & 3],
        'implicit_event': IMPLICIT_EVENTS.get(implicit),
        'implicit_robustness_m': (data[2] >> 4) * DISTANCE_STEP_M,
        'implicit_robust': bool(data[3] & 0x40),
    }


def decode_5de(data):
    """Road context of a 0x5DE payload (navigation map relayed by the BSI)."""
    if data is None or len(data) < 7:
        return None
    country = bytes(data[:3])
    road = data[5]
    lanes, opposite = data[6] >> 5, (data[6] >> 3) & 3
    return {
        'country': country.decode('ascii') if country.isalpha() else None,
        'junction_m': data[3] * 10 if data[3] != 0xFF else None,
        'speed_camera_m': data[4] * 10 if data[4] != 0xFF else None,
        'explicit_limit': bool(road & 0x80),
        'left_hand': bool(road & 0x40),
        'road_type': ROAD_TYPES.get((road >> 2) & 15),
        'built_up': BUILT_UP[road & 3],
        'lanes': lanes if lanes < 7 else None,
        'opposite_lanes': opposite if opposite < 3 else None,
    }
