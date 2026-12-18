"""Verified DrivingEventBatch v1. No detector or guessed CAN conversions here.

DEPRECATED (ADR-0090, 2026-11-04): Driving v2. Kept for stored data; not extended. Replacement: Driving v3 maneuvers (driving_v3_*.py).
"""
import math
import re
from google.protobuf.message import DecodeError
from google.protobuf.json_format import MessageToDict
from backend.generated import driving_events_pb2 as pb
from backend.core.errors import IngestionError

MAX_PAYLOAD = 1100
PROFILE = 'psa-d281a178-openleo-v1'
SUPPORTED_DETECTORS = (1, 2)
EVENT_TYPES = {v: pb.EventType.Name(v) for v in range(1, 24)}
SIGNALS = list(zip(range(1, 36), [
    ('speed', 'km/h'), ('rpm', 'rpm'), ('longitudinal_acceleration', 'm/s²'),
    ('lateral_acceleration', 'm/s²'), ('yaw', '°/s'), ('steering', '°'),
    ('accelerator', '%'), ('brake_pressure', 'bar'), ('gear', 'index'),
    ('clutch', 'bool'), ('torque', 'Nm'), ('driver_demand', '%'),
    ('engine_state', 'enum'), ('braking_state', 'enum'), ('wheel_distance', 'm'),
    ('movement', 'enum'), ('direction', 'enum'), ('wheel_fl', 'km/h'),
    ('wheel_fr', 'km/h'), ('wheel_rl', 'km/h'), ('wheel_rr', 'km/h'),
    ('ambient_temperature', '°C'), ('fuel_level', 'L'), ('stability_candidate', 'bool'),
    ('coolant_candidate', '°C'), ('engine_load_unavailable', '%'),
    ('boost_candidate', 'mbar'), ('fuel_volume_candidate', 'mm³'),
    ('longitudinal_jerk', 'm/s³'), ('lateral_jerk', 'm/s³'),
    ('steering_rate', '°/s'), ('accelerator_rate', '%/s'), ('brake_pressure_rate', 'bar/s'),
    ('brake_switch', 'bool'), ('warmup_candidate', 'bool')]))
SIGNAL_META = {i: {'signal': i, 'name': name, 'unit': unit,
    'candidate': i in (24, 25, 27, 28, 35), 'available_in_profile': i != 26}
    for i, (name, unit) in SIGNALS}
REASONS = {1:'MissingData', 2:'StaleData', 4:'Gap', 8:'QueueLoss',
    16:'Interrupted', 32:'ContextTruncated', 64:'Experimental', 128:'MaxDuration',
    256:'Unsupported', 512:'StorageLoss', 1024:'TimeReset',
    2048:'RawEvidenceTruncated', 4096:'InferenceOnly'}
CAPTURE_BAD = 1 | 2 | 4 | 8 | 16 | 32 | 256 | 512 | 1024 | 2048


def as_json(message):
    return MessageToDict(message, preserving_proto_field_name=True,
        use_integers_for_enums=True, always_print_fields_with_no_presence=True)


def fail(code, message):
    raise IngestionError(code, message)


