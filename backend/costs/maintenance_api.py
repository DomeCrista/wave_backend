"""HTTP routes of the maintenance section (`/api/maintenance...`, WI-137)."""
import math
import re
from urllib.parse import unquote


class MaintenanceRoutes:
    PREFIX = '/api/maintenance'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    @staticmethod
    def _number(query, name, default=None, integer=True):
        values = query.get(name)
        if not values or values[0] == '':
            return default
        try:
            value = int(values[0]) if integer else float(values[0])
        except ValueError as exc:
            raise ValueError(f'{name} must be a number') from exc
        if not math.isfinite(value):
            raise ValueError(f'{name} must be finite')
        return value

    def _device(self, query):
        values = query.get('device')
        device = unquote(values[0]) if values else self.service.costs.default_device()
        if not device or not self.service.digests.known_device(device):
            return None
        return device

    # ---- GET -----------------------------------------------------------------------------------------
    def get(self, path, query):
        maintenance = self.service.maintenance
        if path == self.PREFIX + '/status':
            device = self._device(query)
            return (200, maintenance.status(device)) if device else (404, {'error': 'unknown_device'})
        if path == self.PREFIX + '/tyres':   # WI-166: pressione gomme indiretta (sperimentale)
            device = self._device(query)
            return (200, self.service.tyres.status(device)) if device else (404, {'error': 'unknown_device'})
        if path == self.PREFIX + '/log':
            device = self._device(query)
            if device is None:
                return 404, {'error': 'unknown_device'}
            items = maintenance.list_logs(device, self._number(query, 'from'), self._number(query, 'to'), self._number(query, 'item'),
                                          (query.get('voided') or ['0'])[0] == '1', self._number(query, 'limit', 200))
            return 200, {'items': items}
        return 404, {'error': 'not_found'}

    def attachment_id(self, path):
        match = re.fullmatch(re.escape(self.PREFIX) + r'/attachments/([0-9]{1,18})', path)
        return int(match[1]) if match else None

    # ---- writes ----------------------------------------------------------------------------------------
    def post(self, path, data, query=None):
        maintenance = self.service.maintenance
        query = query or {}
        if path == self.PREFIX + '/settings':
            return 200, {'settings': maintenance.update_settings(data)}
        if path == self.PREFIX + '/tyres/calibrate':   # «Ho controllato le gomme» (WI-166)
            device = self._device(query)
            return (201, self.service.tyres.calibrate(device, data)) if device else (404, {'error': 'unknown_device'})
        if path == self.PREFIX + '/items':
            device = self._device(query)
            return (201, {'item': maintenance.create_item(device, data)}) if device else (404, {'error': 'unknown_device'})
        if path == self.PREFIX + '/log':
            device = self._device(query)
            return (201, {'item': maintenance.create_log(device, data)}) if device else (404, {'error': 'unknown_device'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/log/([0-9]{1,18})/(void|restore)', path)
        if match:
            entry = maintenance.void_log(int(match[1]), match[2] == 'void')
            return (200, {'item': entry}) if entry else (404, {'error': 'log_not_found'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/attachments/([0-9]{1,18})/void', path)
        if match:
            return (200, {'status': 'voided'}) if maintenance.void_attachment(int(match[1])) else (404, {'error': 'attachment_not_found'})
        return 404, {'error': 'not_found'}

    def upload_target(self, path):
        """Log id of `POST /api/maintenance/log/<id>/attachments` (raw body), else None."""
        match = re.fullmatch(re.escape(self.PREFIX) + r'/log/([0-9]{1,18})/attachments', path)
        return int(match[1]) if match else None

    def patch(self, path, data):
        maintenance = self.service.maintenance
        match = re.fullmatch(re.escape(self.PREFIX) + r'/items/([0-9]{1,18})', path)
        if match:
            item = maintenance.update_item(int(match[1]), data)
            return (200, {'item': item}) if item else (404, {'error': 'item_not_found'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/log/([0-9]{1,18})', path)
        if match:
            entry = maintenance.update_log(int(match[1]), data)
            return (200, {'item': entry}) if entry else (404, {'error': 'log_not_found'})
        return 404, {'error': 'not_found'}
