"""Verified DrivingPacket v3 (maneuvers). Wire contract: wave_test docs/driving-v3/03_CONTRATTO_WIRE.md.

Validation only: no detector, no guessed conversions. Trace channels are physical-unit integers
(see TRACE_CHANNELS) delta-coded per chunk; decoding lives in driving_v3_storage.
"""
import math
import re
from google.protobuf.json_format import MessageToDict
from google.protobuf.message import DecodeError
from backend.core.errors import IngestionError
from backend.generated import driving_v3_pb2 as pb

MAX_PAYLOAD = 1100
SCHEMA_VERSION = 3
SUPPORTED_DETECTORS = (3,)
TOPIC_SUFFIX = '/driving/maneuvers'
MAX_COMPONENTS = 8
MAX_TRACE_CHUNKS = 16
CHUNK_MAX_SAMPLES = 120
MAX_UTC_MS = 253402300799999

TYPES = {1: 'BRAKING', 2: 'ACCELERATION', 3: 'STEERING', 4: 'JERK'}
SEVERITIES = {1: 'LOW', 2: 'MEDIUM', 3: 'HIGH'}
FLAGS = {1: 'SIGNAL_GAP', 2: 'QUEUE_LOSS', 4: 'TRUNCATED', 8: 'TRACE_PARTIAL', 16: 'TRACE_DROPPED',
         32: 'NO_POSITION', 64: 'NO_UTC', 128: 'COMPONENTS_OVERFLOW'}
FLAGS_MASK = sum(FLAGS)
# Flags that make the measurement itself less reliable (not just the trace).
DATA_INCOMPLETE = 1 | 2

# Trace channel order = TraceChunk tags 6..14; unit = physical value of one integer step.
TRACE_CHANNELS = (
    ('speed', 'km/h', 0.1), ('long_accel', 'm/s²', 0.01), ('lat_accel', 'm/s²', 0.01),
    ('yaw', '°/s', 0.1), ('steering', '°', 0.1), ('brake_pressure', 'bar', 0.1),
    ('pedal', '%', 0.5), ('rpm', 'rpm', 1.0), ('gear', 'index', 1.0))
# SignalHealth.channel indexes the 9 trace channels plus the brake pedal switch.
HEALTH_CHANNELS = tuple(c[0] for c in TRACE_CHANNELS) + ('brake_switch',)
METRIC_UNITS = {1: 'm/s²', 2: 'm/s²', 3: 'm/s³', 4: 'm/s³'}


def as_json(message):
    return MessageToDict(message, preserving_proto_field_name=True,
        use_integers_for_enums=True, always_print_fields_with_no_presence=True)


def fail(code, message):
    raise IngestionError(code, message)


def _finite(*values):
    return all(math.isfinite(v) for v in values)


def _position(p, name):
    if not -900000000 <= p.lat_e7 <= 900000000 or not -1800000000 <= p.lon_e7 <= 1800000000:
        fail('invalid_position', name + ' outside WGS84 range')


def _validate_maneuver(m):
    if not m.maneuver_id:
        fail('invalid_identity', 'nonzero maneuver_id required')
    if m.primary_type not in TYPES or m.severity not in SEVERITIES:
        fail('invalid_enum', 'unknown maneuver type or severity')
    if m.quality_flags & ~FLAGS_MASK:
        fail('invalid_flags', 'unknown quality flag bits')
    if not 1 <= len(m.components) <= MAX_COMPONENTS:
        fail('invalid_components', 'maneuver requires 1..8 components')
    if m.duration_ms > 120000:
        fail('invalid_timestamp', 'maneuver duration out of range')
    for c in m.components:
        if c.type not in TYPES or c.severity not in SEVERITIES:
            fail('invalid_enum', 'unknown component type or severity')
        if not _finite(c.peak, c.entry_threshold) or c.peak < 0 or c.entry_threshold <= 0:
            fail('invalid_metric', 'component metrics must be finite magnitudes')
        if c.start_offset_ms > m.duration_ms or c.peak_offset_ms > m.duration_ms + 2 or \
                c.start_offset_ms + c.duration_ms > m.duration_ms + 2:
            fail('invalid_timestamp', 'component outside maneuver interval')
    if not m.quality_flags & 128 and m.primary_type not in {c.type for c in m.components}:
        fail('invalid_components', 'primary type must appear among components')
    if max(c.severity for c in m.components) > m.severity and not m.quality_flags & 128:
        fail('invalid_enum', 'maneuver severity below a component severity')
    if m.HasField('start_utc_ms') and not 0 < m.start_utc_ms <= MAX_UTC_MS:
        fail('invalid_utc', 'UTC outside supported calendar range')
    if m.HasField('start_position'):
        _position(m.start_position, 'start_position')
    if m.HasField('end_position'):
        _position(m.end_position, 'end_position')
    if not m.HasField('start_position') and not m.quality_flags & 32:
        fail('invalid_flags', 'missing start position requires NO_POSITION')
    if not m.HasField('start_utc_ms') and not m.quality_flags & 64:
        fail('invalid_flags', 'missing UTC requires NO_UTC')
    if m.trace_chunk_count > MAX_TRACE_CHUNKS:
        fail('invalid_trace', 'trace chunk count exceeds firmware bound')
    if m.trace_chunk_count:
        if m.quality_flags & 16 or not m.trace_chunk_count <= m.trace_sample_count <= m.trace_chunk_count * CHUNK_MAX_SAMPLES:
            fail('invalid_trace', 'trace sample/chunk counts disagree')
        if not 1 <= m.trace_period_ms <= 1000:
            fail('invalid_trace', 'trace period out of range')
    elif m.trace_sample_count:
        fail('invalid_trace', 'samples without chunks')
    # A summary with no trace is accepted whatever the reason (TRACE_DROPPED, empty history, encode
    # failure): the projection reports trace.status = 'absent'. Losing the summary would be worse.
    if m.HasField('continues_maneuver_id') and (not m.continues_maneuver_id or m.continues_maneuver_id == m.maneuver_id):
        fail('invalid_identity', 'invalid continuation identity')
    p = m.peaks
    if not _finite(p.speed_start_kmh, p.speed_end_kmh, p.speed_max_kmh, p.max_decel, p.max_accel, p.max_lat_accel,
                   p.max_long_jerk, p.max_lat_jerk, p.max_steering_rate_dps, p.steering_amplitude_deg,
                   p.max_brake_pressure_bar, p.max_pedal_pct, p.max_rpm):
        fail('invalid_metric', 'peaks must be finite')


