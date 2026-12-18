import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import test_trip_history_replay as fixtures
from backend.assistant.insight_api import InsightRoutes
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.trips.trip_digest import (auto_title, similar_routes, SCHEMA_VERSION, TANK_L, TripDigestService, build_digest, build_forecasts, build_profile,
                                 confidence, local_time, next_slot, part_of_day, public_digest, slot_key)

DAY = 86_400_000


def ms(year, month, day, hour=12, minute=0):
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def make_digest(trip_id, start_ms, km=20.0, minutes=30.0, l100=6.0, score=80.0, style=None, categories=None, reference=None,
                model='maneuver-score-1.1.0', overview_extra=None):
    local = local_time(start_ms)
    stats = {'distance_km': km, 'duration_ms': minutes * 60000, 'speed_max_kmh': 100.0, 'has_can': True,
             'coverage_percent': 98.0, 'maneuvers': {'total': 4, 'by_type': {'braking': {'hard': 3}, 'steering': {'hard': 1}}},
             'drive_score': {'score': score, 'status': 'provisional', 'model': model, 'rate_per_100km': 2.0,
                             'categories': categories or {'braking': 70.0, 'acceleration': 85.0, 'steering': 90.0, 'smoothness': 80.0}}}
    overview = {'speed_mean_kmh': 40.0, 'fuel': {'l_per_100km': l100, 'liters': l100 * km / 100}, **(overview_extra or {})}
    refs = [{'consumption_l100km': reference}] if reference else []
    digest = build_digest('dev-secret', trip_id, start_ms, stats, overview, {'urban': 600, 'extra': 300, 'fast': 100}, refs,
                          style, now=start_ms + 3600_000)
    assert digest['when']['hour'] == local.hour
    return digest


class LocalTimeTest(unittest.TestCase):
    def test_europe_rome_dst_boundaries_without_tzdata(self):
        self.assertEqual(local_time(ms(2026, 1, 15, 10)).hour, 11)
        self.assertEqual(local_time(ms(2026, 7, 1, 10)).hour, 12)
        self.assertEqual(local_time(ms(2026, 3, 29, 0, 59)).hour, 1)   # still CET
        self.assertEqual(local_time(ms(2026, 3, 29, 1, 0)).hour, 3)    # CEST from 01:00 UTC
        self.assertEqual(local_time(ms(2026, 10, 25, 0, 59)).hour, 2)  # still CEST
        self.assertEqual(local_time(ms(2026, 10, 25, 1, 0)).hour, 2)   # CET from 01:00 UTC

    def test_parts_slots_and_confidence(self):
        self.assertEqual([part_of_day(h) for h in (3, 7, 13, 17, 22)], ['notte', 'mattina', 'pranzo', 'pomeriggio', 'sera'])
        self.assertEqual(slot_key(local_time(ms(2026, 11, 14, 8))), 'weekend mattina')   # Saturday
        self.assertEqual(slot_key(local_time(ms(2026, 11, 16, 8))), 'feriale mattina')  # Monday
        self.assertEqual([confidence(n) for n in (0, 1, 3, 10)], [None, 'bassa', 'media', 'alta'])


class DigestTest(unittest.TestCase):
    def test_digest_content_and_public_form(self):
        digest = make_digest(7, ms(2026, 11, 16, 7), style='calm', reference=6.2)
        self.assertEqual(digest['when'], {'weekday': 0, 'day_type': 'feriale', 'part': 'mattina', 'hour': 8})
        self.assertEqual(digest['speed_mix'], {'urban': 0.6, 'extra': 0.3, 'fast': 0.1})
        self.assertEqual(digest['maneuvers'], {'total': 4, 'per_100km': 20.0, 'by_type': {'braking': 3, 'steering': 1}})
        self.assertEqual(digest['fuel']['reference_l_per_100km'], 6.2)
        self.assertEqual(digest['user_style'], 'calmo')
        public = public_digest(digest)
        for hidden in ('trip_id', 'device_id', 'start_ms', 'built_at_ms'):
            self.assertNotIn(hidden, public)
        self.assertNotIn('dev-secret', str(public))

    def test_digest_survives_missing_pieces(self):
        digest = build_digest('d', 1, ms(2026, 11, 16, 7), {'distance_km': None, 'duration_ms': None}, None, {}, [], None)
        self.assertIsNone(digest['speed_mix'])
        self.assertIsNone(digest['maneuvers']['per_100km'])
        self.assertIsNone(digest['fuel']['l_per_100km'])


