"""CAN IDs the firmware sends in every epoch (wave_test/include/can_telemetry_policy.h must list the same IDs).

Every other ID arrives only when its content changed (PARTIAL snapshots) and stays valid while the ESP is alive:
omission means "unchanged", not "not received". For the IDs below, staleness keeps its original meaning: a missing
refresh really is a silent ID or bus.
"""

ALWAYS_SENT_CAN_IDS = frozenset((
    0x208, 0x2F5, 0x305, 0x30D, 0x348, 0x34D, 0x38D, 0x3AD, 0x3CD, 0x3F2, 0x40B, 0x412, 0x42B,
    0x44B, 0x452, 0x468, 0x50D, 0x52E, 0x54E, 0x552, 0x56E, 0x572, 0x588, 0x5B2, 0x5F8, 0x612))


def retained(can_id, extended=False):
    """True for IDs the firmware only sends when they change."""
    return extended or can_id not in ALWAYS_SENT_CAN_IDS
