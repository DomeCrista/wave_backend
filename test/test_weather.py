import io
import json
import unittest
from datetime import datetime, timezone

from backend.assistant.weather import Weather, scene_kind, summarise, summarise_current


def forecast(hour='2026-11-16T18:00', rain=70, code=61):
    times = [f'2026-11-16T{h:02d}:00' for h in range(24)] + [f'2026-11-17T{h:02d}:00' for h in range(24)]
    start = times.index(hour)
    return {'current': {'time': hour, 'temperature_2m': 9.4, 'weather_code': 3, 'wind_speed_10m': 12.2},
            'hourly': {'time': times, 'temperature_2m': [5 + (i % 24) / 2 for i in range(48)],
                       'precipitation_probability': [rain if start <= i < start + 4 else 0 for i in range(48)],
                       'weather_code': [code if start + 1 <= i < start + 3 else 3 for i in range(48)]}}


class Opener:
    def __init__(self, *results):
        self.results, self.requests = list(results), []

    def __call__(self, request, timeout=None):
        self.requests.append(request.full_url)
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(json.dumps(result).encode())


class SummaryTest(unittest.TestCase):
    def test_the_next_twelve_hours_in_italian(self):
        result = summarise(forecast())
        self.assertEqual(result['adesso'], {'temperatura_c': 9, 'cielo': 'coperto', 'vento_kmh': 12})
        ahead = result['prossime_12_ore']
        self.assertEqual((ahead['condizione_peggiore'], ahead['probabilita_pioggia_max_percento']), ('pioggia debole', 70))
        self.assertEqual((ahead['temperatura_min_c'], ahead['temperatura_max_c']), (5, 16))   # 18:00-23:00 today, 00:00-05:00 tomorrow

    def test_a_strange_answer_is_ignored(self):
        self.assertIsNone(summarise({}))
        self.assertIsNone(summarise({'current': {'time': 'x'}, 'hourly': {}}))


class WeatherTest(unittest.TestCase):
    def test_cached_by_area_and_coordinates_are_rounded(self):
        opener, now = Opener(forecast()), [1000.0]
        weather = Weather(opener=opener, clock=lambda: now[0])
        first = weather.forecast(41.1234, 12.8678)
        self.assertEqual(weather.forecast(41.1249, 12.8651), first)         # same ~1 km area: no second request
        self.assertEqual(len(opener.requests), 1)
        self.assertIn('latitude=41.12', opener.requests[0])
        self.assertNotIn('41.1234', opener.requests[0])
        now[0] += 3600
        opener.results.append(forecast(rain=10))
        self.assertEqual(weather.forecast(41.12, 12.87)['prossime_12_ore']['probabilita_pioggia_max_percento'], 10)

    def test_any_failure_leaves_the_weather_out(self):
        self.assertIsNone(Weather(opener=Opener(OSError('down'))).forecast(41.1, 12.8))
        self.assertIsNone(Weather(opener=Opener({'nope': 1})).forecast(41.1, 12.8))

    def test_switched_off_makes_no_request(self):
        opener = Opener()
        self.assertIsNone(Weather(enabled=False, opener=opener).forecast(41.1, 12.8))
        self.assertEqual(opener.requests, [])
        self.assertFalse(Weather.from_environment({'WAVECAR_WEATHER': '0'}).enabled)
        self.assertTrue(Weather.from_environment({}).enabled)


def now_answer(code=63, precip=1.4, past=(0.6, 1.2, 0.8), cloud=100):
    return {'current': {'time': '2026-11-17T18:00', 'temperature_2m': 11.26, 'weather_code': code, 'cloud_cover': cloud, 'precipitation': precip,
                        'wind_speed_10m': 18.4, 'wind_direction_10m': 220, 'is_day': 0},
            'hourly': {'time': ['2026-11-17T15:00', '2026-11-17T16:00', '2026-11-17T17:00', '2026-11-17T18:00'], 'precipitation': [*past, None]}}


class CurrentWeatherTest(unittest.TestCase):
    """Meteo della scena «Auto» (WI-147)."""

    def test_codes_become_what_the_scene_draws(self):
        expected = {0: 'clear', 1: 'partly', 2: 'cloudy', 3: 'overcast', 45: 'fog', 53: 'drizzle', 63: 'rain', 81: 'rain', 73: 'snow', 95: 'storm', 7: 'cloudy'}
        self.assertEqual({c: scene_kind(c) for c in expected}, expected)

    def test_rain_now(self):
        result = summarise_current(now_answer())
        self.assertEqual((result['kind'], result['label'], result['intensity'], result['wet']), ('rain', 'pioggia', .65, True))
        self.assertEqual((result['recent_precipitation_mm'], result['wind_kmh'], result['wind_dir_deg'], result['is_day']), (2.6, 18, 220, False))
        self.assertEqual(result['temperature_c'], 11.3)
        self.assertIsNone(result['gust_kmh'])   # no gusts in the answer: the scene guesses them

    def test_gusts_never_below_the_mean_wind(self):
        answer = now_answer()
        answer['current']['wind_gusts_10m'] = 41.6
        self.assertEqual(summarise_current(answer)['gust_kmh'], 42)
        answer['current']['wind_gusts_10m'] = 9.0          # Open-Meteo rounding can put the gusts under the mean
        self.assertEqual(summarise_current(answer)['gust_kmh'], 18)

    def test_wet_asphalt_after_the_rain_stopped(self):
        self.assertTrue(summarise_current(now_answer(code=2, precip=0, past=(1.0, 0, 0)))['wet'])
        dry = summarise_current(now_answer(code=0, precip=0, past=(0, 0, .1), cloud=5))
        self.assertEqual((dry['kind'], dry['wet'], dry['cloud_cover']), ('clear', False, 5))
        self.assertIsNone(summarise_current({'current': {}}))

    def test_cached_fifteen_minutes_and_separately_from_the_forecast(self):
        opener, now = Opener(now_answer(), forecast()), [1000.0]
        weather = Weather(opener=opener, clock=lambda: now[0])
        first = weather.current(41.1234, 12.8678)
        self.assertEqual(weather.current(41.1249, 12.8651), first)
        self.assertIsNotNone(weather.forecast(41.12, 12.87))   # the forecast is another request
        self.assertEqual(len(opener.requests), 2)
        self.assertIn('past_hours=3', opener.requests[0])
        self.assertIn('latitude=41.12', opener.requests[0])
        now[0] += 901
        opener.results.append(now_answer(code=0, precip=0, past=(0, 0, 0)))
        self.assertEqual(weather.current(41.12, 12.87)['kind'], 'clear')
        self.assertIsNone(Weather(opener=Opener(OSError('down'))).current(41.1, 12.8))
        self.assertIsNone(Weather(enabled=False).current(41.1, 12.8))


