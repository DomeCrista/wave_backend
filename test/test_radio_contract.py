"""Independent worst-case wire accounting and deterministic fixture checks."""
from pathlib import Path
import unittest
from google.protobuf.descriptor import FieldDescriptor as F
from backend.generated import radio_diagnostics_pb2 as pb
from backend.ingest.radio import decode_radio
from tools.generate_radio_golden import build_envelope

def bound(descriptor):
    total=0
    for f in descriptor.fields:
        tag=1 # all approved radio tags are below16
        if f.type==F.TYPE_MESSAGE: size=bound(f.message_type);total+=tag+2+size
        elif f.type==F.TYPE_STRING:total+=tag+1+31
        else:total+=tag+(10 if f.type==F.TYPE_UINT64 else 1 if f.type==F.TYPE_BOOL else 5)
    return total

class RadioContract(unittest.TestCase):
    def test_recursive_conservative_wire_bound(self):
        self.assertLessEqual(bound(pb.RadioDiagnosticsEnvelope.DESCRIPTOR),512)
    def test_generated_golden_is_valid_and_deterministic(self):
        data=(Path(__file__).parent/'data/radio_v1_golden.hex').read_text().strip()
        self.assertEqual(data,build_envelope().SerializeToString(deterministic=True).hex().upper())
        e,raw=decode_radio(data);self.assertEqual(77,e.boot_id);self.assertLessEqual(len(raw)*2,1024)
