"""Calendario dei viaggi (`GET /api/trips/calendar`, WI-172): un elemento per viaggio concluso con inizio, durata e km.

Legge solo `physical_trips`, `trip_titles` e i riassunti già salvati (`trip_digests`): non costruisce riassunti e non ricalcola statistiche
(a differenza di `/driving/trips` e `/api/costs/summary`). Un viaggio senza riassunto compare lo stesso, con km e minuti nulli."""
import json
import sqlite3
import time
from urllib.parse import unquote

from backend.trips.trip_digest import local_time

DEFAULT_DAYS, MAX_DAYS = 365, 800
DAY_MS = 86_400_000


def calendar(storage, device, days=DEFAULT_DAYS, now=None):
    """Viaggi conclusi degli ultimi `days` giorni, dal più vecchio; giorno, giorno della settimana (0 = lunedì) e ora sono quelli locali (Europe/Rome)."""
    now = time.time_ns() // 1_000_000 if now is None else now
    since = now - days * DAY_MS
    sql = """SELECT p.id, p.created_at_ms, NULLIF(p.name,''), %s, d.digest FROM physical_trips p
             LEFT JOIN trip_digests d ON d.trip_id=p.id AND d.device_id=p.device_id %s
             WHERE p.device_id=? AND p.state='COMPLETED' AND p.created_at_ms>=? AND p.created_at_ms<=?
               AND NOT EXISTS(SELECT 1 FROM physical_trip_merges WHERE source_trip_id=p.id)
               AND NOT EXISTS(SELECT 1 FROM physical_trip_management WHERE trip_id=p.id AND status='removed')
             ORDER BY p.created_at_ms, p.id"""
    with storage.reader() as c:
        try:
            rows = c.execute(sql % ('t.title', 'LEFT JOIN trip_titles t ON t.trip_id=p.id'), (device, since, now)).fetchall()
        except sqlite3.OperationalError:   # senza la tabella dei titoli (database vecchio)
            rows = c.execute(sql % ('NULL', ''), (device, since, now)).fetchall()
    trips, missing = [], 0
    for trip_id, start, name, title, raw in rows:
        km = minutes = None
        if raw:
            try:
                digest = json.loads(raw)
                km, minutes = digest.get('distance_km'), digest.get('duration_min')
            except ValueError:
                pass
        if km is None:
            missing += 1
        local = local_time(start)
        trips.append({'trip_id': trip_id, 'start_ms': start, 'day': local.date().isoformat(), 'weekday': local.weekday(), 'hour': local.hour,
                      'km': km, 'minutes': minutes, 'title': name or title})
    return {'since_ms': since, 'days': days, 'trips': trips, 'digests_missing': missing}


class CalendarRoutes:
    PATH = '/api/trips/calendar'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path == self.PATH

    def get(self, path, query):
        values = query.get('device')
        device = unquote(values[0]) if values and values[0] else self.service.costs.default_device()
        if not device or not self.service.digests.known_device(device):
            return 404, {'error': 'unknown_device'}
        try:
            days = int((query.get('days') or [DEFAULT_DAYS])[0])
        except ValueError:
            return 400, {'error': 'invalid_days', 'message': 'days must be an integer'}
        days = max(1, min(MAX_DAYS, days))
        return 200, {'device_id': device, **calendar(self.service.digests.storage, device, days)}
