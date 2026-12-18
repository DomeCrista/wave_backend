"""Editable display labels. Never changes signal identity, units or decoding."""
from copy import deepcopy
import json
import logging
from pathlib import Path
import re
import threading
from backend.core.paths import ROOT

LABEL_CONFIG_PATH = ROOT / 'config' / 'frontend-labels.json'
UNCOLLECTED_LABEL_CONFIG_PATH = LABEL_CONFIG_PATH.with_name('frontend-labels-uncollected.json')
_lock = threading.Lock()
_last_good = {}
_last_error = {}
_logger = logging.getLogger(__name__)


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'Duplicate label key: {key}')
        result[key] = value
    return result


def _validate(data):
    if not isinstance(data, dict) or type(data.get('version')) is not int or data.get('version') != 1 or set(data) != {'version','semantic','dbc','widgets'}:
        raise ValueError('Expected version 1 with semantic, dbc and widgets objects')
    for section in ('semantic','dbc','widgets'):
        if not isinstance(data[section], dict) or len(data[section]) > 1000:
            raise ValueError(f'Invalid section: {section}')
        for key, value in data[section].items():
            if not isinstance(value, str) or not value.strip() or len(value) > 512 or any(ord(c) < 32 for c in value):
                raise ValueError(f'Invalid label: {section}.{key}')
    if set(data['semantic']) != {'1','2','3','4','5'}:
        raise ValueError('Semantic labels require IDs 1 through 5')
    if any(not re.fullmatch(r'0x[0-7][0-9A-F]{2}:[A-Za-z0-9_]{1,128}', k) for k in data['dbc']):
        raise ValueError('DBC keys require 0xCAN_ID:SIGNAL_NAME, e.g. 0x2F5:ANGLE')
    required_widgets = {'rpm','temp','fuel','range','gear','mobile','gps','speed'}
    battery_widgets = {'battery_soc','battery_voltage','battery_rate','battery_state'}
    if not required_widgets <= set(data['widgets']) or set(data['widgets']) - required_widgets - battery_widgets:
        raise ValueError('Unexpected or missing widget labels')
    return {'semantic': {int(k): v for k,v in data['semantic'].items()},
            'dbc': {(int(k.split(':')[0],16),k.split(':')[1]):v for k,v in data['dbc'].items()},
            'widgets': data['widgets']}


def _load_labels_file(path, uncollected=False):
    path = Path(path)
    with _lock:
        try:
            if path.stat().st_size > 128 * 1024:
                raise ValueError('Label configuration exceeds 128 KiB')
            data = json.loads(path.read_text(encoding='utf-8-sig'), object_pairs_hook=_unique_object)
            if uncollected:
                if not isinstance(data, dict) or set(data) != {'version', 'dbc'}:
                    raise ValueError('Expected version and dbc objects for uncollected labels')
                data = {**data, 'semantic': {str(i): str(i) for i in range(1, 6)},
                        'widgets': {key: key for key in ('rpm','temp','fuel','range','gear','mobile','gps','speed')}}
            labels = _validate(data)
            _last_good[path] = labels
            _last_error.pop(path, None)
            return deepcopy(labels)
        except (OSError, UnicodeError, ValueError) as error:
            message = str(error)
            if _last_error.get(path) != message:
                _logger.error('Invalid display label configuration %s: %s', path, message)
                _last_error[path] = message
            if path not in _last_good:
                raise ValueError(f'No valid display label configuration: {path}') from error
            return deepcopy(_last_good[path])


def load_labels():
    labels = _load_labels_file(LABEL_CONFIG_PATH)
    extra = _load_labels_file(UNCOLLECTED_LABEL_CONFIG_PATH, uncollected=True)
    labels['dbc_uncollected'] = extra['dbc']
    return labels


def frontend_labels(labels=None):
    labels = load_labels() if labels is None else labels
    return {'semantic_labels': {str(k):v for k,v in labels['semantic'].items()}, 'widget_labels': labels['widgets']}