def validate(raw, topic=None):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_PAYLOAD:
        fail('payload_too_large', 'driving payload must contain 1..1100 binary bytes')
    try:
        b = pb.DrivingEventBatch.FromString(raw)
    except DecodeError as exc:
        raise IngestionError('invalid_protobuf', 'invalid DrivingEventBatch') from exc
    if b.schema_version != 1:
        fail('unsupported_schema', 'DrivingEventBatch schema must be 1')
    if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{2,14}', b.device_id):
        fail('invalid_device_id', 'device_id exceeds firmware bound or is malformed')
    if topic is not None and topic != f'wavecar/v1/devices/{b.device_id}/driving/events':
        fail('device_topic_mismatch', 'driving topic/device mismatch')
    if not b.boot_id or not b.acquisition_session or not b.detector_version:
        fail('invalid_identity', 'nonzero boot, session and detector required')
    if not b.signal_profile or len(b.signal_profile.encode()) > 23 or any(ord(c)<32 for c in b.signal_profile):
        fail('invalid_profile', 'invalid firmware signal profile')
    if b.revision > 2 or not 1 <= b.chunk_count <= 4096 or b.chunk_index >= b.chunk_count:
        fail('invalid_chunk', 'invalid revision/count/index')
    if b.utc_valid and (not b.HasField('utc_reference_ms') or
            not b.HasField('utc_reference_monotonic_us') or not b.utc_reference_ms):
        fail('invalid_utc', 'UTC requires both clock references')
    if b.utc_valid and b.utc_reference_ms > 253402300799999:
        fail('invalid_utc', 'UTC exceeds supported calendar range')
    if len(b.context) > 4 or len(b.source_frames) > 20:
        fail('invalid_evidence', 'chunk exceeds firmware evidence bounds')
    if b.event_id == 0:
        if b.HasField('event') or b.context or b.source_frames or not b.HasField('health') or b.chunk_count != 1 or b.chunk_index:
            fail('invalid_health', 'health packets cannot contain events/evidence')
    elif b.chunk_index == 0:
        if not b.HasField('event') or b.event.event_id != b.event_id:
            fail('invalid_identity', 'chunk zero requires matching event summary')
        e = b.event
        if e.type not in EVENT_TYPES:
            fail('unsupported_event_type', 'event type retained for future interpretation')
        if e.severity not in (1, 2, 3) or e.confidence not in (1, 2) or e.lifecycle not in (1, 2, 3):
            fail('invalid_enum', 'unknown event severity/confidence/lifecycle')
        if e.lifecycle not in {0:(1,), 1:(3,), 2:(2,3)}[b.revision]:
            fail('invalid_revision', 'revision and lifecycle disagree')
        if e.end_us < e.start_us or e.duration_us != e.end_us-e.start_us:
            fail('invalid_timestamp', 'event interval/duration disagree')
        if len(e.component_ids)>4 or len(set(e.component_ids))!=len(e.component_ids) or e.event_id in e.component_ids:
            fail('invalid_components', 'invalid component identities')
        if not math.isfinite(e.peak_metric) or not math.isfinite(e.integrated_metric_seconds) or min(e.peak_metric,e.integrated_metric_seconds)<0:
            fail('invalid_metric', 'metrics must be finite positive magnitudes')
        if e.HasField('peak_us'):
            if not e.start_us<=e.peak_us<=e.end_us: fail('invalid_timestamp','peak outside event')
            if not e.HasField('threshold_entry') or not e.HasField('threshold_exit') or not (
                    math.isfinite(e.threshold_entry) and math.isfinite(e.threshold_exit) and
                    0<=e.threshold_exit<e.threshold_entry): fail('invalid_metric','invalid detector thresholds')
        if len(e.peak_values)>4 or len({v.signal for v in e.peak_values})!=len(e.peak_values):
            fail('invalid_signal','peak values bound/uniqueness')
        for v in e.peak_values:
            if v.signal not in SIGNAL_META or v.quality!=1 or not math.isfinite(v.value) or not e.HasField('peak_us') or v.acquired_us>e.peak_us:
                fail('invalid_signal','invalid peak measurement')
    elif b.HasField('event'):
        fail('invalid_chunk', 'event summary is allowed only on chunk zero')
    samples = list(b.context)
    if b.HasField('event'):
        samples += [getattr(b.event, n) for n in ('before','after') if b.event.HasField(n)]
    for s in samples:
        if len(s.values)>35 or len({v.signal for v in s.values})!=len(s.values):
            fail('invalid_signal', 'duplicate signals or context bound exceeded')
        for v in s.values:
            if v.signal not in SIGNAL_META or v.quality not in range(6) or not math.isfinite(v.value):
                fail('invalid_signal', 'unknown signal, quality or non-finite value')
            if v.acquired_us>s.sample_us or v.source_can_id>0x1fffffff:
                fail('invalid_timestamp', 'signal timestamp/source inconsistent')
    for f in b.source_frames:
        # DLC/flags can intentionally describe rejected observations. Preserve them.
        if len(f.data)>8 or f.can_id>0x1fffffff:
            fail('invalid_source_frame', 'source payload/identifier exceeds CAN bounds')
    if b.HasField('health') and b.health.acquisition_session != b.acquisition_session:
        fail('invalid_identity', 'health acquisition session mismatch')
    if b.HasField('health'):
        h=b.health
        if h.observed_at_us and h.interval_start_us>h.observed_at_us: fail('invalid_timestamp','invalid health interval')
        if len(h.signal_freshness)>4 or len({d.signal for d in h.signal_freshness})!=len(h.signal_freshness):
            fail('invalid_health','freshness diagnostic bound/uniqueness')
        for d in h.signal_freshness:
            if d.signal not in SIGNAL_META or (d.HasField('open_stale_since_us') and d.open_stale_since_us>h.observed_at_us):
                fail('invalid_health','invalid signal diagnostic')
    return b


def utc_us(b, monotonic_us):
    if not b.utc_valid:
        return None
    return b.utc_reference_ms * 1000 + int(monotonic_us) - b.utc_reference_monotonic_us


def capabilities():
    from backend.driving.driving_events_v2 import GROUPS, METRIC_UNITS, features, PROJECTION_VERSION
    from backend.core.deprecation import DRIVING_V2
    return {'deprecated': DRIVING_V2, 'schema_version': 1, 'detector_version': 2, 'supported_detector_versions':SUPPORTED_DETECTORS, 'signal_profile': PROFILE,
        'projection_version':PROJECTION_VERSION,'features':features(),
        'groups':{k:{'label':label,'types':types} for k,(label,types) in GROUPS.items()},
        'metric_units':METRIC_UNITS,
        'event_types': EVENT_TYPES, 'signals': list(SIGNAL_META.values()), 'reasons': REASONS,
        'transport': 'QoS0 best effort; no delivery acknowledgment',
        'torque_divergence': 'local/firmware D2*3-150 Nm; upstream D2*2-100; no historical conversion',
        'unavailable_detectors': [20,22], 'confidence': 'experimental, not a calibrated probability'}
