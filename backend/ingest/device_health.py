"""ESP32 + SIM7670G health (wire v5 tag 27): validation and publish-scoped projection.

Raw Protobuf stays the durable source. Absent values are None, never zero.
Only hard invariants are enforced here; a missing/failed sensor read is data, not an error.
"""
from backend.generated import device_health_pb2 as pb
from backend.generated import mobile_network_pb2 as mobile_pb
from backend.ingest.mobile_network_contract import observation_fresh

# Firmware polls AT+CBC / AT+CPMUTEMP every 5 s (modem_config::health_poll_ms).
MODEM_HEALTH_TTL_MS = 15000
SUPPLY_MV_RANGE = (2000, 6000)
MODEM_TEMP_RANGE_C = (-40, 125)
ESP_TEMP_X10_RANGE = (-400, 1500)


def _require(condition, detail):
    if not condition:
        raise ValueError(detail)


def _check_observation(o, uptime, name):
    _require(o.attempt_status in mobile_pb.QueryStatus.values(), f"{name}: unknown query status")
    _require(o.absence_reason in mobile_pb.AbsenceReason.values(), f"{name}: unknown absence reason")
    _require(o.observed_uptime_ms <= uptime and o.attempt_uptime_ms <= uptime, f"{name}: timestamp in the future")
    _require(o.has_observation or o.observed_uptime_ms == 0, f"{name}: absent observation has timestamp")
    _require(o.has_attempt or o.attempt_uptime_ms == 0, f"{name}: absent attempt has timestamp")


def validate_device_health(health, uptime):
    _require(health.schema_version == 1, "unsupported device_health schema_version")
    esp = health.esp
    _require(esp.cpu_freq_mhz <= 1000, "cpu frequency out of range")
    for name in ("cpu_load_core0_x10", "cpu_load_core1_x10"):
        _require(not esp.HasField(name) or getattr(esp, name) <= 1000, "cpu load above 100 %")
    _require(not esp.HasField("temperature_c_x10") or
             ESP_TEMP_X10_RANGE[0] <= esp.temperature_c_x10 <= ESP_TEMP_X10_RANGE[1], "ESP temperature out of range")
    _require(esp.heap_free <= esp.heap_total and esp.heap_min_free <= esp.heap_total and
             esp.heap_largest_block <= esp.heap_total, "heap figures exceed total")
    _require(esp.psram_free <= esp.psram_total, "PSRAM free exceeds total")
    _require(esp.app_partition_size == 0 or esp.app_image_size <= esp.app_partition_size,
             "firmware image exceeds partition")
    _require(esp.reset_reason in pb.ResetReason.values(), "unknown reset reason")
    modem = health.modem
    _check_observation(modem.supply, uptime, "modem supply")
    _check_observation(modem.temperature, uptime, "modem temperature")
    _require(not modem.HasField("supply_mv") or (modem.supply.has_observation and
             SUPPLY_MV_RANGE[0] <= modem.supply_mv <= SUPPLY_MV_RANGE[1]), "modem supply out of range")
    _require(not modem.HasField("temperature_c") or (modem.temperature.has_observation and
             MODEM_TEMP_RANGE_C[0] <= modem.temperature_c <= MODEM_TEMP_RANGE_C[1]), "modem temperature out of range")


def _observation(o, uptime):
    return {
        'has_observation': o.has_observation,
        'observed_uptime_ms': str(o.observed_uptime_ms) if o.has_observation else None,
        'has_attempt': o.has_attempt,
        'attempt_uptime_ms': str(o.attempt_uptime_ms) if o.has_attempt else None,
        'attempt_status': mobile_pb.QueryStatus.Name(o.attempt_status),
        'absence_reason': mobile_pb.AbsenceReason.Name(o.absence_reason),
        'invalidated': o.invalidated,
        'age_ms': str(uptime - o.observed_uptime_ms) if o.has_observation else None,
        'fresh': observation_fresh(o, uptime, MODEM_HEALTH_TTL_MS),
    }


def _pct(used, total):
    return round(100 * used / total, 1) if total else None


def health_summary(envelope):
    if envelope.schema_version < 5 or not envelope.HasField('device_health'):
        return {'present': False,
                'absence_reason': 'legacy_absent' if envelope.schema_version < 5 else 'not_provided'}
    h, esp, modem = envelope.device_health, envelope.device_health.esp, envelope.device_health.modem
    uptime = envelope.uptime_ms
    supply_ok = modem.HasField('supply_mv') and not modem.supply.invalidated
    temp_ok = modem.HasField('temperature_c') and not modem.temperature.invalidated
    return {
        'present': True, 'schema_version': h.schema_version, 'ttl_ms': MODEM_HEALTH_TTL_MS,
        'firmware_version': envelope.firmware_version or None,
        'esp': {
            'cpu_freq_mhz': esp.cpu_freq_mhz or None,
            'cpu_load_core0_pct': esp.cpu_load_core0_x10 / 10 if esp.HasField('cpu_load_core0_x10') else None,
            'cpu_load_core1_pct': esp.cpu_load_core1_x10 / 10 if esp.HasField('cpu_load_core1_x10') else None,
            'temperature_c': esp.temperature_c_x10 / 10 if esp.HasField('temperature_c_x10') else None,
            'heap_total': esp.heap_total, 'heap_free': esp.heap_free,
            'heap_used_pct': _pct(esp.heap_total - esp.heap_free, esp.heap_total),
            'heap_min_free': esp.heap_min_free, 'heap_largest_block': esp.heap_largest_block,
            'psram_total': esp.psram_total, 'psram_free': esp.psram_free,
            'psram_used_pct': _pct(esp.psram_total - esp.psram_free, esp.psram_total),
            'flash_size': esp.flash_size, 'app_partition_size': esp.app_partition_size,
            'app_image_size': esp.app_image_size,
            'flash_app_used_pct': _pct(esp.app_image_size, esp.app_partition_size),
            'reset_reason': pb.ResetReason.Name(esp.reset_reason),
        },
        'modem': {
            'supply': {'observation': _observation(modem.supply, uptime),
                       'mv': modem.supply_mv if supply_ok else None,
                       'volts': modem.supply_mv / 1000 if supply_ok else None},
            'temperature': {'observation': _observation(modem.temperature, uptime),
                            'celsius': modem.temperature_c if temp_ok else None},
        },
    }
