"""Strict radio-v1 wire validation and derived CSQ values."""
import re
from google.protobuf.message import DecodeError
from backend.ingest.decoder import DEVICE_ID_PATTERN
from backend.core.errors import IngestionError
from backend.generated import radio_diagnostics_pb2 as pb

MAX_RADIO_HEX_BYTES = 1024

def require(condition, message):
    if not condition: raise IngestionError('invalid_radio', message)

def validate_rf(r, now):
    require(r.rssi_code in (*range(32),99) and r.ber_code in (*range(8),99), 'invalid CSQ codes')
    require(r.last_attempt_status in range(6), 'invalid query status')
    require(r.observed_uptime_ms<=now and r.attempt_uptime_ms<=now, 'future RF timestamp')
    if not r.has_observation:
        require(r.observed_uptime_ms==0 and r.rssi_code==99 and r.ber_code==99 and not r.invalidated_by_loss, 'absent RF must be canonical')
    if not r.has_attempt:
        require(r.last_attempt_status==pb.NEVER and r.attempt_uptime_ms==0 and not r.has_observation, 'absent attempt must be canonical')
    else:
        require(r.last_attempt_status!=pb.NEVER, 'attempt requires status')
        if r.has_observation: require(r.observed_uptime_ms<=r.attempt_uptime_ms, 'observation newer than attempt')
        if r.last_attempt_status==pb.OK:
            require(r.has_observation and r.observed_uptime_ms==r.attempt_uptime_ms, 'successful query requires observation')

def decode_radio(payload):
    if not isinstance(payload,(str,bytes)): raise IngestionError('invalid_payload_type','HEX text required')
    if len(payload)>MAX_RADIO_HEX_BYTES: raise IngestionError('payload_too_large','radio HEX exceeds1024')
    if isinstance(payload,bytes):
        try: payload=payload.decode('ascii')
        except UnicodeDecodeError: raise IngestionError('invalid_hex','ASCII required') from None
    payload=payload.strip()
    if not payload or len(payload)%2 or not re.fullmatch('[0-9a-fA-F]+',payload):
        raise IngestionError('invalid_hex','invalid radio HEX')
    raw=bytes.fromhex(payload)
    try: e=pb.RadioDiagnosticsEnvelope.FromString(raw)
    except DecodeError: raise IngestionError('invalid_protobuf','invalid radio envelope') from None
    known=pb.RadioDiagnosticsEnvelope();known.CopyFrom(e);known.DiscardUnknownFields()
    require(raw==known.SerializeToString(deterministic=True),'noncanonical or unknown wire fields')
    require(e.schema_version==1,'unsupported radio schema')
    require(bool(DEVICE_ID_PATTERN.fullmatch(e.device_id)) and len(e.device_id.encode())<=31,'invalid device')
    require(e.boot_id>0 and e.diagnostic_id>0,'identity must be nonzero')
    require(all(e.HasField(f) for f in ('rf','registration','health')),'missing required message')
    now=e.created_uptime_ms; validate_rf(e.rf,now)
    r=e.registration
    require(r.status in (*range(8),11) and r.observed_uptime_ms<=now,'invalid registration')
    if not r.has_observation: require(r.status==0 and r.observed_uptime_ms==0,'absent registration must be canonical')
    h=e.health
    require(h.phase in range(7) and h.query_failures<=h.query_attempts and
            h.diagnostic_unconfirmed<=h.diagnostic_attempts,'invalid health')
    require(h.diagnostic_attempts>=e.diagnostic_id,'diagnostic counter behind identity')
    if e.HasField('last_loss'):
        l=e.last_loss
        require(l.loss_id>0 and l.loss_id==h.loss_observations and l.observed_uptime_ms<=now and
                l.kind in range(1,6) and l.phase in range(7) and l.at_status in range(6) and
                l.HasField('rf_before_loss'),'invalid last loss')
        validate_rf(l.rf_before_loss,l.observed_uptime_ms)
    else: require(h.loss_observations==0,'loss counter without summary')
    return e,raw

BER_INTERVALS=['<0.01%','0.01%-0.1%','0.1%-0.5%','0.5%-1%','1%-2%','2%-4%','4%-8%','>=8%']
def rf_json(r, now):
    value={'has_observation':r.has_observation,'observed_uptime_ms':str(r.observed_uptime_ms),
        'rssi_code':r.rssi_code,'ber_code':r.ber_code,'invalidated_by_loss':r.invalidated_by_loss,
        'last_attempt_status':pb.AttemptStatus.Name(r.last_attempt_status),'has_attempt':r.has_attempt,
        'attempt_uptime_ms':str(r.attempt_uptime_ms)}
    age=now-r.observed_uptime_ms if r.has_observation else None
    quality='UNAVAILABLE' if not r.has_observation or r.rssi_code==99 else (
        'STALE' if r.invalidated_by_loss or r.last_attempt_status!=pb.OK or age>=15000 else 'VALID')
    dbm=None if not r.has_observation or r.rssi_code==99 else -113+2*r.rssi_code
    relation=None if dbm is None else 'AT_MOST' if r.rssi_code==0 else 'AT_LEAST' if r.rssi_code==31 else 'EXACT'
    value.update(age_ms=None if age is None else str(age), quality=quality,rssi_dbm=dbm,rssi_relation=relation,
        ber_interval=None if not r.has_observation or r.ber_code==99 else BER_INTERVALS[r.ber_code])
    return value

def record_json(e,received_at_ms):
    r=e.registration;h=e.health
    value={'schema_version':e.schema_version,'device_id':e.device_id,'boot_id':str(e.boot_id),
        'diagnostic_id':str(e.diagnostic_id),'created_uptime_ms':str(e.created_uptime_ms),
        'rf':rf_json(e.rf,e.created_uptime_ms),
        'registration':{'has_observation':r.has_observation,'status':r.status if r.has_observation else None,
            'observed_uptime_ms':str(r.observed_uptime_ms),
            'age_ms':str(e.created_uptime_ms-r.observed_uptime_ms) if r.has_observation else None},
        'health':{name:str(getattr(h,name)) for name in ('loss_observations','query_attempts','query_failures',
            'query_skipped_budget','diagnostic_attempts','diagnostic_unconfirmed','identity_exhausted')},
        'received_at_ms':received_at_ms}
    value['health'].update(last_query_elapsed_ms=h.last_query_elapsed_ms,
        last_diagnostic_elapsed_ms=h.last_diagnostic_elapsed_ms,phase=pb.Phase.Name(h.phase),retry_failures=h.retry_failures)
    if e.HasField('last_loss'):
        l=e.last_loss
        value['last_loss']={'loss_id':str(l.loss_id),'observed_uptime_ms':str(l.observed_uptime_ms),
            'kind':pb.LossKind.Name(l.kind),'phase':pb.Phase.Name(l.phase),'at_status':pb.AtResult.Name(l.at_status),
            'rf_before_loss':rf_json(l.rf_before_loss,l.observed_uptime_ms)}
    return value
