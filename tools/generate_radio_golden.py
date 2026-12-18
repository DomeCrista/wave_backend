"""Deterministic radio-v1 examples, generated independently of the firmware."""
from pathlib import Path
import argparse
import sys
from google.protobuf.json_format import MessageToJson
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.generated import radio_diagnostics_pb2 as pb

def build_envelope():
    e = pb.RadioDiagnosticsEnvelope(schema_version=1, device_id="radio-test",
        boot_id=77, diagnostic_id=1, created_uptime_ms=10000)
    e.rf.CopyFrom(pb.RfObservation(has_observation=True, observed_uptime_ms=9000,
        rssi_code=20, ber_code=99, has_attempt=True, last_attempt_status=pb.OK, attempt_uptime_ms=9000))
    e.registration.CopyFrom(pb.RegistrationObservation(has_observation=True, status=1, observed_uptime_ms=8000))
    e.last_loss.CopyFrom(pb.LastLoss(loss_id=1, observed_uptime_ms=7000, kind=pb.MQTT, phase=pb.PUBLISH, at_status=pb.AT_LINK_LOST,
        rf_before_loss=pb.RfObservation(has_observation=True, observed_uptime_ms=6000, rssi_code=5, ber_code=99,
            has_attempt=True, last_attempt_status=pb.OK, attempt_uptime_ms=6000)))
    e.health.CopyFrom(pb.RadioHealth(loss_observations=1, query_attempts=2, diagnostic_attempts=1, phase=pb.PUBLISH))
    return e

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir',type=Path,default=ROOT/'test/data')
    out=parser.parse_args().output_dir; out.mkdir(parents=True,exist_ok=True)
    e=build_envelope()
    (out/'radio_v1_golden.hex').write_text(e.SerializeToString(deterministic=True).hex().upper()+'\n',encoding='ascii')
    (out/'radio_v1_golden.json').write_text(MessageToJson(e,preserving_proto_field_name=True,indent=2)+'\n',encoding='utf-8')
if __name__=='__main__': main()
