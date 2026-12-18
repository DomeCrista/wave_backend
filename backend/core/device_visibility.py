"""Local device selector preferences. Acquired telemetry is never changed."""
import json
from pathlib import Path
import re
from backend.core.paths import ROOT


class DeviceVisibility:
    def __init__(self,path):self.path=Path(path);self.last_good=()
    def hidden(self):
        try:
            value=json.loads(self.path.read_text(encoding='utf-8'))
            ids=value['hidden_device_ids']
            if not isinstance(ids,list) or len(ids)>128 or any(not isinstance(v,str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{2,31}',v) for v in ids):raise ValueError('invalid hidden device IDs')
            self.last_good=tuple(sorted(set(ids)))
        except FileNotFoundError:self.last_good=()
        except (OSError,ValueError,KeyError,TypeError):pass
        return self.last_good


visibility=DeviceVisibility(ROOT/'config/device-visibility.local.json')


def hidden_device_ids():return visibility.hidden()