def _validate_trace(t):
    if not t.maneuver_id:
        fail('invalid_identity', 'nonzero maneuver_id required')
    if not 1 <= t.chunk_count <= MAX_TRACE_CHUNKS or t.chunk_index >= t.chunk_count:
        fail('invalid_chunk', 'invalid chunk index/count')
    if not 1 <= t.sample_count <= CHUNK_MAX_SAMPLES:
        fail('invalid_chunk', 'chunk sample count out of range')
    if t.first_sample + t.sample_count > t.chunk_count * CHUNK_MAX_SAMPLES:
        fail('invalid_chunk', 'chunk samples exceed trace bound')
    for name, _unit, _scale in TRACE_CHANNELS:
        if len(getattr(t, name)) != t.sample_count:
            fail('invalid_chunk', 'channel ' + name + ' length differs from sample_count')
    if len(t.invalid_mask) not in (0, t.sample_count) or any(v >> 9 for v in t.invalid_mask):
        fail('invalid_chunk', 'invalid_mask length or channel bits out of range')


def _validate_health(h):
    if len(h.signals) > 10 or len({s.channel for s in h.signals}) != len(h.signals) or any(s.channel > 9 for s in h.signals):
        fail('invalid_health', 'signal diagnostics bound/uniqueness')
    if len(h.rejected_components) > 4:
        fail('invalid_health', 'rejected component bound')
    if not h.config_invalid:
        c = h.config
        if not h.HasField('config') or not c.tick_ms or len(c.families) != 4 or \
                {f.type for f in c.families} != set(TYPES):
            fail('invalid_health', 'health must carry the complete detector configuration')
        for f in c.families:
            if not _finite(f.entry, f.exit, f.medium, f.high, f.min_speed_kmh, f.confirm) or not 0 < f.exit < f.entry < f.medium < f.high:
                fail('invalid_health', 'invalid family thresholds')


def validate(raw, topic=None):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_PAYLOAD:
        fail('payload_too_large', 'driving v3 payload must contain 1..1100 binary bytes')
    try:
        p = pb.DrivingPacket.FromString(raw)
    except DecodeError as exc:
        raise IngestionError('invalid_protobuf', 'invalid DrivingPacket') from exc
    if p.schema_version != SCHEMA_VERSION:
        fail('unsupported_schema', 'DrivingPacket schema must be 3')
    if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{2,14}', p.device_id):
        fail('invalid_device_id', 'device_id exceeds firmware bound or is malformed')
    if topic is not None and topic != 'wavecar/v1/devices/' + p.device_id + TOPIC_SUFFIX:
        fail('device_topic_mismatch', 'driving v3 topic/device mismatch')
    if not p.boot_id or not p.packet_sequence:
        fail('invalid_identity', 'nonzero boot_id and packet_sequence required')
    if p.detector_version not in SUPPORTED_DETECTORS:
        fail('unsupported_detector', 'detector version not supported by this backend')
    kind = p.WhichOneof('body')
    if kind == 'maneuver':
        _validate_maneuver(p.maneuver)
    elif kind == 'trace':
        _validate_trace(p.trace)
    elif kind == 'health':
        _validate_health(p.health)
    else:
        fail('invalid_body', 'packet carries no maneuver, trace or health body')
    return p


def capabilities():
    return {'schema_version': SCHEMA_VERSION, 'supported_detector_versions': SUPPORTED_DETECTORS,
        'topic_suffix': TOPIC_SUFFIX, 'maneuver_types': TYPES, 'severities': SEVERITIES,
        'quality_flags': FLAGS, 'data_incomplete_mask': DATA_INCOMPLETE,
        'metric_units': {TYPES[k]: v for k, v in METRIC_UNITS.items()},
        'trace_channels': [{'name': n, 'unit': u, 'step': s} for n, u, s in TRACE_CHANNELS],
        'health_channels': list(HEALTH_CHANNELS),
        'transport': 'QoS0 best effort; no delivery acknowledgment',
        'maneuver_semantics': 'one record per maneuver; components are merged detections, not separate events',
        'score': 'maneuver-score-1.1.0 provisional: see ADR-0092 and ADR-0109'}