if __name__ == '__main__':
    unittest.main()


def hourly(day='2026-11-16', code=61, rain=(0, 0, .6, 1.2), wet_hours=None):
    times = [f'{day}T{h:02d}:00' for h in range(24)]
    precip = [0.0] * 24
    for k, mm in enumerate(rain):
        precip[15 + k] = mm
    return {'hourly': {'time': times, 'temperature_2m': [8.5] * 24, 'weather_code': [3] * 18 + [code] + [3] * 5,
                       'cloud_cover': [90] * 24, 'precipitation': precip, 'wind_speed_10m': [14] * 24, 'wind_direction_10m': [200] * 24,
                       'wind_gusts_10m': [31.2] * 24, 'is_day': [1] * 17 + [0] * 7}}


class PastWeatherTest(unittest.TestCase):
    """Meteo di un'ora passata per la scena del Replay (WI-157): stessa forma di quello di adesso."""

    HOUR_MS = int(datetime(2026, 11, 16, 18, tzinfo=timezone.utc).timestamp() * 1000)

    def test_the_hour_with_the_rain_of_the_hours_before(self):
        from backend.assistant.weather import summarise_hour
        w = summarise_hour(hourly(), '2026-11-16T18:00')
        self.assertEqual((w['kind'], w['code'], w['is_day'], w['observed_at']), ('rain', 61, False, '2026-11-16T18:00'))
        self.assertEqual((w['recent_precipitation_mm'], w['precipitation_mm']), (.6, 1.2))   # 15:00..17:00, then 18:00
        self.assertTrue(w['wet'])
        self.assertEqual((w['wind_kmh'], w['wind_dir_deg'], w['gust_kmh']), (14, 200, 31))
        dry = summarise_hour(hourly(code=1, rain=()), '2026-11-16T18:00')
        self.assertEqual((dry['kind'], dry['wet']), ('partly', False))
        self.assertIsNone(summarise_hour(hourly(), '2026-11-17T18:00'))
        self.assertIsNone(summarise_hour({'nope': 1}, '2026-11-16T18:00'))

    def test_recent_hours_from_the_forecast_api_older_from_the_archive(self):
        from backend.assistant.weather import iso_hour
        self.assertEqual(iso_hour(self.HOUR_MS + 1_234_000), '2026-11-16T18:00')
        opener = Opener(hourly(), hourly())
        weather = Weather(opener=opener, clock=lambda: self.HOUR_MS / 1000 + 5 * 86400)
        self.assertEqual(weather.at(41.1234, 12.8761, self.HOUR_MS + 600_000)['kind'], 'rain')
        self.assertIn('api.open-meteo.com/v1/forecast', opener.requests[0])
        self.assertIn('wind_gusts_10m', opener.requests[0])
        for part in ('latitude=41.12', 'longitude=12.88', 'timezone=GMT', 'start_hour=2026-11-16T15%3A00', 'end_hour=2026-11-16T18%3A00'):
            self.assertIn(part, opener.requests[0])
        self.assertNotIn('41.1234', opener.requests[0])
        old = Weather(opener=opener, clock=lambda: self.HOUR_MS / 1000 + 200 * 86400)
        self.assertEqual(old.at(41.1, 12.8, self.HOUR_MS)['kind'], 'rain')
        self.assertIn('archive-api.open-meteo.com/v1/archive', opener.requests[1])
        self.assertIn('start_date=2026-11-16', opener.requests[1])

    def test_cached_per_area_and_hour_never_in_the_future(self):
        opener = Opener(hourly())
        weather = Weather(opener=opener, clock=lambda: self.HOUR_MS / 1000 + 10 * 86400)
        first = weather.at(41.1, 12.8, self.HOUR_MS + 60_000)
        self.assertEqual(weather.at(41.1001, 12.8001, self.HOUR_MS + 3_000_000), first)
        self.assertEqual(len(opener.requests), 1)
        self.assertIsNone(Weather(opener=opener, clock=lambda: self.HOUR_MS / 1000).at(41.1, 12.8, self.HOUR_MS + 3_600_000))
        self.assertEqual(len(opener.requests), 1)
        self.assertIsNone(Weather(enabled=False, opener=opener).at(41.1, 12.8, self.HOUR_MS))
        self.assertIsNone(Weather(opener=Opener(OSError('down')), clock=lambda: self.HOUR_MS / 1000 + 86400).at(41.1, 12.8, self.HOUR_MS))
