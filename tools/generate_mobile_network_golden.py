"""Generate embedded power/technology examples, independently of firmware."""
import argparse
from pathlib import Path
import sys
from google.protobuf.json_format import MessageToJson
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.generated import mobile_network_pb2 as pb

def build_envelope():
    e=pb.MobileNetworkData(schema_version=2)
    for field in (e.power,e.connection):
        o=field.observation;o.has_observation=o.has_attempt=True
        o.observed_uptime_ms=o.attempt_uptime_ms=9000;o.attempt_status=pb.OK
    e.power.csq_code=20;e.power.rssi_dbm=-73
    e.connection.cops_act=7;e.connection.technology=pb.FOUR_G
    return e

def cases():
    full=build_envelope()
    absent=pb.MobileNetworkData(schema_version=2)
    for field in (absent.power,absent.connection):field.observation.absence_reason=pb.NEVER_OBSERVED
    maximum=build_envelope()
    for field in (maximum.power,maximum.connection):
        field.observation.observed_uptime_ms=field.observation.attempt_uptime_ms=2**64-1
    unknown=build_envelope();unknown.power.csq_code=99;unknown.power.ClearField('rssi_dbm')
    unknown.power.observation.absence_reason=pb.UNKNOWN_VALUE
    unknown.connection.ClearField('cops_act');unknown.connection.technology=pb.UNKNOWN
    unknown.connection.observation.absence_reason=pb.NO_SERVICE
    unknown.connection.observation.invalidated=True
    return {'full':full,'absent':absent,'maximum':maximum,'unverified':unknown}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--output-dir',type=Path,default=ROOT/'test/data')
    out=p.parse_args().output_dir;out.mkdir(parents=True,exist_ok=True)
    for name,e in cases().items():
        (out/f'radio_v2_{name}.hex').write_text(e.SerializeToString(deterministic=True).hex().upper()+'\n',encoding='ascii')
        (out/f'radio_v2_{name}.json').write_text(MessageToJson(e,preserving_proto_field_name=True,indent=2)+'\n',encoding='utf-8')
if __name__=='__main__':main()
