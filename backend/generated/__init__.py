"""Generated Protobuf bindings with Nanopb extension import compatibility."""

import sys

from backend.generated import nanopb_pb2

sys.modules.setdefault("nanopb_pb2", nanopb_pb2)
