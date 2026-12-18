"""Rotte della webapp per il telefono (`/api/app/...`, WI-145).

L'app legge quasi tutto dalle rotte che usa già il sito; qui c'è solo ciò che al sito non serviva in un colpo: lo stato dell'auto
per la schermata principale (in viaggio o parcheggiata, dove è parcheggiata, carburante e autonomia), con una richiesta sola,
e il meteo di adesso dove l'auto è stata vista l'ultima volta, per la scena 3D della scheda «Auto» (WI-147, ADR-0133);
con `?trip=<id>&at=<ms>` il meteo di quell'ora dove il viaggio è finito, per la scena del Replay (WI-157).
"""
import time
from urllib.parse import unquote

ONLINE_MS = 120_000   # data younger than this: the car is sending right now


def _now_ms():
    return time.time_ns() // 1_000_000


class AppRoutes:
    PREFIX = '/api/app'

    def __init__(self, service, clock=_now_ms):
        self.service, self._clock = service, clock

    def matches(self, path):
        return path == self.PREFIX or path.startswith(self.PREFIX + '/')

    def _device(self, query):
        values = query.get('device')
        if values:
            device = unquote(values[0])
            return device if self.service.digests.known_device(device) else None
        devices = self.service.storage.list_devices(1, 0)
        return devices[0]['device_id'] if devices else None

    def get(self, path, query):
        if path not in (self.PREFIX + '/car', self.PREFIX + '/weather'):
            return 404, {'error': 'not_found'}
        device = self._device(query)
        if device is None:
            return 404, {'error': 'unknown_device'}
        if path.endswith('/weather') and 'trip' in query:
            return self.trip_weather(device, query)
        return 200, self.car(device) if path.endswith('/car') else self.weather(device)

    def _last_trip(self, device):
        storage = self.service.storage
        with storage._lock:
            row = storage.connection.execute(
                "SELECT id, state, created_at_ms FROM physical_trips WHERE device_id=? AND state IN ('IN_PROGRESS','COMPLETED') "
                'ORDER BY id DESC LIMIT 1', (device,)).fetchone()
        return {'id': row['id'], 'state': row['state'], 'started_ms': row['created_at_ms']} if row else None

    def weather(self, device):
        """Weather now at the last known position (end of the last trip, or the trip in progress). Coordinates rounded to ~1 km."""
        trip = self._last_trip(device)
        position = self.service.system_events.last_position(trip['id']) if trip else None
        if not position:
            return {'device_id': device, 'position': None, 'weather': None, 'reason': 'no_position'}
        source = getattr(self.service, 'weather', None)
        try:
            weather = source.current(*position) if source is not None else None
        except Exception:  # noqa: BLE001 - the scene keeps a clear sky
            weather = None
        return {'device_id': device, 'position': {'latitude': round(position[0], 2), 'longitude': round(position[1], 2),
                                                  'source': 'live' if trip['state'] == 'IN_PROGRESS' else 'parking'},
                'weather': weather, 'reason': None if weather else 'unavailable'}

    def trip_weather(self, device, query):
        """Weather at the hour of a moment of a trip (scene of the Replay, WI-157): where the trip ended, rounded to ~1 km [D] (one area per trip,
        like the «Auto» card), at `at` (ms). The client never sends coordinates: the backend looks them up."""
        try:
            trip_id, at = int(query['trip'][0]), int(query['at'][0])
        except (KeyError, IndexError, ValueError, TypeError):
            return 400, {'error': 'bad_request'}
        storage = self.service.storage
        with storage._lock:
            row = storage.connection.execute('SELECT id, created_at_ms FROM physical_trips WHERE id=? AND device_id=?', (trip_id, device)).fetchone()
        if row is None:
            return 404, {'error': 'unknown_trip'}
        if at < row['created_at_ms'] - 3_600_000 or at > self._clock() + 60_000:
            return 400, {'error': 'bad_time'}
        position = self.service.system_events.last_position(trip_id)
        body = {'device_id': device, 'trip_id': trip_id, 'at_ms': at, 'position': None, 'weather': None}
        if not position:
            return 200, {**body, 'reason': 'no_position'}
        source = getattr(self.service, 'weather', None)
        try:
            weather = source.at(position[0], position[1], at) if source is not None else None
        except Exception:  # noqa: BLE001 - the scene keeps a clear sky
            weather = None
        return 200, {**body, 'position': {'latitude': round(position[0], 2), 'longitude': round(position[1], 2)},
                     'weather': weather, 'reason': None if weather else 'unavailable'}

    def car(self, device):
        now = self._clock()
        storage = self.service.storage
        seen = next((d['last_seen_ms'] for d in storage.list_devices(1000, 0) if d['device_id'] == device), None)
        trip = self._last_trip(device)
        parking = None
        if trip and trip['state'] == 'COMPLETED':
            position = self.service.system_events.last_position(trip['id'])
            if position:
                parking = {'latitude': position[0], 'longitude': position[1], 'trip_id': trip['id']}
        try:
            fuel = self.service.digests.latest_fuel(device, now)
        except Exception:  # noqa: BLE001 - fuel is a bonus on this screen, never a reason to fail it
            fuel = None
        age = None if seen is None else max(0, now - seen)
        return {'device_id': device, 'now_ms': now, 'last_seen_ms': seen, 'age_ms': age, 'online': age is not None and age < ONLINE_MS,
                'driving': bool(trip and trip['state'] == 'IN_PROGRESS'), 'trip': trip, 'parking': parking, 'fuel': fuel}
