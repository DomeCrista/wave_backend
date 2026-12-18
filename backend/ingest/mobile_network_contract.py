"""Pure v2 contract checks; receiver integration belongs to WI-066."""
from backend.generated import mobile_network_pb2 as pb

ACT_TECHNOLOGY = {0: pb.TWO_G, 1: pb.TWO_G, 2: pb.THREE_G,
                  3: pb.TWO_G, 4: pb.THREE_G, 5: pb.THREE_G,
                  6: pb.THREE_G, 7: pb.FOUR_G, 8: pb.THREE_G}


def csq_power(code):
    """Return the documented dBm boundary and its relation, or unknown."""
    if code == 99:
        return None, pb.EXACT
    if not 0 <= code <= 31:
        raise ValueError("CSQ must be 0..31 or 99")
    return -113 + 2 * code, (pb.AT_MOST if code == 0 else
                            pb.AT_LEAST if code == 31 else pb.EXACT)


def _require(condition, detail):
    if not condition:
        raise ValueError(detail)


def _observation(field, uptime):
    _require(field.HasField("observation"), "observation is required")
    o = field.observation
    _require(o.attempt_status in pb.QueryStatus.values(), "unknown query status")
    _require(o.absence_reason in pb.AbsenceReason.values(), "unknown absence reason")
    _require(o.observed_uptime_ms <= uptime and o.attempt_uptime_ms <= uptime,
             "observation/attempt cannot be in the future")
    _require(o.has_attempt == (o.attempt_status != pb.NEVER), "attempt/status mismatch")
    _require(o.has_attempt or o.attempt_uptime_ms == 0, "absent attempt has timestamp")
    _require(o.has_observation or o.observed_uptime_ms == 0, "absent observation has timestamp")
    _require(not o.has_observation or (o.has_attempt and
             o.observed_uptime_ms <= o.attempt_uptime_ms), "observation requires later/equal attempt")
    _require(o.attempt_status != pb.OK or (o.has_observation and
             o.observed_uptime_ms == o.attempt_uptime_ms), "OK requires current observation")
    _require(o.has_observation or o.absence_reason != pb.AVAILABLE,
             "available requires observation")
    _require(o.absence_reason != pb.NEVER_OBSERVED or not o.has_observation,
             "never observed contradicts observation")
    _require(o.has_attempt or o.absence_reason == pb.NEVER_OBSERVED,
             "never attempted requires never observed")
    _require(o.absence_reason not in (pb.UNKNOWN_VALUE, pb.NOT_REPORTED) or o.has_observation,
             "unknown/omitted response requires observation")
    _require(o.attempt_status != pb.LINK_LOST or o.invalidated,
             "link loss requires invalidation")
    _require(o.absence_reason != pb.NO_SERVICE or o.invalidated,
             "no service requires invalidation")
    _require(o.absence_reason != pb.NOT_SUPPORTED or o.attempt_status == pb.UNSUPPORTED,
             "unsupported requires explicit unsupported outcome")
    return o


def validate_mobile_network(network, uptime):
    """Validate presence, cache history and physical mappings without ingest."""
    _require(isinstance(network, pb.MobileNetworkData), "wrong network type")
    _require(type(uptime) is int and 0 <= uptime <= 2**64 - 1, "invalid parent uptime")
    _require(network.schema_version == 2, "unsupported network schema")
    _require(network.HasField("power") and network.HasField("connection"),
             "power and connection are required")
    known = pb.MobileNetworkData()
    known.CopyFrom(network)
    known.DiscardUnknownFields()
    _require(known.SerializeToString(deterministic=True) ==
             network.SerializeToString(deterministic=True), "unknown network wire field")
    p, c = network.power, network.connection
    po, co = _observation(p, uptime), _observation(c, uptime)
    _require(p.relation in pb.PowerRelation.values(), "unknown power relation")
    _require(c.technology in pb.Technology.values(), "unknown technology")
    if p.HasField("csq_code"):
        _require(po.has_observation, "CSQ requires observation")
        dbm, relation = csq_power(p.csq_code)
        _require(p.HasField("rssi_dbm") == (dbm is not None), "RSSI presence mismatch")
        _require(dbm is None or p.rssi_dbm == dbm, "RSSI disagrees with CSQ")
        _require(p.relation == relation, "RSSI boundary relation mismatch")
        if not po.invalidated:
            _require(po.absence_reason == (pb.UNKNOWN_VALUE if dbm is None else pb.AVAILABLE),
                     "CSQ absence reason mismatch")
    else:
        _require(not p.HasField("rssi_dbm") and p.relation == pb.EXACT,
                 "RSSI requires raw CSQ")
        _require(po.absence_reason != pb.AVAILABLE, "available power requires CSQ")
    if c.HasField("cops_act"):
        _require(co.has_observation and c.cops_act in ACT_TECHNOLOGY, "invalid AcT")
        _require(c.technology == ACT_TECHNOLOGY[c.cops_act], "technology disagrees with AcT")
        if not co.invalidated:
            _require(co.absence_reason == pb.AVAILABLE, "AcT absence reason mismatch")
    else:
        _require(c.technology == pb.UNKNOWN and co.absence_reason != pb.AVAILABLE,
                 "known technology requires raw AcT")
    # Invalidation keeps a prior raw observation for diagnosis; consumers must
    # suppress its physical value. TTL expiry never rewrites attempt outcomes.


def observation_fresh(observation, uptime, ttl_ms):
    """Caller validates the section first; TTL boundary is exclusive."""
    return (observation.has_observation and not observation.invalidated and
            observation.absence_reason == pb.AVAILABLE and
            0 <= uptime - observation.observed_uptime_ms < ttl_ms)
