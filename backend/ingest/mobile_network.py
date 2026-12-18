"""Publish-scoped API representation; raw Protobuf remains the durable source."""
from backend.generated import mobile_network_pb2 as pb
from backend.ingest.mobile_network_contract import observation_fresh

# Contract default; WI-067 must confirm against its actual query scheduler.
MOBILE_NETWORK_TTL_MS = 15000


def _observation(o, uptime):
    return {
        'has_observation': o.has_observation,
        'observed_uptime_ms': str(o.observed_uptime_ms) if o.has_observation else None,
        'has_attempt': o.has_attempt,
        'attempt_uptime_ms': str(o.attempt_uptime_ms) if o.has_attempt else None,
        'attempt_status': pb.QueryStatus.Name(o.attempt_status),
        'absence_reason': pb.AbsenceReason.Name(o.absence_reason),
        'invalidated': o.invalidated,
        'age_ms': str(uptime - o.observed_uptime_ms) if o.has_observation else None,
        'fresh': observation_fresh(o, uptime, MOBILE_NETWORK_TTL_MS),
    }


def network_summary(envelope):
    """Freshness is frozen at publish uptime, including in replay and Live.

    Live clients advance age monotonically after receipt; HTTP does not pretend
    that server wall time is the producer clock. Raw and last known physical
    fields remain available when stale; invalidation suppresses physical values.
    """
    if envelope.schema_version == 3 or not envelope.HasField('mobile_network'):
        return {'present': False, 'absence_reason': 'legacy_absent' if
                envelope.schema_version == 3 else 'not_provided',
                'power': None, 'connection': None}
    network = envelope.mobile_network
    power, connection = network.power, network.connection
    power_o = _observation(power.observation, envelope.uptime_ms)
    connection_o = _observation(connection.observation, envelope.uptime_ms)
    return {
        'present': True, 'schema_version': network.schema_version,
        'ttl_ms': MOBILE_NETWORK_TTL_MS,
        'power': {
            'observation': power_o,
            'csq_code': power.csq_code if power.HasField('csq_code') else None,
            'rssi_dbm': power.rssi_dbm if power.HasField('rssi_dbm') and
                        not power.observation.invalidated else None,
            'relation': pb.PowerRelation.Name(power.relation) if power.HasField('rssi_dbm') and
                        not power.observation.invalidated else None,
        },
        'connection': {
            'observation': connection_o,
            'cops_act': connection.cops_act if connection.HasField('cops_act') else None,
            'technology': {pb.TWO_G: '2G', pb.THREE_G: '3G', pb.FOUR_G: '4G'}.get(
                connection.technology) if not connection.observation.invalidated else None,
        },
    }