class ProfileAndForecastTest(unittest.TestCase):
    def trips(self):
        # 10 weekday-morning commutes (Tue-Fri, Mon...), consumption and score worse in the last five, plus a noise trip
        days = (3, 4, 5, 6, 9, 10, 11, 12, 13, 16)
        items = [make_digest(i, ms(2026, 11, day, 6, 30), km=20, l100=5.5, score=85) for i, day in enumerate(days[:5], 1)]
        items += [make_digest(i, ms(2026, 11, day, 6, 30), km=20, l100=6.5, score=70, style='sporty')
                  for i, day in enumerate(days[5:], 6)]
        items.append(make_digest(20, ms(2026, 11, 12, 9), km=0.3))
        return sorted(items, key=lambda d: d['start_ms'])

    def test_profile(self):
        profile = build_profile(self.trips())
        self.assertEqual((profile['trips'], profile['confidence']), (10, 'alta'))
        self.assertEqual(profile['slots']['feriale mattina']['n'], 10)
        self.assertEqual(profile['typical']['km'], 20.0)
        self.assertEqual(profile['consumption']['mean_l_per_100km'], 6.0)
        self.assertEqual((profile['consumption']['recent_l_per_100km'], profile['consumption']['prior_l_per_100km']), (6.5, 5.5))
        self.assertEqual(profile['driving']['user_styles'], {'sportivo': 5})
        self.assertEqual(profile['active_days'], 10)
        self.assertEqual(build_profile([])['trips'], 0)

    def test_forecasts_trend_style_and_next_trip(self):
        profile = build_profile(self.trips())
        forecast = build_forecasts(profile, None, ms(2026, 11, 15, 18))  # Sunday evening -> next is Monday morning
        self.assertEqual(forecast['next_trip']['label'], 'domani mattina')
        self.assertEqual((forecast['next_trip']['km'], forecast['next_trip']['confidence']), (20.0, 'alta'))
        self.assertEqual((forecast['consumption']['direction'], forecast['consumption']['change_percent']), ('in aumento', 18.2))
        self.assertEqual(forecast['driving_style']['direction'], 'in peggioramento')
        self.assertEqual(forecast['driving_style']['weakest_category'], 'braking')
        self.assertNotIn('fuel', forecast)

    def test_fuel_forecast_uses_percent_then_litres(self):
        profile = build_profile(self.trips())
        forecast = build_forecasts(profile, {'percent': 50.0, 'litres': 30.0, 'range_km': 310}, ms(2026, 11, 15, 18))
        fuel = forecast['fuel']
        self.assertEqual(fuel['litres'], 22.0)            # the car's own percent wins over the float gauge
        rate = profile['consumption']['mean_l_per_100km']
        self.assertAlmostEqual(fuel['km_to_empty'], 22.0 / rate * 100, delta=1)
        self.assertAlmostEqual(fuel['km_to_reserve'], 17.0 / rate * 100, delta=1)
        self.assertEqual(fuel['car_range_km'], 310)
        self.assertIsNotNone(fuel['days_to_reserve'])
        litres_only = build_forecasts(profile, {'litres': 11.5}, ms(2026, 11, 15, 18))['fuel']
        self.assertEqual((litres_only['litres'], litres_only['percent']), (11.5, round(11.5 / TANK_L * 100)))

    def test_empty_profile_has_no_forecasts_and_next_slot_falls_back(self):
        self.assertEqual(build_forecasts(build_profile([]), {'percent': 50}, ms(2026, 11, 15, 18)), {})
        profile = {'slots': {'weekend sera': {'n': 2}}}
        self.assertEqual(next_slot(profile, ms(2026, 11, 16, 12)), ('weekend sera', 'weekend sera'))  # Monday: none in 48 h
        self.assertEqual(next_slot(profile, ms(2026, 11, 15, 18))[1], 'oggi sera')
        self.assertIsNone(next_slot({'slots': {'weekend sera': {'n': 1}}}, ms(2026, 11, 16, 12)))  # one day is not a habit
        self.assertIsNone(next_slot({'slots': {}}, 0))

    def test_two_trips_on_one_evening_are_not_a_habit(self):
        # what the real data showed: 2 trips, 1 day, both "feriale sera"
        trips = [make_digest(1, ms(2026, 11, 9, 18, 5), km=12), make_digest(2, ms(2026, 11, 9, 19, 33), km=13)]
        profile = build_profile(trips)
        self.assertEqual((profile['slots']['feriale sera']['n'], profile['slots']['feriale sera']['trips']), (1, 2))
        self.assertNotIn('next_trip', build_forecasts(profile, None, ms(2026, 11, 10, 8)))

    def test_saturated_score_is_flagged_unreliable(self):
        # real data: score 0, steering 0.1, smoothness 0 and 922 manoeuvres per 100 km on a trip the user rated "calm"
        trip = make_digest(1, ms(2026, 11, 9, 18), km=25, score=0.0, style='calm', model='maneuver-score-1.0.0',
                           categories={'braking': 100.0, 'acceleration': 64.6, 'steering': 0.1, 'smoothness': 0.0})
        trip['maneuvers']['per_100km'] = 921.9
        trip2 = dict(trip, trip_id=2, start_ms=ms(2026, 11, 10, 18))
        driving = build_forecasts(build_profile([trip, trip2]), None, ms(2026, 11, 11, 8))['driving_style']
        self.assertFalse(driving['score_reliable'])
        self.assertIn('modello 1.0.0', driving['score_note'])
        self.assertEqual(driving['user_styles'], {'calmo': 2})
        good = build_forecasts(self_profile := build_profile([make_digest(1, ms(2026, 11, 9, 18))]), None, ms(2026, 11, 11, 8))
        self.assertTrue(good['driving_style']['score_reliable'])  # model 1.1.0 with a meaningful score
        self.assertTrue(self_profile)

    def test_fuel_prefers_the_cars_range_until_the_model_has_history(self):
        level = {'percent': 98.0, 'litres': 43.1, 'range_km': 700}
        few = build_forecasts(build_profile([make_digest(1, ms(2026, 11, 9, 18), l100=4.6, km=25)]), level, ms(2026, 11, 10, 8))['fuel']
        self.assertEqual(few['estimate_source'], 'auto')
        self.assertAlmostEqual(few['km_to_empty'], 700, delta=1)         # the car's own range, not the model's 937 km
        self.assertAlmostEqual(few['car_implied_l_per_100km'], 6.16, places=2)
        self.assertAlmostEqual(few['model_l_per_100km'], 4.6)
        days = (3, 4, 5, 6, 9)
        many = build_profile([make_digest(i, ms(2026, 11, d, 6, 30), l100=4.6) for i, d in enumerate(days, 1)] +
                             [make_digest(i, ms(2026, 11, d, 6, 30), l100=4.6) for i, d in enumerate((10, 11, 12, 13), 6)])
        self.assertEqual(many['consumption']['confidence'], 'media')
        enough = build_forecasts(many, level, ms(2026, 11, 14, 8))['fuel']
        self.assertEqual(enough['estimate_source'], 'modello')
        self.assertGreater(enough['km_to_empty'], 800)
        self.assertEqual(build_forecasts(many, {'percent': 50.0}, ms(2026, 11, 14, 8))['fuel']['estimate_source'], 'modello')


