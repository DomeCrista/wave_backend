"""One telemetry-v4 payload containing CAN/GPS, radio."""
import argparse
from pathlib import Path
import sys
from google.protobuf.json_format import MessageToJson
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.generated import telemetry_pb2 as pb
from tools.generate_golden_payload import build_envelope as snapshot
from tools.generate_mobile_network_golden import build_envelope as radio

def build_envelope():
    e = pb.TelemetryEnvelopeV4.FromString(snapshot().SerializeToString())
    e.schema_version = 4
    e.mobile_network.CopyFrom(radio())
    return e

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=ROOT/'test/data')
    out = parser.parse_args().output_dir;out.mkdir(parents=True, exist_ok=True)
    e = build_envelope()
    (out/'telemetry_v4_golden.hex').write_text(e.SerializeToString(deterministic=True).hex().upper()+'\n',encoding='ascii')
    (out/'telemetry_v4_golden.json').write_text(MessageToJson(e,preserving_proto_field_name=True,indent=2)+'\n',encoding='utf-8')
if __name__ == '__main__':main()
