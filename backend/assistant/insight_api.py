"""Read-only HTTP routes for the driver profile, forecasts and trip digests (`/api/insights...`, WI-132)."""
import re
from urllib.parse import unquote

import time

from backend.trips.signals import drive_mode
from backend.driving.coaching import RANGES_MS, build_coaching, build_overview
from backend.driving.hotspots import brake_points, build_hotspots, grip_points, maneuver_points, speed_points
from backend.driving.hotspots import parse_query as parse_hotspots
from backend.trips.trip_digest import public_digest
from backend.trips.usual_routes import build_routes, route_detail

BACKFILL = 3   # digests rebuilt per request at most (schema 4 after WI-151): the page fills in a few visits, the server never stalls


class InsightRoutes:
    PREFIX = '/api/insights'

    def __init__(self, service):
        self.service = service

    def matches(self, path):
        return path.startswith(self.PREFIX + '/')

    def get(self, path, query):
        digests = self.service.digests
        if path == self.PREFIX + '/ai/status':
            status = self.service.ai.status()
            events = getattr(self.service, 'system_events', None)
            if events is not None:
                setting = events._setting('trip_ai')
                status['auto_report'] = {'enabled': setting['enabled'], 'telegram': setting['telegram']}
            return 200, status
        if path == self.PREFIX + '/coaching':   # the site has no device selector: the first device
            device = self.service.costs.default_device()
            return self.coaching_overview(device, query) if device else (404, {'error': 'unknown_device'})
        overview = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/coaching', path)
        if overview:
            return self.coaching_overview(unquote(overview[1]), query)
        place = re.fullmatch(re.escape(self.PREFIX) + r'(?:/devices/([^/]{1,64}))?/(routes|hotspots|heatmap|coverage|signal-trends)(?:/([0-9a-f]{12}))?', path)
        if place and not (place[2] in ('hotspots', 'heatmap', 'coverage', 'signal-trends') and place[3]):
            device = unquote(place[1]) if place[1] else self.service.costs.default_device()
            if not device or not digests.known_device(device):
                return 404, {'error': 'unknown_device'}
            if place[2] == 'heatmap':
                return self.heatmap(device, query)
            if place[2] == 'coverage':
                return self.coverage(device, query)
            if place[2] == 'signal-trends':
                return self.signal_trends(device)
            return self.hotspots(device, query) if place[2] == 'hotspots' else self.routes(device, place[3])
        if path == self.PREFIX + '/ai/stats':
            return 200, self.service.ai.stats((query.get('range') or ['24h'])[0], (query.get('model') or [''])[0])
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})/ai', path)
        if match:
            device = unquote(match[1])
            if not digests.known_device(device):
                return 404, {'error': 'unknown_device'}
            found = self.service.ai.cached('trip_report', f'trip:{int(match[2])}')
            return (200, {'insight': found}) if found else (404, {'error': 'no_insight'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})/coaching', path)
        if match:   # deterministic, no model call: the habits of this trip against the driver's own usual (WI-140)
            device = unquote(match[1])
            if not digests.known_device(device):
                return 404, {'error': 'unknown_device'}
            digest = digests.digest(device, int(match[2]))
            return 200, {'coaching': build_coaching(digest, digests.digests(device))}
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})/ai/job', path)
        if match:
            job = self.service.ai.job(int(match[2]))
            return (200, {'job': job}) if job else (404, {'error': 'no_job'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})', path)
        if match:
            device = unquote(match[1])
            return (200, digests.insight(device)) if digests.known_device(device) else (404, {'error': 'unknown_device'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/score-lab', path)
        if match:
            return self.score_lab(unquote(match[1]), query)
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})', path)
        if match:
            device = unquote(match[1])
            if not digests.known_device(device):
                return 404, {'error': 'unknown_device'}
            return 200, public_digest(digests.digest(device, int(match[2])))
        return 404, {'error': 'not_found'}

    def score_lab(self, device, query):
        """Drive Score diagnosis (WI-133): `?trips=15,17` (default: the last 8 completed trips)."""
        from backend.driving.score_lab import MAX_TRIPS, analyse, collect
        digests = self.service.digests
        if not digests.known_device(device):
            return 404, {'error': 'unknown_device'}
        raw = (query.get('trips') or [''])[0]
        if raw:
            try:
                ids = [int(part) for part in raw.split(',') if part]
            except ValueError as exc:
                raise ValueError('trips must be a comma-separated list of trip ids') from exc
            if not 1 <= len(ids) <= MAX_TRIPS or any(not 0 < i < 2 ** 63 for i in ids):
                raise ValueError(f'trips: 1..{MAX_TRIPS} valid ids')
        else:
            ids = digests.completed_trip_ids(device)[-8:]
        return 200, analyse(collect(self.service.trip_history, device, ids))

    def _zones(self):
        geofences = getattr(self.service, 'geofences', None)
        return geofences.zones() if geofences is not None else []

    def routes(self, device, rid=None):
        """GET .../routes (WI-152): usual routes; .../routes/{id}: one route with its trips. Digests still to build are reported."""
        digests = self.service.digests
        missing = digests.ensure(device, BACKFILL)
        items = digests.digests(device)
        if rid is None:
            return 200, {'device_id': device, **build_routes(items, self._zones()), 'digests_missing': missing}
        detail = route_detail(items, rid, self._zones())
        return (200, {'device_id': device, 'route': detail, 'digests_missing': missing}) if detail else (404, {'error': 'unknown_route'})

    def heatmap(self, device, query):
        """GET .../heatmap?range=30d|90d|365d|all (WI-162): GPS tracks of every completed trip, simplified, for the heat map of the routes."""
        from backend.trips.heatmap import HeatmapService, parse_range
        span = parse_range(query)
        service = getattr(self.service, 'heatmap', None)
        if service is None:
            service = self.service.heatmap = HeatmapService(self.service.trip_history, self.service.digests)
        return 200, service.overview(device, span)

    def coverage(self, device, query):
        """GET .../coverage?range=30d|90d|365d|all (WI-169): mobile-network coverage cells aggregated from the digests' private signal points."""
        from backend.trips.coverage_map import build_coverage, parse_range
        span = parse_range(query)
        digests = self.service.digests
        missing = digests.ensure(device, BACKFILL)
        return 200, {'device_id': device, **build_coverage(digests.digests(device), time.time_ns() // 1_000_000, span), 'digests_missing': missing}

    def signal_trends(self, device):
        """GET .../signal-trends (GUI-099): one row per recent trip (limits, climate, modes, elevation) from the public digests, no positions."""
        from backend.trips.signal_trends import build
        digests = self.service.digests
        missing = digests.ensure(device, BACKFILL)
        return 200, {'device_id': device, **build(digests.digests(device)), 'digests_missing': missing}

    def hotspots(self, device, query):
        """GET .../hotspots?range=&categories=&min_severity= (WI-153): recurring spots of hard maneuvers and hard braking."""
        days, categories, severity = parse_hotspots(query)
        digests = self.service.digests
        missing = digests.ensure(device, BACKFILL)
        with digests.storage.reader() as c:
            points = maneuver_points(c, device)
        items = digests.digests(device)
        points += brake_points(items)
        if 'slip' in categories:
            points += grip_points(items)
        if 'speeding' in categories:
            points += speed_points(items)
        now = time.time_ns() // 1_000_000
        return 200, {'device_id': device, **build_hotspots(points, now, days, categories, severity), 'digests_missing': missing}

    def coaching_overview(self, device, query):
        """GET .../coaching?range=7d|30d|90d|all: the habits of every trip of the period against the driver's usual (WI-141). No model call."""
        digests = self.service.digests
        if not digests.known_device(device):
            return 404, {'error': 'unknown_device'}
        span = (query.get('range') or ['30d'])[0]
        if span != 'all' and span not in RANGES_MS:
            raise ValueError('range must be 7d, 30d, 90d or all')
        now = time.time_ns() // 1_000_000
        start = 0 if span == 'all' else now - RANGES_MS[span]
        items = digests.digests(device)
        return 200, {'device_id': device, 'range': span, **build_overview(items, start, now + 1),
                     'drive_modes': drive_mode.aggregate(items, start, now + 1)}   # WI-168

    def ask(self, device, data):
        """POST .../ask {question}: «Chiedi ai tuoi dati» (WI-139). One model call at most; the numbers come from the database."""
        service = self.service
        if not service.digests.known_device(device):
            return 404, {'error': 'unknown_device'}
        question = data.get('question') if isinstance(data, dict) else None
        if not isinstance(question, str):
            raise ValueError('question must be a string')
        questions = getattr(service, 'questions', None)
        if questions is None or not questions.enabled:
            return 409, {'error': 'ai_disabled'}
        result = questions.ask(device, question, data.get('context'))   # ValueError (length) becomes a 400
        return (503 if result['status'] == 'unavailable' else 200), result

    def ai_control(self, action, data):
        """POST /ai/settings {model?, thinking?}: the model and reasoning level chosen on the page.
        POST /ai/test {model, thinking?}: test mode, one tiny real call to that model."""
        ai = self.service.ai
        if not isinstance(data, dict):
            raise ValueError('body must be an object')
        for key in ('model', 'thinking'):
            if key in data and not isinstance(data[key], str):
                raise ValueError(f'{key} must be a string')
        if action == 'settings':
            ai.set_preferences(data.get('model'), data.get('thinking'))
            return 200, ai.status()
        if not ai.enabled:
            return 409, {'error': 'ai_disabled'}
        return 200, {'result': ai.test_model(data.get('model', ''), data.get('thinking', ''))}

    def post(self, path, data):
        """POST .../trips/{id}/ai: write (or fetch from the cache) the assistant text of a trip (costs one model call at most);
        POST .../ask (or /api/insights/ask): a question about the user's data (WI-139)."""
        ask = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/ask', path)
        if ask:
            return self.ask(unquote(ask[1]), data)
        if path in (self.PREFIX + '/ai/settings', self.PREFIX + '/ai/test'):
            return self.ai_control(path.rsplit('/', 1)[1], data)
        if path == self.PREFIX + '/ask':   # the site has no device selector: the first device answers
            device = self.service.costs.default_device()
            return self.ask(device, data) if device else (404, {'error': 'unknown_device'})
        match = re.fullmatch(re.escape(self.PREFIX) + r'/devices/([^/]{1,64})/trips/([0-9]{1,18})/ai', path)
        if not match:
            return 404, {'error': 'not_found'}
        device, ai = unquote(match[1]), self.service.ai
        if not self.service.digests.known_device(device):
            return 404, {'error': 'unknown_device'}
        if not ai.enabled:
            return 409, {'error': 'ai_disabled'}
        force = bool(isinstance(data, dict) and data.get('force') is True)
        if isinstance(data, dict) and data.get('background') is True:  # long generations: answer now, the page follows `.../ai/job`
            return 202, {'job': ai.start_job(device, int(match[2]), force)}
        found = ai.trip_report(device, int(match[2]), force=force)
        return (200, {'insight': found}) if found else (503, {'error': 'ai_unavailable', 'status': ai.status()})
