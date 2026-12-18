"""Deprecation policy helper (ADR-0090): Driving v2 stays available but is not extended and logs once per feature."""
import logging
import threading

DRIVING_V2 = {
    'status': 'deprecated',
    'since': '2026-11-04',
    'replacement': 'Driving v3 maneuvers (driving_v3_*.py, /driving/devices/{d}/maneuvers)',
    'decision': 'docs/adr/0090-driving-v2-deprecated.md',
    'scope': 'DrivingEventBatch v1 ingest, event feed/changes/evidence/replay routes, Drive Score v1/v2 analytics',
}

_seen = set()
_lock = threading.Lock()


def warn_once(feature, detail=''):
    """Log one WARNING per process and feature; never raises and never changes behavior."""
    with _lock:
        if feature in _seen:
            return False
        _seen.add(feature)
    logging.getLogger('wavecar.deprecation').warning(
        'DEPRECATED %s%s: use Driving v3 maneuvers (see %s)', feature, ' (' + detail + ')' if detail else '',
        DRIVING_V2['decision'])
    return True


def reset_for_tests():
    with _lock:
        _seen.clear()