class FakeSource:
    def __init__(self, stats=None):
        self.version, self.calls, self.stats = 1, 0, stats or {'distance_km': 12.0, 'duration_ms': 900000, 'maneuvers': {'total': 2}}

    def trip(self, device, trip_id):
        return {'boundary_version': self.version, 'created_at_ms': ms(2026, 11, 16, 7)}

    def statistics(self, device, trip_id):
        self.calls += 1
        return self.stats

    def overview(self, device, trip_id):
        return {'speed_mean_kmh': 40, 'fuel': {'l_per_100km': 6.0, 'liters': 0.72}}

    def speed_seconds(self, device, trip_id):
        return {'urban': 10, 'extra': 0, 'fast': 0}

    def references(self, device, trip_id):
        return []

    def style(self, device, trip_id):
        return None


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        IngestionService(self.storage)  # creates the driving tables
        self.storage.connection.execute('PRAGMA foreign_keys=OFF')
        self.source = FakeSource()
        self.service = TripDigestService(self.storage, self.source, clock=lambda: 5)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def add_trip(self, state='COMPLETED'):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(
                "INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('dev',?, 'observed', ?)",
                (state, ms(2026, 11, 16, 7))).lastrowid

    def test_digest_is_cached_until_the_trip_boundaries_change(self):
        trip = self.add_trip()
        first = self.service.digest('dev', trip)
        self.service.digest('dev', trip)
        self.assertEqual(self.source.calls, 1)
        self.source.version = 2
        self.service.digest('dev', trip)
        self.assertEqual(self.source.calls, 2)
        self.assertEqual(first['schema'], SCHEMA_VERSION)

    def test_ensure_is_bounded_and_digests_only_list_completed_trips(self):
        ids = [self.add_trip() for _ in range(4)]
        self.add_trip('IN_PROGRESS')
        self.assertEqual(self.service.ensure('dev', limit=3), 1)
        self.assertEqual(self.service.ensure('dev', limit=3), 0)
        self.assertEqual([d['trip_id'] for d in self.service.digests('dev')], ids)

    def test_two_pages_together_build_each_digest_once(self):
        """Spese e previsione arrivano insieme: la seconda aspetta la prima e non costruisce altro."""
        import threading
        for _ in range(4):
            self.add_trip()
        started, release, results = threading.Event(), threading.Event(), []
        slow = self.source.statistics

        def statistics(device, trip_id):
            started.set(); release.wait(5)
            return slow(device, trip_id)
        self.source.statistics = statistics
        first = threading.Thread(target=lambda: results.append(self.service.ensure('dev', limit=3)))
        first.start(); started.wait(5)
        second = threading.Thread(target=lambda: results.append(self.service.ensure('dev', limit=3)))
        second.start(); second.join(.2)
        self.assertTrue(second.is_alive())   # aspetta la prima invece di costruire in parallelo
        release.set(); first.join(5); second.join(5)
        self.assertEqual((sorted(results), self.source.calls), ([1, 1], 3))

    def test_a_digest_asked_while_it_is_being_built_is_built_once(self):
        import threading
        trip = self.add_trip()
        started, release, out = threading.Event(), threading.Event(), []
        slow = self.source.statistics

        def statistics(device, trip_id):
            started.set(); release.wait(5)
            return slow(device, trip_id)
        self.source.statistics = statistics
        threads = [threading.Thread(target=lambda: out.append(self.service.digest('dev', trip))) for _ in range(2)]
        threads[0].start(); started.wait(5); threads[1].start(); threads[1].join(.2)
        release.set()
        for t in threads:
            t.join(5)
        self.assertEqual((len(out), self.source.calls), (2, 1))

    def test_unknown_trip_and_latest_fuel(self):
        self.source.trip = lambda device, trip_id: None
        with self.assertRaises(ValueError):
            self.service.digest('dev', 99)
        self.assertIsNone(self.service.latest_fuel('dev'))
        c = self.storage.connection
        with self.storage._lock, c:
            ids = {}
            for key, (can_id, name, unit) in {'l': (0x612, 'INFO_NIV_CARB', 'L'), 'p': (0x54E, 'FILTERED_FUEL_LEVEL', '%')}.items():
                ids[key] = c.execute('INSERT INTO dbc_signal_definitions(can_id,signal_name,unit) VALUES(?,?,?)',
                                     (can_id, name, unit)).lastrowid
            for i, (litres, quality) in enumerate(((30.0, 1), (29.5, 1), (11.0, 3)), 1):
                c.execute("""INSERT INTO messages(id,device_id,boot_id,trip_number,sequence_number,uptime_ms,firmware_version,
                             dbc_sha256,raw_payload,received_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                          (i, 'dev', '1', 1, i, i, 'f', 'd', b'x', 1000 + i))
                c.execute('INSERT INTO dbc_samples VALUES(?,?,?,?,?)', (i, ids['l'], litres, quality, 10))
            c.execute('INSERT INTO dbc_samples VALUES(?,?,?,?,?)', (2, ids['p'], 67.0, 1, 10))
        fuel = self.service.latest_fuel('dev')
        self.assertEqual((fuel['litres'], fuel['percent']), (29.5, 67.0))  # the invalid newest reading is skipped
        self.assertNotIn('range_km', fuel)


class RealServicesTest(unittest.TestCase):
    """The adapter against the real trip history services, on the repository's driving fixture."""
    setUp = fixtures.TripHistoryTests.setUp
    tearDown = fixtures.TripHistoryTests.tearDown

    def test_digest_from_real_services_is_cached_and_anonymous(self):
        digest = self.service.digests.digest(fixtures.DEVICE, self.trip)
        self.assertEqual(digest['trip_id'], self.trip)
        self.assertIn('part', digest['when'])
        self.assertAlmostEqual(sum(digest['speed_mix'].values()), 1.0, places=2)
        self.assertIn('l_per_100km', digest['fuel'])
        self.assertIsNotNone(digest['maneuvers']['total'] if digest['maneuvers']['total'] is not None else 0)
        self.assertEqual(self.service.digests.digest(fixtures.DEVICE, self.trip)['built_at_ms'], digest['built_at_ms'])
        self.assertNotIn(fixtures.DEVICE, str(public_digest(digest)))

    def test_insight_on_a_short_trip_has_no_forecasts_and_never_raises(self):
        result = self.service.digests.insight(fixtures.DEVICE)
        self.assertEqual(result['profile']['trips'], 0)  # shorter than 1 km: noise for ratios
        self.assertEqual(result['forecasts'], {})
        with self.assertRaises(ValueError):
            self.service.digests.digest(fixtures.DEVICE, 987654)


class RoutesTest(unittest.TestCase):
    def test_routes_delegate_and_strip_ids(self):
        digest = make_digest(3, ms(2026, 11, 16, 7))

        class Digests:
            def known_device(self, device):
                return device != 'ghost'

            def insight(self, device):
                return {'device': device}

            def digest(self, device, trip_id):
                return digest

        class Service:
            digests = Digests()

        routes = InsightRoutes(Service())
        self.assertTrue(routes.matches('/api/insights/devices/x'))
        self.assertFalse(routes.matches('/api/notifications'))
        self.assertEqual(routes.get('/api/insights/devices/my%20car', {}), (200, {'device': 'my car'}))
        status, body = routes.get('/api/insights/devices/dev/trips/3', {})
        self.assertEqual(status, 200)
        self.assertNotIn('device_id', body)
        self.assertEqual(routes.get('/api/insights/other', {})[0], 404)
        self.assertEqual(routes.get('/api/insights/devices/ghost', {}), (404, {'error': 'unknown_device'}))
        self.assertEqual(routes.get('/api/insights/devices/ghost/trips/3', {}), (404, {'error': 'unknown_device'}))


class EcoRouteTest(unittest.TestCase):
    ECO = {'idle_s': 180., 'idle_l': 0.011, 'stop_s': 600., 'stops': 4, 'coast_s': 120., 'fast_s': 90., 'moving_s': 1000.}

    def digest(self, trip_id=5, route=None, l100=6.0, **extra):
        paths = [[[12.8712, 41.1171], [12.9001, 41.1301]]] if route is None else route
        over = {'eco': self.ECO, 'rpm_mean': 1840.6, 'ambient_c': {'mean': 14.26, 'min': 13.0, 'max': 15.5}, 'route': {'paths': paths}}
        return make_digest(trip_id, ms(2026, 11, 16, 7), l100=l100, overview_extra={**over, **extra})

    def test_eco_in_minutes_grams_and_percent(self):
        eco = self.digest()['eco']
        self.assertEqual((eco['idle_min'], eco['stop_start_min'], eco['stop_start_count']), (3.0, 10.0, 4))
        self.assertEqual(eco['idle_co2_g'], 25)                 # 0.011 L x 2310 g/L
        self.assertEqual(eco['stop_start_co2_saved_g'], 85)     # 600 s of idling avoided at 0.22 L/h
        self.assertEqual((eco['coasting_percent'], eco['over_130_min'], eco['rpm_mean']), (12, 1.5, 1841))
        self.assertEqual(eco['co2_g_per_km'], round(6.0 * 20 / 100 * 2310 / 20))
        self.assertIsNone(make_digest(5, ms(2026, 11, 16, 7))['eco'])      # no CAN: no eco block

    def test_route_ends_are_rounded_to_about_a_kilometre(self):
        d = self.digest()
        self.assertEqual(d['route'], {'start': [41.12, 12.87], 'end': [41.13, 12.9]})
        self.assertEqual(d['ambient_c'], {'mean': 14.3, 'min': 13.0, 'max': 15.5})
        self.assertIsNone(make_digest(5, ms(2026, 11, 16, 7))['route'])
        self.assertNotIn('16.8712', str(d))                    # the exact fix never leaves the overview

    def test_same_route_compares_with_the_usual_consumption(self):
        usual = [self.digest(i, l100=5.0) for i in (1, 2)]
        far = self.digest(3, route=[[[9.19, 45.46], [9.2, 45.47]]], l100=9.0)
        now = self.digest(9, l100=6.0)
        result = similar_routes(now, [*usual, far, now])
        self.assertEqual((result['viaggi_simili'], result['consumo_abituale_l100km'], result['differenza_percento']), (2, 5.0, 20.0))
        self.assertIsNone(similar_routes(now, [far, now]))     # a new route has nothing to compare with
        self.assertIsNone(similar_routes(make_digest(5, ms(2026, 11, 16, 7)), usual))


class AutoTitleTest(unittest.TestCase):
    def test_a_loop_in_one_area_is_a_giro_and_the_rest_is_a_viaggio(self):
        d = make_digest(1, ms(2026, 11, 13, 17))                                  # Friday, 18:00 local: pomeriggio
        self.assertEqual(auto_title(d), 'Viaggio pomeridiano di venerdì')         # no GPS: no way to know it was a loop
        d['route'] = {'start': [41.03, 12.76], 'end': [41.04, 12.77]}
        self.assertEqual(auto_title(d), 'Giro pomeridiano di venerdì')
        d['route'] = {'start': [41.03, 12.76], 'end': [41.12, 12.87]}
        self.assertEqual(auto_title(d), 'Viaggio pomeridiano di venerdì')
        for hour, word in ((21, 'serale'), (1, 'notturno'), (6, 'mattutino'), (12, 'a pranzo')):
            self.assertIn(word, auto_title(make_digest(1, ms(2026, 11, 14, hour))))
        self.assertEqual(auto_title({}), 'Viaggio')


class TripTitleTest(unittest.TestCase):
    setUp = fixtures.TripHistoryTests.setUp
    tearDown = fixtures.TripHistoryTests.tearDown

    def put(self, title):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('INSERT OR REPLACE INTO trip_titles(trip_id,title,source,created_at_ms) VALUES(?,?,?,1)',
                                            (self.trip, title, 'ai'))

    def listed(self):
        return next(i for i in self.h.list({})['items'] if i['id'] == self.trip)['display_name']

    def test_the_title_replaces_viaggio_n_but_never_the_users_name(self):
        self.assertEqual(self.h.detail(fixtures.DEVICE, self.trip)['display_name'], f'Viaggio {self.trip}')
        self.put('Uscita a Torino da Moncalieri')
        detail = self.h.detail(fixtures.DEVICE, self.trip)
        self.assertEqual((detail['display_name'], detail['automatic_name']), ('Uscita a Torino da Moncalieri',) * 2)
        self.assertEqual(self.listed(), 'Uscita a Torino da Moncalieri')
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE physical_trips SET name=? WHERE id=?', ('Mare con i nonni', self.trip))
        self.assertEqual(self.h.detail(fixtures.DEVICE, self.trip)['display_name'], 'Mare con i nonni')
        self.assertEqual(self.listed(), 'Mare con i nonni')


if __name__ == '__main__':
    unittest.main()
