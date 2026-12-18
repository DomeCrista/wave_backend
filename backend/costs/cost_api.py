"""HTTP routes for refuels, fuel prices and the cost dashboard (`/api/costs...`, WI-135)."""
import math
import re
from urllib.parse import unquote


class CostRoutes:
    PREFIX = '/api/costs'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    @staticmethod
    def _number(query, name, default=None, integer=False):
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

    def get(self, path, query):
        costs = self.service.costs
        if path == self.PREFIX + '/settings':
            return 200, costs.settings_payload()
        if path == self.PREFIX + '/summary':
            device = self._device(query)
            if device is None:
                return 404, {'error': 'unknown_device'}
            return 200, costs.summary(device, self._number(query, 'from', integer=True), self._number(query, 'to', integer=True),
                                      (query.get('group') or ['day'])[0])
        if path == self.PREFIX + '/forecast':
            device = self._device(query)
            if device is None:
                return 404, {'error': 'unknown_device'}
            return 200, costs.forecast(device)
        if path == self.PREFIX + '/climate':
            device = self._device(query)
            if device is None:
                return 404, {'error': 'unknown_device'}
            return 200, costs.climate(device)
        if path == self.PREFIX + '/stations':
            lat, lon = self._number(query, 'lat'), self._number(query, 'lon')
            if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError('lat and lon are required')
            settings = costs.refuels.settings()
            radius = int(self._number(query, 'radius', settings['radius_m'], integer=True))
            if not 30 <= radius <= 2000:
                raise ValueError('radius must be 30..2000')
            at = self._number(query, 'at', integer=True)
            from backend.costs.fuel_prices import now_ms
            return 200, {'items': costs.prices.candidates(lat, lon, settings['fuel'], settings['self_service'],
                                                          now_ms() if at is None else at, radius, limit=10)}
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})', path)
        if match:
            device = unquote(match[1])
            if not self.service.digests.known_device(device):
                return 404, {'error': 'unknown_device'}
            found = costs.trip_cost(device, int(match[2]))
            return (200, found) if found else (404, {'error': 'unknown_trip'})
        return 404, {'error': 'not_found'}

    def post(self, path, data, query=None):
        costs = self.service.costs
        if path == self.PREFIX + '/settings':
            costs.refuels.update_settings(data)
            return 200, costs.settings_payload()
        if path == self.PREFIX + '/prices/refresh':
            return (202, {'status': 'started'}) if costs.refresh_prices() else (409, {'error': 'import_running'})
        if path == self.PREFIX + '/refuels':
            device = self._device(query or {})
            if device is None:
                return 404, {'error': 'unknown_device'}
            return 201, {'item': costs.refuels.create(device, data)}
        return 404, {'error': 'not_found'}

    def patch(self, path, data):
        match = re.fullmatch(re.escape(self.PREFIX) + r'/refuels/([0-9]{1,18})', path)
        if not match:
            return 404, {'error': 'not_found'}
        item = self.service.costs.refuels.update(int(match[1]), data)
        return (200, {'item': item}) if item else (404, {'error': 'refuel_not_found'})
