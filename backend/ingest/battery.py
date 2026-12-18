"""MAX17048 validation and publish-scoped projection (wire v4 tag19)."""
import math
from backend.generated import telemetry_pb2 as pb

BATTERY_TTL_MS = 15000
_PHYSICAL = ('voltage_v', 'state_of_charge_pct', 'rate_pct_per_hour')
_RAW = ('vcell_raw', 'soc_raw', 'crate_raw', 'status_raw', 'config_raw', 'version_raw', 'mode_raw')


def validate_battery(b, uptime):
    if b.read_status not in pb.BatteryReadStatus.values():
        raise ValueError('unknown battery read status')
    if b.has_attempt != (b.read_status != pb.BATTERY_READ_NEVER):
        raise ValueError('battery attempt/status mismatch')
    if (not b.has_attempt and b.attempt_uptime_ms) or b.attempt_uptime_ms > uptime:
        raise ValueError('invalid battery attempt time')
    if (not b.has_observation and b.observed_uptime_ms) or b.observed_uptime_ms > b.attempt_uptime_ms:
        raise ValueError('invalid battery observation time')
    if b.read_status == pb.BATTERY_READ_OK and (not b.has_observation or b.observed_uptime_ms != b.attempt_uptime_ms):
        raise ValueError('successful battery read requires matching observation')
    if b.has_observation and not b.has_attempt:
        raise ValueError('battery observation requires attempt')
    if not b.has_observation:
        if any(b.HasField(n) for n in _PHYSICAL) or any(getattr(b, n) for n in _RAW):
            raise ValueError('unobserved battery must not carry values')
        return
    if not all(b.HasField(n) and math.isfinite(getattr(b, n)) for n in _PHYSICAL):
        raise ValueError('battery observation requires finite physical values')
    if any(not 0 <= getattr(b, n) <= 65535 for n in _RAW if n != 'crate_raw') or not -32768 <= b.crate_raw <= 32767:
        raise ValueError('battery registers exceed 16-bit bounds')
    if b.vcell_raw == 0 or b.version_raw & 0xFFF0 != 0x0010:
        raise ValueError('invalid gauge voltage/version')
    expected = (b.vcell_raw * 0.000078125, min(100, b.soc_raw / 256), b.crate_raw * 0.208)
    if any(not math.isclose(getattr(b, n), v, rel_tol=1e-6, abs_tol=1e-5) for n, v in zip(_PHYSICAL, expected)):
        raise ValueError('battery conversion differs from raw registers')


def battery_summary(envelope):
    if envelope.schema_version == 3 or not envelope.HasField('battery'):
        return {'present': False, 'absence_reason': 'legacy_absent' if envelope.schema_version == 3 else 'not_provided'}
    b = envelope.battery
    age = envelope.uptime_ms - b.observed_uptime_ms if b.has_observation else None
    fresh = b.has_observation and b.read_status == pb.BATTERY_READ_OK and age < BATTERY_TTL_MS
    rate = b.rate_pct_per_hour if b.has_observation else None
    # CRATE is an approximate SOC trend, not a charger status or power source.
    trend = ('charging' if rate > 0 else 'discharging' if rate < 0 else 'steady') if fresh else 'unknown'
    return {
        'present': True, 'ttl_ms': BATTERY_TTL_MS, 'fresh': fresh,
        'has_observation': b.has_observation,
        'observed_uptime_ms': str(b.observed_uptime_ms) if b.has_observation else None,
        'attempt_uptime_ms': str(b.attempt_uptime_ms) if b.has_attempt else None,
        'age_ms': str(age) if age is not None else None,
        'read_status': pb.BatteryReadStatus.Name(b.read_status),
        **{n: getattr(b, n) if b.has_observation else None for n in _PHYSICAL},
        'trend': trend, 'trend_source': 'MAX17048_CRATE_ESTIMATE',
        'charger_connected': None, 'external_power_present': None,
        'power_source': 'unknown', 'current_ma': None, 'temperature_c': None,
        'low_soc_alert': bool(b.status_raw & 0x1000) if b.has_observation else None,
        'voltage_high_alert': bool(b.status_raw & 0x0200) if b.has_observation else None,
        'voltage_low_alert': bool(b.status_raw & 0x0400) if b.has_observation else None,
        'reset_indicator': bool(b.status_raw & 0x0100) if b.has_observation else None,
        'low_soc_threshold_pct': 32 - (b.config_raw & 0x1F) if b.has_observation else None,
        'alert_asserted': bool(b.config_raw & 0x20) if b.has_observation else None,
        'hibernate': bool(b.mode_raw & 0x1000) if b.has_observation else None,
        'raw': {n: getattr(b, n) if b.has_observation else None for n in _RAW},
    }
